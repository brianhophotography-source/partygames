/* 衝上雲霄（UNIT-12）純邏輯層 — 無 Firebase / DOM 依賴，瀏覽器與 Node 可載入。
 * 玩法機制盡量忠於 Sky Team 原著規則，名稱／美術原創。
 * state 為完整引擎狀態（只應存於房主端 / hostPrivate），包含雙方未放嘅骰，
 * 絕不可原樣寫入 public —— 公開層只可出 publicSnapshot()，自己嘅骰只出 privateFor()。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態, events } | { ok:false, error }
 * 不修改輸入 state。
 *
 * 原著流程（7 回合，高度 6000 → 0 呎）：
 * - 第 1–6 回合（6000–1000 呎）：進場回合，引擎總和決定行 0/1/2 格。
 *   第 6 回合完結時必須剛好到達機場，否則進場失敗。
 * - 第 7 回合（0 呎）：最終降落回合，飛機唔再向前移動；引擎總和只需低過煞車值。
 * - 黑色交通骰（traffic）：簡報開始前，若當前格有黑骰圖示，公開擲出 1–6，
 *   於前面對應格新增 1 架航機（超出跑道則空域安全）。
 * - 重擲標記（rerolls）：開局（6000 呎）及第 5 回合（2000 呎）各送 1 個；
 *   本遊戲採用「雙方同意制」：proposeReroll -> phase 'rerollConfirm' ->
 *   拍檔 respondReroll(accept:true) 先扣標記進入 phase 'reroll'。
 * - 咖啡幣可疊加使用（±1、±2、±3），只要夠咖啡且結果喺 1–6。
 * - 水平軸第二粒放落即比較傾斜（唔重置，±3 墜機）。
 * - 倫敦希斯路大霧：publicSnapshot 只顯示前面 2 格內飛機（無線電仍可盲探清機）。
 * - 香港啟德 13 跑道夜航側風：第 2、4、6 回合開始陣風吹斜 ±1，若達 ±3 立即墜機。
 */
