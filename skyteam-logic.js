/* 降落拍檔（UNIT-12）純邏輯層 — 無 Firebase / DOM 依賴，瀏覽器與 Node 可載入。
 * 玩法機制參考 Sky Team 式合作降落，名稱／美術原創。
 * state 為完整引擎狀態（只應存於房主端 / hostPrivate），包含雙方未放嘅骰，
 * 絕不可原樣寫入 public —— 公開層只可出 publicSnapshot()，自己嘅骰只出 privateFor()。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態, events } | { ok:false, error }
 * 不修改輸入 state。
 *
 * 流程：每回合 phase 'briefing'（揀預設短句 + 準備好，唔可以講骰面）
 *   -> 雙方準備好即暗擲各 4 粒骰，phase 'placing' 輪流放骰
 *   -> 8 粒放晒回合完結：引擎總和定速度行格、撞機/衝過檢查
 *   -> 第 7 回合完結做降落五條件檢查；phase 'ended' 結束。
 * 水平軸第二粒放落即比較傾斜（唔重置，±3 墜機）。
 * 起落架令藍標前移（最低速度要求提高）、襟翼令橙標前移（行 2 格門檻提高），
 * 阻力愈大、同一引擎總和行得愈少，方便最後低速停喺機場。
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var ROUNDS = 7;
  var DICE_PER_ROUND = 4;
  var COFFEE_MAX = 3;
  var TILT_CRASH = 3;

  var AIRPORTS = {
    kaitak: {
      id: 'kaitak', name: '啟德舊機場', level: '易', stars: 1, special: null,
      desc: '航道短、飛機少，第一次飛揀佢。',
      trackLength: 6, planes: { 3: 1, 5: 1 }
    },
    cheklapkok: {
      id: 'cheklapkok', name: '赤鱲角', level: '中', stars: 2, special: null,
      desc: '航道長少少，前面有三架機要清。',
      trackLength: 7, planes: { 2: 1, 4: 1, 6: 1 }
    },
    macau: {
      id: 'macau', name: '澳門機場', level: '大霧', stars: 3, special: 'fog',
      desc: '大霧：前面 3 格以外嘅飛機睇唔清，要靠路況同無線電預早清。',
      trackLength: 7, planes: { 2: 1, 4: 1, 5: 1, 6: 1 }
    },
    mountain: {
      id: 'mountain', name: '山區機場', level: '難', stars: 4, special: null,
      desc: '航道最長、飛機最多，容錯好低。',
      trackLength: 8, planes: { 2: 1, 3: 1, 5: 1, 6: 1, 7: 1 }
    },
    kaitaknight: {
      id: 'kaitaknight', name: '啟德夜航', level: '側風', stars: 5, special: 'wind',
      desc: '側風：第 2、4、6 回合開始陣風吹斜飛機（方向交替），水平要預留修正。',
      trackLength: 8, planes: { 2: 1, 4: 1, 5: 1, 6: 1, 7: 1 }
    }
  };

  var PHRASES = [
    '今回合行一步', '今回合行兩步', '今回合唔好郁',
    '清前面架機', '守水平', '放起落架／襟翼',
    '煞車要跟上', '留咖啡俾關鍵位'
  ];

  /* 面板格定義。values = 接受嘅骰面（null = 任何）；seq = 要順序放 */
  var GEAR_VALUES = [[1, 2], [3, 4], [5, 6]];
  var FLAP_VALUES = [[1, 2], [2, 3], [4, 5], [5, 6]];
  var BRAKE_VALUES = [[2], [4], [6]];
  var BRAKE_SPEED = [0, 2, 4, 6]; /* 已放煞車數 -> 降落速度上限（要低過） */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function rand(rng) { return rng ? rng() : Math.random(); }
  function rollDie(rng) { return 1 + Math.floor(rand(rng) * 6); }

  function playerById(state, pid) {
    return state.players.filter(function (p) { return p.id === pid; })[0] || null;
  }
  function playerByRole(state, role) {
    return state.players.filter(function (p) { return p.role === role; })[0] || null;
  }
  function partnerOf(state, pid) {
    return state.players.filter(function (p) { return p.id !== pid; })[0] || null;
  }
  function gearCount(state) { return state.gear.filter(function (v) { return v != null; }).length; }
  function flapCount(state) { return state.flaps.filter(function (v) { return v != null; }).length; }
  function brakeCount(state) { return state.brakes.filter(function (v) { return v != null; }).length; }
  function brakeValue(state) { return BRAKE_SPEED[brakeCount(state)]; }
  function blueThreshold(state) { return 4.5 + gearCount(state); }
  function orangeThreshold(state) { return 8.5 + flapCount(state); }
  function planesLeft(state) {
    return Object.keys(state.planes).reduce(function (s, d) { return s + state.planes[d]; }, 0);
  }
  function altitudeOf(round) { return (ROUNDS + 1 - round) * 1000; }

  function freshPlaced() {
    return {
      axis: { captain: null, copilot: null },
      engine: { captain: null, copilot: null },
      radio: { captain: [], copilot: [] },
      focus: { captain: 0, copilot: 0 }
    };
  }

  /* players: [{id,name,isBot,role?}] 兩位；role 無指定就第一位機長、第二位副機長 */
  function createGame(players, airportId) {
    var airport = AIRPORTS[airportId] || AIRPORTS.kaitak;
    var ps = (players || []).slice(0, 2).map(function (p, i) {
      return {
        id: p.id, name: p.name || ('玩家' + (i + 1)), isBot: !!p.isBot,
        role: p.role === 'copilot' || p.role === 'captain' ? p.role : (i === 0 ? 'captain' : 'copilot')
      };
    });
    if (ps.length === 2 && ps[0].role === ps[1].role) ps[1].role = ps[0].role === 'captain' ? 'copilot' : 'captain';
    var state = {
      version: VERSION,
      phase: 'briefing',
      airportId: airport.id,
      special: airport.special || null,
      trackLength: airport.trackLength,
      planes: clone(airport.planes),
      players: ps,
      round: 1,
      tilt: 0,
      pos: 0,
      coffee: 0,
      gear: [null, null, null],
      flaps: [null, null, null, null],
      brakes: [null, null, null],
      placed: freshPlaced(),
      dice: {},
      briefPhrase: {},
      briefReady: {},
      turn: null,
      starter: null,
      lastSpeed: null,
      lastMove: null,
      lastPlacement: null,
      result: null,
      log: ['準備降落 ' + airport.name + '：7 回合，高度 7000 呎。簡報階段唔可以講骰面！']
    };
    ps.forEach(function (p) {
      state.dice[p.id] = [];
      state.briefPhrase[p.id] = null;
      state.briefReady[p.id] = false;
    });
    return state;
  }

  function startPlacing(state, rng) {
    state.phase = 'placing';
    state.placed = freshPlaced();
    var starterRole = state.round % 2 === 1 ? 'captain' : 'copilot';
    var starter = playerByRole(state, starterRole);
    state.starter = starter ? starter.id : state.players[0].id;
    state.turn = state.starter;
    if (state.special === 'wind' && state.round % 2 === 0) {
      var gust = (state.round / 2) % 2 === 1 ? 1 : -1;
      state.tilt += gust;
      state.log.unshift('側風陣風吹嚟，飛機向' + (gust > 0 ? '右' : '左') + '斜 1 格（而家傾斜 ' + state.tilt + '）。');
    }
    state.players.forEach(function (p) {
      state.dice[p.id] = [];
      for (var i = 0; i < DICE_PER_ROUND; i++) {
        state.dice[p.id].push({
          id: 'r' + state.round + '-' + p.role + '-' + i,
          value: rollDie(rng), placedSlot: null
        });
      }
    });
    state.log.unshift('第 ' + state.round + ' 回合：高度 ' + altitudeOf(state.round) +
      ' 呎，各自暗擲 4 粒骰，' + (starter ? starter.name : '') + ' 先放。');
  }

  function mandatoryLeft(state, role) {
    var left = [];
    if (state.placed.axis[role] == null) left.push('axis');
    if (state.placed.engine[role] == null) left.push('engine');
    return left;
  }
  function diceLeft(state, pid) {
    return (state.dice[pid] || []).filter(function (d) { return !d.placedSlot; });
  }

  /* slot 是否可用（唔計骰面）；回傳 {ok, error} */
  function slotAvailable(state, role, slot) {
    if (slot === 'axis' || slot === 'engine') {
      if (state.placed[slot][role] != null) return { ok: false, error: '呢格你已經放咗' };
      return { ok: true };
    }
    if (slot === 'radio') {
      var cap = role === 'captain' ? 1 : 2;
      if (state.placed.radio[role].length >= cap) return { ok: false, error: '無線電格用晒' };
      return { ok: true };
    }
    if (slot === 'focus') return { ok: true }; /* 咖啡滿仍可放，介面負責提示唔好浪費 */
    var m = /^(gear|flap|brake)(\d)$/.exec(slot || '');
    if (!m) return { ok: false, error: '冇呢個面板格' };
    var kind = m[1], idx = Number(m[2]);
    if (kind === 'gear') {
      if (role !== 'captain') return { ok: false, error: '起落架係機長負責' };
      if (idx > 2 || state.gear[idx] != null) return { ok: false, error: '呢組起落架已經放咗' };
      return { ok: true, values: GEAR_VALUES[idx] };
    }
    if (kind === 'flap') {
      if (role !== 'copilot') return { ok: false, error: '襟翼係副機長負責' };
      if (idx > 3 || state.flaps[idx] != null) return { ok: false, error: '呢組襟翼已經放咗' };
      if (idx !== flapCount(state)) return { ok: false, error: '襟翼要順序放，先放第 ' + (flapCount(state) + 1) + ' 組' };
      return { ok: true, values: FLAP_VALUES[idx] };
    }
    if (role !== 'captain') return { ok: false, error: '煞車係機長負責' };
    if (idx > 2 || state.brakes[idx] != null) return { ok: false, error: '呢級煞車已經放咗' };
    if (idx !== brakeCount(state)) return { ok: false, error: '煞車要順序放 2 → 4 → 6' };
    return { ok: true, values: BRAKE_VALUES[idx] };
  }

  function canPlace(state, pid, dieId, slot, coffeeDelta) {
    coffeeDelta = coffeeDelta || 0;
    if (!state || state.phase !== 'placing') return { ok: false, error: '而家唔係放骰階段' };
    var player = playerById(state, pid);
    if (!player) return { ok: false, error: '搵唔到玩家' };
    if (state.turn !== pid) return { ok: false, error: '未輪到你放骰' };
    var die = (state.dice[pid] || []).filter(function (d) { return d.id === dieId; })[0];
    if (!die) return { ok: false, error: '搵唔到呢粒骰' };
    if (die.placedSlot) return { ok: false, error: '呢粒骰已經放咗' };
    if ([-1, 0, 1].indexOf(coffeeDelta) < 0) return { ok: false, error: '咖啡只可以 ±1' };
    if (coffeeDelta !== 0 && state.coffee < 1) return { ok: false, error: '冇咖啡幣' };
    var value = die.value + coffeeDelta;
    if (value < 1 || value > 6) return { ok: false, error: '骰面唔可以超出 1–6' };
    var avail = slotAvailable(state, player.role, slot);
    if (!avail.ok) return avail;
    if (avail.values && avail.values.indexOf(value) < 0) {
      return { ok: false, error: '呢格要 ' + avail.values.join(' 或 ') + ' 點' };
    }
    /* 必放檢查：剩低骰數等於必放格數時，只可以放必放格 */
    var must = mandatoryLeft(state, player.role);
    if (diceLeft(state, pid).length <= must.length && must.indexOf(slot) < 0) {
      return { ok: false, error: '要留骰放水平軸同引擎，呢粒要放必放格' };
    }
    return { ok: true, value: value, die: die, player: player };
  }

  function legalPlacements(state, pid) {
    var out = [];
    if (!state || state.phase !== 'placing' || state.turn !== pid) return out;
    var slots = ['axis', 'engine', 'radio', 'focus',
      'gear0', 'gear1', 'gear2', 'flap0', 'flap1', 'flap2', 'flap3',
      'brake0', 'brake1', 'brake2'];
    diceLeft(state, pid).forEach(function (die) {
      slots.forEach(function (slot) {
        [-1, 0, 1].forEach(function (delta) {
          var chk = canPlace(state, pid, die.id, slot, delta);
          if (chk.ok) out.push({ dieId: die.id, slot: slot, coffeeDelta: delta, value: chk.value });
        });
      });
    });
    return out;
  }

  function endGame(state, win, reason, checks) {
    state.phase = 'ended';
    state.result = { win: !!win, reason: reason, checks: checks || null };
    state.log.unshift(win ? '成功降落！' + reason : '降落失敗：' + reason);
  }

  function landingChecks(state, speed) {
    return [
      { key: 'airport', label: '到達機場', ok: state.pos === state.trackLength },
      { key: 'planes', label: '航道飛機全清', ok: planesLeft(state) === 0 },
      { key: 'gearFlaps', label: '起落架＋襟翼全放', ok: gearCount(state) === 3 && flapCount(state) === 4 },
      { key: 'level', label: '水平軸水平', ok: state.tilt === 0 },
      { key: 'speed', label: '速度低過煞車值（' + speed + ' < ' + brakeValue(state) + '）', ok: speed < brakeValue(state) }
    ];
  }

  /* 回合完結：引擎定速度、行格、撞機/衝過、降落檢查或下一回合 */
  function resolveRoundEnd(state, events) {
    var speed = state.placed.engine.captain + state.placed.engine.copilot;
    state.lastSpeed = speed;
    var move = speed < blueThreshold(state) ? 0 : (speed > orangeThreshold(state) ? 2 : 1);
    state.lastMove = move;
    events.push('roundEnd');
    state.log.unshift('第 ' + state.round + ' 回合完結：引擎總和 ' + speed +
      '，速度' + (move === 0 ? '太慢，唔郁' : '行 ' + move + ' 格') + '。');
    for (var i = 1; i <= move; i++) {
      var nextPos = state.pos + i;
      if (nextPos > state.trackLength) {
        endGame(state, false, '衝過機場跑道！');
        events.push('crash');
        return;
      }
      if (nextPos < state.trackLength && state.planes[nextPos] > 0) {
        state.pos = nextPos;
        endGame(state, false, '撞到航道上未清走嘅飛機！');
        events.push('crash');
        return;
      }
    }
    state.pos += move;
    if (state.round >= ROUNDS) {
      var checks = landingChecks(state, speed);
      var failed = checks.filter(function (c) { return !c.ok; });
      if (failed.length === 0) {
        endGame(state, true, '七回合完美配合，乘客拍手！', checks);
        events.push('landed');
      } else {
        endGame(state, false, '未符合降落條件：' + failed.map(function (c) { return c.label; }).join('、') + '。', checks);
        events.push('crash');
      }
      return;
    }
    state.round += 1;
    state.phase = 'briefing';
    state.turn = null;
    state.players.forEach(function (p) {
      state.briefReady[p.id] = false;
      state.briefPhrase[p.id] = null;
      state.dice[p.id] = [];
    });
    state.log.unshift('高度降到 ' + altitudeOf(state.round) + ' 呎，進入簡報：講目標，唔好講骰面。');
  }

  function applyPlace(state, action, events) {
    var chk = canPlace(state, action.playerId, action.dieId, action.slot, action.coffeeDelta || 0);
    if (!chk.ok) return chk;
    var player = chk.player, role = player.role, value = chk.value, slot = action.slot;
    if (action.coffeeDelta) {
      state.coffee -= 1;
      state.log.unshift(player.name + ' 用咗 1 個咖啡幣，將骰面改成 ' + value + '。');
    }
    chk.die.placedSlot = slot;
    state.lastPlacement = {
      playerId: player.id, name: player.name, role: role,
      slot: slot, value: value, round: state.round
    };
    if (slot === 'axis' || slot === 'engine') {
      state.placed[slot][role] = value;
      state.log.unshift(player.name + ' 放咗 ' + value + ' 入' + (slot === 'axis' ? '水平軸' : '引擎') + '。');
      events.push(slot);
      if (slot === 'axis' && state.placed.axis.captain != null && state.placed.axis.copilot != null) {
        var diff = state.placed.axis.copilot - state.placed.axis.captain;
        state.tilt += diff;
        state.log.unshift('水平軸比較：機長 ' + state.placed.axis.captain + ' vs 副機長 ' +
          state.placed.axis.copilot + '，飛機' +
          (diff === 0 ? '保持水平' : '向' + (diff > 0 ? '右（副機長邊）' : '左（機長邊）') + '傾 ' + Math.abs(diff) + ' 格') +
          '，而家傾斜 ' + state.tilt + '。');
        events.push('tilt');
        if (Math.abs(state.tilt) >= TILT_CRASH) {
          endGame(state, false, '飛機傾斜失控，墜機！');
          events.push('crash');
          return { ok: true };
        }
      }
    } else if (slot === 'radio') {
      state.placed.radio[role].push(value);
      var cell = state.pos + value;
      if (state.planes[cell] > 0) {
        state.planes[cell] -= 1;
        if (state.planes[cell] === 0) delete state.planes[cell];
        state.log.unshift(player.name + ' 用無線電清走前面 ' + value + ' 格嗰架飛機。');
        events.push('radioClear');
      } else {
        state.log.unshift(player.name + ' 用無線電聯絡前面 ' + value + ' 格，嗰度冇飛機。');
        events.push('radio');
      }
    } else if (slot === 'focus') {
      state.placed.focus[role] += 1;
      if (state.coffee < COFFEE_MAX) {
        state.coffee += 1;
        state.log.unshift(player.name + ' 專注一下，得到 1 個咖啡幣（現有 ' + state.coffee + '）。');
      } else {
        state.log.unshift(player.name + ' 專注一下，但咖啡已經滿（' + COFFEE_MAX + ' 個）。');
      }
      events.push('focus');
    } else {
      var m = /^(gear|flap|brake)(\d)$/.exec(slot);
      var kind = m[1], idx = Number(m[2]);
      if (kind === 'gear') {
        state.gear[idx] = value;
        state.log.unshift(player.name + ' 放低起落架第 ' + (idx + 1) + ' 組，藍標前移（最低速度要求提高）。');
        events.push('gear');
      } else if (kind === 'flap') {
        state.flaps[idx] = value;
        state.log.unshift(player.name + ' 放襟翼第 ' + (idx + 1) + ' 組，橙標前移（快速門檻提高）。');
        events.push('flap');
      } else {
        state.brakes[idx] = value;
        state.log.unshift(player.name + ' 設定煞車到 ' + value + '（降落速度要低過 ' + value + '）。');
        events.push('brake');
      }
    }
    /* 換手；雙方放晒就回合完結 */
    var partner = partnerOf(state, action.playerId);
    var meLeft = diceLeft(state, action.playerId).length;
    var partnerLeft = partner ? diceLeft(state, partner.id).length : 0;
    if (meLeft === 0 && partnerLeft === 0) {
      resolveRoundEnd(state, events);
    } else if (partnerLeft > 0) {
      state.turn = partner.id;
    } else {
      state.turn = action.playerId;
    }
    return { ok: true };
  }

  function applyAction(state, action, rng) {
    if (!state || !action || !action.type) return { ok: false, error: '動作唔完整' };
    var next = clone(state);
    var events = [];
    if (action.type === 'brief') {
      if (next.phase !== 'briefing') return { ok: false, error: '而家唔係簡報階段' };
      var player = playerById(next, action.playerId);
      if (!player) return { ok: false, error: '搵唔到玩家' };
      var phrase = action.phrase && PHRASES.indexOf(action.phrase) >= 0 ? action.phrase : null;
      next.briefPhrase[player.id] = phrase;
      next.briefReady[player.id] = true;
      if (phrase) next.log.unshift(player.name + ' 簡報：「' + phrase + '」');
      events.push('brief');
      var allReady = next.players.every(function (p) { return next.briefReady[p.id]; });
      if (allReady) startPlacing(next, rng);
      return { ok: true, state: next, events: events };
    }
    if (action.type === 'place') {
      var res = applyPlace(next, action, events);
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: true, state: next, events: events };
    }
    return { ok: false, error: '唔識呢個動作' };
  }

  function publicSnapshot(state) {
    if (!state) return null;
    var diceLeftCount = {};
    state.players.forEach(function (p) { diceLeftCount[p.id] = diceLeft(state, p.id).length; });
    return {
      version: state.version,
      phase: state.phase,
      airportId: state.airportId,
      airportName: AIRPORTS[state.airportId] ? AIRPORTS[state.airportId].name : '',
      airportStars: AIRPORTS[state.airportId] ? AIRPORTS[state.airportId].stars : 1,
      airportDesc: AIRPORTS[state.airportId] ? AIRPORTS[state.airportId].desc : '',
      special: state.special || null,
      trackLength: state.trackLength,
      planes: clone(state.planes),
      planesLeft: planesLeft(state),
      players: state.players.map(function (p) {
        return { id: p.id, name: p.name, isBot: p.isBot, role: p.role };
      }),
      round: state.round,
      altitude: altitudeOf(state.round),
      tilt: state.tilt,
      pos: state.pos,
      coffee: state.coffee,
      gear: clone(state.gear),
      flaps: clone(state.flaps),
      brakes: clone(state.brakes),
      brakeValue: brakeValue(state),
      blueThreshold: blueThreshold(state),
      orangeThreshold: orangeThreshold(state),
      placed: clone(state.placed),
      briefPhrase: clone(state.briefPhrase),
      briefReady: clone(state.briefReady),
      diceLeft: diceLeftCount,
      turn: state.turn,
      starter: state.starter,
      lastSpeed: state.lastSpeed,
      lastMove: state.lastMove,
      lastPlacement: clone(state.lastPlacement),
      result: clone(state.result),
      log: state.log.slice(0, 14)
    };
  }

  function privateFor(state, pid) {
    var player = playerById(state, pid);
    return {
      role: player ? player.role : null,
      dice: clone(state.dice[pid] || [])
    };
  }

  /* ---------- 電腦拍檔 AI（只睇公開面板 + 自己嘅骰，唔偷睇拍檔骰） ---------- */

  function desiredMove(state) {
    /* 要喺第 6 回合完結前到機場：第 7 回合速度要低過煞車值，
       全開關時行 1 格要速度 8+，同煞車衝突，所以最後回合要唔郁停喺機場。 */
    if (state.round >= ROUNDS) return state.pos >= state.trackLength ? 0 : Math.min(2, state.trackLength - state.pos);
    var arriveRoundsLeft = Math.max(1, (ROUNDS - 1) - state.round + 1);
    var idealPosAfter = state.trackLength - (arriveRoundsLeft - 1);
    var want = idealPosAfter - state.pos;
    return Math.max(0, Math.min(2, want));
  }

  /* 目標引擎總和範圍 [lo, hi] */
  function targetSpeedRange(state, move) {
    var g = gearCount(state), f = flapCount(state);
    var lo, hi;
    if (move === 0) { lo = 2; hi = 4 + g; }
    else if (move === 2) { lo = 9 + f; hi = 12; }
    else { lo = 5 + g; hi = 8 + f; }
    if (state.round >= ROUNDS) {
      /* 最後回合速度要低過煞車值；煞車未齊就假設機長會補齊到 6 */
      var cap = brakeCount(state) === 3 ? brakeValue(state) : 6;
      hi = Math.min(hi, cap - 1);
    }
    if (hi < lo) hi = lo;
    return [Math.max(2, lo), Math.min(12, hi)];
  }

  function botBriefPhrase(state, pid) {
    var player = playerById(state, pid);
    var move = desiredMove(state);
    var nearestPlane = Math.min.apply(null, Object.keys(state.planes).map(function (c) { return Number(c) - state.pos; }).concat([99]));
    if (state.round >= 6 && (gearCount(state) < 3 || flapCount(state) < 4)) return '放起落架／襟翼';
    if (nearestPlane <= 2) return '清前面架機';
    if (state.tilt !== 0) return '守水平';
    if (player && player.role === 'captain' && brakeCount(state) < 3 && state.round >= 5) return '煞車要跟上';
    if (move === 2) return '今回合行兩步';
    if (move === 0) return '今回合唔好郁';
    return '今回合行一步';
  }

  function axisBadness(state, role, value) {
    var partnerRole = role === 'captain' ? 'copilot' : 'captain';
    var partnerAxis = state.placed.axis[partnerRole];
    if (partnerAxis != null) {
      var tiltNew = state.tilt + (role === 'copilot' ? value - partnerAxis : partnerAxis - value);
      var bad = Math.abs(tiltNew) * (state.round >= ROUNDS ? 46 : 32);
      if (Math.abs(tiltNew) >= TILT_CRASH) bad += 400;
      if (tiltNew === 0) bad -= 24;
      return bad;
    }
    var needed = role === 'captain' ? value - state.tilt : value + state.tilt;
    if (needed < 1 || needed > 6) return 90;
    return Math.abs(needed - 3.5) * 9;
  }

  function engineBadness(state, role, value) {
    var partnerRole = role === 'captain' ? 'copilot' : 'captain';
    var range = targetSpeedRange(state, desiredMove(state));
    var partnerEngine = state.placed.engine[partnerRole];
    var expectedSum;
    if (partnerEngine != null) {
      expectedSum = value + partnerEngine;
    } else {
      var mid = (range[0] + range[1]) / 2;
      var partnerGuess = Math.max(1, Math.min(6, Math.round(mid - value)));
      expectedSum = value + partnerGuess;
      var guessPenalty = Math.abs(partnerGuess - 3.5) * 5;
      var d0 = expectedSum < range[0] ? range[0] - expectedSum
        : (expectedSum > range[1] ? expectedSum - range[1] : 0);
      return d0 * (state.round >= ROUNDS ? 80 : 30) + guessPenalty;
    }
    var dist = expectedSum < range[0] ? range[0] - expectedSum
      : (expectedSum > range[1] ? expectedSum - range[1] : 0);
    var bad = dist * (state.round >= ROUNDS ? 80 : 30);
    var expMove = expectedSum < blueThreshold(state) ? 0
      : (expectedSum > orangeThreshold(state) ? 2 : 1);
    for (var i = 1; i <= expMove; i++) {
      var cellPos = state.pos + i;
      if (cellPos > state.trackLength) bad += 160;
      else if (cellPos < state.trackLength && state.planes[cellPos] > 0) bad += 60;
    }
    return bad;
  }

  /* 放咗呢粒之後，剩低骰仲做唔做到必放格（保留好骰俾水平/引擎） */
  function reservePenalty(state, pid, cand) {
    var player = playerById(state, pid);
    var role = player.role;
    var leftValues = diceLeft(state, pid)
      .filter(function (d) { return d.id !== cand.dieId; })
      .map(function (d) { return d.value; });
    var coffeeLeft = state.coffee - (cand.coffeeDelta ? 1 : 0);
    function variants(v) {
      var out = [v];
      if (coffeeLeft > 0) {
        if (v > 1) out.push(v - 1);
        if (v < 6) out.push(v + 1);
      }
      return out;
    }
    var penalty = 0;
    var must = mandatoryLeft(state, role).filter(function (slot) { return slot !== cand.slot; });
    /* 逐個必放格揀最好嘅剩骰，唔重用同一粒 */
    var pool = leftValues.slice();
    must.forEach(function (slot) {
      if (!pool.length) { penalty += 300; return; }
      var bestIdx = -1, bestBad = Infinity;
      pool.forEach(function (v, idx) {
        variants(v).forEach(function (vv) {
          var bad = slot === 'axis' ? axisBadness(state, role, vv) : engineBadness(state, role, vv);
          if (bad < bestBad) { bestBad = bad; bestIdx = idx; }
        });
      });
      penalty += bestBad;
      pool.splice(bestIdx, 1);
    });
    return penalty;
  }

  function scorePlacement(state, pid, cand) {
    var player = playerById(state, pid);
    var role = player.role;
    var partnerRole = role === 'captain' ? 'copilot' : 'captain';
    var value = cand.value, slot = cand.slot;
    var score = 0;
    var round = state.round;
    var move = desiredMove(state);

    if (cand.coffeeDelta !== 0) score -= 9; /* 咖啡留俾關鍵位 */

    var dieValue = value;
    var switchUseful =
      (role === 'captain' && state.gear.some(function (v, i) { return v == null && GEAR_VALUES[i].indexOf(dieValue) >= 0; })) ||
      (role === 'captain' && brakeCount(state) < 3 && BRAKE_VALUES[brakeCount(state)][0] === dieValue) ||
      (role === 'copilot' && flapCount(state) < 4 && FLAP_VALUES[flapCount(state)].indexOf(dieValue) >= 0);
    var radioUseful = state.planes[state.pos + dieValue] > 0 &&
      state.placed.radio[role].length < (role === 'captain' ? 1 : 2);

    if (slot === 'axis') {
      score += state.placed.axis[partnerRole] != null ? 46 : 34;
      score -= axisBadness(state, role, value);
      if (switchUseful) score -= 8;
      if (radioUseful) score -= 10;
    } else if (slot === 'engine') {
      score += state.placed.engine[partnerRole] != null ? 42 : 32;
      score -= engineBadness(state, role, value);
      if (switchUseful) score -= 8;
      if (radioUseful) score -= 10;
    } else if (slot === 'radio') {
      if (state.planes[state.pos + value] > 0) {
        score += 54 + Math.max(0, 5 - value) * 8;
        if (value <= move + 1) score += 26; /* 就嚟行到嗰格 */
        if (round >= 6) score += 20;
      } else {
        score -= 10;
      }
    } else if (slot === 'focus') {
      score += state.coffee < COFFEE_MAX ? 12 : -30;
      if (switchUseful) score -= 16;
      if (radioUseful) score -= 18;
    } else {
      var kind = /^(gear|flap|brake)/.exec(slot)[1];
      /* 開關太早放會移標令控速難咗，中後段先放 */
      if (kind === 'gear') score += (round >= 5 ? 30 : 4) + round * 2;
      if (kind === 'flap') score += (round >= 4 ? 28 : 6) + round * 2;
      if (kind === 'brake') score += (round >= 4 ? 26 : 8) + round * 2 + (value === 6 ? 14 : 0);
      if (round >= 6 && kind !== 'brake') score += 42; /* 降落前必須放齊 */
      if (round >= ROUNDS) score += 55;
      if (radioUseful) score -= 12;
    }
    score -= reservePenalty(state, pid, cand) * 0.92;
    return score;
  }

  function botMove(state, pid) {
    if (!state || state.phase === 'ended') return null;
    var player = playerById(state, pid);
    if (!player) return null;
    if (state.phase === 'briefing') {
      if (state.briefReady[pid]) return null;
      return { type: 'brief', playerId: pid, phrase: botBriefPhrase(state, pid) };
    }
    if (state.phase !== 'placing' || state.turn !== pid) return null;
    var cands = legalPlacements(state, pid);
    if (!cands.length) return null;
    var best = null, bestScore = -Infinity;
    cands.forEach(function (cand) {
      var s = scorePlacement(state, pid, cand);
      if (s > bestScore) { bestScore = s; best = cand; }
    });
    return {
      type: 'place', playerId: pid,
      dieId: best.dieId, slot: best.slot, coffeeDelta: best.coffeeDelta
    };
  }

  var api = {
    VERSION: VERSION, ROUNDS: ROUNDS, DICE_PER_ROUND: DICE_PER_ROUND,
    COFFEE_MAX: COFFEE_MAX, TILT_CRASH: TILT_CRASH,
    AIRPORTS: AIRPORTS, PHRASES: PHRASES,
    GEAR_VALUES: GEAR_VALUES, FLAP_VALUES: FLAP_VALUES,
    BRAKE_VALUES: BRAKE_VALUES, BRAKE_SPEED: BRAKE_SPEED,
    createGame: createGame, applyAction: applyAction,
    canPlace: canPlace, legalPlacements: legalPlacements,
    publicSnapshot: publicSnapshot, privateFor: privateFor,
    botMove: botMove, botBriefPhrase: botBriefPhrase,
    gearCount: gearCount, flapCount: flapCount, brakeCount: brakeCount,
    brakeValue: brakeValue, blueThreshold: blueThreshold,
    orangeThreshold: orangeThreshold, planesLeft: planesLeft,
    desiredMove: desiredMove, targetSpeedRange: targetSpeedRange,
    landingChecks: landingChecks, altitudeOf: altitudeOf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.SkyTeamLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
