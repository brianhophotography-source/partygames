/* 豬豬泥巴戰（Mud Pig）純邏輯層 — 無 Firebase / DOM 依賴，可在瀏覽器與 Node 載入。
 * 牌表示：{ id, type }；type: mud|rain|barn|lock|rod|thunder|farmer
 * 豬表示：{ dirty, barn, locked, rod }（全部 boolean）
 * 狀態 state 為完整引擎狀態（只應存於房主端 / hostPrivate）。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態 } | { ok:false, error }
 * 不修改輸入 state（純函數，方便日後遷移伺服器裁判）。
 * action: { type:'play', uid, cardId, targetUid?, pigIndex? }
 *       | { type:'discard', uid, cardId }
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var HAND_SIZE = 3;

  /* 牌堆組成（共 54 張，泥巴最多） */
  var DECK_COUNTS = {
    mud: 21, rain: 4, barn: 9, lock: 4, rod: 4, thunder: 4, farmer: 8
  };

  var CARD_INFO = {
    mud:     { name: '泥巴澡', icon: '🟤', desc: '整污糟自己一隻乾淨豬', needsTarget: true,  targetSide: 'self' },
    rain:    { name: '落雨',   icon: '🌧️', desc: '洗淨全場冇入豬舍嘅污糟豬（包括自己）', needsTarget: false, targetSide: null },
    barn:    { name: '豬舍',   icon: '🏠', desc: '俾自己一隻未有豬舍嘅豬入舍避雨', needsTarget: true,  targetSide: 'self' },
    lock:    { name: '上鎖',   icon: '🔒', desc: '鎖自己已入舍嘅豬，農夫洗唔到', needsTarget: true,  targetSide: 'self' },
    rod:     { name: '避雷針', icon: '⚡', desc: '裝喺自己豬舍上面，打雷拆唔到', needsTarget: true,  targetSide: 'self' },
    thunder: { name: '打雷',   icon: '🌩️', desc: '拆人哋一間冇避雷針嘅豬舍', needsTarget: true,  targetSide: 'other' },
    farmer:  { name: '農夫',   icon: '👨‍🌾', desc: '洗乾淨人哋一隻污糟又冇上鎖嘅豬', needsTarget: true,  targetSide: 'other' }
  };
  var CARD_TYPES = Object.keys(CARD_INFO);

  function clone(x) {
    return JSON.parse(JSON.stringify(x));
  }

  function pigCountFor(playerCount) {
    if (playerCount <= 3) return 5;   // 2–3 人
    if (playerCount === 4) return 4;  // 4 人
    return 3;                          // 5–6 人
  }

  function buildDeck() {
    var deck = [];
    CARD_TYPES.forEach(function (type) {
      for (var i = 1; i <= DECK_COUNTS[type]; i++) {
        deck.push({ id: type + '-' + i, type: type });
      }
    });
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

  function normalizeSettings(settings) {
    settings = settings || {};
    return {
      maxPlayers: Math.min(6, Math.max(2, settings.maxPlayers || 6))
    };
  }

  function playerByUid(state, uid) {
    return (state.players || []).find(function (p) { return p.uid === uid; }) || null;
  }

  function dirtyCount(player) {
    return (player.pigs || []).filter(function (pig) { return pig.dirty; }).length;
  }

  function allDirty(player) {
    return player.pigs.length > 0 && player.pigs.every(function (pig) { return pig.dirty; });
  }

  function newPig() {
    return { dirty: false, barn: false, locked: false, rod: false };
  }

  /* createGame(players, settings?, rng?)
   * 亦接受 createGame({ players:[{uid,name}], settings, rng?, deck? })。
   * deck 可注入（測試用）：注入時不洗牌，按順序派牌（每人 3 張，順序派）。
   */
  function createGame(players, settings, rng) {
    var opts = {};
    if (players && !Array.isArray(players)) {
      opts = players;
      players = opts.players;
      settings = opts.settings;
      rng = opts.rng;
    }
    players = (players || []).slice(0, 6);
    if (players.length < 2) throw new Error('至少要 2 位玩家');
    var pigsEach = pigCountFor(players.length);
    var state = {
      version: VERSION,
      phase: 'playing',           // 'playing' | 'gameEnd'
      settings: normalizeSettings(settings),
      players: players.map(function (p) {
        var pigs = [];
        for (var i = 0; i < pigsEach; i++) pigs.push(newPig());
        return { uid: p.uid, name: p.name || '', pigs: pigs, hand: [], isBot: !!p.isBot };
      }),
      order: players.map(function (p) { return p.uid; }),
      turnUid: players[0].uid,
      deck: [],
      discardPile: [],
      winner: null,
      turnCount: 0,
      lastAction: null
    };
    var deck = opts.deck ? opts.deck.slice() : shuffle(buildDeck(), rng);
    state.players.forEach(function (p) { p.hand = deck.splice(0, HAND_SIZE); });
    state.deck = deck;
    return state;
  }

  /* 某張牌而家有咩合法目標。回傳 [{uid, pigIndex}]；
   * rain 無需目標，回傳 []（用 CARD_INFO.rain.needsTarget 區分）。
   * state 只需要 players[].pigs，所以公開快照（publicView）都用得，
   * 介面高亮目標同房主驗證共用同一套判定。 */
  function legalTargets(state, uid, cardType) {
    var me = playerByUid(state, uid);
    if (!me || !CARD_INFO[cardType]) return [];
    var out = [];
    function collect(owner, pred) {
      (owner.pigs || []).forEach(function (pig, idx) {
        if (pred(pig)) out.push({ uid: owner.uid, pigIndex: idx });
      });
    }
    if (cardType === 'mud') {
      collect(me, function (pig) { return !pig.dirty; });
    } else if (cardType === 'barn') {
      collect(me, function (pig) { return !pig.barn; });
    } else if (cardType === 'lock') {
      collect(me, function (pig) { return pig.barn && !pig.locked; });
    } else if (cardType === 'rod') {
      collect(me, function (pig) { return pig.barn && !pig.rod; });
    } else if (cardType === 'thunder') {
      state.players.forEach(function (p) {
        if (p.uid === uid) return;
        collect(p, function (pig) { return pig.barn && !pig.rod; });
      });
    } else if (cardType === 'farmer') {
      state.players.forEach(function (p) {
        if (p.uid === uid) return;
        collect(p, function (pig) { return pig.dirty && !pig.locked; });
      });
    }
    return out; // rain: []
  }

  /* 呢張牌而家出唔出得（rain 永遠出得；其餘要有合法目標） */
  function canPlayCard(state, uid, cardType) {
    if (!CARD_INFO[cardType]) return false;
    if (!CARD_INFO[cardType].needsTarget) return true;
    return legalTargets(state, uid, cardType).length > 0;
  }

  /* 列出某玩家所有合法出牌動作（唔計棄牌），畀模擬／提示用 */
  function legalPlayActions(state, uid) {
    var me = playerByUid(state, uid);
    if (!me || state.phase !== 'playing' || state.turnUid !== uid) return [];
    var out = [];
    me.hand.forEach(function (card) {
      if (!CARD_INFO[card.type].needsTarget) {
        out.push({ type: 'play', uid: uid, cardId: card.id });
      } else {
        legalTargets(state, uid, card.type).forEach(function (t) {
          out.push({
            type: 'play', uid: uid, cardId: card.id,
            targetUid: t.uid, pigIndex: t.pigIndex
          });
        });
      }
    });
    return out;
  }

  /* 牌堆耗盡：棄牌堆重洗成新牌堆。啱啱打出嗰張未入棄牌堆，
   * 所以唔會即刻俾人抽返，棄牌堆頂亦保留係啱啱打出嗰張。 */
  function reshuffleDeck(state, rng) {
    if (state.deck.length > 0) return state;
    state.deck = shuffle(state.discardPile, rng);
    state.discardPile = [];
    return state;
  }

  function drawOne(state, player, rng) {
    reshuffleDeck(state, rng);
    if (!state.deck.length) return false; // 牌堆+棄牌堆都無（極端情況，手牌少一張繼續）
    player.hand.push(state.deck.shift());
    return true;
  }

  function fail(error) { return { ok: false, error: error }; }

  function nextUid(state, fromUid) {
    var idx = state.order.indexOf(fromUid);
    return state.order[(idx + 1) % state.order.length];
  }

  /* 通訊層（如 Firebase）唔存空陣列，陣列亦可能變成數字鍵物件；
   * 狀態來回後補回缺失欄位、還原陣列。 */
  function toArray(x) {
    if (Array.isArray(x)) return x;
    if (x && typeof x === 'object') {
      return Object.keys(x)
        .sort(function (a, b) { return Number(a) - Number(b); })
        .map(function (k) { return x[k]; });
    }
    return [];
  }

  function normalizeState(state) {
    if (!state) return state;
    state.deck = toArray(state.deck);
    state.discardPile = toArray(state.discardPile);
    state.order = toArray(state.order);
    state.players = toArray(state.players);
    state.players.forEach(function (p) {
      p.isBot = !!p.isBot; // Firebase 會跌走 false，補回 boolean
      p.hand = toArray(p.hand);
      p.pigs = toArray(p.pigs).map(function (pig) {
        pig = pig || {};
        return {
          dirty: !!pig.dirty, barn: !!pig.barn,
          locked: !!pig.locked, rod: !!pig.rod
        };
      });
    });
    if (state.winner === undefined) state.winner = null;
    if (state.turnCount === undefined) state.turnCount = 0;
    return state;
  }

  function applyAction(state, action, rng) {
    if (!state || !action || !action.type) return fail('無效動作');
    if (action.type !== 'play' && action.type !== 'discard') {
      return fail('未知動作：' + action.type);
    }
    var next = normalizeState(clone(state));
    var ts = action.ts || null;

    if (next.phase !== 'playing') return fail('而家唔係進行中');
    var player = playerByUid(next, action.uid);
    if (!player) return fail('玩家不在局中');
    if (next.turnUid !== action.uid) return fail('未輪到你');

    var cardIdx = player.hand.findIndex(function (c) { return c.id === action.cardId; });
    if (cardIdx === -1) return fail('揀嘅牌唔喺你手上');
    var card = player.hand[cardIdx];
    var info = CARD_INFO[card.type];
    if (!info) return fail('未知牌種');

    var washed = 0;
    if (action.type === 'play') {
      if (info.needsTarget) {
        var targets = legalTargets(next, action.uid, card.type);
        var hit = targets.some(function (t) {
          return t.uid === action.targetUid && t.pigIndex === action.pigIndex;
        });
        if (!hit) return fail('呢隻豬唔係「' + info.name + '」嘅合法目標');
      }
      // 結算效果
      if (card.type === 'rain') {
        next.players.forEach(function (p) {
          p.pigs.forEach(function (pig) {
            if (pig.dirty && !pig.barn) { pig.dirty = false; washed++; }
          });
        });
      } else {
        var owner = playerByUid(next, action.targetUid);
        var pig = owner.pigs[action.pigIndex];
        if (card.type === 'mud') pig.dirty = true;
        else if (card.type === 'barn') pig.barn = true;
        else if (card.type === 'lock') pig.locked = true;
        else if (card.type === 'rod') pig.rod = true;
        else if (card.type === 'thunder') {
          // 拆舍：豬變露天（污糟/乾淨不變），鎖同避雷針一齊冇
          pig.barn = false;
          pig.locked = false;
          pig.rod = false;
        } else if (card.type === 'farmer') pig.dirty = false;
      }
    }

    // 牌離手；先抽牌補返（重洗唔包啱啱打出嗰張），再入棄牌堆做堆頂
    player.hand.splice(cardIdx, 1);

    var won = action.type === 'play' && card.type === 'mud' && allDirty(player);
    next.lastAction = {
      type: action.type,
      uid: action.uid,
      cardType: card.type,
      targetUid: info.needsTarget && action.type === 'play' ? action.targetUid : null,
      pigIndex: info.needsTarget && action.type === 'play' ? action.pigIndex : null,
      washed: card.type === 'rain' && action.type === 'play' ? washed : null,
      ts: ts
    };
    next.turnCount += 1;

    if (won) {
      // 即時判定勝利，唔使抽牌、唔使等回合完
      next.discardPile.push(card);
      next.phase = 'gameEnd';
      next.winner = action.uid;
      return { ok: true, state: next };
    }

    drawOne(next, player, rng);
    next.discardPile.push(card);
    next.turnUid = nextUid(next, action.uid);
    return { ok: true, state: next };
  }

  /* 公開快照：絕不含任何人手牌內容同牌堆順序；
   * 只放豬狀態／回合／棄牌堆頂／牌堆剩餘數／每人手牌張數。 */
  function publicView(state) {
    var top = state.discardPile.length
      ? state.discardPile[state.discardPile.length - 1] : null;
    return {
      version: VERSION,
      phase: state.phase,
      settings: clone(state.settings),
      turnUid: state.turnUid,
      turnCount: state.turnCount || 0,
      deckCount: state.deck.length,
      discardCount: state.discardPile.length,
      discardTop: top ? { type: top.type } : null,
      players: state.players.map(function (p) {
        return {
          uid: p.uid,
          name: p.name,
          isBot: !!p.isBot,
          handCount: p.hand ? p.hand.length : 0,
          dirtyCount: dirtyCount(p),
          pigs: clone(p.pigs)
        };
      }),
      winner: state.winner || null,
      lastAction: clone(state.lastAction)
    };
  }

  function privateHands(state) {
    var out = {};
    state.players.forEach(function (p) { out[p.uid] = clone(p.hand || []); });
    return out;
  }

  /* ---------- 電腦 AI（純函數，房主／單機 client 驅動） ----------
   * aiAction(state, uid, rng?) -> 合法 action（play 或 discard）| null
   * 評分原則：贏到即贏；優先搞領先／就快贏嘅對手（農夫洗、打雷拆鎖舍、
   * 落雨洗露天）；保護自己污糟豬（入舍＞上鎖＞避雷針，愈接近贏愈優先）；
   * 落雨計埋洗自己嘅代價，唔抵就棄牌換，唔會亂出。 */
  function progressOf(p) {
    return p.pigs.length ? dirtyCount(p) / p.pigs.length : 0;
  }
  function threatOf(p) {
    var d = dirtyCount(p), n = p.pigs.length;
    var t = progressOf(p) * 40;
    if (n && d === n - 1) t += 45;       // 差一隻就贏，最危險
    else if (n && d === n - 2) t += 15;
    return t;
  }
  function rainScore(state, me) {
    var own = 0, oppValue = 0;
    state.players.forEach(function (p) {
      p.pigs.forEach(function (pig) {
        if (!pig.dirty || pig.barn) return;
        if (p.uid === me.uid) own++;
        else oppValue += 26 + threatOf(p) * 0.7;
      });
    });
    if (!own && !oppValue) return -20;   // 洗唔到任何豬，唔好浪費
    return 8 + oppValue - own * (34 + progressOf(me) * 30);
  }
  function playScore(state, me, cardType, target) {
    var owner = target ? playerByUid(state, target.uid) : null;
    var pig = owner && target ? owner.pigs[target.pigIndex] : null;
    if (cardType === 'mud') {
      if (dirtyCount(me) === me.pigs.length - 1) return 1000; // 出咗即贏
      return 80 + (pig && pig.locked ? 14 : pig && pig.barn ? 9 : 0);
    }
    if (cardType === 'barn') {
      return pig.dirty ? 74 + progressOf(me) * 18 : 44;
    }
    if (cardType === 'lock') {
      return pig.dirty ? 76 + progressOf(me) * 14 : 38;
    }
    if (cardType === 'rod') {
      if (pig.dirty && pig.locked) return 72 + progressOf(me) * 12;
      return pig.dirty ? 50 : 30;
    }
    if (cardType === 'farmer') {
      // 入舍豬只有農夫洗到，優先；對手愈接近贏愈要搞佢
      return 58 + threatOf(owner) + (pig.barn ? 10 : 0);
    }
    if (cardType === 'thunder') {
      // 拆領先者保護污糟豬嘅舍，尤其上咗鎖嗰啲（拆完先洗得）
      return 42 + threatOf(owner) * 0.9 + (pig.dirty ? 16 : 0) + (pig.locked ? 16 : 0);
    }
    if (cardType === 'rain') return rainScore(state, me);
    return 0;
  }
  /* 呢張牌留住有幾有用（棄牌時棄最冇用嗰張；重複牌打折） */
  function cardUsefulness(state, me, cardType) {
    if (cardType === 'rain') return Math.max(0, rainScore(state, me));
    var targets = legalTargets(state, me.uid, cardType);
    if (!targets.length) return 0;
    var best = 0;
    targets.forEach(function (t) {
      best = Math.max(best, playScore(state, me, cardType, t));
    });
    return Math.min(best, 95);
  }
  function aiAction(state, uid, rng) {
    if (!state || state.phase !== 'playing' || state.turnUid !== uid) return null;
    var me = playerByUid(state, uid);
    if (!me || !me.hand || !me.hand.length) return null;
    var rand = rng || Math.random;
    var best = null, bestScore = -Infinity;
    legalPlayActions(state, uid).forEach(function (action) {
      var card = me.hand.find(function (c) { return c.id === action.cardId; });
      var target = action.targetUid
        ? { uid: action.targetUid, pigIndex: action.pigIndex } : null;
      var score = playScore(state, me, card.type, target) + rand() * 3;
      if (score > bestScore) { bestScore = score; best = action; }
    });
    var seen = {};
    me.hand.forEach(function (card) {
      seen[card.type] = (seen[card.type] || 0) + 1;
      var dupFactor = seen[card.type] === 1 ? 1 : seen[card.type] === 2 ? 0.55 : 0.3;
      var score = 34 - cardUsefulness(state, me, card.type) * dupFactor * 0.32 + rand() * 3;
      if (score > bestScore) {
        bestScore = score;
        best = { type: 'discard', uid: uid, cardId: card.id };
      }
    });
    return best;
  }

  var api = {
    VERSION: VERSION,
    HAND_SIZE: HAND_SIZE,
    DECK_COUNTS: DECK_COUNTS,
    CARD_INFO: CARD_INFO,
    CARD_TYPES: CARD_TYPES,
    pigCountFor: pigCountFor,
    buildDeck: buildDeck,
    shuffle: shuffle,
    normalizeSettings: normalizeSettings,
    createGame: createGame,
    legalTargets: legalTargets,
    canPlayCard: canPlayCard,
    legalPlayActions: legalPlayActions,
    applyAction: applyAction,
    reshuffleDeck: reshuffleDeck,
    publicView: publicView,
    normalizeState: normalizeState,
    privateHands: privateHands,
    aiAction: aiAction,
    playerByUid: playerByUid,
    dirtyCount: dirtyCount,
    allDirty: allDirty
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.MudpigLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
