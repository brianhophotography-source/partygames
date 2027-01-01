/* 九旗戰線（UNIT-11）純邏輯層 — 無 Firebase / DOM 依賴，瀏覽器與 Node 可載入。
 * 玩法機制參考 Battle Line，名稱／美術原創。
 * state 為完整引擎狀態（只應存於房主端 / hostPrivate），包含雙方手牌同牌堆次序，
 * 絕不可原樣寫入 public —— 公開層只可出 publicSnapshot()，手牌只出 privateFor()。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態 } | { ok:false, error }
 * 不修改輸入 state。
 *
 * 流程：phase 'playing' 輪流出一張（兵牌／戰術牌）-> 抽一張 -> 自動判攞旗/勝負；
 * 偵察牌進入 phase 'scout'，抽 3 棄 2 後返 'playing' 換對手；'gameEnd' 結束。
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var FLAGS = 9;
  var HAND_SIZE = 7;
  var COLORS = [
    { name: '赤', hex: '#d64541', glyph: '▲' },
    { name: '藍', hex: '#3a7bd5', glyph: '●' },
    { name: '綠', hex: '#3fae6a', glyph: '■' },
    { name: '金', hex: '#e0a81c', glyph: '◆' },
    { name: '紫', hex: '#8b5cf6', glyph: '★' },
    { name: '橙', hex: '#ef7d31', glyph: '✚' }
  ];
  var UNITS = ['', '散兵', '輕盾兵', '標槍兵', '重裝步兵', '方陣兵',
    '近衛兵', '輕騎兵', '重騎兵', '戰車', '戰象'];
  var TACTICS = {
    leader:    { name: '領袖',     desc: '萬能兵：顏色同點數由你定' },
    companion: { name: '同袍騎兵', desc: '當 8 點任意顏色兵牌' },
    shield:    { name: '持盾衛隊', desc: '當 1／2／3 點任意顏色兵牌' },
    fog:       { name: '大霧',     desc: '呢支旗只比總和，唔理陣型' },
    mud:       { name: '泥濘',     desc: '呢支旗要 4 張先成陣' },
    scout:     { name: '偵察',     desc: '抽 3 張，再棄 2 張' },
    redeploy:  { name: '調兵',     desc: '移自己一張已出兵牌去另一支旗或棄掉' },
    deserter:  { name: '叛逃',     desc: '棄掉對手一張已出兵牌' },
    traitor:   { name: '策反',     desc: '將對手一張兵牌搬去自己嗰邊' }
  };
  var FORMATION_NAMES = { 5: '楔形陣', 4: '方陣', 3: '營陣', 2: '散兵線', 1: '雜牌', 0: '大霧比總和' };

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

  function troopDeck() {
    var d = [];
    for (var c = 0; c < 6; c++) for (var v = 1; v <= 10; v++) {
      d.push({ id: 't' + c + '-' + v, kind: 'troop', color: c, value: v });
    }
    return d;
  }
  function tacticDeck() {
    var kinds = ['leader', 'leader', 'companion', 'shield', 'fog', 'mud',
      'scout', 'redeploy', 'deserter', 'traitor'];
    return kinds.map(function (t, i) { return { id: 'x' + i + '-' + t, kind: 'tactic', t: t }; });
  }
  function isWild(card) {
    return card && card.kind === 'tactic' &&
      (card.t === 'leader' || card.t === 'companion' || card.t === 'shield');
  }
  function cardLabel(card) {
    if (!card) return '';
    if (card.kind === 'troop') return COLORS[card.color].name + card.value + ' ' + UNITS[card.value];
    return TACTICS[card.t].name;
  }

  /* ---------- 陣型判定 ---------- */
  /* 將一組牌（兵牌+萬能戰術）所有可能指定法枚舉，揀最強陣型。
   * 回傳 {rank, sum, name}；牌數不足 need 回傳 null。fog 時 rank 0 只比 sum。 */
  function evaluateFormation(cards, need, fog) {
    if (!cards || cards.length < need) return null;
    var fixed = [], wilds = [];
    cards.slice(0, need).forEach(function (c) {
      if (c.kind === 'troop') fixed.push({ color: c.color, value: c.value });
      else if (isWild(c)) wilds.push(c.t);
    });
    if (fixed.length + wilds.length < need) return null;
    var best = null;
    function consider(list) {
      var sum = list.reduce(function (s, c) { return s + c.value; }, 0);
      var rank;
      if (fog) rank = 0;
      else {
        var sameColor = list.every(function (c) { return c.color === list[0].color; });
        var sameValue = list.every(function (c) { return c.value === list[0].value; });
        var vals = list.map(function (c) { return c.value; }).sort(function (a, b) { return a - b; });
        var consecutive = vals.every(function (v, i) { return i === 0 || v === vals[i - 1] + 1; });
        if (sameColor && consecutive) rank = 5;
        else if (sameValue) rank = 4;
        else if (sameColor) rank = 3;
        else if (consecutive) rank = 2;
        else rank = 1;
      }
      if (!best || rank > best.rank || (rank === best.rank && sum > best.sum)) {
        best = { rank: rank, sum: sum, name: FORMATION_NAMES[rank] };
      }
    }
    function optionsFor(t) {
      var out = [], c, v;
      if (t === 'leader') { for (c = 0; c < 6; c++) for (v = 1; v <= 10; v++) out.push({ color: c, value: v }); }
      else if (t === 'companion') { for (c = 0; c < 6; c++) out.push({ color: c, value: 8 }); }
      else { for (c = 0; c < 6; c++) for (v = 1; v <= 3; v++) out.push({ color: c, value: v }); }
      return out;
    }
    (function rec(i, acc) {
      if (i === wilds.length) { consider(fixed.concat(acc)); return; }
      optionsFor(wilds[i]).forEach(function (o) { rec(i + 1, acc.concat([o])); });
    })(0, []);
    return best;
  }
  function compareFormation(a, b) {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.sum - b.sum;
  }

  /* ---------- 開局 ---------- */
  function createGame(players, rng) {
    if (!players || players.length !== 2) throw new Error('九旗戰線要啱啱 2 位玩家');
    var troops = shuffle(troopDeck(), rng);
    var tactics = shuffle(tacticDeck(), rng);
    var hands = {}, tacticsPlayed = {};
    players.forEach(function (p) {
      hands[p.id] = troops.splice(0, HAND_SIZE);
      tacticsPlayed[p.id] = 0;
    });
    var flags = [];
    for (var i = 0; i < FLAGS; i++) {
      var sides = {}, completedAt = {};
      players.forEach(function (p) { sides[p.id] = []; completedAt[p.id] = 0; });
      flags.push({ owner: null, fog: false, mud: false, sides: sides, completedAt: completedAt });
    }
    return {
      version: VERSION,
      players: players.map(function (p) {
        return { id: p.id, name: p.name || '玩家', isBot: !!p.isBot };
      }),
      hands: hands,
      troopDeck: troops,
      tacticDeck: tactics,
      discard: [],
      flags: flags,
      tacticsPlayed: tacticsPlayed,
      turn: players[0].id,
      phase: 'playing',
      pendingScout: null,
      winner: null,
      winReason: '',
      seq: 0,
      lastAction: '開戰！輪到 ' + (players[0].name || '玩家') + ' 出牌',
      log: []
    };
  }
  function opponentOf(state, pid) {
    return state.players.filter(function (p) { return p.id !== pid; })[0].id;
  }
  function nameOf(state, pid) {
    var p = state.players.filter(function (x) { return x.id === pid; })[0];
    return p ? p.name : pid;
  }
  function flagNeed(flag) { return flag.mud ? 4 : 3; }
  function flagFormation(state, fi, pid) {
    var f = state.flags[fi];
    return evaluateFormation(f.sides[pid], flagNeed(f), f.fog);
  }

  /* 未見牌池（以 claimant 視角）：唔喺枱面、唔喺棄牌、唔喺自己手牌嘅兵牌。
   * 包括牌堆同對手手牌 —— 證明對手點砌都贏唔到先攞到旗。 */
  function unseenTroops(state, claimantId) {
    var seen = {};
    state.flags.forEach(function (f) {
      Object.keys(f.sides).forEach(function (pid) {
        f.sides[pid].forEach(function (c) { seen[c.id] = true; });
      });
    });
    state.discard.forEach(function (c) { seen[c.id] = true; });
    (state.hands[claimantId] || []).forEach(function (c) { seen[c.id] = true; });
    return troopDeck().filter(function (c) { return !seen[c.id]; });
  }
  /* 對手喺呢支旗最強可能完成陣型（用未見池 + 可能嘅萬能戰術牌） */
  function bestPossibleCompletion(state, fi, pid, claimantId) {
    var f = state.flags[fi], need = flagNeed(f);
    var cur = f.sides[pid];
    var missing = need - cur.length;
    if (missing <= 0) return flagFormation(state, fi, pid);
    var pool = unseenTroops(state, claimantId);
    /* 萬能戰術可能性：對手未超出戰術限制、且仲有未見戰術牌 */
    var wildOptions = [];
    var unseenTactics = state.tacticDeck.length +
      (state.hands[pid] || []).filter(function (c) { return c.kind === 'tactic'; }).length;
    if (state.tacticsPlayed[pid] <= state.tacticsPlayed[claimantId] && unseenTactics > 0) {
      wildOptions = [{ id: 'wild-leader', kind: 'tactic', t: 'leader' }];
    }
    var candidates = pool.concat(wildOptions);
    if (candidates.length < missing) return null; /* 砌唔齊 */
    var best = null;
    (function rec(start, picked) {
      if (picked.length === missing) {
        var ev = evaluateFormation(cur.concat(picked), need, f.fog);
        if (ev && (!best || compareFormation(ev, best) > 0)) best = ev;
        return;
      }
      /* 剪枝：池大時只試高價值/同色同點相關牌，避免組合爆炸 */
      for (var i = start; i < candidates.length; i++) {
        if (candidates.length - i < missing - picked.length) break;
        rec(i + 1, picked.concat([candidates[i]]));
      }
    })(0, []);
    return best;
  }
  /* 剪枝版候選池：未見牌太多時（missing>=2）縮到最有威脅嘅子集，
   * 保證唔會低估對手：保留每色最高 4 張、每個點數最高色組、同現有牌同色/同點/連號嘅牌。 */
  function threatPool(state, fi, pid, claimantId) {
    var pool = unseenTroops(state, claimantId);
    if (pool.length <= 22) return pool;
    var cur = state.flags[fi].sides[pid];
    var keep = {};
    pool.forEach(function (c) {
      var relevant = c.value >= 7 || cur.some(function (x) {
        return x.kind === 'troop' && (x.color === c.color || x.value === c.value ||
          Math.abs(x.value - c.value) <= 2);
      });
      if (relevant) keep[c.id] = c;
    });
    return Object.keys(keep).map(function (k) { return keep[k]; });
  }

  function canClaim(state, fi, pid) {
    var f = state.flags[fi];
    if (f.owner) return false;
    var mine = flagFormation(state, fi, pid);
    if (!mine) return false;
    var opp = opponentOf(state, pid);
    var oppForm = flagFormation(state, fi, opp);
    if (oppForm) {
      var cmp = compareFormation(mine, oppForm);
      if (cmp > 0) return true;
      if (cmp === 0) return (f.completedAt[pid] || 0) < (f.completedAt[opp] || 0);
      return false;
    }
    /* 對手未完成：用威脅池推算最強可能，贏唔到（包括打和，因我先完成）先攞到 */
    var need = flagNeed(f), missing = need - f.sides[opp].length;
    var pool = threatPool(state, fi, opp, pid);
    var wildOptions = [];
    var unseenTactics = state.tacticDeck.length +
      (state.hands[opp] || []).filter(function (c) { return c.kind === 'tactic'; }).length;
    if (state.tacticsPlayed[opp] <= state.tacticsPlayed[pid] && unseenTactics > 0) {
      wildOptions = [{ id: 'wild-leader', kind: 'tactic', t: 'leader' }];
    }
    var candidates = wildOptions.concat(pool.slice().sort(function (x, y) { return y.value - x.value; }));
    if (candidates.length < missing) return true;
    var beaten = false;
    (function rec(start, picked) {
      if (beaten) return;
      if (picked.length === missing) {
        var ev = evaluateFormation(f.sides[opp].concat(picked), need, f.fog);
        if (ev && compareFormation(ev, mine) > 0) beaten = true;
        return;
      }
      for (var i = start; i < candidates.length && !beaten; i++) {
        if (candidates.length - i < missing - picked.length) break;
        rec(i + 1, picked.concat([candidates[i]]));
      }
    })(0, []);
    return !beaten;
  }

  function checkWin(state) {
    for (var pi = 0; pi < state.players.length; pi++) {
      var pid = state.players[pi].id;
      var owned = state.flags.map(function (f) { return f.owner === pid; });
      var total = owned.filter(Boolean).length;
      var run = 0, maxRun = 0;
      owned.forEach(function (o) { run = o ? run + 1 : 0; maxRun = Math.max(maxRun, run); });
      if (maxRun >= 3) return { winner: pid, reason: '連續攻下 3 支旗，突破戰線！' };
      if (total >= 5) return { winner: pid, reason: '攻下 5 支旗，包圍全線！' };
    }
    return null;
  }
  /* 判所有可攞嘅旗（雙方），回傳新攞到嘅旗 index 陣列 */
  function resolveClaims(state) {
    var claimed = [];
    for (var fi = 0; fi < FLAGS; fi++) {
      if (state.flags[fi].owner) continue;
      for (var pi = 0; pi < state.players.length; pi++) {
        var pid = state.players[pi].id;
        if (canClaim(state, fi, pid)) {
          state.flags[fi].owner = pid;
          claimed.push({ flag: fi, pid: pid });
          break;
        }
      }
    }
    return claimed;
  }

  function drawOne(state, pid, from) {
    var primary = from === 'tactic' ? state.tacticDeck : state.troopDeck;
    var secondary = from === 'tactic' ? state.troopDeck : state.tacticDeck;
    var card = primary.pop() || secondary.pop() || null;
    if (card) state.hands[pid].push(card);
    return card;
  }
  function removeFromHand(state, pid, cardId) {
    var hand = state.hands[pid];
    for (var i = 0; i < hand.length; i++) {
      if (hand[i].id === cardId) return hand.splice(i, 1)[0];
    }
    return null;
  }
  function findBoardCard(state, fi, pid, cardId) {
    var side = state.flags[fi].sides[pid];
    for (var i = 0; i < side.length; i++) if (side[i].id === cardId) return i;
    return -1;
  }
  function pushLog(state, text) {
    state.lastAction = text;
    state.log = [text].concat(state.log || []).slice(0, 30);
  }
  function markCompleted(state, fi, pid) {
    var f = state.flags[fi];
    if (f.sides[pid].length >= flagNeed(f) && !f.completedAt[pid]) {
      state.seq += 1;
      f.completedAt[pid] = state.seq;
    }
    if (f.sides[pid].length < flagNeed(f)) f.completedAt[pid] = 0;
  }

  /* ---------- 動作 ---------- */
  function applyAction(input, action) {
    if (!input || !action || !action.type) return { ok: false, error: '動作唔完整' };
    var state = clone(input);
    var pid = action.playerId;
    if (state.phase === 'gameEnd') return { ok: false, error: '牌局已經結束' };
    if (!state.hands[pid]) return { ok: false, error: '唔係呢局嘅玩家' };
    var opp = opponentOf(state, pid);

    if (action.type === 'scoutDiscard') {
      if (state.phase !== 'scout' || !state.pendingScout || state.pendingScout.pid !== pid) {
        return { ok: false, error: '而家唔係偵察棄牌階段' };
      }
      var ids = action.cardIds || [];
      var needDiscard = Math.min(2, state.hands[pid].length);
      if (ids.length !== needDiscard) return { ok: false, error: '要棄啱啱 ' + needDiscard + ' 張牌' };
      for (var di = 0; di < ids.length; di++) {
        var dc = removeFromHand(state, pid, ids[di]);
        if (!dc) return { ok: false, error: '手牌冇呢張牌' };
        state.discard.push(dc);
      }
      state.pendingScout = null;
      state.phase = 'playing';
      pushLog(state, nameOf(state, pid) + ' 偵察完畢，棄咗 ' + needDiscard + ' 張牌');
      return finishTurn(state, pid, []);
    }

    if (state.phase !== 'playing') return { ok: false, error: '等緊對手完成動作' };
    if (state.turn !== pid) return { ok: false, error: '未輪到你' };

    if (action.type === 'pass') {
      if (legalMoves(state, pid).some(function (m) { return m.type === 'play'; })) {
        return { ok: false, error: '仲有牌出到，唔可以跳過' };
      }
      state.passes = (state.passes || 0) + 1;
      pushLog(state, nameOf(state, pid) + ' 無牌可出，跳過回合');
      return finishTurn(state, pid, []);
    }
    if (action.type !== 'play') return { ok: false, error: '唔識呢個動作' };

    var handIdx = -1;
    state.hands[pid].forEach(function (c, i) { if (c.id === action.cardId) handIdx = i; });
    if (handIdx < 0) return { ok: false, error: '手牌冇呢張牌' };
    var card = state.hands[pid][handIdx];
    var fi = action.flag;
    var isTactic = card.kind === 'tactic';

    if (isTactic && state.tacticsPlayed[pid] > state.tacticsPlayed[opp]) {
      return { ok: false, error: '戰術牌唔可以多過對手一張以上，等對手出咗先' };
    }
    function validFlag() { return Number.isInteger(fi) && fi >= 0 && fi < FLAGS && !state.flags[fi].owner; }

    /* 先驗證，後執行 */
    if (card.kind === 'troop' || isWild(card)) {
      if (!validFlag()) return { ok: false, error: '揀一支未被攻下嘅旗' };
      if (state.flags[fi].sides[pid].length >= flagNeed(state.flags[fi])) {
        return { ok: false, error: '呢支旗你嗰邊已經滿陣' };
      }
    } else if (card.t === 'fog' || card.t === 'mud') {
      if (!validFlag()) return { ok: false, error: '揀一支未被攻下嘅旗' };
      if (card.t === 'fog' && state.flags[fi].fog) return { ok: false, error: '呢支旗已經有大霧' };
      if (card.t === 'mud' && state.flags[fi].mud) return { ok: false, error: '呢支旗已經有泥濘' };
    } else if (card.t === 'redeploy') {
      var fromFi = action.fromFlag;
      if (!Number.isInteger(fromFi) || !state.flags[fromFi] || state.flags[fromFi].owner) {
        return { ok: false, error: '揀自己一張已出嘅牌' };
      }
      if (findBoardCard(state, fromFi, pid, action.targetCardId) < 0) {
        return { ok: false, error: '嗰支旗冇你呢張牌' };
      }
      if (action.toFlag !== -1) {
        if (!Number.isInteger(action.toFlag) || !state.flags[action.toFlag] || state.flags[action.toFlag].owner) {
          return { ok: false, error: '目標旗唔啱' };
        }
        if (action.toFlag !== fromFi &&
            state.flags[action.toFlag].sides[pid].length >= flagNeed(state.flags[action.toFlag])) {
          return { ok: false, error: '目標旗你嗰邊已經滿陣' };
        }
      }
    } else if (card.t === 'deserter' || card.t === 'traitor') {
      var tFi = action.fromFlag;
      if (!Number.isInteger(tFi) || !state.flags[tFi] || state.flags[tFi].owner) {
        return { ok: false, error: '揀對手一張已出嘅牌' };
      }
      var tIdx = findBoardCard(state, tFi, opp, action.targetCardId);
      if (tIdx < 0) return { ok: false, error: '嗰支旗冇對手呢張牌' };
      if (card.t === 'traitor') {
        if (state.flags[tFi].sides[opp][tIdx].kind !== 'troop') {
          return { ok: false, error: '策反只可以搬兵牌' };
        }
        if (!Number.isInteger(action.toFlag) || !state.flags[action.toFlag] || state.flags[action.toFlag].owner) {
          return { ok: false, error: '揀搬去邊支旗自己嗰邊' };
        }
        if (state.flags[action.toFlag].sides[pid].length >= flagNeed(state.flags[action.toFlag])) {
          return { ok: false, error: '目標旗你嗰邊已經滿陣' };
        }
      }
    }

    /* 執行 */
    state.passes = 0;
    state.hands[pid].splice(handIdx, 1);
    if (isTactic) state.tacticsPlayed[pid] += 1;
    var text = '';
    if (card.kind === 'troop' || isWild(card)) {
      state.flags[fi].sides[pid].push(card);
      markCompleted(state, fi, pid);
      text = nameOf(state, pid) + ' 喺第 ' + (fi + 1) + ' 旗出 ' + cardLabel(card);
    } else if (card.t === 'fog') {
      state.flags[fi].fog = true;
      state.discard.push(card);
      text = nameOf(state, pid) + ' 喺第 ' + (fi + 1) + ' 旗放【大霧】，只比總和';
    } else if (card.t === 'mud') {
      state.flags[fi].mud = true;
      state.discard.push(card);
      /* 泥濘令已完成陣型變未完成 */
      state.players.forEach(function (p) { markCompleted(state, fi, p.id); });
      text = nameOf(state, pid) + ' 喺第 ' + (fi + 1) + ' 旗放【泥濘】，要 4 張成陣';
    } else if (card.t === 'scout') {
      state.discard.push(card);
      var drawn = [];
      /* 抽 3：優先兵牌，唔夠用戰術補（簡化官方自由揀堆） */
      for (var si = 0; si < 3; si++) {
        var sc = state.troopDeck.pop() || state.tacticDeck.pop();
        if (sc) { state.hands[pid].push(sc); drawn.push(sc.id); }
      }
      state.phase = 'scout';
      state.pendingScout = { pid: pid, drawn: drawn };
      pushLog(state, nameOf(state, pid) + ' 用【偵察】抽咗 ' + drawn.length + ' 張，揀緊棄邊 2 張');
      return { ok: true, state: state };
    } else if (card.t === 'redeploy') {
      state.discard.push(card);
      var rIdx = findBoardCard(state, action.fromFlag, pid, action.targetCardId);
      var moved = state.flags[action.fromFlag].sides[pid].splice(rIdx, 1)[0];
      markCompleted(state, action.fromFlag, pid);
      if (action.toFlag === -1) {
        state.discard.push(moved);
        text = nameOf(state, pid) + '【調兵】棄掉第 ' + (action.fromFlag + 1) + ' 旗嘅 ' + cardLabel(moved);
      } else {
        state.flags[action.toFlag].sides[pid].push(moved);
        markCompleted(state, action.toFlag, pid);
        text = nameOf(state, pid) + '【調兵】將 ' + cardLabel(moved) + ' 由第 ' +
          (action.fromFlag + 1) + ' 旗移去第 ' + (action.toFlag + 1) + ' 旗';
      }
    } else if (card.t === 'deserter') {
      state.discard.push(card);
      var dIdx = findBoardCard(state, action.fromFlag, opp, action.targetCardId);
      var deserted = state.flags[action.fromFlag].sides[opp].splice(dIdx, 1)[0];
      state.discard.push(deserted);
      markCompleted(state, action.fromFlag, opp);
      text = nameOf(state, pid) + '【叛逃】令對手第 ' + (action.fromFlag + 1) + ' 旗嘅 ' +
        cardLabel(deserted) + ' 逃走';
    } else if (card.t === 'traitor') {
      state.discard.push(card);
      var trIdx = findBoardCard(state, action.fromFlag, opp, action.targetCardId);
      var traitorCard = state.flags[action.fromFlag].sides[opp].splice(trIdx, 1)[0];
      markCompleted(state, action.fromFlag, opp);
      state.flags[action.toFlag].sides[pid].push(traitorCard);
      markCompleted(state, action.toFlag, pid);
      text = nameOf(state, pid) + '【策反】將對手嘅 ' + cardLabel(traitorCard) +
        ' 搬去自己第 ' + (action.toFlag + 1) + ' 旗';
    }
    pushLog(state, text);
    drawOne(state, pid, action.drawFrom === 'tactic' ? 'tactic' : 'troop');
    return finishTurn(state, pid, []);
  }

  function finishTurn(state, pid, _unused) {
    var claimed = resolveClaims(state);
    claimed.forEach(function (c) {
      pushLog(state, nameOf(state, c.pid) + ' 攻下第 ' + (c.flag + 1) + ' 支旗！');
    });
    state.lastClaimed = claimed;
    var win = checkWin(state);
    if (win) {
      state.phase = 'gameEnd';
      state.winner = win.winner;
      state.winReason = win.reason;
      pushLog(state, nameOf(state, win.winner) + ' 獲勝：' + win.reason);
      return { ok: true, state: state };
    }
    /* 雙方都無牌可出又抽唔到：以旗數判勝負，避免死局 */
    var anyCards = state.players.some(function (p) { return state.hands[p.id].length > 0; });
    if ((state.passes || 0) >= 2 || (!anyCards && state.troopDeck.length === 0 && state.tacticDeck.length === 0)) {
      var counts = state.players.map(function (p) {
        return state.flags.filter(function (f) { return f.owner === p.id; }).length;
      });
      state.phase = 'gameEnd';
      if (counts[0] === counts[1]) {
        state.winner = null;
        state.winReason = '雙方旗數相同，和局';
      } else {
        state.winner = state.players[counts[0] > counts[1] ? 0 : 1].id;
        state.winReason = '雙方無牌可出，以旗數定勝負';
      }
      pushLog(state, state.winReason);
      return { ok: true, state: state };
    }
    state.turn = opponentOf(state, pid);
    return { ok: true, state: state };
  }

  /* ---------- 公開 / 私密快照 ---------- */
  function publicSnapshot(state) {
    return {
      version: state.version,
      players: state.players.map(function (p) {
        return {
          id: p.id, name: p.name, isBot: p.isBot,
          handCount: (state.hands[p.id] || []).length,
          tacticsPlayed: state.tacticsPlayed[p.id],
          flagsOwned: state.flags.filter(function (f) { return f.owner === p.id; }).length
        };
      }),
      flags: state.flags.map(function (f) {
        var sides = {};
        Object.keys(f.sides).forEach(function (pid) { sides[pid] = f.sides[pid]; });
        return { owner: f.owner, fog: f.fog, mud: f.mud, sides: sides };
      }),
      troopDeckCount: state.troopDeck.length,
      tacticDeckCount: state.tacticDeck.length,
      turn: state.turn,
      phase: state.phase,
      pendingScoutPid: state.pendingScout ? state.pendingScout.pid : null,
      winner: state.winner,
      winReason: state.winReason,
      lastAction: state.lastAction,
      lastClaimed: state.lastClaimed || [],
      log: state.log || []
    };
  }
  function privateFor(state, pid) {
    return {
      hand: state.hands[pid] || [],
      scoutDrawn: state.pendingScout && state.pendingScout.pid === pid
        ? state.pendingScout.drawn : []
    };
  }

  /* ---------- 電腦 AI ---------- */
  /* 旗價值：相鄰已擁有/威脅連續三旗加權 */
  function flagWeight(state, fi, pid) {
    var opp = opponentOf(state, pid);
    var w = 1;
    [-1, 1].forEach(function (d) {
      var n = state.flags[fi + d];
      if (!n) return;
      if (n.owner === pid) w += 0.9;
      if (n.owner === opp) w += 0.9;
    });
    /* 連續三旗窗口 */
    for (var s = Math.max(0, fi - 2); s <= Math.min(FLAGS - 3, fi); s++) {
      var mine = 0, theirs = 0;
      for (var k = s; k < s + 3; k++) {
        if (state.flags[k].owner === pid) mine++;
        if (state.flags[k].owner === opp) theirs++;
      }
      if (mine === 2) w += 2.2;
      if (theirs === 2) w += 2.2;
    }
    return w;
  }
  /* 未完成陣型潛力：用現有牌估最強可能（假設補到好牌，折扣計算） */
  function sidePotential(state, fi, pid) {
    var f = state.flags[fi], need = flagNeed(f), cur = f.sides[pid];
    if (f.owner) return f.owner === pid ? 100 : -100;
    var form = evaluateFormation(cur, need, f.fog);
    if (form) return form.rank * 10 + form.sum;
    if (!cur.length) return 0;
    /* 部分牌：同色/同點/連號傾向 + 點數 */
    var score = cur.reduce(function (s, c) {
      return s + (c.kind === 'troop' ? c.value : 8);
    }, 0);
    var troops = cur.filter(function (c) { return c.kind === 'troop'; });
    if (troops.length >= 2) {
      if (troops.every(function (c) { return c.color === troops[0].color; })) score += 14;
      if (troops.every(function (c) { return c.value === troops[0].value; })) score += 14;
      var vals = troops.map(function (c) { return c.value; }).sort(function (a, b) { return a - b; });
      if (vals[vals.length - 1] - vals[0] <= need - 1) score += 8;
    }
    return score * (cur.length / need) + cur.length * 3;
  }
  function evaluateBoard(state, pid) {
    var opp = opponentOf(state, pid);
    if (state.phase === 'gameEnd') {
      if (state.winner === pid) return 10000;
      if (state.winner === opp) return -10000;
      return 0;
    }
    var score = 0;
    for (var fi = 0; fi < FLAGS; fi++) {
      var w = flagWeight(state, fi, pid);
      if (state.flags[fi].owner === pid) { score += 60 * w; continue; }
      if (state.flags[fi].owner === opp) { score -= 60 * w; continue; }
      score += (sidePotential(state, fi, pid) - sidePotential(state, fi, opp)) * w * 0.55;
    }
    return score;
  }
  function legalMoves(state, pid) {
    var moves = [];
    var opp = opponentOf(state, pid);
    (state.hands[pid] || []).forEach(function (card) {
      if (card.kind === 'tactic' && state.tacticsPlayed[pid] > state.tacticsPlayed[opp]) return;
      var fi;
      if (card.kind === 'troop' || isWild(card)) {
        for (fi = 0; fi < FLAGS; fi++) {
          if (!state.flags[fi].owner &&
              state.flags[fi].sides[pid].length < flagNeed(state.flags[fi])) {
            moves.push({ type: 'play', playerId: pid, cardId: card.id, flag: fi, drawFrom: 'troop' });
          }
        }
      } else if (card.t === 'fog' || card.t === 'mud') {
        for (fi = 0; fi < FLAGS; fi++) {
          var f = state.flags[fi];
          if (f.owner) continue;
          /* 只考慮對自己有利嘅環境牌：大霧喺自己總和高時、泥濘喺對手就完成時 */
          var mySum = f.sides[pid].reduce(function (s, c) { return s + (c.value || 8); }, 0);
          var oppSum = f.sides[opp].reduce(function (s, c) { return s + (c.value || 8); }, 0);
          if (card.t === 'fog' && !f.fog && f.sides[pid].length >= 2 && mySum > oppSum) {
            moves.push({ type: 'play', playerId: pid, cardId: card.id, flag: fi, drawFrom: 'troop' });
          }
          if (card.t === 'mud' && !f.mud && f.sides[opp].length >= 2 &&
              f.sides[pid].length < f.sides[opp].length) {
            moves.push({ type: 'play', playerId: pid, cardId: card.id, flag: fi, drawFrom: 'troop' });
          }
        }
      } else if (card.t === 'scout') {
        moves.push({ type: 'play', playerId: pid, cardId: card.id, drawFrom: 'troop' });
      } else if (card.t === 'deserter' || card.t === 'traitor') {
        for (fi = 0; fi < FLAGS; fi++) {
          if (state.flags[fi].owner) continue;
          state.flags[fi].sides[opp].forEach(function (oc) {
            if (card.t === 'deserter') {
              moves.push({ type: 'play', playerId: pid, cardId: card.id, fromFlag: fi, targetCardId: oc.id, drawFrom: 'troop' });
            } else if (oc.kind === 'troop') {
              for (var tj = 0; tj < FLAGS; tj++) {
                if (!state.flags[tj].owner &&
                    state.flags[tj].sides[pid].length < flagNeed(state.flags[tj])) {
                  moves.push({ type: 'play', playerId: pid, cardId: card.id, fromFlag: fi, targetCardId: oc.id, toFlag: tj, drawFrom: 'troop' });
                }
              }
            }
          });
        }
      } else if (card.t === 'redeploy') {
        for (fi = 0; fi < FLAGS; fi++) {
          if (state.flags[fi].owner) continue;
          state.flags[fi].sides[pid].forEach(function (oc) {
            for (var tj = 0; tj < FLAGS; tj++) {
              if (tj !== fi && !state.flags[tj].owner &&
                  state.flags[tj].sides[pid].length < flagNeed(state.flags[tj])) {
                moves.push({ type: 'play', playerId: pid, cardId: card.id, fromFlag: fi, targetCardId: oc.id, toFlag: tj, drawFrom: 'troop' });
              }
            }
          });
        }
      }
    });
    if (!moves.length) moves.push({ type: 'pass', playerId: pid });
    return moves;
  }
  function botMove(state, pid, rng) {
    if (state.phase === 'scout' && state.pendingScout && state.pendingScout.pid === pid) {
      /* 棄最弱嘅牌：低點兵牌優先，戰術牌保留 */
      var sorted = (state.hands[pid] || []).slice().sort(function (a, b) {
        var va = a.kind === 'troop' ? a.value : 20;
        var vb = b.kind === 'troop' ? b.value : 20;
        return va - vb;
      });
      var n = Math.min(2, sorted.length);
      return { type: 'scoutDiscard', playerId: pid, cardIds: sorted.slice(0, n).map(function (c) { return c.id; }) };
    }
    var moves = legalMoves(state, pid);
    if (!moves.length) return null;
    var best = null, bestScore = -Infinity;
    moves.forEach(function (m) {
      var r = applyAction(state, m);
      if (!r.ok) return;
      var s = evaluateBoard(r.state, pid);
      /* 戰術牌有機會成本，唔好亂用；偵察喺手牌差時先用 */
      var card = (state.hands[pid] || []).filter(function (c) { return c.id === m.cardId; })[0];
      if (card && card.kind === 'tactic') {
        s -= card.t === 'leader' ? 9 : 5;
        if (card.t === 'scout') {
          var handStrength = (state.hands[pid] || []).reduce(function (sum, c) {
            return sum + (c.kind === 'troop' ? c.value : 8);
          }, 0);
          s += handStrength < 38 ? 7 : -4;
        }
      }
      /* 抽戰術牌機會：手牌多兵時偶爾抽戰術 */
      s += rand(rng) * 1.6; /* 少少隨機，唔好完全可預測 */
      if (s > bestScore) { bestScore = s; best = m; }
    });
    if (best && state.tacticDeck.length > 0 && rand(rng) < 0.22) best.drawFrom = 'tactic';
    return best;
  }

  var api = {
    VERSION: VERSION, FLAGS: FLAGS, HAND_SIZE: HAND_SIZE,
    COLORS: COLORS, UNITS: UNITS, TACTICS: TACTICS, FORMATION_NAMES: FORMATION_NAMES,
    troopDeck: troopDeck, tacticDeck: tacticDeck, isWild: isWild, cardLabel: cardLabel,
    evaluateFormation: evaluateFormation, compareFormation: compareFormation,
    createGame: createGame, applyAction: applyAction,
    flagNeed: flagNeed, flagFormation: flagFormation,
    canClaim: canClaim, checkWin: checkWin, resolveClaims: resolveClaims,
    unseenTroops: unseenTroops, opponentOf: opponentOf,
    publicSnapshot: publicSnapshot, privateFor: privateFor,
    legalMoves: legalMoves, botMove: botMove, evaluateBoard: evaluateBoard
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.BattleLineLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