(function (global) {
  'use strict';

  var VERSION = 3;
  var ROUNDS = 7;
  var DICE_PER_ROUND = 4;
  var COFFEE_MAX = 3;
  var REROLL_MAX = 3;
  var TILT_CRASH = 3;
  var FOG_RANGE = 2;

  var LEGACY_AIRPORTS = {
    macau: 'heathrow',
    mountain: 'rio',
    kaitaknight: 'kaitak'
  };

  var AIRPORTS = {
    kansai: {
      id: 'kansai', name: '大阪關西機場', level: '易', stars: 1, special: null,
      desc: '海上平直跑道、晴空日航，最適合第一次試飛。',
      trackLength: 6, planes: { 3: 1, 5: 1 }, traffic: {}
    },
    cheklapkok: {
      id: 'cheklapkok', name: '香港赤鱲角', level: '中', stars: 2, special: null,
      desc: '繁忙國際樞紐：航道第 2 格設有黑色交通骰，進場時會隨機多架航機。',
      trackLength: 7, planes: { 2: 1, 4: 1, 6: 1 }, traffic: { 2: 1 }
    },
    heathrow: {
      id: 'heathrow', name: '倫敦希斯路', level: '大霧', stars: 3, special: 'fog',
      desc: '經典濃霧：前面 2 格以外被濃霧遮蔽，加上黑色交通骰突發航機。',
      trackLength: 7, planes: { 2: 1, 4: 1, 6: 1 }, traffic: { 1: 1, 3: 1 }
    },
    rio: {
      id: 'rio', name: '里約熱內盧', level: '山海・黑骰', stars: 4, special: null,
      desc: '山海灣急降：最長 8 格航道＋多處黑色交通骰，航道極為擠擁。',
      trackLength: 8, planes: { 2: 1, 3: 1, 5: 1, 7: 1 }, traffic: { 0: 1, 2: 1, 4: 1 }
    },
    kaitak: {
      id: 'kaitak', name: '香港啟德 13 跑道', level: '夜航側風', stars: 5, special: 'wind',
      desc: '傳奇格仔山夜航：第 2、4、6 回合強側風吹斜飛機＋密集黑色交通骰，終極難關！',
      trackLength: 8, planes: { 2: 1, 3: 1, 5: 1, 7: 1 }, traffic: { 0: 1, 2: 1, 4: 1 }
    }
  };

  var PHRASES = [
    '今回合行一步', '今回合行兩步', '今回合唔好郁',
    '清前面架機', '守水平', '放起落架／襟翼',
    '煞車要跟上', '留咖啡俾關鍵位'
  ];

  /* 面板格定義。values = 接受嘅骰面；順序放嘅由 slotAvailable 把關 */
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
    return Object.keys(state.planes || {}).reduce(function (s, d) { return s + (state.planes[d] || 0); }, 0);
  }
  /* 原著高度表：R1=6000 呎 ... R6=1000 呎 ... R7=0 呎（最終降落回合） */
  function altitudeOf(round) { return Math.max(0, (ROUNDS - round) * 1000); }

  function gustForRound(round) {
    if (round < 2 || round >= ROUNDS || round % 2 !== 0) return 0;
    return (round / 2) % 2 === 1 ? 1 : -1;
  }
  function upcomingWind(state) {
    if (!state || state.special !== 'wind' || state.phase !== 'briefing') return 0;
    return gustForRound(state.round);
  }
  function nextRoundWind(state) {
    if (!state || state.special !== 'wind' || state.round >= ROUNDS) return 0;
    if (state.round % 2 !== 1) return 0;
    return gustForRound(state.round + 1);
  }

  function visiblePlanes(state) {
    var out = {};
    var src = state && state.planes ? state.planes : {};
    var maxCell = (state && state.special === 'fog') ? (state.pos + FOG_RANGE) : Infinity;
    Object.keys(src).forEach(function (k) {
      var cell = Number(k);
      if (src[k] > 0 && cell <= maxCell) out[k] = src[k];
    });
    return out;
  }

  function freshPlaced() {
    return {
      axis: { captain: null, copilot: null },
      engine: { captain: null, copilot: null },
      radio: { captain: [], copilot: [] },
      focus: { captain: 0, copilot: 0 }
    };
  }

  function turnKey(state) {
    var totalPlaced = (state.players || []).reduce(function (s, p) {
      return s + (state.dice[p.id] || []).filter(function (d) { return !!d.placedSlot; }).length;
    }, 0);
    return state.round + ':' + (state.turn || '') + ':' + totalPlaced;
  }

  /* 原著黑色交通骰：進入簡報階段前若當前格有黑骰圖示，擲 1–6 加新航機 */
  function rollTrafficForRound(state, rng, events) {
    events = events || [];
    state.lastTraffic = null;
    if (state.round >= ROUNDS) return;
    var count = (state.traffic && state.traffic[state.pos]) || 0;
    if (count < 1) return;
    var rolls = [];
    for (var i = 0; i < count; i++) {
      var val = rollDie(rng);
      var target = state.pos + val;
      var added = target < state.trackLength;
      if (added) {
        state.planes[target] = (state.planes[target] || 0) + 1;
        state.log.unshift('⚫ 航管黑骰擲出 ' + val + '：前面 ' + val + ' 格突然出現新航機！');
      } else {
        state.log.unshift('⚫ 航管黑骰擲出 ' + val + '（超出跑道，空域安全）。');
      }
      rolls.push({ die: val, cell: target, added: added });
    }
    state.lastTraffic = { round: state.round, pos: state.pos, rolls: rolls };
    events.push('traffic');
  }

  /* players: [{id,name,isBot,role?}] 兩位；role 無指定就第一位機長、第二位副機長 */
  function createGame(players, airportId, rng) {
    var resolvedId = LEGACY_AIRPORTS[airportId] || airportId;
    var airport = AIRPORTS[resolvedId] || AIRPORTS.kansai;
    var ps = (players || []).slice(0, 2).map(function (p, i) {
      return {
        id: p.id, name: p.name || ('玩家' + (i + 1)), isBot: !!p.isBot,
        role: p.role === 'copilot' || p.role === 'captain' ? p.role : (i === 0 ? 'captain' : 'copilot')
      };
    });
    if (ps.length === 2 && ps[0].role === ps[1].role) ps[1].role = ps[0].role === 'captain' ? 'copilot' : 'captain';
    var state = {
      version: VERSION,
      gameId: Date.now() + '-' + Math.floor(Math.random() * 1e6),
      phase: 'briefing',
      airportId: airport.id,
      special: airport.special || null,
      trackLength: airport.trackLength,
      planes: clone(airport.planes),
      traffic: clone(airport.traffic || {}),
      lastTraffic: null,
      players: ps,
      round: 1,
      tilt: 0,
      pos: 0,
      coffee: 0,
      rerolls: 1,
      rerollDone: {},
      rerollBy: null,
      rerollProposer: null,
      rerollDeclinedTurn: null,
      lastWind: null,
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
      log: ['準備降落 ' + airport.name + '：7 回合，高度 6000 呎，送 1 個重擲標記 🔄。簡報階段唔可以講骰面！']
    };
    ps.forEach(function (p) {
      state.dice[p.id] = [];
      state.briefPhrase[p.id] = null;
      state.briefReady[p.id] = false;
    });
    rollTrafficForRound(state, rng, []);
    return state;
  }

  function endGame(state, win, reason, checks) {
    state.phase = 'ended';
    state.turn = null;
    state.rerollBy = null;
    state.rerollProposer = null;
    state.rerollDone = {};
    state.result = { win: !!win, reason: reason, checks: checks || null };
    state.log.unshift(win ? '成功降落！' + reason : '降落失敗：' + reason);
  }

  function startPlacing(state, rng, events) {
    events = events || [];
    state.phase = 'placing';
    state.placed = freshPlaced();
    state.lastWind = null;
    state.rerollBy = null;
    state.rerollDone = {};
    var starterRole = state.round % 2 === 1 ? 'captain' : 'copilot';
    var starter = playerByRole(state, starterRole);
    state.starter = starter ? starter.id : state.players[0].id;
    state.turn = state.starter;
    if (state.special === 'wind' && state.round % 2 === 0 && state.round < ROUNDS) {
      var gust = gustForRound(state.round);
      state.tilt += gust;
      state.lastWind = { round: state.round, gust: gust };
      state.log.unshift('側風陣風吹嚟，飛機向' + (gust > 0 ? '右' : '左') + '斜 1 格（而家傾斜 ' + state.tilt + '）。');
      events.push('wind');
      if (Math.abs(state.tilt) >= TILT_CRASH) {
        endGame(state, false, '側風陣風吹襲，飛機傾斜失控墜機！');
        events.push('crash');
        return;
      }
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
    coffeeDelta = coffeeDelta == null ? 0 : coffeeDelta;
    if (!state || state.phase !== 'placing') return { ok: false, error: '而家唔係放骰階段' };
    var player = playerById(state, pid);
    if (!player) return { ok: false, error: '搵唔到玩家' };
    if (state.turn !== pid) return { ok: false, error: '未輪到你放骰' };
    var die = (state.dice[pid] || []).filter(function (d) { return d.id === dieId; })[0];
    if (!die) return { ok: false, error: '搵唔到呢粒骰' };
    if (die.placedSlot) return { ok: false, error: '呢粒骰已經放咗' };
    if (typeof coffeeDelta !== 'number' || !isFinite(coffeeDelta) || Math.floor(coffeeDelta) !== coffeeDelta) {
      return { ok: false, error: '咖啡微調必須係整數' };
    }
    var cost = Math.abs(coffeeDelta);
    if (cost > (state.coffee || 0)) {
      return { ok: false, error: state.coffee < 1 ? '冇咖啡幣' : '咖啡幣唔夠（現有 ' + state.coffee + ' 杯）' };
    }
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
    return { ok: true, value: value, cost: cost, die: die, player: player };
  }

  function legalPlacements(state, pid) {
    var out = [];
    if (!state || state.phase !== 'placing' || state.turn !== pid) return out;
    var slots = ['axis', 'engine', 'radio', 'focus',
      'gear0', 'gear1', 'gear2', 'flap0', 'flap1', 'flap2', 'flap3',
      'brake0', 'brake1', 'brake2'];
    var maxCoffee = state.coffee || 0;
    diceLeft(state, pid).forEach(function (die) {
      slots.forEach(function (slot) {
        for (var delta = -maxCoffee; delta <= maxCoffee; delta++) {
          var chk = canPlace(state, pid, die.id, slot, delta);
          if (chk.ok) out.push({ dieId: die.id, slot: slot, coffeeDelta: delta, value: chk.value });
        }
      });
    });
    return out;
  }

  function landingChecks(state, speed) {
    var bv = brakeValue(state);
    return [
      { key: 'airport', label: '到達機場', ok: state.pos === state.trackLength },
      { key: 'planes', label: '航道飛機全清', ok: planesLeft(state) === 0 },
      { key: 'gearFlaps', label: '起落架＋襟翼全放', ok: gearCount(state) === 3 && flapCount(state) === 4 },
      { key: 'level', label: '水平軸水平', ok: state.tilt === 0 },
      { key: 'speed', label: '速度低過煞車值（' + speed + ' < ' + bv + '）', ok: speed < bv }
    ];
  }

  /* 回合完結：第 1–6 回合進場移動 + 第 6 回合尾到達檢查；第 7 回合最終煞車著陸 */
  function resolveRoundEnd(state, events, rng) {
    var speed = state.placed.engine.captain + state.placed.engine.copilot;
    state.lastSpeed = speed;

    if (state.round >= ROUNDS) {
      state.lastMove = 0;
      events.push('roundEnd');
      var bv = brakeValue(state);
      state.log.unshift('最終降落回合完結：引擎總和 ' + speed + '（煞車值 ' + bv + '）。');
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

    /* 原著第 6 回合（1000 呎）結束時必須剛好抵達機場 */
    if (state.round === ROUNDS - 1 && state.pos < state.trackLength) {
      endGame(state, false, '高度歸零仍未到達機場（差 ' + (state.trackLength - state.pos) + ' 格），進場失敗！', landingChecks(state, speed));
      events.push('crash');
      return;
    }

    state.round += 1;
    if (state.round === 5) {
      state.rerolls = Math.min(REROLL_MAX, (state.rerolls || 0) + 1);
      state.log.unshift('高度降到 2000 呎，獲得 1 個重擲標記 🔄！');
      events.push('rerollGain');
    }
    state.phase = 'briefing';
    state.turn = null;
    state.lastWind = null;
    state.rerollProposer = null;
    state.rerollDeclinedTurn = null;
    state.players.forEach(function (p) {
      state.briefReady[p.id] = false;
      state.briefPhrase[p.id] = null;
      state.dice[p.id] = [];
    });
    state.log.unshift(state.round >= ROUNDS
      ? '進入最終降落回合（0 呎）：已到達機場，引擎速度唔會令飛機移動，只要低過煞車值！'
      : '高度降到 ' + altitudeOf(state.round) + ' 呎，進入簡報：講目標，唔好講骰面。');
    rollTrafficForRound(state, rng, events);
  }

  function applyPlace(state, action, events, rng) {
    var delta = action.coffeeDelta || 0;
    var chk = canPlace(state, action.playerId, action.dieId, action.slot, delta);
    if (!chk.ok) return chk;
    var player = chk.player, role = player.role, value = chk.value, slot = action.slot;
    if (chk.cost > 0) {
      state.coffee -= chk.cost;
      state.log.unshift(player.name + ' 用咗 ' + chk.cost + ' 杯咖啡，將骰面改成 ' + value + '。');
      events.push('coffee');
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
        state.log.unshift(player.name + ' 專注一下，得到 1 杯咖啡（現有 ' + state.coffee + '）。');
      } else {
        state.log.unshift(player.name + ' 專注一下，但咖啡已經滿（' + COFFEE_MAX + ' 杯）。');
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
      resolveRoundEnd(state, events, rng);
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
      if (allReady) startPlacing(next, rng, events);
      return { ok: true, state: next, events: events };
    }
    if (action.type === 'proposeReroll' || action.type === 'startReroll') {
      if (next.phase !== 'placing') return { ok: false, error: '只可以喺放骰階段提議重擲' };
      var rPlayer = playerById(next, action.playerId);
      if (!rPlayer) return { ok: false, error: '搵唔到玩家' };
      if (next.turn !== rPlayer.id) return { ok: false, error: '要輪到你放骰先可提議重擲' };
      if ((next.rerolls || 0) < 1) return { ok: false, error: '冇重擲標記' };
      var anyDiceLeft = next.players.some(function (p) { return diceLeft(next, p.id).length > 0; });
      if (!anyDiceLeft) return { ok: false, error: '冇未放嘅骰可以重擲' };
      next.phase = 'rerollConfirm';
      next.rerollProposer = rPlayer.id;
      next.log.unshift(rPlayer.name + ' 提議使用重擲標記 🔄，等拍檔同意…');
      events.push('rerollPropose');
      return { ok: true, state: next, events: events };
    }
    if (action.type === 'respondReroll') {
      if (next.phase !== 'rerollConfirm') return { ok: false, error: '而家冇重擲提議' };
      var respPlayer = playerById(next, action.playerId);
      if (!respPlayer) return { ok: false, error: '搵唔到玩家' };
      if (action.accept) {
        if (respPlayer.id === next.rerollProposer) return { ok: false, error: '要等拍檔同意先可用' };
        if ((next.rerolls || 0) < 1) return { ok: false, error: '冇重擲標記' };
        next.rerolls -= 1;
        next.phase = 'reroll';
        next.rerollBy = next.rerollProposer;
        next.rerollProposer = null;
        next.rerollDone = {};
        next.players.forEach(function (p) {
          if (diceLeft(next, p.id).length === 0) next.rerollDone[p.id] = true;
        });
        next.log.unshift('雙方同意使用重擲標記 🔄，各自揀選要重擲嘅未放骰！');
        events.push('rerollStart');
        return { ok: true, state: next, events: events };
      }
      var isProposer = respPlayer.id === next.rerollProposer;
      next.phase = 'placing';
      next.rerollDeclinedTurn = turnKey(next);
      next.rerollProposer = null;
      next.log.unshift(isProposer
        ? respPlayer.name + ' 取消咗重擲提議，繼續放骰。'
        : respPlayer.name + ' 認為暫時唔使重擲，繼續放骰。');
      events.push('rerollDecline');
      return { ok: true, state: next, events: events };
    }
    if (action.type === 'reroll') {
      if (next.phase !== 'reroll') return { ok: false, error: '而家唔係重擲階段' };
      var rrPlayer = playerById(next, action.playerId);
      if (!rrPlayer) return { ok: false, error: '搵唔到玩家' };
      if (next.rerollDone && next.rerollDone[rrPlayer.id]) return { ok: false, error: '你已經揀完重擲' };
      var rawIds = Array.isArray(action.dieIds) ? action.dieIds : [];
      var seen = {};
      var dieIds = [];
      for (var i = 0; i < rawIds.length; i++) {
        var did = rawIds[i];
        if (seen[did]) continue;
        seen[did] = true;
        var found = (next.dice[rrPlayer.id] || []).filter(function (d) { return d.id === did; })[0];
        if (!found) return { ok: false, error: '搵唔到要重擲嘅骰' };
        if (found.placedSlot) return { ok: false, error: '已經放咗嘅骰唔可以重擲' };
        dieIds.push(found);
      }
      dieIds.forEach(function (d) { d.value = rollDie(rng); });
      next.rerollDone = next.rerollDone || {};
      next.rerollDone[rrPlayer.id] = true;
      next.log.unshift(dieIds.length
        ? rrPlayer.name + ' 重擲咗 ' + dieIds.length + ' 粒骰。'
        : rrPlayer.name + ' 保留原本骰面。');
      events.push('reroll');
      var allDone = next.players.every(function (p) { return next.rerollDone[p.id]; });
      if (allDone) {
        next.phase = 'placing';
        next.rerollBy = null;
        next.rerollDone = {};
        next.log.unshift('雙方完成重擲，繼續由 ' + (playerById(next, next.turn) ? playerById(next, next.turn).name : '') + ' 放骰。');
      }
      return { ok: true, state: next, events: events };
    }
    if (action.type === 'place') {
      var res = applyPlace(next, action, events, rng);
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: true, state: next, events: events };
    }
    return { ok: false, error: '唔識呢個動作' };
  }

  function publicSnapshot(state) {
    if (!state) return null;
    var diceLeftCount = {};
    state.players.forEach(function (p) { diceLeftCount[p.id] = diceLeft(state, p.id).length; });
    var isFog = state.special === 'fog';
    var pubPlanes = isFog ? visiblePlanes(state) : clone(state.planes || {});
    return {
      version: state.version,
      gameId: state.gameId || null,
      phase: state.phase,
      airportId: state.airportId,
      airportName: AIRPORTS[state.airportId] ? AIRPORTS[state.airportId].name : '',
      airportStars: AIRPORTS[state.airportId] ? AIRPORTS[state.airportId].stars : 1,
      airportDesc: AIRPORTS[state.airportId] ? AIRPORTS[state.airportId].desc : '',
      special: state.special || null,
      fogRange: isFog ? FOG_RANGE : 99,
      trackLength: state.trackLength,
      planes: pubPlanes,
      planesLeft: planesLeft(state),
      traffic: clone(state.traffic || {}),
      lastTraffic: clone(state.lastTraffic || null),
      players: state.players.map(function (p) {
        return { id: p.id, name: p.name, isBot: p.isBot, role: p.role };
      }),
      round: state.round,
      altitude: altitudeOf(state.round),
      tilt: state.tilt,
      pos: state.pos,
      coffee: state.coffee,
      rerolls: state.rerolls || 0,
      rerollDone: clone(state.rerollDone || {}),
      rerollBy: state.rerollBy || null,
      rerollProposer: state.rerollProposer || null,
      lastWind: clone(state.lastWind || null),
      upcomingWind: upcomingWind(state),
      nextRoundWind: nextRoundWind(state),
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
      log: state.log.slice(0, 20)
    };
  }

  function privateFor(state, pid) {
    var player = playerById(state, pid);
    return {
      role: player ? player.role : null,
      dice: clone(state.dice[pid] || [])
    };
  }

  /* ---------- 電腦拍檔 AI（只睇公開面板 + 自己嘅骰 + 拍檔簡報，唔偷睇拍檔骰/霧中飛機） ---------- */

  function partnerBriefPhrase(state, pid) {
    var partner = partnerOf(state, pid);
    if (!partner || !state.briefPhrase) return null;
    return state.briefPhrase[partner.id] || null;
  }

  function desiredMove(state, pid) {
    /* 原著第 7 回合係最終著陸，唔再行格 */
    if (state.round >= ROUNDS) return 0;
    var dist = Math.max(0, state.trackLength - state.pos);
    if (dist === 0) return 0;
    var roundsLeft = Math.max(1, (ROUNDS - 1) - state.round + 1);
    var vPlanes = visiblePlanes(state);
    var twoClear = dist >= 2 && !(state.pos + 1 < state.trackLength && vPlanes[state.pos + 1] > 0) &&
      !(state.pos + 2 < state.trackLength && vPlanes[state.pos + 2] > 0);
    var want;
    if (dist > roundsLeft) want = 2;
    else if (dist === roundsLeft && twoClear && state.round <= 3 && flapCount(state) <= 2) want = 2;
    else want = 1;

    var ph = pid ? partnerBriefPhrase(state, pid) : null;
    if (ph === '今回合行兩步') want = Math.min(2, dist);
    else if (ph === '今回合行一步') want = Math.min(1, dist);
    else if (ph === '今回合唔好郁') want = 0;
    return Math.max(0, Math.min(2, want));
  }

  /* 目標引擎總和範圍 [lo, hi] */
  function targetSpeedRange(state, move) {
    if (state.round >= ROUNDS) {
      /* 第 7 回合唔再郁，只需總和低過煞車值（煞車未齊假設機長補齊 6） */
      var cap = brakeCount(state) === 3 ? brakeValue(state) : 6;
      return [2, Math.max(2, cap - 1)];
    }
    var g = gearCount(state), f = flapCount(state);
    var lo, hi;
    if (move === 0) { lo = 2; hi = 4 + g; }
    else if (move === 2) { lo = 9 + f; hi = 12; }
    else { lo = 5 + g; hi = 8 + f; }
    if (hi < lo) hi = lo;
    return [Math.max(2, lo), Math.min(12, hi)];
  }

  function botBriefPhrase(state, pid) {
    var player = playerById(state, pid);
    var vPlanes = visiblePlanes(state);
    var nearestPlane = Math.min.apply(null, Object.keys(vPlanes).map(function (c) { return Number(c) - state.pos; }).concat([99]));
    if (state.round >= ROUNDS) {
      if (state.tilt !== 0) return '守水平';
      if (player && player.role === 'captain' && brakeCount(state) < 3) return '煞車要跟上';
      if (gearCount(state) < 3 || flapCount(state) < 4) return '放起落架／襟翼';
      return '今回合唔好郁';
    }
    var move = desiredMove(state, pid);
    if (state.round >= 6 && (gearCount(state) < 3 || flapCount(state) < 4)) return '放起落架／襟翼';
    if (nearestPlane <= 2) return '清前面架機';
    if (Math.abs(state.tilt) >= 1) return '守水平';
    if (player && player.role === 'captain' && brakeCount(state) < 3 && state.round >= 5) return '煞車要跟上';
    if (move === 2) return '今回合行兩步';
    if (move === 0) return '今回合唔好郁';
    return '今回合行一步';
  }

  function axisBadness(state, role, value) {
    var partnerRole = role === 'captain' ? 'copilot' : 'captain';
    var partnerAxis = state.placed.axis[partnerRole];
    var nextGust = nextRoundWind(state);
    if (partnerAxis != null) {
      var tiltNew = state.tilt + (role === 'copilot' ? value - partnerAxis : partnerAxis - value);
      var bad = Math.abs(tiltNew) * (state.round >= ROUNDS ? 58 : (state.round === 6 ? 42 : 32));
      if (Math.abs(tiltNew) >= TILT_CRASH) bad += 500;
      if (tiltNew === 0) bad -= 26;
      if (nextGust) {
        var tiltAfterGust = tiltNew + nextGust;
        if (Math.abs(tiltAfterGust) >= TILT_CRASH) bad += 140;
        else bad += Math.abs(tiltAfterGust) * 8;
      }
      return bad;
    }
    var idealDiff = nextGust ? -nextGust : 0; /* 若下回合有陣風，微偏相反方向防爆 */
    var targetTilt = (state.round >= ROUNDS || state.round === 6) ? 0 : idealDiff;
    var needed = role === 'captain' ? value - (state.tilt - targetTilt) : value + (state.tilt - targetTilt);
    if (needed < 1 || needed > 6) {
      var neededZero = role === 'captain' ? value - state.tilt : value + state.tilt;
      if (neededZero < 1 || neededZero > 6) return 110;
      return 35 + Math.abs(neededZero - 3.5) * 8;
    }
    return Math.abs(needed - 3.5) * 9;
  }

  function engineSumBadness(state, sum, range, vPlanes, distToAirport, isExact) {
    var dist = sum < range[0] ? range[0] - sum : (sum > range[1] ? sum - range[1] : 0);
    var bad = dist * (state.round === 6 ? 52 : 28);
    var expMove = sum < blueThreshold(state) ? 0 : (sum > orangeThreshold(state) ? 2 : 1);
    for (var i = 1; i <= expMove; i++) {
      var cellPos = state.pos + i;
      if (cellPos > state.trackLength) bad += isExact ? 320 : 220;
      else if (cellPos < state.trackLength && vPlanes[cellPos] > 0) bad += isExact ? 280 : 140;
    }
    if (state.round === ROUNDS - 1 && state.pos + expMove < state.trackLength) bad += isExact ? 320 : 220;
    var roundsLeftAfter = (ROUNDS - 1) - state.round;
    if (distToAirport - expMove > roundsLeftAfter) bad += isExact ? 190 : 150;
    else if (distToAirport - expMove === 0 && state.round < ROUNDS - 1 && orangeThreshold(state) < 12) bad += 10;
    return bad;
  }

  function engineBadness(state, role, value, pid) {
    var partnerRole = role === 'captain' ? 'copilot' : 'captain';
    var partnerEngine = state.placed.engine[partnerRole];
    var vPlanes = visiblePlanes(state);
    if (state.round >= ROUNDS) {
      var cap = brakeCount(state) === 3 ? brakeValue(state) : 6;
      if (partnerEngine != null) {
        var s7 = value + partnerEngine;
        if (s7 >= cap) return 240 * (s7 - cap + 1);
        return (s7 - 2) * 2;
      }
      var avg7 = 0;
      for (var p7 = 1; p7 <= 6; p7++) {
        var tot7 = value + p7;
        avg7 += tot7 >= cap ? 200 : (tot7 - 2) * 2;
      }
      return avg7 / 6 + (value >= cap ? 180 : 0);
    }

    var move = desiredMove(state, pid);
    var range = targetSpeedRange(state, move);
    var distToAirport = Math.max(0, state.trackLength - state.pos);
    if (partnerEngine != null) {
      return engineSumBadness(state, value + partnerEngine, range, vPlanes, distToAirport, true);
    }
    /* 以均勻期望值評估拍檔 1–6 點，避免盲目樂觀假設拍檔一定有 6 點 */
    var total = 0;
    for (var p = 1; p <= 6; p++) {
      total += engineSumBadness(state, value + p, range, vPlanes, distToAirport, false);
    }
    return total / 6;
  }

  /* 放咗呢粒之後，剩低骰仲做唔做到必放格（保留好骰俾水平/引擎，支援多杯咖啡） */
  function reservePenalty(state, pid, cand) {
    var player = playerById(state, pid);
    var role = player.role;
    var leftValues = diceLeft(state, pid)
      .filter(function (d) { return d.id !== cand.dieId; })
      .map(function (d) { return d.value; });
    var coffeeLeft = Math.max(0, (state.coffee || 0) - Math.abs(cand.coffeeDelta || 0));
    function variants(v) {
      var out = [];
      for (var d = -coffeeLeft; d <= coffeeLeft; d++) {
        var nv = v + d;
        if (nv >= 1 && nv <= 6) out.push({ v: nv, cost: Math.abs(d) });
      }
      return out;
    }
    var penalty = 0;
    var must = mandatoryLeft(state, role).filter(function (slot) { return slot !== cand.slot; });
    var pool = leftValues.slice();
    must.forEach(function (slot) {
      if (!pool.length) { penalty += 320; return; }
      var bestIdx = -1, bestBad = Infinity;
      pool.forEach(function (v, idx) {
        variants(v).forEach(function (item) {
          var bad = (slot === 'axis' ? axisBadness(state, role, item.v) : engineBadness(state, role, item.v, pid)) + item.cost * 5;
          if (bad < bestBad) { bestBad = bad; bestIdx = idx; }
        });
      });
      penalty += bestBad;
      pool.splice(bestIdx, 1);
    });
    return penalty;
  }

  /* 檢查喺第 6 回合未到機場時，如果放低一組起落架（藍標 +1），剩餘骰仲夠唔夠速入機場 */
  function gearBlocksArrival(state, pid, cand) {
    if (state.round !== ROUNDS - 1) return false;
    var dist = state.trackLength - state.pos;
    if (dist <= 0) return false;
    var player = playerById(state, pid);
    if (player.role !== 'captain' || state.placed.engine.captain != null) return false;
    var partnerEng = state.placed.engine.copilot;
    var newBlue = blueThreshold(state) + 1;
    var left = diceLeft(state, pid).filter(function (d) { return d.id !== cand.dieId; });
    var coffeeLeft = Math.max(0, (state.coffee || 0) - Math.abs(cand.coffeeDelta || 0));
    var maxDie = left.reduce(function (m, d) { return Math.max(m, Math.min(6, d.value + coffeeLeft)); }, 0);
    var maxSum = maxDie + (partnerEng != null ? partnerEng : 6);
    return maxSum < newBlue;
  }

  function scorePlacement(state, pid, cand) {
    var player = playerById(state, pid);
    var role = player.role;
    var partnerRole = role === 'captain' ? 'copilot' : 'captain';
    var value = cand.value, slot = cand.slot;
    var absCoffee = Math.abs(cand.coffeeDelta || 0);
    var score = 0;
    var round = state.round;
    var move = desiredMove(state, pid);
    var dist = Math.max(0, state.trackLength - state.pos);
    var roundsLeft = Math.max(1, (ROUNDS - 1) - round + 1);
    var ph = partnerBriefPhrase(state, pid);
    var vPlanes = visiblePlanes(state);
    var visCount = Object.keys(vPlanes).reduce(function (s, k) { return s + vPlanes[k]; }, 0);
    var needTwoNow = round < ROUNDS && dist > roundsLeft;

    if (absCoffee > 0) {
      var coffeeUnitCost = (round >= 6 || (slot === 'axis' && state.placed.axis[partnerRole] != null)) ? 3
        : (ph === '留咖啡俾關鍵位' ? 14 : 9);
      score -= coffeeUnitCost * absCoffee;
    }

    var switchUseful =
      (role === 'captain' && state.gear.some(function (v, i) { return v == null && GEAR_VALUES[i].indexOf(value) >= 0; })) ||
      (role === 'captain' && brakeCount(state) < 3 && BRAKE_VALUES[brakeCount(state)][0] === value) ||
      (role === 'copilot' && flapCount(state) < 4 && FLAP_VALUES[flapCount(state)].indexOf(value) >= 0);
    var radioCap = role === 'captain' ? 1 : 2;
    var radioUseful = vPlanes[state.pos + value] > 0 && state.placed.radio[role].length < radioCap;

    if (slot === 'axis') {
      var axisBase = state.placed.axis[partnerRole] != null ? 50 : 35;
      var axisBad = axisBadness(state, role, value);
      if (ph === '守水平') { axisBase += 14; axisBad *= 1.3; }
      score += axisBase - axisBad;
      if (switchUseful) score -= 7;
      if (radioUseful) score -= 10;
    } else if (slot === 'engine') {
      var engBase = state.placed.engine[partnerRole] != null ? 46 : 36;
      score += engBase - engineBadness(state, role, value, pid);
      if (switchUseful) score -= 7;
      if (radioUseful) score -= 10;
    } else if (slot === 'radio') {
      if (vPlanes[state.pos + value] > 0) {
        score += 58 + Math.max(0, 5 - value) * 8;
        if (value <= move + 1) score += 32;
        if (round >= 5) score += 22;
        if (ph === '清前面架機') score += 28;
      } else if (state.special === 'fog' && planesLeft(state) > visCount &&
                 value >= FOG_RANGE + 1 && value <= 5 && state.pos + value < state.trackLength) {
        score += (ph === '清前面架機' ? 20 : 8);
      } else {
        score -= 16;
      }
    } else if (slot === 'focus') {
      score += state.coffee < COFFEE_MAX ? (ph === '留咖啡俾關鍵位' ? 20 : 12) : -35;
      if (round >= 6 && state.coffee >= 1) score -= 8;
      if (switchUseful) score -= 18;
      if (radioUseful) score -= 18;
    } else {
      var kind = /^(gear|flap|brake)/.exec(slot)[1];
      if (kind === 'gear') {
        score += (round >= 5 ? 38 : (round >= 3 ? 20 : 8)) + round * 3;
        if (round <= 3 && value >= 5 && dist >= roundsLeft) score -= 24;
        if (needTwoNow && gearCount(state) >= 1) score -= 20;
        if (gearCount(state) < 3 && round >= 6) score += 52;
        if (gearBlocksArrival(state, pid, cand)) score -= 110;
        if (ph === '放起落架／襟翼') score += 24;
      } else if (kind === 'flap') {
        score += (round >= 4 ? 36 : (round >= 2 ? 16 : 6)) + round * 3;
        /* 若仍需要行 2 格追進度，暫緩放第 3/4 組襟翼免得橙標推到太右 */
        if (needTwoNow && flapCount(state) >= 2) score -= 34;
        if (flapCount(state) < 4 && round >= 6) score += 52;
        if (ph === '放起落架／襟翼') score += 24;
      } else if (kind === 'brake') {
        var bIdx = Number(slot.slice(5));
        score += (round >= 3 ? 26 : 12) + round * 4 + bIdx * 10 + (value === 6 ? 22 : 0);
        if (round >= 5) score += 28;
        if (round >= 6) score += 32;
        if (ph === '煞車要跟上') score += 26;
      }
      if (round >= ROUNDS) score += 66;
      if (radioUseful && value <= move + 1) score -= 16;
    }
    score -= reservePenalty(state, pid, cand) * 0.92;
    return score;
  }

  function dieKeepUtility(state, pid, die) {
    var player = playerById(state, pid);
    var role = player.role;
    var v = die.value;
    var vPlanes = visiblePlanes(state);
    var best = 0;
    if (role === 'captain' && state.gear.some(function (g, i) { return g == null && GEAR_VALUES[i].indexOf(v) >= 0; })) best = Math.max(best, 3);
    if (role === 'captain' && brakeCount(state) < 3 && BRAKE_VALUES[brakeCount(state)][0] === v) best = Math.max(best, 4);
    if (role === 'copilot' && flapCount(state) < 4 && FLAP_VALUES[flapCount(state)].indexOf(v) >= 0) best = Math.max(best, 3);
    if (vPlanes[state.pos + v] > 0 && state.placed.radio[role].length < (role === 'captain' ? 1 : 2)) best = Math.max(best, 4);
    if (state.placed.axis[role] == null) {
      if (axisBadness(state, role, v) <= 18) best = Math.max(best, 3);
    }
    if (state.placed.engine[role] == null) {
      if (engineBadness(state, role, v, pid) <= 22) best = Math.max(best, 3);
    }
    if (state.round >= ROUNDS && v <= 3) best = Math.max(best, 3);
    return best;
  }

  function botMove(state, pid) {
    if (!state || state.phase === 'ended') return null;
    var player = playerById(state, pid);
    if (!player) return null;
    if (state.phase === 'briefing') {
      if (state.briefReady[pid]) return null;
      return { type: 'brief', playerId: pid, phrase: botBriefPhrase(state, pid) };
    }
    if (state.phase === 'rerollConfirm') {
      /* 人類提議重擲時，電腦拍檔一定配合同意（重擲階段只重擲自己爛骰） */
      if (state.rerollProposer && state.rerollProposer !== pid) {
        return { type: 'respondReroll', playerId: pid, accept: true };
      }
      return null;
    }
    if (state.phase === 'reroll') {
      if (state.rerollDone && state.rerollDone[pid]) return null;
      var toReroll = diceLeft(state, pid).filter(function (d) {
        return dieKeepUtility(state, pid, d) < 2;
      }).map(function (d) { return d.id; });
      return { type: 'reroll', playerId: pid, dieIds: toReroll };
    }
    if (state.phase !== 'placing' || state.turn !== pid) return null;
    var cands = legalPlacements(state, pid);
    if (!cands.length) return null;
    var best = null, bestScore = -Infinity;
    cands.forEach(function (cand) {
      var s = scorePlacement(state, pid, cand);
      if (s > bestScore) { bestScore = s; best = cand; }
    });
    if ((state.rerolls || 0) > 0 && bestScore < -200 &&
        state.rerollDeclinedTurn !== turnKey(state) &&
        diceLeft(state, pid).length >= 1) {
      return { type: 'proposeReroll', playerId: pid };
    }
    return {
      type: 'place', playerId: pid,
      dieId: best.dieId, slot: best.slot, coffeeDelta: best.coffeeDelta
    };
  }

  var api = {
    VERSION: VERSION, ROUNDS: ROUNDS, DICE_PER_ROUND: DICE_PER_ROUND,
    COFFEE_MAX: COFFEE_MAX, REROLL_MAX: REROLL_MAX, TILT_CRASH: TILT_CRASH, FOG_RANGE: FOG_RANGE,
    AIRPORTS: AIRPORTS, PHRASES: PHRASES,
    GEAR_VALUES: GEAR_VALUES, FLAP_VALUES: FLAP_VALUES,
    BRAKE_VALUES: BRAKE_VALUES, BRAKE_SPEED: BRAKE_SPEED,
    createGame: createGame, applyAction: applyAction,
    canPlace: canPlace, legalPlacements: legalPlacements,
    publicSnapshot: publicSnapshot, privateFor: privateFor,
    botMove: botMove, botBriefPhrase: botBriefPhrase,
    rollTrafficForRound: rollTrafficForRound,
    gearCount: gearCount, flapCount: flapCount, brakeCount: brakeCount,
    brakeValue: brakeValue, blueThreshold: blueThreshold,
    orangeThreshold: orangeThreshold, planesLeft: planesLeft,
    visiblePlanes: visiblePlanes, partnerBriefPhrase: partnerBriefPhrase,
    upcomingWind: upcomingWind, nextRoundWind: nextRoundWind,
    desiredMove: desiredMove, targetSpeedRange: targetSpeedRange,
    landingChecks: landingChecks, altitudeOf: altitudeOf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.SkyTeamLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
