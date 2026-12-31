/* 幫龍刷牙（UNIT-10）純邏輯層 — 無 Firebase / DOM 依賴，瀏覽器與 Node 可載入。
 * 玩法機制參考 Dragon Teeth Washer，名稱／美術原創。
 * state 為完整引擎狀態（只應存於房主端 / hostPrivate），包含未公開嘅
 * 龍耐性同暗出牌，絕不可原樣寫入 public —— 公開層只可出 publicSnapshot()。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態 } | { ok:false, error }
 * 不修改輸入 state（純函數，方便日後遷移伺服器裁判）。
 *
 * 流程：phase 'investigator'（調查員睇耐性、揀情報句、明出牌）
 *   -> 'choosing'（其他人同時暗出）
 *   -> 'reveal'（齊人揭牌揭耐性，逐組結算結果已計好，等房主播完動畫）
 *   -> nextRound -> 下一輪 'investigator' … 8 輪完 'gameEnd'。
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var ROUNDS = 8;
  var MIN_PLAYERS = 3;
  var MAX_PLAYERS = 5;
  var CARDS = [1, 2, 3, 4, 5, 6, 7, 8];

  /* 調查員預設情報句；tone: -1 好惡 / 0 一般 / 1 好乖 / null 唔肯定 */
  var STATEMENTS = [
    { id: 'bad',    tone: -1,   text: '呢條龍好惡，唔好亂嚟' },
    { id: 'mid',    tone: 0,    text: '一般般啦' },
    { id: 'good',   tone: 1,    text: '好乖，放心刷大啲' },
    { id: 'unsure', tone: null, text: '我都唔係好肯定' }
  ];

  /* 8 條龍性格（只影響外觀／名，耐性先係秘密） */
  var DRAGONS = [
    { name: '青鱗龍', trait: '鍾意飲茶', hue: 0 },
    { name: '赤鬃龍', trait: '脾氣嚟得快', hue: -145 },
    { name: '金角龍', trait: '好面子', hue: -105 },
    { name: '紫煙龍', trait: '成日發夢', hue: 70 },
    { name: '藍鰭龍', trait: '怕凍', hue: 35 },
    { name: '桃頰龍', trait: '鍾意食甜嘢', hue: 135 },
    { name: '翠羽龍', trait: '唔多出聲', hue: -35 },
    { name: '雪鬚龍', trait: '年紀大，牙肉敏感', hue: 20, sat: 0.35, bright: 1.18 }
  ];

  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function rand(rng) { return (rng || Math.random)(); }
  function shuffle(arr, rng) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand(rng) * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* 耐性範圍跟總人數：3人 7–14、4人 10–17、5人 13–20（各 8 個值） */
  function patienceRange(playerCount) {
    if (playerCount === 3) return { min: 7, max: 14 };
    if (playerCount === 4) return { min: 10, max: 17 };
    if (playerCount === 5) return { min: 13, max: 20 };
    return null;
  }
  function patienceDeck(playerCount, rng) {
    var r = patienceRange(playerCount);
    if (!r) return null;
    var vals = [];
    for (var v = r.min; v <= r.max; v++) vals.push(v);
    return shuffle(vals, rng);
  }

  /* 耐性屬於邊個 tone 區間（範圍三等分） */
  function patienceTone(patience, playerCount) {
    var r = patienceRange(playerCount);
    if (!r) return 0;
    var third = (r.max - r.min + 1) / 3;
    if (patience < r.min + third) return -1;
    if (patience >= r.max + 1 - third) return 1;
    return 0;
  }
  function statementById(id) {
    for (var i = 0; i < STATEMENTS.length; i++) if (STATEMENTS[i].id === id) return STATEMENTS[i];
    return null;
  }

  function createGame(players, rng) {
    if (!players || players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
      throw new Error('幫龍刷牙要 3–5 人');
    }
    var seen = {};
    var ps = players.map(function (p) {
      if (!p || !p.id || seen[p.id]) throw new Error('玩家 id 重複或缺失');
      seen[p.id] = true;
      return {
        id: String(p.id),
        name: String(p.name || '玩家').slice(0, 12),
        isBot: !!p.isBot,
        score: 0,
        used: [] /* 已公開用過嘅牌（揭牌先加入，暗出期間唔入，防洩漏） */
      };
    });
    return {
      version: VERSION,
      players: ps,
      dragons: patienceDeck(ps.length, rng), /* 8 個耐性，index = 輪次 */
      dragonOrder: shuffle(DRAGONS.map(function (_, i) { return i; }), rng),
      round: 0, /* 0-based */
      investigatorIdx: Math.floor(rand(rng) * ps.length),
      phase: 'investigator',
      statement: null, /* statement id */
      plays: {}, /* pid -> card（暗出期間只喺引擎） */
      lastResult: null, /* reveal 後嘅結算 */
      statementLog: [], /* {pid, statementTone, actualTone} 供 AI 記邊個呃人 */
      history: [] /* 每輪 {round, patience, plays, deltas, investigatorId, statement} */
    };
  }

  function playerById(state, pid) {
    for (var i = 0; i < state.players.length; i++) if (state.players[i].id === pid) return state.players[i];
    return null;
  }
  function investigator(state) { return state.players[state.investigatorIdx]; }
  function currentPatience(state) { return state.dragons[state.round]; }
  function remainingCards(player) {
    return CARDS.filter(function (c) { return player.used.indexOf(c) === -1; });
  }
  function handOf(state, pid) {
    var p = playerById(state, pid);
    if (!p) return [];
    var hand = remainingCards(p);
    /* 本輪已出（未揭）嘅牌唔算手牌 */
    if (state.plays[pid] != null) hand = hand.filter(function (c) { return c !== state.plays[pid]; });
    return hand;
  }

  /* 逐組結算：同數字同時。累計 ≤ 耐性成功 +值；令累計 > 耐性嗰組俾咬 −值；之後 0。 */
  function resolveRound(plays, patience) {
    var byValue = {};
    Object.keys(plays).forEach(function (pid) {
      var v = plays[pid];
      if (!byValue[v]) byValue[v] = [];
      byValue[v].push(pid);
    });
    var values = Object.keys(byValue).map(Number).sort(function (a, b) { return a - b; });
    var groups = [];
    var deltas = {};
    var cumulative = 0;
    var bitten = false;
    values.forEach(function (v) {
      var pids = byValue[v].slice().sort();
      var before = cumulative;
      var outcome, delta;
      if (bitten) {
        outcome = 'missed'; delta = 0;
      } else {
        cumulative += v * pids.length;
        if (cumulative <= patience) { outcome = 'success'; delta = v; }
        else { outcome = 'bitten'; delta = -v; bitten = true; }
      }
      pids.forEach(function (pid) { deltas[pid] = delta; });
      groups.push({
        value: v, players: pids,
        cumulativeBefore: before,
        cumulativeAfter: bitten && outcome === 'missed' ? before : cumulative,
        outcome: outcome, delta: delta
      });
    });
    return { patience: patience, groups: groups, deltas: deltas };
  }

  function fail(error) { return { ok: false, error: error }; }

  function applyAction(state, action, rng) {
    if (!state || !action || !action.type) return fail('動作唔完整');
    var s = clone(state);
    var pid = action.playerId;

    if (action.type === 'investigatorPlay') {
      if (s.phase !== 'investigator') return fail('而家唔係調查員出牌階段');
      if (pid !== investigator(s).id) return fail('只有調查員可以出呢張牌');
      var st = statementById(action.statement);
      if (!st) return fail('情報句唔啱');
      var card = Number(action.card);
      if (handOf(s, pid).indexOf(card) === -1) return fail('呢張牌已經用過或者唔存在');
      s.statement = st.id;
      s.plays[pid] = card;
      s.phase = 'choosing';
      return { ok: true, state: s };
    }

    if (action.type === 'playCard') {
      if (s.phase !== 'choosing') return fail('而家唔係暗出牌階段');
      if (!playerById(s, pid)) return fail('搵唔到呢位玩家');
      if (pid === investigator(s).id) return fail('調查員已經明出咗牌');
      if (s.plays[pid] != null) return fail('你已經出咗牌，唔可以改');
      var c2 = Number(action.card);
      if (handOf(s, pid).indexOf(c2) === -1) return fail('呢張牌已經用過或者唔存在');
      s.plays[pid] = c2;
      if (Object.keys(s.plays).length === s.players.length) {
        /* 齊人：揭牌結算，分數同 used 即時入帳，動畫由 UI 播 lastResult */
        var patience = currentPatience(s);
        var result = resolveRound(s.plays, patience);
        s.players.forEach(function (p) {
          p.score += result.deltas[p.id] || 0;
          if (p.used.indexOf(s.plays[p.id]) === -1) p.used.push(s.plays[p.id]);
          p.used.sort(function (a, b) { return a - b; });
        });
        var stmt = statementById(s.statement);
        s.statementLog.push({
          pid: investigator(s).id,
          statementTone: stmt ? stmt.tone : null,
          actualTone: patienceTone(patience, s.players.length)
        });
        s.lastResult = {
          round: s.round,
          patience: patience,
          statement: s.statement,
          investigatorId: investigator(s).id,
          plays: clone(s.plays),
          groups: result.groups,
          deltas: result.deltas
        };
        s.history.push(clone(s.lastResult));
        s.phase = 'reveal';
      }
      return { ok: true, state: s };
    }

    if (action.type === 'nextRound') {
      if (s.phase !== 'reveal') return fail('未結算完，唔可以去下一輪');
      if (s.round >= ROUNDS - 1) {
        s.phase = 'gameEnd';
        return { ok: true, state: s };
      }
      s.round += 1;
      s.investigatorIdx = (s.investigatorIdx + 1) % s.players.length;
      s.statement = null;
      s.plays = {};
      s.lastResult = null;
      s.phase = 'investigator';
      return { ok: true, state: s };
    }

    return fail('唔識呢個動作：' + action.type);
  }

  function winners(state) {
    var best = null;
    state.players.forEach(function (p) { if (best === null || p.score > best) best = p.score; });
    return state.players.filter(function (p) { return p.score === best; }).map(function (p) { return p.id; });
  }

  /* 公開快照：耐性同暗出牌喺 reveal 前絕不出現。
   * 調查員明牌同情報句係公開資訊；其他人只公開「出咗未」。 */
  function publicSnapshot(state) {
    var inv = investigator(state);
    var revealed = state.phase === 'reveal' || state.phase === 'gameEnd';
    var snap = {
      version: state.version,
      round: state.round,
      rounds: ROUNDS,
      phase: state.phase,
      investigatorId: inv.id,
      statement: state.statement,
      dragon: DRAGONS[state.dragonOrder[state.round]],
      players: state.players.map(function (p) {
        return {
          id: p.id, name: p.name, isBot: p.isBot, score: p.score,
          used: p.used.slice(),
          submitted: state.plays[p.id] != null
        };
      }),
      investigatorCard: state.plays[inv.id] != null ? state.plays[inv.id] : null,
      submittedCount: Object.keys(state.plays).length,
      playerCount: state.players.length,
      patienceRange: patienceRange(state.players.length),
      history: state.history.map(function (h) {
        return { round: h.round, patience: h.patience, investigatorId: h.investigatorId, statement: h.statement, deltas: clone(h.deltas) };
      })
    };
    if (revealed && state.lastResult) {
      snap.patience = state.lastResult.patience;
      snap.plays = clone(state.lastResult.plays);
      snap.lastResult = clone(state.lastResult);
    }
    if (state.phase === 'gameEnd') snap.winners = winners(state);
    return snap;
  }

  /* 私人資料：自己剩牌；調查員額外知耐性（揭牌前）。 */
  function privateFor(state, pid) {
    var p = playerById(state, pid);
    if (!p) return null;
    var out = { hand: handOf(state, pid), myPlay: state.plays[pid] != null ? state.plays[pid] : null };
    if (pid === investigator(state).id && state.phase !== 'gameEnd') {
      out.patience = currentPatience(state);
    }
    return out;
  }

  /* ---------- 電腦 AI ---------- */

  /* 某玩家講情報嘅可信度 0..1（無紀錄 0.6；講啱 tone 加，呃人減；unsure 唔計） */
  function trustOf(state, pid) {
    var good = 0, bad = 0;
    state.statementLog.forEach(function (e) {
      if (e.pid !== pid || e.statementTone === null) return;
      if (e.statementTone === e.actualTone) good++; else bad++;
    });
    if (good + bad === 0) return 0.6;
    return (good + 1.2) / (good + bad + 2);
  }

  /* 剩低未揭嘅耐性候選（已揭嘅由 history 公開，推理合法） */
  function remainingPatience(state) {
    var r = patienceRange(state.players.length);
    var revealedVals = state.history.map(function (h) { return h.patience; });
    var out = [];
    for (var v = r.min; v <= r.max; v++) if (revealedVals.indexOf(v) === -1) out.push(v);
    return out.length ? out : [Math.round((r.min + r.max) / 2)];
  }

  function pickWeighted(items, weights, rng) {
    var total = weights.reduce(function (a, b) { return a + b; }, 0);
    var x = rand(rng) * total;
    for (var i = 0; i < items.length; i++) { x -= weights[i]; if (x <= 0) return items[i]; }
    return items[items.length - 1];
  }

  /* 其他電腦暗出：蒙地卡羅估每張牌期望分。
   * 耐性抽樣按情報 tone + 可信度加權；調查員明牌已知；
   * 其他未出玩家按佢哋剩牌隨機（偏向中間值）。 */
  function botPlay(state, pid, rng) {
    var me = playerById(state, pid);
    var hand = handOf(state, pid);
    if (!me || !hand.length) return null;
    var inv = investigator(state);
    var stmt = statementById(state.statement);
    var trust = trustOf(state, inv.id);
    var candidates = remainingPatience(state);
    var weights = candidates.map(function (v) {
      var w = 1;
      if (stmt && stmt.tone !== null) {
        var match = patienceTone(v, state.players.length) === stmt.tone;
        w = match ? 0.4 + trust * 2.2 : 1.6 - trust * 1.2;
      }
      /* 調查員明牌大，傾向耐性高（佢知情），但可能係陷阱，只畀弱訊號 */
      var invCard = state.plays[inv.id];
      if (invCard != null) w *= 1 + (invCard - 4.5) * 0.04 * trust;
      return Math.max(0.05, w);
    });
    var others = state.players.filter(function (p) {
      return p.id !== pid && p.id !== inv.id && state.plays[p.id] == null;
    });
    var alreadyIn = {};
    Object.keys(state.plays).forEach(function (k) { alreadyIn[k] = state.plays[k]; });

    var best = hand[0], bestEv = -Infinity;
    var SIMS = 160;
    hand.forEach(function (card) {
      var total = 0;
      for (var i = 0; i < SIMS; i++) {
        var patience = pickWeighted(candidates, weights, rng);
        var plays = clone(alreadyIn);
        plays[pid] = card;
        others.forEach(function (o) {
          var oh = remainingCards(o);
          /* 其他人唔會亂出：偏向中段，偶爾博大／縮細 */
          var ow = oh.map(function (c) { return 1 + 2.2 * Math.exp(-Math.pow(c - 4.5, 2) / 6); });
          plays[o.id] = pickWeighted(oh, ow, rng);
        });
        total += resolveRound(plays, patience).deltas[pid] || 0;
      }
      /* 尾段保留大牌價值低，輕微鼓勵早用大牌博分；領先時保守少少 */
      var ev = total / SIMS + card * 0.008 * (state.round / ROUNDS);
      if (ev > bestEv) { bestEv = ev; best = card; }
    });
    return best;
  }

  /* 電腦調查員：知耐性。落後／尾段較大機會吹牛；
   * 情報同出牌有時一致、有時唔一致（明牌係第二重訊號）。 */
  function botInvestigator(state, pid, rng) {
    var me = playerById(state, pid);
    var hand = handOf(state, pid);
    if (!me || !hand.length) return null;
    var patience = currentPatience(state);
    var trueTone = patienceTone(patience, state.players.length);
    var scores = state.players.map(function (p) { return p.score; });
    var lead = Math.max.apply(null, scores);
    var behind = lead - me.score;
    var lieChance = 0.32 + Math.min(0.25, behind * 0.012) + (state.round >= 6 ? 0.08 : 0);
    if (behind === 0 && state.round < 4) lieChance = 0.22;

    var tone = trueTone;
    var lying = rand(rng) < lieChance;
    if (lying) {
      /* 吹牛方向：耐性低就扮乖引人出大牌俾咬；耐性高就扮惡嚇人出細牌 */
      tone = trueTone === -1 ? 1 : (trueTone === 1 ? -1 : (rand(rng) < 0.5 ? -1 : 1));
      if (rand(rng) < 0.18) tone = null; /* 有時含糊其辭 */
    }
    var stmt = STATEMENTS.filter(function (s) { return s.tone === tone; })[0] || STATEMENTS[3];

    /* 揀牌：模擬其他人受情報影響出牌，計自己期望分；
     * 講大話引人出大牌時，自己出細牌先刷得成。 */
    var others = state.players.filter(function (p) { return p.id !== pid; });
    var best = hand[0], bestEv = -Infinity;
    var SIMS = 140;
    hand.forEach(function (card) {
      var total = 0;
      for (var i = 0; i < SIMS; i++) {
        var plays = {};
        plays[pid] = card;
        others.forEach(function (o) {
          var oh = remainingCards(o);
          var centre = 4.5 + (tone === 1 ? 1.4 : tone === -1 ? -1.4 : 0) + (card - 4.5) * 0.15;
          var ow = oh.map(function (c) { return 1 + 2.4 * Math.exp(-Math.pow(c - centre, 2) / 5); });
          plays[o.id] = pickWeighted(oh, ow, rng);
        });
        total += resolveRound(plays, patience).deltas[pid] || 0;
      }
      var ev = total / SIMS;
      /* 偶爾唔揀最優，令行為唔好俾人完全摸透 */
      ev += rand(rng) * 0.35;
      if (ev > bestEv) { bestEv = ev; best = card; }
    });
    return { statement: stmt.id, card: best };
  }

  var api = {
    VERSION: VERSION, ROUNDS: ROUNDS,
    MIN_PLAYERS: MIN_PLAYERS, MAX_PLAYERS: MAX_PLAYERS,
    CARDS: CARDS, STATEMENTS: STATEMENTS, DRAGONS: DRAGONS,
    patienceRange: patienceRange, patienceDeck: patienceDeck,
    patienceTone: patienceTone, statementById: statementById,
    createGame: createGame, applyAction: applyAction,
    resolveRound: resolveRound, winners: winners,
    publicSnapshot: publicSnapshot, privateFor: privateFor,
    handOf: handOf, remainingCards: remainingCards,
    investigator: investigator, currentPatience: currentPatience,
    trustOf: trustOf, botPlay: botPlay, botInvestigator: botInvestigator
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DragonLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
