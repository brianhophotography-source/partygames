/* 排隊食叉燒（UNIT-06）純邏輯層 — 無 Firebase / DOM 依賴，可在瀏覽器與 Node 載入。
 * 牌表示：整數 1..104（共 104 張，唔重複）。
 * 狀態 state 為完整引擎狀態（只應存於房主端 / hostPrivate），包含未公開嘅
 * submissions（同時暗出、未齊人嘅牌）同各人手牌，絕不可原樣寫入 public。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態 } | { ok:false, error }
 * 不修改輸入 state（純函數，方便日後遷移伺服器裁判）。
 *
 * 流程：phase 'playing'（turnPhase 'choosing' 同時暗出 →
 * 'resolving' 齊人公開逐張結算 → 遇細過晒四條隊尾暫停 'chooseRow' 等揀隊）
 * → 一局 10 回合打完 'roundEnd'（房主 nextRound 開新一局，累計罰分保留）
 * → 一局完結時有人累計 >= target（預設 66）'gameEnd'，最少罰分者勝（同分並列）。
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var DECK_SIZE = 104;
  var ROW_COUNT = 4;
  var HAND_SIZE = 10;
  var TURNS_PER_ROUND = 10;
  var DEFAULT_TARGET = 66;

  function clone(x) {
    return JSON.parse(JSON.stringify(x));
  }

  /* 叉燒件數（罰分）。優先序：55(7) > 孖數 11,22,..,99(5) >
   * 整十 10,20,..,100(3) > 5 尾 5,15,..,95(2) > 其他(1)。
   * 注意 50 係整十計 3（唔係 5 尾），55 計 7（唔係孖數 5 / 5 尾 2）。 */
  function cardPoints(n) {
    n = Number(n);
    if (n === 55) return 7;
    if (n >= 11 && n <= 99 && n % 11 === 0) return 5;
    if (n % 10 === 0) return 3;
    if (n % 10 === 5) return 2;
    return 1;
  }

  function rowPoints(row) {
    return (row || []).reduce(function (sum, c) { return sum + cardPoints(c); }, 0);
  }

  function buildDeck() {
    var deck = [];
    for (var i = 1; i <= DECK_SIZE; i++) deck.push(i);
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
    return (hand || []).slice().sort(function (a, b) { return a - b; });
  }

  function normalizeSettings(settings) {
    settings = settings || {};
    var target = Math.floor(Number(settings.target));
    return {
      target: (target >= 10 && target <= 999) ? target : DEFAULT_TARGET,
      maxPlayers: Math.min(10, Math.max(2, Math.floor(Number(settings.maxPlayers)) || 10))
    };
  }

  function playerByUid(state, uid) {
    return (state.players || []).find(function (p) { return p.uid === uid; }) || null;
  }

  /* 牌應該入邊條隊：隊尾細過張牌、且隊尾最接近嗰條；細過晒四條隊尾回 -1。 */
  function bestRow(rows, card) {
    var best = -1, bestTail = -1;
    (rows || []).forEach(function (row, i) {
      if (!row || !row.length) return;
      var tail = row[row.length - 1];
      if (tail < card && tail > bestTail) { bestTail = tail; best = i; }
    });
    return best;
  }

  /* 罰分最少嗰條隊（同分取編號最細），房主強制揀隊用。 */
  function minPointsRow(rows) {
    var best = 0, bestPts = Infinity;
    (rows || []).forEach(function (row, i) {
      var pts = rowPoints(row);
      if (pts < bestPts) { bestPts = pts; best = i; }
    });
    return best;
  }

  function dealRound(state, rng, deckOverride) {
    var deck = deckOverride ? deckOverride.slice() : shuffle(buildDeck(), rng);
    state.rows = [];
    for (var r = 0; r < ROW_COUNT; r++) state.rows.push([deck.shift()]);
    state.players.forEach(function (p) {
      p.hand = sortHand(deck.splice(0, HAND_SIZE));
      p.roundPoints = 0;
      p.eaten = [];
    });
    state.deck = deck;               /* 未派嘅牌（10 人時啱啱派晒，空陣列） */
    state.turn = 1;
    state.turnPhase = 'choosing';
    state.submissions = {};          /* uid -> 已暗出嘅牌（未公開，唔入 public） */
    state.pending = null;            /* 結算中：{ queue:[{uid,card}], current:{uid,card}|null } */
    state.lastResolution = null;
    state.phase = 'playing';
    return state;
  }

  /* createGame(players, settings, rng) 或 createGame({ players, settings, rng, deck })
   * players: [{uid, name}]，2–10 人。deck 可注入（測試用）：唔洗牌，
   * 先派 4 張做四條隊隊頭，再順序每人 10 張，餘下係未派牌堆。 */
  function createGame(players, settings, rng) {
    var opts = {};
    if (players && !Array.isArray(players) && typeof players === 'object') {
      opts = players;
      players = opts.players;
      settings = opts.settings;
      rng = opts.rng;
    }
    players = (players || []).slice();
    if (players.length < 2) throw new Error('至少要 2 位玩家');
    if (players.length > 10) throw new Error('最多 10 位玩家');
    var seen = {};
    players.forEach(function (p) {
      if (!p || !p.uid) throw new Error('玩家缺 uid');
      if (seen[p.uid]) throw new Error('玩家 uid 重複');
      seen[p.uid] = true;
    });
    var state = {
      version: VERSION,
      phase: 'playing',
      turnPhase: 'choosing',
      settings: normalizeSettings(settings),
      players: players.map(function (p) {
        return {
          uid: p.uid, name: p.name || '', isBot: !!p.isBot,
          score: 0, roundPoints: 0, hand: [], eaten: []
        };
      }),
      order: players.map(function (p) { return p.uid; }),
      round: 1,
      turn: 1,
      rows: [], deck: [],
      submissions: {}, pending: null,
      lastResolution: null, winners: null, lastAction: null
    };
    dealRound(state, rng, opts.deck || null);
    return state;
  }

  function fail(error) { return { ok: false, error: error }; }

  /* 食晒一條隊：罰分入累計同本局分，食咗嘅牌入 eaten，自己張牌做新隊頭。 */
  function eatRow(state, player, card, rowIdx, type) {
    var eatenCards = state.rows[rowIdx].slice();
    var pts = rowPoints(eatenCards);
    player.score += pts;
    player.roundPoints += pts;
    player.eaten = (player.eaten || []).concat(eatenCards);
    state.rows[rowIdx] = [card];
    return {
      uid: player.uid, card: card, row: rowIdx, type: type,
      eatenCards: eatenCards, eatenPoints: pts
    };
  }

  function finishTurn(state) {
    state.pending = null;
    if (state.turn >= TURNS_PER_ROUND) {
      state.turnPhase = 'choosing';
      var target = state.settings.target;
      var over = state.players.some(function (p) { return p.score >= target; });
      if (over) {
        var min = Math.min.apply(null, state.players.map(function (p) { return p.score; }));
        state.winners = state.players
          .filter(function (p) { return p.score === min; })
          .map(function (p) { return p.uid; });
        state.phase = 'gameEnd';
      } else {
        state.phase = 'roundEnd';
      }
    } else {
      state.turn += 1;
      state.turnPhase = 'choosing';
    }
  }

  /* 逐張結算 pending.queue（已按數字由細至大排好）；
   * 遇細過晒四條隊尾就暫停，等該玩家揀隊（pending.current）。 */
  function processQueue(state) {
    while (state.pending && state.pending.queue.length) {
      var item = state.pending.queue.shift();
      var player = playerByUid(state, item.uid);
      var rowIdx = bestRow(state.rows, item.card);
      if (rowIdx === -1) {
        state.pending.current = item;
        state.turnPhase = 'chooseRow';
        return;
      }
      var entry;
      if (state.rows[rowIdx].length >= 5) {
        entry = eatRow(state, player, item.card, rowIdx, 'sixth');
      } else {
        state.rows[rowIdx].push(item.card);
        entry = {
          uid: item.uid, card: item.card, row: rowIdx, type: 'place',
          eatenCards: [], eatenPoints: 0
        };
      }
      state.lastResolution.entries.push(entry);
    }
    finishTurn(state);
  }

  function startResolution(state) {
    var revealed = Object.keys(state.submissions).map(function (uid) {
      return { uid: uid, card: state.submissions[uid] };
    }).sort(function (a, b) { return a.card - b.card; });
    state.submissions = {};
    state.lastResolution = {
      id: state.round + '-' + state.turn,
      round: state.round, turn: state.turn,
      revealed: revealed, entries: []
    };
    state.pending = { queue: revealed.slice(), current: null };
    state.turnPhase = 'resolving';
    processQueue(state);
  }

  function doPlay(state, player, card) {
    if (state.turnPhase !== 'choosing') return '而家唔係出牌階段';
    if (Object.prototype.hasOwnProperty.call(state.submissions, player.uid)) {
      return '你已經出咗牌，唔可以改';
    }
    var idx = player.hand.indexOf(card);
    if (idx === -1) return '呢張牌唔喺你手上';
    player.hand.splice(idx, 1);
    state.submissions[player.uid] = card;
    if (Object.keys(state.submissions).length >= state.players.length) {
      startResolution(state);
    }
    return null;
  }

  function doChooseRow(state, uid, rowIdx) {
    if (state.turnPhase !== 'chooseRow' || !state.pending || !state.pending.current) {
      return '而家唔使揀隊';
    }
    if (state.pending.current.uid !== uid) return '未輪到你揀隊';
    if (!(rowIdx >= 0 && rowIdx < ROW_COUNT) || Math.floor(rowIdx) !== rowIdx) {
      return '隊編號唔啱';
    }
    var item = state.pending.current;
    state.pending.current = null;
    var entry = eatRow(state, playerByUid(state, item.uid), item.card, rowIdx, 'chooseRow');
    state.lastResolution.entries.push(entry);
    state.turnPhase = 'resolving';
    processQueue(state);   /* 繼續結算餘下嘅牌 */
    return null;
  }

  /* applyAction(state, action, rng?)
   * action: { type:'play', uid, card }              同時暗出一張（出咗唔改得）
   *       | { type:'chooseRow', uid, row }          細過晒隊尾時揀一條隊食
   *       | { type:'forceChooseRow' }               房主代揀罰分最少嗰條（防卡死）
   *       | { type:'forcePlay', uid }               房主代離線玩家出最細一張（防卡死）
   *       | { type:'nextRound' }                    一局完，開新一局（房主觸發）
   *       | { type:'endGame' }                      房主提早結束，最少罰分者勝
   * forceChooseRow / forcePlay / nextRound / endGame 只應由房主端直接呼叫，
   * 客人經 actions 送嚟嘅呢類動作要喺通訊層拒絕（見 game6.html 白名單）。
   */
  function applyAction(state, action, rng) {
    if (!state || !action || !action.type) return fail('無效動作');
    var next = normalizeState(clone(state));
    var ts = action.ts || null;
    var err = null;

    if (action.type === 'nextRound') {
      if (next.phase !== 'roundEnd') return fail('未到下一局階段');
      next.round += 1;
      dealRound(next, rng, null);
      next.lastAction = { type: 'nextRound', round: next.round, ts: ts };
      return { ok: true, state: next };
    }

    if (action.type === 'endGame') {
      if (next.phase === 'gameEnd') return fail('已經完局');
      var min = Math.min.apply(null, next.players.map(function (p) { return p.score; }));
      next.winners = next.players
        .filter(function (p) { return p.score === min; })
        .map(function (p) { return p.uid; });
      next.phase = 'gameEnd';
      next.lastAction = { type: 'endGame', ts: ts };
      return { ok: true, state: next };
    }

    if (next.phase !== 'playing') return fail('而家唔係進行中');

    if (action.type === 'forceChooseRow') {
      if (next.turnPhase !== 'chooseRow' || !next.pending || !next.pending.current) {
        return fail('而家唔使揀隊');
      }
      err = doChooseRow(next, next.pending.current.uid, minPointsRow(next.rows));
      if (!err) next.lastAction = { type: 'forceChooseRow', ts: ts };
    } else if (action.type === 'play' || action.type === 'forcePlay' ||
               action.type === 'chooseRow') {
      var player = playerByUid(next, action.uid);
      if (!player) return fail('玩家不在局中');
      if (action.type === 'play') {
        err = doPlay(next, player, action.card);
        if (!err) next.lastAction = { type: 'play', uid: player.uid, ts: ts };
      } else if (action.type === 'forcePlay') {
        if (!player.hand.length) return fail('佢無牌可出');
        err = doPlay(next, player, Math.min.apply(null, player.hand));
        if (!err) next.lastAction = { type: 'forcePlay', uid: player.uid, ts: ts };
      } else {
        err = doChooseRow(next, action.uid, action.row);
        if (!err) next.lastAction = { type: 'chooseRow', uid: player.uid, row: action.row, ts: ts };
      }
    } else {
      return fail('未知動作：' + action.type);
    }
    if (err) return fail(err);
    return { ok: true, state: next };
  }

  /* 通訊層（如 Firebase）唔存空陣列／空物件，狀態來回後補回缺失欄位；
   * 陣列亦可能變成 {0:..,1:..} 物件，一併還原。 */
  function toArray(x) {
    if (Array.isArray(x)) return x;
    if (x && typeof x === 'object') {
      return Object.keys(x)
        .filter(function (k) { return /^\d+$/.test(k); })
        .sort(function (a, b) { return Number(a) - Number(b); })
        .map(function (k) { return x[k]; });
    }
    return [];
  }

  function normalizeState(state) {
    if (!state) return state;
    state.settings = normalizeSettings(state.settings);
    state.deck = toArray(state.deck);
    state.rows = toArray(state.rows).map(function (row) { return toArray(row); });
    while (state.rows.length < ROW_COUNT) state.rows.push([]);
    state.order = toArray(state.order);
    state.submissions = state.submissions || {};
    state.players = toArray(state.players);
    state.players.forEach(function (p) {
      p.isBot = !!p.isBot;
      p.hand = toArray(p.hand);
      p.eaten = toArray(p.eaten);
      p.score = p.score || 0;
      p.roundPoints = p.roundPoints || 0;
    });
    if (state.pending) {
      state.pending.queue = toArray(state.pending.queue);
      state.pending.current = state.pending.current || null;
    } else {
      state.pending = null;
    }
    if (state.lastResolution) {
      state.lastResolution.revealed = toArray(state.lastResolution.revealed);
      state.lastResolution.entries = toArray(state.lastResolution.entries);
      state.lastResolution.entries.forEach(function (e) {
        e.eatenCards = toArray(e.eatenCards);
      });
    }
    state.winners = state.winners ? toArray(state.winners) : null;
    return state;
  }

  /* 公開快照：絕不含任何人未出嘅手牌，亦唔含未齊人嘅暗出牌值
   * （只公開邊個已出）。齊人結算後，出咗嘅牌經 lastResolution 公開。 */
  function publicView(state) {
    state = normalizeState(clone(state));
    var submittedUids = Object.keys(state.submissions);
    var awaiting = (state.turnPhase === 'chooseRow' && state.pending && state.pending.current)
      ? { uid: state.pending.current.uid, card: state.pending.current.card }
      : null;
    return {
      version: VERSION,
      phase: state.phase,
      turnPhase: state.turnPhase,
      round: state.round,
      turn: state.turn,
      settings: clone(state.settings),
      rows: clone(state.rows),
      rowPoints: state.rows.map(rowPoints),
      deckCount: state.deck.length,
      players: state.players.map(function (p) {
        return {
          uid: p.uid, name: p.name, isBot: !!p.isBot, score: p.score,
          roundPoints: p.roundPoints,
          handCount: p.hand.length,
          eatenCount: p.eaten.length,
          submitted: submittedUids.indexOf(p.uid) !== -1
        };
      }),
      submittedUids: submittedUids,
      awaiting: awaiting,
      resolvingQueue: state.pending ? clone(state.pending.queue) : [],
      lastResolution: clone(state.lastResolution),
      winners: state.winners ? state.winners.slice() : null,
      lastAction: clone(state.lastAction)
    };
  }

  function privateHands(state) {
    var out = {};
    state.players.forEach(function (p) { out[p.uid] = clone(p.hand || []); });
    return out;
  }

  /* 每人私人資料：手牌 + 自己已暗出嘅牌（畀本人睇返，唔入 public）。 */
  function privateData(state) {
    var out = {};
    state.players.forEach(function (p) {
      out[p.uid] = {
        hand: clone(p.hand || []),
        submitted: Object.prototype.hasOwnProperty.call(state.submissions || {}, p.uid)
          ? state.submissions[p.uid] : null
      };
    });
    return out;
  }

  /* ---------- 電腦玩家 AI（純函數，房主／單機 client 驅動） ----------
   * 揀牌評估每張手牌落邊隊：做第 6 張／細過晒隊尾要食隊嘅預期件數
   * 乘大權重；安全入隊就計「其他人啱啱出到隊尾同你之間、填滿條隊
   * 令你變第六張」嘅風險（間距越大、隊越長、隊入面件數越多越危險），
   * 再加少少「早啲用咗危險細牌」嘅偏好。唔用隨機，結果可測。 */
  function aiCardCost(state, card) {
    var rows = state.rows;
    var rowIdx = bestRow(rows, card);
    if (rowIdx === -1) {
      /* 細過晒隊尾：要食最少件數嗰隊，成本即嗰隊件數 */
      return 100 + rowPoints(rows[minPointsRow(rows)]) * 10;
    }
    var row = rows[rowIdx];
    if (row.length >= 5) {
      /* 做第六張：食晒成隊 */
      return 100 + rowPoints(row) * 10;
    }
    var tail = row[row.length - 1];
    var gap = card - tail;                 /* 隊尾同你之間有幾多個位 */
    var others = Math.max(1, state.players.length - 1);
    var need = 5 - row.length;             /* 要幾多張填入先令你變第六 */
    var lambda = others * Math.max(0, gap - 1) / 90;  /* 預期填入張數（粗估） */
    /* Poisson 尾概率：填入 >= need 張 */
    var pFill = 1, term = Math.exp(-lambda), cum = term;
    for (var k = 1; k < need; k++) { term *= lambda / k; cum += term; }
    pFill = Math.max(0, 1 - cum);
    var stake = rowPoints(row) + cardPoints(card);
    var cost = pFill * stake * 10;
    cost += row.length * 0.35;             /* 隊越長越唔想再黐 */
    if (row.length === 4) cost += stake * 0.12;  /* 做第五張，之後成隊變陷阱 */
    cost += gap * 0.015;                   /* 貼住隊尾最安全 */
    cost += card * 0.004;                  /* 安全時早啲用細牌（細牌遲啲更危險） */
    return cost;
  }

  function aiChooseCard(state, uid) {
    var player = playerByUid(state, uid);
    if (!player || !player.hand.length) return null;
    var best = null, bestCost = Infinity;
    sortHand(player.hand).forEach(function (card) {
      var cost = aiCardCost(state, card);
      if (cost < bestCost - 1e-9) { bestCost = cost; best = card; }
    });
    return best;
  }

  /* 揀隊：食最少叉燒件數嗰隊（同分取編號最細） */
  function aiChooseRow(state, uid) {
    return minPointsRow(state.rows);
  }

  /* 輪到電腦行動就回傳合法 action，否則 null。
   * choosing：未暗出先出牌；chooseRow：等緊佢揀隊先揀。 */
  function aiAction(state, uid) {
    if (!state || state.phase !== 'playing') return null;
    var player = playerByUid(state, uid);
    if (!player) return null;
    if (state.turnPhase === 'chooseRow') {
      if (!state.pending || !state.pending.current ||
          state.pending.current.uid !== uid) return null;
      return { type: 'chooseRow', uid: uid, row: aiChooseRow(state, uid) };
    }
    if (state.turnPhase !== 'choosing') return null;
    if (Object.prototype.hasOwnProperty.call(state.submissions || {}, uid)) return null;
    var card = aiChooseCard(state, uid);
    if (card === null) return null;
    return { type: 'play', uid: uid, card: card };
  }

  var api = {
    VERSION: VERSION,
    DECK_SIZE: DECK_SIZE,
    ROW_COUNT: ROW_COUNT,
    HAND_SIZE: HAND_SIZE,
    TURNS_PER_ROUND: TURNS_PER_ROUND,
    DEFAULT_TARGET: DEFAULT_TARGET,
    cardPoints: cardPoints,
    pointsFor: cardPoints,
    rowPoints: rowPoints,
    buildDeck: buildDeck,
    shuffle: shuffle,
    sortHand: sortHand,
    normalizeSettings: normalizeSettings,
    createGame: createGame,
    applyAction: applyAction,
    bestRow: bestRow,
    minPointsRow: minPointsRow,
    publicView: publicView,
    normalizeState: normalizeState,
    privateHands: privateHands,
    privateData: privateData,
    playerByUid: playerByUid,
    aiCardCost: aiCardCost,
    aiChooseCard: aiChooseCard,
    aiChooseRow: aiChooseRow,
    aiAction: aiAction
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.QueueLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
