/* Yaniv 純邏輯層 — 無 Firebase / DOM 依賴，可在瀏覽器與 Node 載入。
 * 牌表示：{ id, rank, suit }；rank 1(A)..13(K)，0=Joker；suit 'S'|'H'|'D'|'C'|'J'
 * 狀態 state 為完整引擎狀態（只應存於房主端 / hostPrivate）。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態 } | { ok:false, error }
 * 不修改輸入 state（純函數，方便日後遷移伺服器裁判）。
 */
(function (global) {
  'use strict';

  var SUITS = ['S', 'H', 'D', 'C'];
  var VERSION = 1;

  function clone(x) {
    return JSON.parse(JSON.stringify(x));
  }

  function cardValue(card) {
    if (!card || card.rank === 0) return 0; // Joker
    if (card.rank === 1) return 1; // A
    if (card.rank >= 11) return 10; // J Q K
    return card.rank;
  }

  function handValue(hand) {
    return (hand || []).reduce(function (sum, c) { return sum + cardValue(c); }, 0);
  }

  function buildDeck() {
    var deck = [];
    SUITS.forEach(function (suit) {
      for (var rank = 1; rank <= 13; rank++) {
        deck.push({ id: suit + rank, rank: rank, suit: suit });
      }
    });
    deck.push({ id: 'JOKER1', rank: 0, suit: 'J' });
    deck.push({ id: 'JOKER2', rank: 0, suit: 'J' });
    return deck;
  }

  function shuffle(cards, rng) {
    var rand = rng || Math.random;
    var arr = cards.slice();
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function sortHand(hand) {
    return (hand || []).slice().sort(function (a, b) {
      var va = cardValue(a), vb = cardValue(b);
      if (va !== vb) return va - vb;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return String(a.suit).localeCompare(String(b.suit));
    });
  }

  /* 棄牌合法性：
   * - 單張：任何一張
   * - 同點數組：>=2 張 rank 全部相同（兩隻 Joker 亦算同組；Joker 不可替同點數組）
   * - 同花順：>=3 張，非 Joker 同花、點數不重複，能放入一段連續點數窗（1..13，
   *   A 只作低：A-2-3 合法、Q-K-A 不合法），Joker 補窗內任何位置。
   */
  function validateDiscard(cards) {
    if (!cards || !cards.length) return { ok: false, kind: null, reason: '未揀牌' };
    if (cards.length === 1) return { ok: true, kind: 'single', reason: '單張' };

    var allSameRank = cards.every(function (c) { return c.rank === cards[0].rank; });
    if (allSameRank) return { ok: true, kind: 'set', reason: '同點數組' };

    if (cards.length >= 3) {
      var naturals = cards.filter(function (c) { return c.rank !== 0; });
      var sameSuit = naturals.every(function (c) { return c.suit === naturals[0].suit; });
      var ranks = naturals.map(function (c) { return c.rank; });
      var distinct = new Set(ranks).size === ranks.length;
      if (sameSuit && distinct) {
        // 找一段長度 = 張數、落在 1..13 內、包含所有自然牌點數的連續窗
        var lo = Math.min.apply(null, ranks.concat([13]));
        var hi = Math.max.apply(null, ranks.concat([1]));
        var n = cards.length;
        for (var start = Math.max(1, hi - n + 1); start <= Math.min(lo, 14 - n); start++) {
          if (start >= 1 && start + n - 1 <= 13 && lo >= start && hi <= start + n - 1) {
            return { ok: true, kind: 'run', reason: '同花順' };
          }
        }
      }
    }
    return { ok: false, kind: null, reason: '唔係單張／同點數組／同花順' };
  }

  function normalizeSettings(settings) {
    settings = settings || {};
    return {
      threshold: settings.threshold === 5 ? 5 : 7,
      target: settings.target === 100 ? 100 : 200,
      timer: (settings.timer === 30 || settings.timer === 60) ? settings.timer : 0,
      maxPlayers: Math.min(6, Math.max(2, settings.maxPlayers || 6))
    };
  }

  function activePlayers(state) {
    return state.players.filter(function (p) { return !p.eliminated; });
  }

  function playerByUid(state, uid) {
    return state.players.find(function (p) { return p.uid === uid; }) || null;
  }

  function nextActiveUid(state, fromUid) {
    var order = state.order;
    var idx = order.indexOf(fromUid);
    for (var step = 1; step <= order.length; step++) {
      var uid = order[(idx + step) % order.length];
      var p = playerByUid(state, uid);
      if (p && !p.eliminated) return uid;
    }
    return null;
  }

  function dealRound(state, rng, starterUid) {
    var deck = shuffle(buildDeck(), rng);
    state.players.forEach(function (p) {
      p.hand = p.eliminated ? [] : deck.splice(0, 5);
    });
    state.deck = deck;
    state.discardPile = [];
    state.tableDiscard = [];      // 上家棄牌（本回合可取頭/尾）
    state.pendingDiscard = [];    // 本回合玩家剛棄的牌（抽牌後成為 tableDiscard）
    state.lastDiscardBy = null;
    state.turnUid = starterUid;
    state.turnPhase = 'discard';  // 'discard'（可叫 Yaniv 或棄牌）| 'draw'
    state.phase = 'playing';
    state.reveal = null;
    state.turnStartedAt = null;
    return state;
  }

  /* createGame({ players:[{uid,name}], settings, rng?, deck? })
   * deck 可注入（測試用）：注入時不洗牌，按順序派牌（每人 5 張，順序派）。
   */
  function createGame(opts) {
    opts = opts || {};
    var players = (opts.players || []).slice(0, 6);
    if (players.length < 2) throw new Error('至少要 2 位玩家');
    var state = {
      version: VERSION,
      phase: 'playing',
      settings: normalizeSettings(opts.settings),
      players: players.map(function (p) {
        return { uid: p.uid, name: p.name || '', score: 0, eliminated: false, hand: [], isBot: !!p.isBot };
      }),
      order: players.map(function (p) { return p.uid; }),
      round: 1,
      deck: [], discardPile: [], tableDiscard: [], pendingDiscard: [],
      lastDiscardBy: null, turnUid: null, turnPhase: 'discard',
      turnStartedAt: null, reveal: null, winners: null, lastAction: null
    };
    if (opts.deck) {
      var deck = opts.deck.slice();
      state.players.forEach(function (p) { p.hand = deck.splice(0, 5); });
      state.deck = deck;
      state.turnUid = state.order[0];
    } else {
      dealRound(state, opts.rng, state.order[0]);
    }
    return state;
  }

  /* 一局結算計分（純計算，不改 state）。
   * players: [{uid, hand, score, eliminated}]；callerUid 叫 Yaniv 者。
   * 成功：叫牌者 0 分，其他人計手牌。
   * Assaf（有人手牌 <= 叫牌者）：叫牌者手牌+30，Assaf 者 0 分，其餘計手牌。
   * 叫錯（手牌 > 門檻，input.threshold）：叫牌者手牌+30，其他人全部計手牌（無 Assaf 0 分）。
   * 累積恰好 100 或 200 時減半（50 / 100）；累積 > target 淘汰。
   * 回傳 { assaf, assafUids, callerValue, results:[{uid, handValue, points,
   *         scoreBefore, scoreAfter, halved, eliminated}], winners|null }
   * winners 非 null 代表完局（剩 <=1 人未淘汰；剩 0 人時最低分者勝，平手並列）。
   */
  function scoreRound(input) {
    var target = input.target === 100 ? 100 : 200;
    var actives = input.players.filter(function (p) { return !p.eliminated; });
    var caller = actives.find(function (p) { return p.uid === input.callerUid; });
    if (!caller) throw new Error('叫牌者不在局中');
    var callerValue = handValue(caller.hand);
    var threshold = input.threshold == null ? Infinity : (input.threshold === 5 ? 5 : 7);
    var miscall = callerValue > threshold;
    var assafUids = miscall ? [] : actives
      .filter(function (p) { return p.uid !== caller.uid && handValue(p.hand) <= callerValue; })
      .map(function (p) { return p.uid; });
    var assaf = assafUids.length > 0;

    var results = actives.map(function (p) {
      var hv = handValue(p.hand);
      var points;
      if (p.uid === caller.uid) points = (assaf || miscall) ? hv + 30 : 0;
      else if (assafUids.indexOf(p.uid) !== -1) points = 0;
      else points = hv;
      var scoreAfter = (p.score || 0) + points;
      var halved = false;
      if (scoreAfter === 100 || scoreAfter === 200) {
        scoreAfter = scoreAfter / 2;
        halved = true;
      }
      return {
        uid: p.uid, handValue: hv, points: points,
        scoreBefore: p.score || 0, scoreAfter: scoreAfter,
        halved: halved, eliminated: scoreAfter > target
      };
    });

    var survivors = results.filter(function (r) { return !r.eliminated; });
    var winners = null;
    if (survivors.length === 1) {
      winners = [survivors[0].uid];
    } else if (survivors.length === 0) {
      var min = Math.min.apply(null, results.map(function (r) { return r.scoreAfter; }));
      winners = results.filter(function (r) { return r.scoreAfter === min; })
        .map(function (r) { return r.uid; });
    }
    return { assaf: assaf, assafUids: assafUids, miscall: miscall, callerValue: callerValue, results: results, winners: winners };
  }

  /* 牌堆耗盡：棄牌堆（不含枱面 tableDiscard / pendingDiscard）重洗成新牌堆。 */
  function reshuffleDeck(state, rng) {
    if (state.deck.length > 0) return state;
    state.deck = shuffle(state.discardPile, rng);
    state.discardPile = [];
    return state;
  }

  function fail(error) { return { ok: false, error: error }; }

  function finishTurn(state, ts) {
    // 舊枱面棄牌剩餘入棄牌堆；本回合棄牌成為下家可取的枱面牌
    state.discardPile = state.discardPile.concat(state.tableDiscard);
    state.tableDiscard = state.pendingDiscard;
    state.pendingDiscard = [];
    state.turnUid = nextActiveUid(state, state.turnUid);
    state.turnPhase = 'discard';
    state.turnStartedAt = ts || null;
  }

  function doDraw(state, player, source, rng, ts) {
    var card = null;
    if (source === 'deck') {
      reshuffleDeck(state, rng);
      if (!state.deck.length) return '牌堆同棄牌堆都無牌，抽唔到';
      card = state.deck.shift();
    } else if (source === 'tableHead' || source === 'tableTail') {
      if (!state.tableDiscard.length) return '上家無棄牌可取';
      card = source === 'tableHead' ? state.tableDiscard.shift() : state.tableDiscard.pop();
    } else {
      return '未知抽牌來源';
    }
    player.hand.push(card);
    state.lastAction = { type: 'turn', uid: player.uid,
      discarded: clone(state.pendingDiscard || []), drawSource: source,
      takenCard: source === 'deck' ? null : clone(card), ts: ts || null };
    finishTurn(state, ts);
    return null;
  }

  function doDiscard(state, player, cardIds, ts) {
    if (!cardIds || !cardIds.length) return '未揀牌';
    var cards = [];
    for (var i = 0; i < cardIds.length; i++) {
      var card = player.hand.find(function (c) { return c.id === cardIds[i]; });
      if (!card) return '揀嘅牌唔喺你手上';
      if (cards.indexOf(card) !== -1) return '重複揀同一張牌';
      cards.push(card);
    }
    var check = validateDiscard(cards);
    if (!check.ok) return check.reason;
    player.hand = player.hand.filter(function (c) { return cardIds.indexOf(c.id) === -1; });
    state.pendingDiscard = cards;
    state.lastDiscardBy = player.uid;
    state.turnPhase = 'draw';
    state.lastAction = { type: 'discard', uid: player.uid, kind: check.kind,
      count: cards.length, discarded: clone(cards), ts: ts || null };
    return null;
  }

  function doYaniv(state, player, ts) {
    // Yaniv 長開：手牌 > 門檻照叫得，叫錯罰手牌+30（scoreRound 處理）
    var scored = scoreRound({
      players: state.players, callerUid: player.uid, target: state.settings.target,
      threshold: state.settings.threshold
    });
    scored.results.forEach(function (r) {
      var p = playerByUid(state, r.uid);
      p.score = r.scoreAfter;
      p.eliminated = r.eliminated;
    });
    state.reveal = {
      callerUid: player.uid,
      assaf: scored.assaf,
      miscall: !!scored.miscall,
      assafUids: scored.assafUids,
      callerValue: scored.callerValue,
      hands: {},
      results: scored.results,
      ts: ts || null
    };
    state.players.forEach(function (p) {
      if (p.hand && p.hand.length) state.reveal.hands[p.uid] = clone(p.hand);
    });
    state.winners = scored.winners;
    state.phase = scored.winners ? 'gameEnd' : 'roundEnd';
    state.lastAction = { type: 'yaniv', uid: player.uid, assaf: scored.assaf, miscall: !!scored.miscall, ts: ts || null };
    return null;
  }

  /* applyAction(state, action, rng?)
   * action: { type:'discard', uid, cardIds }
   *       | { type:'draw', uid, source:'deck'|'tableHead'|'tableTail' }
   *       | { type:'yaniv', uid }
   *       | { type:'timeout', uid }   計時逾時：自動棄最高分單張 + 抽牌堆
   *       | { type:'nextRound' }      結算後開下一局（房主觸發）
   * action.ts 可選（毫秒），用作回合開始時間／計時顯示。
   */
  /* 通訊層（如 Firebase）唔存空陣列，狀態來回後補回缺失欄位。 */
  function normalizeState(state) {
    if (!state) return state;
    state.deck = state.deck || [];
    state.discardPile = state.discardPile || [];
    state.tableDiscard = state.tableDiscard || [];
    state.pendingDiscard = state.pendingDiscard || [];
    (state.players || []).forEach(function (p) { p.hand = p.hand || []; });
    return state;
  }

  function applyAction(state, action, rng) {
    if (!state || !action || !action.type) return fail('無效動作');
    var next = normalizeState(clone(state));
    var ts = action.ts || null;

    if (action.type === 'nextRound') {
      if (next.phase !== 'roundEnd') return fail('未到下一局階段');
      var prevCaller = next.reveal && next.reveal.callerUid;
      var caller = prevCaller && playerByUid(next, prevCaller);
      var starter = (caller && !caller.eliminated) ? prevCaller : nextActiveUid(next, prevCaller || next.order[0]);
      next.round += 1;
      dealRound(next, rng, starter);
      next.turnStartedAt = ts;
      next.lastAction = { type: 'nextRound', round: next.round, ts: ts };
      return { ok: true, state: next };
    }

    if (next.phase !== 'playing') return fail('而家唔係進行中');
    var player = playerByUid(next, action.uid);
    if (!player) return fail('玩家不在局中');
    if (player.eliminated) return fail('你已淘汰');
    if (next.turnUid !== action.uid) return fail('未輪到你');

    var err = null;
    if (action.type === 'yaniv') {
      if (next.turnPhase !== 'discard') return fail('棄牌後唔可以叫 Yaniv');
      err = doYaniv(next, player, ts);
    } else if (action.type === 'discard') {
      if (next.turnPhase !== 'discard') return fail('已經棄咗牌，而家要抽牌');
      err = doDiscard(next, player, action.cardIds, ts);
    } else if (action.type === 'draw') {
      if (next.turnPhase !== 'draw') return fail('要先棄牌先可以抽');
      err = doDraw(next, player, action.source, rng, ts);
    } else if (action.type === 'timeout') {
      // 叫 Yaniv 機會逾時即跳過：自動棄最高分單張（同分取 rank 大者），再抽牌堆
      if (next.turnPhase === 'discard') {
        var sorted = player.hand.slice().sort(function (a, b) {
          return (cardValue(b) - cardValue(a)) || (b.rank - a.rank);
        });
        err = doDiscard(next, player, [sorted[0].id], ts);
        if (!err) err = doDraw(next, player, 'deck', rng, ts);
      } else {
        err = doDraw(next, player, 'deck', rng, ts);
      }
      if (!err) { next.lastAction.timeout = true; next.lastAction.ts = ts; }
    } else {
      return fail('未知動作：' + action.type);
    }
    if (err) return fail(err);
    return { ok: true, state: next };
  }

  /* 公開快照：絕不含任何人手牌（結算 reveal 除外）與牌堆順序。 */
  function publicView(state) {
    return {
      version: VERSION,
      phase: state.phase,
      round: state.round,
      settings: clone(state.settings),
      turnUid: state.turnUid,
      turnPhase: state.turnPhase,
      turnStartedAt: state.turnStartedAt || null,
      tableDiscard: clone(state.tableDiscard),
      pendingDiscard: clone(state.pendingDiscard),
      lastDiscardBy: state.lastDiscardBy,
      deckCount: state.deck.length,
      discardCount: state.discardPile.length,
      players: state.players.map(function (p) {
        return {
          uid: p.uid, name: p.name, score: p.score,
          eliminated: p.eliminated, handCount: p.hand ? p.hand.length : 0, isBot: !!p.isBot
        };
      }),
      reveal: state.phase === 'playing' ? null : clone(state.reveal),
      winners: state.winners ? state.winners.slice() : null,
      lastAction: clone(state.lastAction)
    };
  }

  function privateHands(state) {
    var out = {};
    state.players.forEach(function (p) { out[p.uid] = clone(p.hand || []); });
    return out;
  }


  /* ---------- 電腦 AI（純函數） ----------
   * 策略：枚舉所有合法棄牌，評估棄後手牌分 + 張數風險 - 組牌潛力；
   * 抽牌比較上家棄牌頭/尾帶來的最佳後續 vs 抽牌堆期望；
   * 叫 Yaniv 按自己分數、對手張數（張數少較可能低分）、
   * 自己累積分（Assaf +30 會否淘汰）同對手累積分判斷風險。
   */
  function handPotential(hand) {
    var pot = 0;
    var byRank = {}, bySuit = {};
    hand.forEach(function (c) {
      if (c.rank === 0) { pot += 2.2; return; } // Joker 靈活
      byRank[c.rank] = (byRank[c.rank] || 0) + 1;
      (bySuit[c.suit] = bySuit[c.suit] || []).push(c.rank);
    });
    Object.keys(byRank).forEach(function (r) {
      var n = byRank[r];
      if (n >= 2) pot += (n - 1) * Math.min(6, cardValue({ rank: Number(r) }) * 0.55);
    });
    Object.keys(bySuit).forEach(function (suit) {
      var ranks = bySuit[suit].slice().sort(function (a, b) { return a - b; });
      for (var i = 0; i < ranks.length; i++) {
        for (var j = i + 1; j < ranks.length; j++) {
          var gap = ranks[j] - ranks[i];
          if (gap === 1) pot += 1.4;
          else if (gap === 2) pot += 0.8;
        }
      }
    });
    return pot;
  }
  function evaluateHand(hand) {
    // 越低越好：分數主導，張數多 Assaf 風險高，潛力扣減
    return handValue(hand) * 1.25 + hand.length * 0.85 - Math.min(6, handPotential(hand));
  }
  function enumerateDiscards(hand) {
    var out = [];
    var n = hand.length;
    for (var mask = 1; mask < (1 << n); mask++) {
      var cards = [];
      for (var i = 0; i < n; i++) if (mask & (1 << i)) cards.push(hand[i]);
      if (validateDiscard(cards).ok) out.push(cards);
    }
    return out;
  }
  function bestDiscard(hand) {
    var best = null, bestScore = Infinity;
    enumerateDiscards(hand).forEach(function (cards) {
      var ids = cards.map(function (c) { return c.id; });
      var rest = hand.filter(function (c) { return ids.indexOf(c.id) === -1; });
      // 棄得多張額外獎勵（減少張數同下家可攞嘅資訊），但唔好棄 Joker/低牌組
      var score = evaluateHand(rest) - (cards.length - 1) * 0.6;
      if (score < bestScore) { bestScore = score; best = cards; }
    });
    return best;
  }
  function bestAfterOneDiscard(hand) {
    var best = evaluateHand(hand);
    enumerateDiscards(hand).forEach(function (cards) {
      var ids = cards.map(function (c) { return c.id; });
      var rest = hand.filter(function (c) { return ids.indexOf(c.id) === -1; });
      var score = evaluateHand(rest) - (cards.length - 1) * 0.6;
      if (score < best) best = score;
    });
    return best;
  }
  function aiChooseDraw(state, uid) {
    var player = playerByUid(state, uid);
    if (!player) return 'deck';
    var table = state.tableDiscard || [];
    if (!table.length) return 'deck';
    // 抽牌堆期望：平均牌約 6.5 分、潛力一般；以現手牌最佳後續加期望成本估
    var deckScore = bestAfterOneDiscard(player.hand) + 1.2;
    var options = [
      { source: 'tableHead', card: table[0] },
      { source: 'tableTail', card: table[table.length - 1] }
    ];
    var best = null, bestScore = Infinity;
    options.forEach(function (o) {
      if (best && o.card.id === best.card.id) return;
      var score = bestAfterOneDiscard(player.hand.concat([o.card]));
      // 明牌低分/Joker 本身有價值，輕微獎勵；高分明牌畀下家資訊
      score += cardValue(o.card) * 0.3; // 攞明牌要真係有用，唔好攞完下回合原封不動棄返
      if (o.card.rank !== 0) {
        var sameRank = player.hand.filter(function (c) { return c.rank === o.card.rank; }).length;
        var adjacent = player.hand.filter(function (c) {
          return c.suit === o.card.suit && Math.abs(c.rank - o.card.rank) === 1;
        }).length;
        score -= sameRank * 2.5 + adjacent * 1.5; // 湊組/湊順獎勵
      } else {
        score -= 2; // Joker 值得攞
      }
      if (score < bestScore) { bestScore = score; best = o; }
    });
    return (best && bestScore < deckScore) ? best.source : 'deck';
  }
  function aiShouldCallYaniv(state, uid, rng) {
    var player = playerByUid(state, uid);
    if (!player) return false;
    var value = handValue(player.hand);
    if (value > state.settings.threshold) return false;
    var opps = activePlayers(state).filter(function (p) { return p.uid !== uid; });
    var minOppCards = Math.min.apply(null, opps.map(function (p) { return p.hand.length; }));
    var rand = rng ? rng() : Math.random();
    // 基礎意願：分越低越敢叫
    var willingness = value <= 3 ? 1 : value === 4 ? 0.95 :
      value === 5 ? 0.72 : value === 6 ? 0.58 : 0.45;
    // 對手張數少 = 較可能低分，Assaf 風險升
    if (minOppCards <= 2) willingness -= 0.35;
    else if (minOppCards === 3) willingness -= 0.15;
    else if (minOppCards >= 5) willingness += 0.12;
    // 自己 Assaf 會淘汰就保守啲（除非分極低）
    if (player.score + value + 30 > state.settings.target && value > 3) willingness -= 0.3;
    // 對手就嚟爆分，成功叫可以淘汰佢哋，進取啲
    var oppNearOut = opps.some(function (p) {
      return p.score + 8 > state.settings.target;
    });
    if (oppNearOut) willingness += 0.12;
    // 手牌張數多但分低（例如幾張低牌）唔好拖
    if (player.hand.length >= 4 && value <= 4) willingness += 0.1;
    willingness += Math.min(0.2, (state.round || 1) * 0.008); // 打得耐進取啲，唔好拖局
    return rand < Math.max(0.08, Math.min(1, willingness));
  }
  function aiAction(state, uid, rng) {
    var player = playerByUid(state, uid);
    if (!player || state.phase !== 'playing' || state.turnUid !== uid) return null;
    if (state.turnPhase === 'discard') {
      if (aiShouldCallYaniv(state, uid, rng)) return { type: 'yaniv', uid: uid };
      var cards = bestDiscard(player.hand);
      if (!cards) return null;
      // 棄牌次序策略：大牌放中間，頭／尾放細牌，下家攞唔到大牌
      cards = cards.slice().sort(function (a, b) { return cardValue(a) - cardValue(b); });
      if (cards.length >= 3) {
        var mid = cards.splice(cards.length - 1, 1)[0];
        cards.splice(Math.floor(cards.length / 2), 0, mid);
      }
      return { type: 'discard', uid: uid, cardIds: cards.map(function (c) { return c.id; }) };
    }
    return { type: 'draw', uid: uid, source: aiChooseDraw(state, uid) };
  }

  var api = {
    VERSION: VERSION,
    SUITS: SUITS,
    cardValue: cardValue,
    handValue: handValue,
    buildDeck: buildDeck,
    shuffle: shuffle,
    sortHand: sortHand,
    validateDiscard: validateDiscard,
    normalizeSettings: normalizeSettings,
    createGame: createGame,
    applyAction: applyAction,
    scoreRound: scoreRound,
    reshuffleDeck: reshuffleDeck,
    publicView: publicView,
    normalizeState: normalizeState,
    privateHands: privateHands,
    activePlayers: activePlayers,
    aiAction: aiAction,
    aiChooseDraw: aiChooseDraw,
    aiShouldCallYaniv: aiShouldCallYaniv,
    bestDiscard: bestDiscard,
    enumerateDiscards: enumerateDiscards,
    playerByUid: playerByUid
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.YanivLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
