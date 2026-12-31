/* 香料之路（Spice Road / 絲路香料商）純邏輯層 — 無 Firebase / DOM 依賴，可在瀏覽器與 Node 載入。
 * 4 級香料：[Y薑黃, R番紅花, G荳蔻, B肉桂]（價值 1 → 2 → 3 → 4），車隊上限 10 粒。
 * 回合四選一：
 *   - play:    打出 1 張手牌（採集 produce / 升級 upgrade / 可倍數執行嘅交易 trade）
 *   - acquire: 買入市集 1 張商人牌（第 0 張免費；買第 k 張須喺前面 0..k-1 各放 1 粒香料，並攞走目標牌上累積嘅香料）
 *   - claim:   交付 1 張訂單分數牌（第 0 張連金幣 +3 分、第 1 張連銀幣 +1 分；金幣派晒後銀幣自動滑到第 0 格）
 *   - rest:    紮營休息，將已打出嘅全部商人牌收返入手牌
 * 若車隊超過 10 粒，會進入 pendingDiscard，該玩家須提交 trim 丟棄多出香料先結束回合。
 * 終局：2–3 人先集齊 6 張訂單牌、4–5 人先集齊 5 張觸發「最後一輪」，全體完成同等回合後結算：
 *   總分 = 訂單牌總分 + 金幣×3 + 銀幣×1 + 車隊剩餘非黃色香料數（紅/綠/啡每粒 +1 分）。同分則後手勝。
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var CARAVAN_MAX = 10;
  var MARKET_SIZE = 6;
  var POINT_SIZE = 5;

  var SPICE_INFO = [
    { idx: 0, key: 'Y', name: '薑黃', short: '黃', icon: '🟡', color: '#f2c12e', value: 1 },
    { idx: 1, key: 'R', name: '番紅花', short: '紅', icon: '🔴', color: '#e04338', value: 2 },
    { idx: 2, key: 'G', name: '荳蔻', short: '綠', icon: '🟢', color: '#2eb86b', value: 3 },
    { idx: 3, key: 'B', name: '肉桂', short: '啡', icon: '🟤', color: '#8c471b', value: 4 }
  ];

  /* 43 張經典商人牌庫（採集 / 升級 / 交易） */
  var MERCHANT_DEFS = [
    // 採集牌（11 張）
    { kind: 'produce', gain: [3, 0, 0, 0] },
    { kind: 'produce', gain: [4, 0, 0, 0] },
    { kind: 'produce', gain: [1, 1, 0, 0] },
    { kind: 'produce', gain: [2, 1, 0, 0] },
    { kind: 'produce', gain: [0, 2, 0, 0] },
    { kind: 'produce', gain: [1, 0, 1, 0] },
    { kind: 'produce', gain: [0, 0, 1, 0] },
    { kind: 'produce', gain: [0, 0, 0, 1] },
    { kind: 'produce', gain: [3, 0, 0, 0] },
    { kind: 'produce', gain: [2, 0, 0, 0] },
    { kind: 'produce', gain: [0, 1, 1, 0] },
    // 升級牌（2 張）
    { kind: 'upgrade', steps: 3 },
    { kind: 'upgrade', steps: 2 },
    // 交易牌（30 張：向上兌換、向下拆散、跨級交易）
    { kind: 'trade', from: [2, 0, 0, 0], to: [0, 2, 0, 0] },
    { kind: 'trade', from: [2, 0, 0, 0], to: [0, 0, 1, 0] },
    { kind: 'trade', from: [3, 0, 0, 0], to: [0, 3, 0, 0] },
    { kind: 'trade', from: [3, 0, 0, 0], to: [0, 1, 1, 0] },
    { kind: 'trade', from: [3, 0, 0, 0], to: [0, 0, 0, 1] },
    { kind: 'trade', from: [4, 0, 0, 0], to: [0, 0, 2, 0] },
    { kind: 'trade', from: [4, 0, 0, 0], to: [0, 0, 1, 1] },
    { kind: 'trade', from: [5, 0, 0, 0], to: [0, 0, 0, 2] },
    { kind: 'trade', from: [5, 0, 0, 0], to: [0, 0, 3, 0] },
    { kind: 'trade', from: [0, 2, 0, 0], to: [0, 0, 2, 0] },
    { kind: 'trade', from: [0, 2, 0, 0], to: [2, 0, 1, 0] },
    { kind: 'trade', from: [0, 2, 0, 0], to: [1, 0, 0, 1] },
    { kind: 'trade', from: [0, 2, 0, 0], to: [3, 0, 1, 0] },
    { kind: 'trade', from: [0, 3, 0, 0], to: [0, 0, 3, 0] },
    { kind: 'trade', from: [0, 3, 0, 0], to: [0, 0, 0, 2] },
    { kind: 'trade', from: [0, 3, 0, 0], to: [2, 0, 2, 0] },
    { kind: 'trade', from: [0, 3, 0, 0], to: [1, 0, 1, 1] },
    { kind: 'trade', from: [0, 0, 2, 0], to: [0, 0, 0, 2] },
    { kind: 'trade', from: [0, 0, 2, 0], to: [2, 1, 0, 1] },
    { kind: 'trade', from: [0, 0, 2, 0], to: [0, 3, 0, 1] },
    { kind: 'trade', from: [0, 0, 3, 0], to: [0, 0, 0, 3] },
    { kind: 'trade', from: [1, 1, 0, 0], to: [0, 0, 0, 1] },
    { kind: 'trade', from: [2, 0, 1, 0], to: [0, 0, 0, 2] },
    { kind: 'trade', from: [0, 1, 0, 0], to: [3, 0, 0, 0] },
    { kind: 'trade', from: [0, 0, 1, 0], to: [0, 2, 0, 0] },
    { kind: 'trade', from: [0, 0, 1, 0], to: [4, 1, 0, 0] },
    { kind: 'trade', from: [0, 0, 1, 0], to: [1, 2, 0, 0] },
    { kind: 'trade', from: [0, 0, 0, 1], to: [0, 0, 2, 0] },
    { kind: 'trade', from: [0, 0, 0, 1], to: [0, 3, 0, 0] },
    { kind: 'trade', from: [0, 0, 0, 1], to: [2, 0, 1, 0] }
  ];

  /* 36 張經典訂單分數牌（6–20 分） */
  var POINT_DEFS = [
    { pts: 6,  cost: [2, 2, 0, 0] },
    { pts: 7,  cost: [3, 2, 0, 0] },
    { pts: 8,  cost: [2, 3, 0, 0] },
    { pts: 8,  cost: [2, 0, 2, 0] },
    { pts: 8,  cost: [0, 4, 0, 0] },
    { pts: 9,  cost: [3, 0, 2, 0] },
    { pts: 9,  cost: [2, 1, 1, 0] },
    { pts: 10, cost: [0, 2, 2, 0] },
    { pts: 10, cost: [2, 0, 0, 2] },
    { pts: 10, cost: [0, 5, 0, 0] },
    { pts: 11, cost: [3, 0, 0, 2] },
    { pts: 11, cost: [2, 0, 3, 0] },
    { pts: 12, cost: [0, 3, 2, 0] },
    { pts: 12, cost: [0, 2, 0, 2] },
    { pts: 12, cost: [1, 1, 1, 1] },
    { pts: 12, cost: [0, 0, 4, 0] },
    { pts: 13, cost: [2, 2, 2, 0] },
    { pts: 13, cost: [0, 2, 3, 0] },
    { pts: 14, cost: [0, 3, 0, 2] },
    { pts: 14, cost: [2, 0, 0, 3] },
    { pts: 14, cost: [0, 0, 2, 2] },
    { pts: 14, cost: [2, 1, 0, 2] },
    { pts: 15, cost: [0, 0, 5, 0] },
    { pts: 15, cost: [2, 2, 0, 2] },
    { pts: 15, cost: [0, 2, 2, 1] },
    { pts: 16, cost: [0, 0, 0, 4] },
    { pts: 16, cost: [1, 3, 1, 1] },
    { pts: 16, cost: [0, 2, 0, 3] },
    { pts: 17, cost: [0, 0, 3, 2] },
    { pts: 17, cost: [2, 0, 2, 2] },
    { pts: 18, cost: [0, 0, 2, 3] },
    { pts: 18, cost: [1, 1, 3, 1] },
    { pts: 19, cost: [0, 2, 2, 2] },
    { pts: 19, cost: [1, 1, 1, 3] },
    { pts: 20, cost: [0, 0, 0, 5] },
    { pts: 20, cost: [0, 1, 2, 3] }
  ];

  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function zeroSpices() { return [0, 0, 0, 0]; }
  function normSpices(arr) {
    var out = [0, 0, 0, 0];
    if (!arr) return out;
    for (var i = 0; i < 4; i++) out[i] = Math.max(0, Math.floor(Number(arr[i]) || 0));
    return out;
  }
  function sumSpices(s) {
    s = normSpices(s);
    return s[0] + s[1] + s[2] + s[3];
  }
  function spiceValue(s) {
    s = normSpices(s);
    return s[0] * 1 + s[1] * 2 + s[2] * 3 + s[3] * 4;
  }
  function canAfford(caravan, cost, mult) {
    var m = mult == null ? 1 : mult;
    if (m < 1) return false;
    for (var i = 0; i < 4; i++) {
      if ((caravan[i] || 0) < (cost[i] || 0) * m) return false;
    }
    return true;
  }
  function maxTradeTimes(caravan, card) {
    if (!card || card.kind !== 'trade') return 0;
    var best = 99;
    var any = false;
    for (var i = 0; i < 4; i++) {
      var need = card.from[i] || 0;
      if (need > 0) {
        any = true;
        best = Math.min(best, Math.floor((caravan[i] || 0) / need));
      }
    }
    return any ? best : 0;
  }
  function addSpices(a, b, mult) {
    var m = mult == null ? 1 : mult;
    var out = [0, 0, 0, 0];
    for (var i = 0; i < 4; i++) out[i] = (a[i] || 0) + (b[i] || 0) * m;
    return out;
  }
  function subSpices(a, b, mult) {
    var m = mult == null ? 1 : mult;
    var out = [0, 0, 0, 0];
    for (var i = 0; i < 4; i++) out[i] = (a[i] || 0) - (b[i] || 0) * m;
    return out;
  }
  function formatSpicesText(s) {
    s = normSpices(s);
    var parts = [];
    for (var i = 0; i < 4; i++) {
      if (s[i] > 0) parts.push(SPICE_INFO[i].icon + s[i]);
    }
    return parts.join(' ');
  }
  function cardSummary(card) {
    if (!card) return '';
    if (card.kind === 'produce') return '採集 ' + formatSpicesText(card.gain);
    if (card.kind === 'upgrade') return '升級 ×' + (card.steps || 2);
    if (card.kind === 'trade') return formatSpicesText(card.from) + ' → ' + formatSpicesText(card.to);
    return '';
  }

  function shuffle(arr, rng) {
    var rand = rng || Math.random;
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function toArray(x) {
    if (Array.isArray(x)) return x;
    if (x && typeof x === 'object') {
      return Object.keys(x)
        .sort(function (a, b) { return Number(a) - Number(b); })
        .map(function (k) { return x[k]; });
    }
    return [];
  }

  function targetClaimsFor(n) {
    return n <= 3 ? 6 : 5;
  }

  function startingCaravanFor(seatIdx) {
    if (seatIdx === 0) return [3, 0, 0, 0];
    if (seatIdx === 1 || seatIdx === 2) return [4, 0, 0, 0];
    return [3, 1, 0, 0];
  }

  function normalizeSettings(settings) {
    settings = settings || {};
    return {
      maxPlayers: Math.min(5, Math.max(2, Number(settings.maxPlayers) || 5))
    };
  }

  function buildMerchantDeck(rng) {
    var deck = MERCHANT_DEFS.map(function (d, idx) {
      var c = { id: 'm-' + (idx + 1), kind: d.kind };
      if (d.gain) c.gain = d.gain.slice();
      if (d.steps) c.steps = d.steps;
      if (d.from) c.from = d.from.slice();
      if (d.to) c.to = d.to.slice();
      return c;
    });
    return shuffle(deck, rng);
  }

  function buildPointDeck(rng) {
    var deck = POINT_DEFS.map(function (d, idx) {
      return { id: 'p-' + (idx + 1), pts: d.pts, cost: d.cost.slice() };
    });
    return shuffle(deck, rng);
  }

  function starterCards(uid) {
    return [
      { id: 's-prod-' + uid, kind: 'produce', gain: [2, 0, 0, 0], starter: true },
      { id: 's-upg-' + uid,  kind: 'upgrade', steps: 2, starter: true }
    ];
  }

  function playerByUid(state, uid) {
    return (state.players || []).filter(function (p) { return p.uid === uid; })[0] || null;
  }

  function coinForPointSlot(state, pointIndex) {
    var g = state.goldCoins || 0;
    var s = state.silverCoins || 0;
    if (pointIndex === 0) {
      if (g > 0) return 'gold';
      if (s > 0) return 'silver';
      return null;
    }
    if (pointIndex === 1) {
      if (g > 0 && s > 0) return 'silver';
      return null;
    }
    return null;
  }

  function scoreBreakdown(player) {
    var cardPts = (player.claims || []).reduce(function (acc, c) { return acc + (c.pts || 0); }, 0);
    var goldPts = (player.goldCoins || 0) * 3;
    var silverPts = (player.silverCoins || 0) * 1;
    var car = normSpices(player.caravan);
    var spicePts = car[1] + car[2] + car[3]; // 紅、綠、啡每粒 +1 分，黃 0 分
    return {
      cardPts: cardPts,
      goldPts: goldPts,
      silverPts: silverPts,
      spicePts: spicePts,
      total: cardPts + goldPts + silverPts + spicePts
    };
  }

  function createGame(players, settings, rng) {
    var opts = {};
    if (players && !Array.isArray(players)) {
      opts = players;
      players = opts.players;
      settings = opts.settings;
      rng = opts.rng;
    }
    players = (players || []).slice(0, 5);
    if (players.length < 2) throw new Error('至少要 2 位玩家');
    var mDeck = opts.merchantDeck ? clone(opts.merchantDeck) : buildMerchantDeck(rng);
    var pDeck = opts.pointDeck ? clone(opts.pointDeck) : buildPointDeck(rng);
    var market = [];
    for (var i = 0; i < MARKET_SIZE && mDeck.length; i++) {
      market.push({ card: mDeck.shift(), spices: zeroSpices() });
    }
    var pointRow = [];
    for (var j = 0; j < POINT_SIZE && pDeck.length; j++) {
      pointRow.push(pDeck.shift());
    }
    var state = {
      version: VERSION,
      phase: 'playing', // 'playing' | 'gameEnd'
      settings: normalizeSettings(settings),
      targetClaims: targetClaimsFor(players.length),
      goldCoins: players.length * 2,
      silverCoins: players.length * 2,
      market: market,
      merchantDeck: mDeck,
      pointRow: pointRow,
      pointDeck: pDeck,
      players: players.map(function (p, idx) {
        return {
          uid: p.uid,
          name: p.name || '',
          isBot: !!p.isBot,
          caravan: startingCaravanFor(idx),
          hand: starterCards(p.uid),
          played: [],
          claims: [],
          goldCoins: 0,
          silverCoins: 0
        };
      }),
      order: players.map(function (p) { return p.uid; }),
      turnIndex: 0,
      turnUid: players[0].uid,
      turnCount: 0,
      finalRound: false,
      triggeredBy: null,
      pendingDiscard: null, // { uid, excess }
      winner: null,
      lastAction: null
    };
    return state;
  }

  function normalizeState(state) {
    if (!state) return state;
    state.order = toArray(state.order);
    state.merchantDeck = toArray(state.merchantDeck);
    state.pointDeck = toArray(state.pointDeck);
    state.pointRow = toArray(state.pointRow).map(function (p) {
      p.cost = normSpices(p.cost);
      return p;
    });
    state.market = toArray(state.market).map(function (slot) {
      slot = slot || {};
      slot.spices = normSpices(slot.spices);
      if (slot.card) {
        if (slot.card.gain) slot.card.gain = normSpices(slot.card.gain);
        if (slot.card.from) slot.card.from = normSpices(slot.card.from);
        if (slot.card.to) slot.card.to = normSpices(slot.card.to);
      }
      return slot;
    });
    state.players = toArray(state.players).map(function (p) {
      p.isBot = !!p.isBot;
      p.caravan = normSpices(p.caravan);
      p.hand = toArray(p.hand).map(normCard);
      p.played = toArray(p.played).map(normCard);
      p.claims = toArray(p.claims).map(function (c) { c.cost = normSpices(c.cost); return c; });
      p.goldCoins = Number(p.goldCoins) || 0;
      p.silverCoins = Number(p.silverCoins) || 0;
      return p;
    });
    if (state.winner === undefined) state.winner = null;
    if (state.pendingDiscard === undefined) state.pendingDiscard = null;
    state.finalRound = !!state.finalRound;
    return state;
  }

  function normCard(c) {
    if (!c) return c;
    if (c.gain) c.gain = normSpices(c.gain);
    if (c.from) c.from = normSpices(c.from);
    if (c.to) c.to = normSpices(c.to);
    return c;
  }

  function fail(error) { return { ok: false, error: error }; }

  function advanceTurn(next) {
    next.turnCount = (next.turnCount || 0) + 1;
    var nextIdx = (next.turnIndex + 1) % next.order.length;
    if (next.finalRound && nextIdx === 0) {
      // 全體完成同等回合，終局結算！
      next.phase = 'gameEnd';
      next.turnIndex = 0;
      next.turnUid = null;
      var bestUid = next.order[0];
      var bestScore = -1;
      // 同分則後手勝（>=）
      next.order.forEach(function (u) {
        var pl = playerByUid(next, u);
        var sc = scoreBreakdown(pl).total;
        if (sc >= bestScore) {
          bestScore = sc;
          bestUid = u;
        }
      });
      next.winner = bestUid;
      return;
    }
    next.turnIndex = nextIdx;
    next.turnUid = next.order[nextIdx];
  }

  function finishOrTrim(next, player) {
    var total = sumSpices(player.caravan);
    if (total > CARAVAN_MAX) {
      next.pendingDiscard = { uid: player.uid, excess: total - CARAVAN_MAX };
    } else {
      next.pendingDiscard = null;
      advanceTurn(next);
    }
  }

  function applyAction(state, action) {
    if (!state || !action || !action.type) return fail('無效動作');
    var next = normalizeState(clone(state));
    if (next.phase !== 'playing') return fail('呢局已經結束咗');
    if (action.uid !== next.turnUid) return fail('未輪到你呀');

    var player = playerByUid(next, action.uid);
    if (!player) return fail('搵唔到玩家');
    var ts = action.ts || Date.now();

    // 若處於超載丟棄狀態，只接受 trim
    if (next.pendingDiscard) {
      if (action.type !== 'trim') return fail('車隊超載！請先丟棄多出嘅 ' + next.pendingDiscard.excess + ' 粒香料');
      var drop = normSpices(action.drop);
      if (sumSpices(drop) !== next.pendingDiscard.excess) {
        return fail('要啱啱好丟棄 ' + next.pendingDiscard.excess + ' 粒香料');
      }
      if (!canAfford(player.caravan, drop, 1)) return fail('你冇咁多呢種香料可以丟');
      player.caravan = subSpices(player.caravan, drop, 1);
      next.pendingDiscard = null;
      next.lastAction = {
        type: 'trim', uid: player.uid, drop: drop, ts: ts
      };
      advanceTurn(next);
      return { ok: true, state: next };
    }

    if (action.type === 'rest') {
      if (!player.played.length) return fail('已打出區冇牌，唔使休息');
      var count = player.played.length;
      player.hand = player.hand.concat(player.played);
      player.played = [];
      next.lastAction = { type: 'rest', uid: player.uid, count: count, ts: ts };
      advanceTurn(next);
      return { ok: true, state: next };
    }

    if (action.type === 'play') {
      var cIdx = -1;
      for (var i = 0; i < player.hand.length; i++) {
        if (player.hand[i].id === action.cardId) { cIdx = i; break; }
      }
      if (cIdx === -1) return fail('你手上冇呢張商人牌');
      var card = player.hand[cIdx];

      if (card.kind === 'produce') {
        player.caravan = addSpices(player.caravan, card.gain, 1);
        player.hand.splice(cIdx, 1);
        player.played.push(card);
        next.lastAction = { type: 'play', uid: player.uid, card: clone(card), ts: ts };
        finishOrTrim(next, player);
        return { ok: true, state: next };
      }

      if (card.kind === 'upgrade') {
        var ups = Array.isArray(action.upgrades) ? action.upgrades : [];
        var maxSteps = card.steps || 2;
        if (ups.length > maxSteps) return fail('最多只可以升級 ' + maxSteps + ' 次');
        var tmp = player.caravan.slice();
        for (var u = 0; u < ups.length; u++) {
          var tier = Number(ups[u]);
          if (tier !== 0 && tier !== 1 && tier !== 2) return fail('只可以升級黃／紅／綠香料');
          if (tmp[tier] < 1) return fail('你冇足夠嘅' + SPICE_INFO[tier].name + '可以升級');
          tmp[tier] -= 1;
          tmp[tier + 1] += 1;
        }
        player.caravan = tmp;
        player.hand.splice(cIdx, 1);
        player.played.push(card);
        next.lastAction = { type: 'play', uid: player.uid, card: clone(card), upgrades: ups.slice(), ts: ts };
        advanceTurn(next); // 升級唔會增加總數
        return { ok: true, state: next };
      }

      if (card.kind === 'trade') {
        var times = Math.max(1, Math.floor(Number(action.times) || 1));
        if (!canAfford(player.caravan, card.from, times)) return fail('香料唔夠完成呢次交易');
        player.caravan = subSpices(player.caravan, card.from, times);
        player.caravan = addSpices(player.caravan, card.to, times);
        player.hand.splice(cIdx, 1);
        player.played.push(card);
        next.lastAction = { type: 'play', uid: player.uid, card: clone(card), times: times, ts: ts };
        finishOrTrim(next, player);
        return { ok: true, state: next };
      }
      return fail('未知牌種');
    }

    if (action.type === 'acquire') {
      var mIdx = Math.floor(Number(action.marketIndex));
      if (isNaN(mIdx) || mIdx < 0 || mIdx >= next.market.length) return fail('搵唔到嗰張市集牌');
      var payList = Array.isArray(action.paySpices) ? action.paySpices : [];
      if (payList.length !== mIdx) {
        return fail('買第 ' + (mIdx + 1) + ' 張牌要喺前面放 ' + mIdx + ' 粒香料');
      }
      var payCounts = zeroSpices();
      for (var k = 0; k < mIdx; k++) {
        var pt = Number(payList[k]);
        if (pt !== 0 && pt !== 1 && pt !== 2 && pt !== 3) return fail('香料選擇無效');
        payCounts[pt] += 1;
      }
      if (!canAfford(player.caravan, payCounts, 1)) return fail('香料唔夠支付過路費');

      // 扣過路香料並放到前面各張市集牌上
      player.caravan = subSpices(player.caravan, payCounts, 1);
      for (var k2 = 0; k2 < mIdx; k2++) {
        next.market[k2].spices[Number(payList[k2])] += 1;
      }
      // 攞走目標市集牌同埋上面累積嘅所有香料
      var boughtSlot = next.market.splice(mIdx, 1)[0];
      var bonus = normSpices(boughtSlot.spices);
      player.caravan = addSpices(player.caravan, bonus, 1);
      player.hand.push(boughtSlot.card);
      if (next.merchantDeck.length > 0) {
        next.market.push({ card: next.merchantDeck.shift(), spices: zeroSpices() });
      }
      next.lastAction = {
        type: 'acquire', uid: player.uid, card: clone(boughtSlot.card),
        marketIndex: mIdx, bonus: bonus, ts: ts
      };
      finishOrTrim(next, player);
      return { ok: true, state: next };
    }

    if (action.type === 'claim') {
      var pIdx = Math.floor(Number(action.pointIndex));
      if (isNaN(pIdx) || pIdx < 0 || pIdx >= next.pointRow.length) return fail('搵唔到嗰張訂單牌');
      var pCard = next.pointRow[pIdx];
      if (!canAfford(player.caravan, pCard.cost, 1)) return fail('香料未齊，交付唔到呢張訂單');

      player.caravan = subSpices(player.caravan, pCard.cost, 1);
      var coin = coinForPointSlot(next, pIdx);
      if (coin === 'gold') {
        next.goldCoins -= 1;
        player.goldCoins += 1;
      } else if (coin === 'silver') {
        next.silverCoins -= 1;
        player.silverCoins += 1;
      }
      next.pointRow.splice(pIdx, 1);
      player.claims.push(pCard);
      if (next.pointDeck.length > 0) {
        next.pointRow.push(next.pointDeck.shift());
      }
      var triggered = false;
      if (!next.finalRound && player.claims.length >= next.targetClaims) {
        next.finalRound = true;
        next.triggeredBy = player.uid;
        triggered = true;
      }
      next.lastAction = {
        type: 'claim', uid: player.uid, pointCard: clone(pCard),
        coin: coin, triggeredFinal: triggered, ts: ts
      };
      advanceTurn(next);
      return { ok: true, state: next };
    }

    return fail('未知動作：' + action.type);
  }

  /* 公開視圖（Spice Road 全桌資訊公開，手牌數量與牌面皆可對照） */
  function publicView(state) {
    var s = normalizeState(clone(state));
    return {
      version: s.version,
      phase: s.phase,
      targetClaims: s.targetClaims,
      goldCoins: s.goldCoins,
      silverCoins: s.silverCoins,
      market: s.market,
      merchantDeckCount: s.merchantDeck.length,
      pointRow: s.pointRow,
      pointDeckCount: s.pointDeck.length,
      order: s.order,
      turnIndex: s.turnIndex,
      turnUid: s.turnUid,
      turnCount: s.turnCount,
      finalRound: s.finalRound,
      triggeredBy: s.triggeredBy,
      pendingDiscard: s.pendingDiscard,
      winner: s.winner,
      lastAction: s.lastAction,
      players: s.players.map(function (p) {
        var bd = scoreBreakdown(p);
        return {
          uid: p.uid,
          name: p.name,
          isBot: p.isBot,
          caravan: p.caravan,
          handCount: p.hand.length,
          playedCount: p.played.length,
          claims: p.claims,
          claimCount: p.claims.length,
          goldCoins: p.goldCoins,
          silverCoins: p.silverCoins,
          score: bd.total,
          breakdown: bd
        };
      })
    };
  }

  function privateHands(state) {
    var out = {};
    (state.players || []).forEach(function (p) {
      out[p.uid] = { hand: clone(p.hand || []), played: clone(p.played || []) };
    });
    return out;
  }

  /* ---------- 智能電腦對手 AI ---------- */
  function caravanDeficit(caravan, cost) {
    var lack = 0;
    for (var i = 0; i < 4; i++) {
      var diff = (cost[i] || 0) - (caravan[i] || 0);
      if (diff > 0) lack += diff * (i + 1);
    }
    return lack;
  }
  function closestOrderScore(caravan, pointRow) {
    var best = -999;
    pointRow.forEach(function (pc, idx) {
      var lack = caravanDeficit(caravan, pc.cost);
      var bonus = idx === 0 ? 3 : (idx === 1 ? 1 : 0);
      var sc = (pc.pts + bonus) * 1.4 - lack * 3.2;
      if (sc > best) best = sc;
    });
    return best;
  }
  function pickCheapestSpices(caravan, count) {
    var tmp = caravan.slice();
    var out = [];
    for (var n = 0; n < count; n++) {
      var picked = -1;
      for (var t = 0; t < 4; t++) {
        if (tmp[t] > 0) { picked = t; tmp[t]--; break; }
      }
      if (picked === -1) return null;
      out.push(picked);
    }
    return out;
  }
  function bestUpgrades(caravan, steps, pointRow) {
    var tmp = caravan.slice();
    var ups = [];
    for (var s = 0; s < steps; s++) {
      var bestTier = -1;
      var bestVal = -9999;
      for (var t = 0; t < 3; t++) {
        if (tmp[t] < 1) continue;
        tmp[t]--; tmp[t + 1]++;
        var v = closestOrderScore(tmp, pointRow) + spiceValue(tmp) * 0.4;
        tmp[t + 1]--; tmp[t]++;
        if (v > bestVal) { bestVal = v; bestTier = t; }
      }
      if (bestTier === -1) break;
      tmp[bestTier]--; tmp[bestTier + 1]++;
      ups.push(bestTier);
    }
    return ups;
  }

  function aiAction(state, uid) {
    var s = normalizeState(clone(state));
    if (s.phase !== 'playing' || s.turnUid !== uid) return null;
    var me = playerByUid(s, uid);
    if (!me) return null;

    // 0. 若超載，丟最平（黃色優先）
    if (s.pendingDiscard && s.pendingDiscard.uid === uid) {
      var dropArr = pickCheapestSpices(me.caravan, s.pendingDiscard.excess);
      var drop = zeroSpices();
      (dropArr || []).forEach(function (t) { drop[t]++; });
      return { type: 'trim', uid: uid, drop: drop };
    }

    // 1. 優先交付負擔得起嘅最高分（連金銀幣）訂單牌！
    var bestClaim = -1, bestClaimVal = -1;
    s.pointRow.forEach(function (pc, idx) {
      if (!canAfford(me.caravan, pc.cost, 1)) return;
      var coin = coinForPointSlot(s, idx);
      var val = pc.pts + (coin === 'gold' ? 3 : coin === 'silver' ? 1 : 0);
      if (val > bestClaimVal) { bestClaimVal = val; bestClaim = idx; }
    });
    if (bestClaim !== -1) {
      return { type: 'claim', uid: uid, pointIndex: bestClaim };
    }

    var curTotal = sumSpices(me.caravan);
    var curOrderSc = closestOrderScore(me.caravan, s.pointRow);
    var bestAct = null;
    var bestScore = -9999;

    // 2. 評估打出每張手牌
    me.hand.forEach(function (card) {
      if (card.kind === 'produce') {
        var after = addSpices(me.caravan, card.gain, 1);
        var waste = Math.max(0, sumSpices(after) - CARAVAN_MAX);
        var gainVal = spiceValue(card.gain) - waste * 1.1;
        var sc = gainVal * 2.2 + (closestOrderScore(after, s.pointRow) - curOrderSc);
        if (sc > bestScore) {
          bestScore = sc;
          bestAct = { type: 'play', uid: uid, cardId: card.id };
        }
      } else if (card.kind === 'upgrade') {
        var ups = bestUpgrades(me.caravan, card.steps || 2, s.pointRow);
        if (ups.length > 0) {
          var afterU = me.caravan.slice();
          ups.forEach(function (t) { afterU[t]--; afterU[t + 1]++; });
          var scU = ups.length * 2.4 + (closestOrderScore(afterU, s.pointRow) - curOrderSc);
          if (scU > bestScore) {
            bestScore = scU;
            bestAct = { type: 'play', uid: uid, cardId: card.id, upgrades: ups };
          }
        }
      } else if (card.kind === 'trade') {
        var maxT = maxTradeTimes(me.caravan, card);
        for (var t = 1; t <= Math.min(maxT, 3); t++) {
          var afterT = addSpices(subSpices(me.caravan, card.from, t), card.to, t);
          var wasteT = Math.max(0, sumSpices(afterT) - CARAVAN_MAX);
          var netVal = (spiceValue(card.to) - spiceValue(card.from)) * t - wasteT * 1.2;
          var scT = netVal * 2.1 + (closestOrderScore(afterT, s.pointRow) - curOrderSc) * 1.15;
          if (scT > bestScore) {
            bestScore = scT;
            bestAct = { type: 'play', uid: uid, cardId: card.id, times: t };
          }
        }
      }
    });

    // 3. 評估買市集牌（早中期積極建引擎，上限約 7 張商人牌）
    var totalCards = me.hand.length + me.played.length;
    if (totalCards < 8 && !s.finalRound) {
      s.market.forEach(function (slot, idx) {
        if (idx > 2 || idx > curTotal) return;
        var pay = idx === 0 ? [] : pickCheapestSpices(me.caravan, idx);
        if (!pay) return;
        var c = slot.card;
        var bonusVal = spiceValue(slot.spices);
        var cardPower = c.kind === 'produce' ? spiceValue(c.gain) * 1.55
          : (c.kind === 'upgrade' ? (c.steps || 2) * 2.0
            : Math.max(1.5, (spiceValue(c.to) - spiceValue(c.from)) * 1.6 + 2.2));
        var earlyBoost = totalCards < 5 ? 3.2 : 0.8;
        var scM = cardPower + bonusVal * 1.4 + earlyBoost - idx * 2.4;
        if (scM > bestScore) {
          bestScore = scM;
          bestAct = { type: 'acquire', uid: uid, marketIndex: idx, paySpices: pay };
        }
      });
    }

    // 4. 若手牌冇好動作或已打出 >= 2 張且分數低，紮營休息收牌
    if (me.played.length > 0 && (!bestAct || bestScore < 1.2)) {
      return { type: 'rest', uid: uid };
    }
    if (bestAct) return bestAct;
    if (me.played.length > 0) return { type: 'rest', uid: uid };
    if (s.market.length > 0) return { type: 'acquire', uid: uid, marketIndex: 0, paySpices: [] };
    return null;
  }

  var api = {
    VERSION: VERSION,
    CARAVAN_MAX: CARAVAN_MAX,
    MARKET_SIZE: MARKET_SIZE,
    POINT_SIZE: POINT_SIZE,
    SPICE_INFO: SPICE_INFO,
    zeroSpices: zeroSpices,
    normSpices: normSpices,
    sumSpices: sumSpices,
    spiceValue: spiceValue,
    canAfford: canAfford,
    maxTradeTimes: maxTradeTimes,
    addSpices: addSpices,
    subSpices: subSpices,
    formatSpicesText: formatSpicesText,
    cardSummary: cardSummary,
    targetClaimsFor: targetClaimsFor,
    coinForPointSlot: coinForPointSlot,
    scoreBreakdown: scoreBreakdown,
    normalizeSettings: normalizeSettings,
    normalizeState: normalizeState,
    createGame: createGame,
    applyAction: applyAction,
    publicView: publicView,
    privateHands: privateHands,
    aiAction: aiAction
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.SpiceRoadLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
