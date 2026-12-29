/* 茶餐廳風雲 Teahouse 純邏輯層 — 無 Firebase / DOM 依賴，可在瀏覽器與 Node 載入。
 * 政變式身份宣稱遊戲（原創包裝）：2–6 人，每人 2 張秘密身份，
 * 身份牌堆每角色 3 張共 15 張，起始 2 籌碼，最後生存者勝。
 *
 * 狀態 state 為完整引擎狀態（只應存於房主端 / hostPrivate）。
 * applyAction(state, action, rng?) -> { ok:true, state:新狀態 } | { ok:false, error }
 * 不修改輸入 state（純函數，方便日後遷移伺服器裁判）。
 *
 * 階段 stage 狀態機：
 *   chooseAction      行動者揀行動（+目標）
 *   challengeAction   宣稱角色行動的質疑窗口（其他在生玩家逐一表態）
 *   blockWindow       可擋行動的擋招窗口（合資格者宣稱擋招或唔擋）
 *   challengeBlock    擋招宣稱的質疑窗口
 *   chooseLose        某玩家揀公開邊張身份（只剩一張時自動，唔入呢個階段）
 *   chooseExchange    外賣員換牌：行動者由身份+抽到嘅牌揀保留
 *   gameEnd           最後生存者勝出
 *
 * 動作 action.type：
 *   'action'         { uid, action:'income'|'aid'|'coup'|'tax'|'assassinate'|'steal'|'exchange', targetUid? }
 *   'challenge'      { uid } 質疑當前宣稱（行動宣稱或擋招宣稱）
 *   'pass'           { uid } 質疑窗口唔質疑／擋招窗口唔擋
 *   'block'          { uid, claimRole } 宣稱擋招
 *   'chooseLose'     { uid, index } 揀失邊張身份（index 入自己 identities）
 *   'chooseExchange' { uid, keepIndexes:[...] } 揀保留邊啲（index 入 pool）
 *   'forceAdvance'   { uid } 房主強制推進（未表態當唔質疑/唔擋；揀身份隨機）
 */
(function (global) {
  'use strict';

  var VERSION = 1;

  var ROLES = {
    boss:    { id: 'boss',    name: '老闆',   emoji: '🧑‍🍳', desc: '宣稱老闆攞 3 籌碼；可擋街坊資助' },
    thug:    { id: 'thug',    name: '打手',   emoji: '🥊',   desc: '付 3 籌碼暗殺一人（師奶可擋）' },
    clerk:   { id: 'clerk',   name: '伙計',   emoji: '🧾',   desc: '偷目標 2 籌碼；可擋偷竊' },
    courier: { id: 'courier', name: '外賣員', emoji: '🛵',   desc: '抽 2 張身份牌換牌；可擋偷竊' },
    auntie:  { id: 'auntie',  name: '師奶',   emoji: '👜',   desc: '可擋暗殺' }
  };
  var ROLE_IDS = ['boss', 'thug', 'clerk', 'courier', 'auntie'];

  /* claim: 宣稱角色（null=通用行動，唔可質疑）；cost: 即付籌碼（唔退）；
   * needsTarget；blockClaims: 可擋宣稱角色（null=不可擋）；
   * blockers: 'any' 任何其他在生玩家 / 'target' 只有目標。 */
  var ACTIONS = {
    income:      { id: 'income',      name: '攞 1 籌碼',   claim: null,      cost: 0, needsTarget: false, blockClaims: null,               blockers: null,     desc: '通用，攞 1 籌碼，不可擋不可質疑' },
    aid:         { id: 'aid',         name: '街坊資助',    claim: null,      cost: 0, needsTarget: false, blockClaims: ['boss'],           blockers: 'any',    desc: '通用，攞 2 籌碼，老闆可擋' },
    coup:        { id: 'coup',        name: '趕人',        claim: null,      cost: 7, needsTarget: true,  blockClaims: null,               blockers: null,     desc: '付 7 籌碼趕走一人（失一身份），不可擋不可質疑' },
    tax:         { id: 'tax',         name: '老闆收數',    claim: 'boss',    cost: 0, needsTarget: false, blockClaims: null,               blockers: null,     desc: '宣稱係老闆，攞 3 籌碼' },
    assassinate: { id: 'assassinate', name: '打手暗殺',    claim: 'thug',    cost: 3, needsTarget: true,  blockClaims: ['auntie'],         blockers: 'target', desc: '宣稱係打手，付 3 籌碼暗殺一人，師奶可擋' },
    steal:       { id: 'steal',       name: '伙計偷竊',    claim: 'clerk',   cost: 0, needsTarget: true,  blockClaims: ['clerk', 'courier'], blockers: 'target', desc: '宣稱係伙計，偷目標 2 籌碼，伙計/外賣員可擋' },
    exchange:    { id: 'exchange',    name: '外賣員換牌',  claim: 'courier', cost: 0, needsTarget: false, blockClaims: null,               blockers: null,     desc: '宣稱係外賣員，抽 2 張身份牌揀保留' }
  };

  function clone(x) {
    return x == null ? x : JSON.parse(JSON.stringify(x));
  }

  function shuffle(arr, rng) {
    var rand = rng || Math.random;
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  function buildDeck() {
    var deck = [];
    ROLE_IDS.forEach(function (r) { deck.push(r, r, r); });
    return deck;
  }

  function playerByUid(state, uid) {
    return (state.players || []).filter(function (p) { return p.uid === uid; })[0] || null;
  }

  function alivePlayers(state) {
    return state.players.filter(function (p) { return !p.eliminated; });
  }

  function roleName(role) {
    return ROLES[role] ? ROLES[role].name : String(role || '');
  }

  function logEvent(state, text) {
    state.log.push(text);
    if (state.log.length > 40) state.log = state.log.slice(-40);
    state.lastEvent = text;
  }

  /* createGame(players, settings, rng)
   * players: [{uid, name}] 2–6 人；settings: {hostUid?, deck?（測試注入，唔洗牌，
   * 按順序每人派 2 張，餘下為牌堆）}；亦接受 createGame({players,settings,rng,deck})。 */
  function createGame(players, settings, rng) {
    if (players && !Array.isArray(players) && typeof players === 'object') {
      var opts = players;
      settings = opts.settings || {};
      if (opts.deck && !settings.deck) settings = Object.assign({}, settings, { deck: opts.deck });
      rng = opts.rng;
      players = opts.players;
    }
    players = (players || []).slice(0, 6);
    settings = settings || {};
    if (players.length < 2) throw new Error('至少要 2 位玩家');
    var seen = {};
    players.forEach(function (p) {
      if (!p || !p.uid) throw new Error('玩家缺少 uid');
      if (seen[p.uid]) throw new Error('玩家 uid 重複');
      seen[p.uid] = true;
    });

    var deck = settings.deck ? settings.deck.slice() : shuffle(buildDeck(), rng);
    var state = {
      version: VERSION,
      phase: 'playing',
      stage: 'chooseAction',
      hostUid: settings.hostUid || players[0].uid,
      players: players.map(function (p) {
        return {
          uid: p.uid, name: p.name || '玩家', coins: 2,
          identities: deck.splice(0, 2), revealed: [], eliminated: false
        };
      }),
      order: players.map(function (p) { return p.uid; }),
      deck: deck,
      turnUid: players[0].uid,
      turnNumber: 1,
      pending: null,        // {actorUid, action, targetUid, claimRole, block, exchangeDrawn, exchangeKeepCount}
      waitingFor: [],       // 當前窗口未表態者
      responses: {},        // uid -> 'pass'（公開資訊）
      pendingLose: null,    // {uid, reason, next}
      winnerUid: null,
      log: [],
      lastEvent: null
    };
    logEvent(state, '開局！每人 2 張秘密身份、2 籌碼。輪到 ' + state.players[0].name + ' 行動。');
    return state;
  }

  /* Firebase 唔存空陣列/空物件/null，還原 hostPrivate 時補回。 */
  function normalizeState(state) {
    if (!state) return state;
    state.players = state.players || [];
    state.players.forEach(function (p) {
      p.identities = p.identities || [];
      p.revealed = p.revealed || [];
      p.coins = p.coins || 0;
      p.eliminated = !!p.eliminated;
    });
    state.order = state.order || state.players.map(function (p) { return p.uid; });
    state.deck = state.deck || [];
    state.waitingFor = state.waitingFor || [];
    state.responses = state.responses || {};
    state.log = state.log || [];
    state.pending = state.pending || null;
    if (state.pending) {
      state.pending.block = state.pending.block || null;
      state.pending.exchangeDrawn = state.pending.exchangeDrawn || [];
      state.pending.targetUid = state.pending.targetUid || null;
      state.pending.claimRole = state.pending.claimRole || null;
    }
    state.pendingLose = state.pendingLose || null;
    state.winnerUid = state.winnerUid || null;
    state.lastEvent = state.lastEvent || null;
    return state;
  }

  function fail(error) { return { ok: false, error: error }; }

  function checkWinner(state) {
    var alive = alivePlayers(state);
    if (alive.length === 1) {
      state.phase = 'gameEnd';
      state.stage = 'gameEnd';
      state.winnerUid = alive[0].uid;
      state.pending = null;
      state.pendingLose = null;
      state.waitingFor = [];
      state.responses = {};
      logEvent(state, '🏆 ' + alive[0].name + ' 係最後生存者，贏咗茶餐廳風雲！');
      return true;
    }
    return false;
  }

  function nextAliveUid(state, fromUid) {
    var idx = state.order.indexOf(fromUid);
    for (var step = 1; step <= state.order.length; step++) {
      var uid = state.order[(idx + step) % state.order.length];
      var p = playerByUid(state, uid);
      if (p && !p.eliminated) return uid;
    }
    return null;
  }

  function endTurn(state) {
    if (checkWinner(state)) return;
    var actorUid = state.pending ? state.pending.actorUid : state.turnUid;
    state.pending = null;
    state.pendingLose = null;
    state.waitingFor = [];
    state.responses = {};
    state.stage = 'chooseAction';
    state.turnUid = nextAliveUid(state, actorUid);
    state.turnNumber += 1;
    var next = playerByUid(state, state.turnUid);
    if (next) logEvent(state, '輪到 ' + next.name + ' 行動。');
  }

  /* 失一身份：公開該牌；失晒出局。回傳後由呼叫者決定續行。 */
  function applyLose(state, player, index, reason) {
    var role = player.identities.splice(index, 1)[0];
    player.revealed.push(role);
    var text = player.name + ' 失咗一張身份：' + roleName(role) + '（' + reason + '）';
    if (player.identities.length === 0) {
      player.eliminated = true;
      text += '，出局！';
    }
    logEvent(state, text);
  }

  /* 要求某玩家失身份：只剩一張自動失，否則入 chooseLose 等佢揀。
   * next: 失完之後嘅續行代號（見 continueAfterLose）。 */
  function requestLose(state, uid, reason, next, rng) {
    var player = playerByUid(state, uid);
    if (!player || player.eliminated || player.identities.length === 0) {
      continueAfterLose(state, next, rng);
      return;
    }
    if (player.identities.length === 1) {
      applyLose(state, player, 0, reason);
      continueAfterLose(state, next, rng);
      return;
    }
    state.pendingLose = { uid: uid, reason: reason, next: next };
    state.stage = 'chooseLose';
    state.waitingFor = [uid];
    state.responses = {};
    logEvent(state, '等 ' + player.name + ' 揀公開邊張身份（' + reason + '）。');
  }

  function continueAfterLose(state, next, rng) {
    state.pendingLose = null;
    if (checkWinner(state)) return;
    if (next === 'afterActionChallenge') {
      // 行動宣稱屬實，行動繼續：可擋就開擋招窗口，否則結算
      var meta = ACTIONS[state.pending.action];
      if (meta.blockClaims && blockEligible(state).length) {
        openBlockWindow(state);
      } else {
        resolveAction(state, rng);
      }
    } else if (next === 'resolveAction') {
      // 擋招被質疑穿，行動照行
      resolveAction(state, rng);
    } else {
      // 'endTurn'（趕人/暗殺目標失身份）或 'cancelEndTurn'（宣稱穿/擋招成功）
      endTurn(state);
    }
  }

  function blockEligible(state) {
    var pending = state.pending;
    var meta = ACTIONS[pending.action];
    if (!meta.blockClaims) return [];
    if (meta.blockers === 'target') {
      var target = playerByUid(state, pending.targetUid);
      return (target && !target.eliminated) ? [target.uid] : [];
    }
    return alivePlayers(state)
      .filter(function (p) { return p.uid !== pending.actorUid; })
      .map(function (p) { return p.uid; });
  }

  function openChallengeWindow(state, stage, claimerUid) {
    state.stage = stage;
    state.waitingFor = alivePlayers(state)
      .filter(function (p) { return p.uid !== claimerUid; })
      .map(function (p) { return p.uid; });
    state.responses = {};
  }

  function openBlockWindow(state) {
    state.stage = 'blockWindow';
    state.waitingFor = blockEligible(state);
    state.responses = {};
    var pending = state.pending;
    var actor = playerByUid(state, pending.actorUid);
    var names = state.waitingFor.map(function (u) { return playerByUid(state, u).name; }).join('、');
    logEvent(state, actor.name + ' 嘅「' + ACTIONS[pending.action].name + '」可以擋，等 ' + names + ' 表態擋唔擋。');
  }

  /* 宣稱者真有該角色：該牌洗返牌堆，抽一張新嘅（保持秘密）。 */
  function swapClaimedIdentity(state, player, role, rng) {
    var idx = player.identities.indexOf(role);
    if (idx === -1) return;
    player.identities.splice(idx, 1);
    state.deck.push(role);
    state.deck = shuffle(state.deck, rng);
    player.identities.push(state.deck.shift());
    logEvent(state, player.name + ' 真係有' + roleName(role) + '，將該牌洗返牌堆抽咗張新嘅。');
  }

  function describeAction(state, pending) {
    var actor = playerByUid(state, pending.actorUid);
    var target = pending.targetUid ? playerByUid(state, pending.targetUid) : null;
    var a = pending.action;
    if (a === 'income') return actor.name + ' 攞 1 籌碼';
    if (a === 'aid') return actor.name + ' 要街坊資助攞 2 籌碼';
    if (a === 'coup') return actor.name + ' 付 7 籌碼趕 ' + target.name + ' 走';
    if (a === 'tax') return actor.name + ' 宣稱係老闆，要攞 3 籌碼';
    if (a === 'assassinate') return actor.name + ' 宣稱係打手，付 3 籌碼暗殺 ' + target.name;
    if (a === 'steal') return actor.name + ' 宣稱係伙計，要偷 ' + target.name + ' 2 籌碼';
    if (a === 'exchange') return actor.name + ' 宣稱係外賣員，要抽 2 張身份牌換牌';
    return actor.name + ' 行動';
  }

  /* 結算行動效果（已過質疑/擋招，或本身不可質疑不可擋）。 */
  function resolveAction(state, rng) {
    var pending = state.pending;
    var actor = playerByUid(state, pending.actorUid);
    var target = pending.targetUid ? playerByUid(state, pending.targetUid) : null;
    var a = pending.action;

    if (!actor || actor.eliminated) { endTurn(state); return; }

    if (a === 'income') {
      actor.coins += 1;
      logEvent(state, actor.name + ' 攞咗 1 籌碼（現有 ' + actor.coins + '）。');
      endTurn(state);
    } else if (a === 'aid') {
      actor.coins += 2;
      logEvent(state, actor.name + ' 攞咗街坊資助 2 籌碼（現有 ' + actor.coins + '）。');
      endTurn(state);
    } else if (a === 'tax') {
      actor.coins += 3;
      logEvent(state, actor.name + ' 以老闆身份攞咗 3 籌碼（現有 ' + actor.coins + '）。');
      endTurn(state);
    } else if (a === 'steal') {
      if (!target || target.eliminated) {
        logEvent(state, '目標已出局，偷竊落空。');
      } else {
        var amount = Math.min(2, target.coins);
        target.coins -= amount;
        actor.coins += amount;
        logEvent(state, actor.name + ' 偷咗 ' + target.name + ' ' + amount + ' 籌碼。');
      }
      endTurn(state);
    } else if (a === 'assassinate') {
      if (!target || target.eliminated) {
        logEvent(state, '目標已出局，暗殺落空。');
        endTurn(state);
      } else {
        requestLose(state, target.uid, '被暗殺', 'endTurn', rng);
      }
    } else if (a === 'exchange') {
      pending.exchangeDrawn = state.deck.splice(0, 2);
      pending.exchangeKeepCount = actor.identities.length;
      state.stage = 'chooseExchange';
      state.waitingFor = [actor.uid];
      state.responses = {};
      logEvent(state, actor.name + ' 抽咗 2 張身份牌，等佢揀保留邊啲。');
    } else if (a === 'coup') {
      requestLose(state, target.uid, '被趕走', 'endTurn', rng);
    }
  }

  /* ---------- 各動作處理（state 為已 clone 嘅副本） ---------- */

  function doChooseAction(state, action, rng) {
    if (state.stage !== 'chooseAction') return '而家唔係揀行動階段';
    var actor = playerByUid(state, action.uid);
    if (!actor) return '玩家不在局中';
    if (actor.eliminated) return '你已出局';
    if (state.turnUid !== action.uid) return '未輪到你';
    var meta = ACTIONS[action.action];
    if (!meta) return '未知行動';
    if (actor.coins >= 10 && action.action !== 'coup') {
      return '你有 ' + actor.coins + ' 籌碼（≥10），必須揀「趕人」';
    }
    if (actor.coins < meta.cost) return '籌碼唔夠（要 ' + meta.cost + '，你有 ' + actor.coins + '）';
    var target = null;
    if (meta.needsTarget) {
      target = playerByUid(state, action.targetUid);
      if (!target) return '要揀目標';
      if (target.uid === actor.uid) return '唔可以揀自己做目標';
      if (target.eliminated) return '目標已出局';
    }

    actor.coins -= meta.cost; // 已付籌碼唔退（暗殺/趕人）
    state.pending = {
      actorUid: actor.uid,
      action: action.action,
      targetUid: target ? target.uid : null,
      claimRole: meta.claim,
      block: null,
      exchangeDrawn: [],
      exchangeKeepCount: 0
    };
    logEvent(state, describeAction(state, state.pending) + '。');

    if (meta.claim) {
      openChallengeWindow(state, 'challengeAction', actor.uid);
    } else if (meta.blockClaims) {
      openBlockWindow(state); // aid
    } else {
      resolveAction(state, rng); // income / coup
    }
    return null;
  }

  function doPass(state, action, rng) {
    if (['challengeAction', 'challengeBlock', 'blockWindow'].indexOf(state.stage) === -1) {
      return '而家無嘢要表態';
    }
    var idx = state.waitingFor.indexOf(action.uid);
    if (idx === -1) return '唔使你表態，或者你已經表咗態';
    state.waitingFor.splice(idx, 1);
    state.responses[action.uid] = 'pass';
    if (state.waitingFor.length) return null;

    // 全部表態完
    if (state.stage === 'challengeAction') {
      logEvent(state, '無人質疑，宣稱成立。');
      var meta = ACTIONS[state.pending.action];
      if (meta.blockClaims && blockEligible(state).length) openBlockWindow(state);
      else resolveAction(state, rng);
    } else if (state.stage === 'challengeBlock') {
      logEvent(state, '無人質疑擋招，擋招成功，行動取消。');
      endTurn(state);
    } else { // blockWindow
      logEvent(state, '無人擋招，行動照行。');
      resolveAction(state, rng);
    }
    return null;
  }

  function doChallenge(state, action, rng) {
    if (state.stage !== 'challengeAction' && state.stage !== 'challengeBlock') {
      return '而家無宣稱可以質疑';
    }
    if (state.waitingFor.indexOf(action.uid) === -1) {
      return '唔使你表態，或者你已經表咗態';
    }
    var challenger = playerByUid(state, action.uid);
    var isBlock = state.stage === 'challengeBlock';
    var claimerUid = isBlock ? state.pending.block.blockerUid : state.pending.actorUid;
    var claimRole = isBlock ? state.pending.block.claimRole : state.pending.claimRole;
    var claimer = playerByUid(state, claimerUid);
    logEvent(state, challenger.name + ' 質疑 ' + claimer.name + ' 唔係' + roleName(claimRole) + '！');

    if (claimer.identities.indexOf(claimRole) !== -1) {
      // 宣稱屬實：質疑者失身份，宣稱者換新牌
      swapClaimedIdentity(state, claimer, claimRole, rng);
      requestLose(state, challenger.uid, '質疑錯咗',
        isBlock ? 'cancelEndTurn' : 'afterActionChallenge', rng);
    } else {
      // 講大話：宣稱者失身份
      logEvent(state, claimer.name + ' 冇' + roleName(claimRole) + '，講大話！');
      requestLose(state, claimer.uid, '宣稱被質疑穿',
        isBlock ? 'resolveAction' : 'cancelEndTurn', rng);
    }
    return null;
  }

  function doBlock(state, action) {
    if (state.stage !== 'blockWindow') return '而家唔係擋招窗口';
    if (state.waitingFor.indexOf(action.uid) === -1) return '你唔可以擋呢招';
    var meta = ACTIONS[state.pending.action];
    var claimRole = action.claimRole || meta.blockClaims[0];
    if (meta.blockClaims.indexOf(claimRole) === -1) {
      return roleName(claimRole) + ' 擋唔到呢招';
    }
    var blocker = playerByUid(state, action.uid);
    state.pending.block = { blockerUid: blocker.uid, claimRole: claimRole };
    logEvent(state, blocker.name + ' 宣稱係' + roleName(claimRole) + '，擋招！');
    openChallengeWindow(state, 'challengeBlock', blocker.uid);
    return null;
  }

  function doChooseLose(state, action, rng) {
    if (state.stage !== 'chooseLose' || !state.pendingLose) return '而家唔使揀失身份';
    if (state.pendingLose.uid !== action.uid) return '唔係你揀';
    var player = playerByUid(state, action.uid);
    var index = action.index;
    if (typeof index !== 'number' && action.role) index = player.identities.indexOf(action.role);
    if (typeof index !== 'number' || index < 0 || index >= player.identities.length) {
      return '揀嘅身份唔啱';
    }
    var next = state.pendingLose.next;
    var reason = state.pendingLose.reason;
    applyLose(state, player, index, reason);
    continueAfterLose(state, next, rng);
    return null;
  }

  function doChooseExchange(state, action, rng) {
    if (state.stage !== 'chooseExchange' || !state.pending) return '而家唔係換牌階段';
    if (state.pending.actorUid !== action.uid) return '唔係你換牌';
    var actor = playerByUid(state, action.uid);
    var pool = actor.identities.concat(state.pending.exchangeDrawn);
    var keep = action.keepIndexes;
    if (!Array.isArray(keep) || keep.length !== state.pending.exchangeKeepCount) {
      return '要保留 ' + state.pending.exchangeKeepCount + ' 張';
    }
    var seen = {};
    for (var i = 0; i < keep.length; i++) {
      if (typeof keep[i] !== 'number' || keep[i] < 0 || keep[i] >= pool.length || seen[keep[i]]) {
        return '揀嘅牌唔啱';
      }
      seen[keep[i]] = true;
    }
    var kept = [], returned = [];
    pool.forEach(function (role, idx) {
      (seen[idx] ? kept : returned).push(role);
    });
    actor.identities = kept;
    state.deck = shuffle(state.deck.concat(returned), rng);
    state.pending.exchangeDrawn = [];
    logEvent(state, actor.name + ' 換完牌，保留 ' + kept.length + ' 張身份。');
    endTurn(state);
    return null;
  }

  /* 房主強制推進：窗口未表態當唔質疑/唔擋；揀身份/換牌隨機揀；
   * 行動者唔郁就當佢攞 1 籌碼（≥10 籌碼就隨機趕一人）。 */
  function doForceAdvance(state, action, rng) {
    if (state.hostUid && action.uid !== state.hostUid) return '只有房主可以強制推進';
    var rand = rng || Math.random;
    logEvent(state, '房主強制推進。');

    if (state.stage === 'challengeAction' || state.stage === 'challengeBlock' ||
        state.stage === 'blockWindow') {
      state.waitingFor.slice().forEach(function (uid) { state.responses[uid] = 'pass'; });
      state.waitingFor = [];
      // 借 doPass 嘅收尾邏輯：模擬最後一人 pass 前先補返 waitingFor
      // （直接按階段推進，避免重覆表態檢查）
      if (state.stage === 'challengeAction') {
        var meta = ACTIONS[state.pending.action];
        if (meta.blockClaims && blockEligible(state).length) openBlockWindow(state);
        else resolveAction(state, rng);
      } else if (state.stage === 'challengeBlock') {
        logEvent(state, '擋招成功，行動取消。');
        endTurn(state);
      } else {
        resolveAction(state, rng);
      }
      return null;
    }
    if (state.stage === 'chooseLose' && state.pendingLose) {
      var loser = playerByUid(state, state.pendingLose.uid);
      var index = Math.floor(rand() * loser.identities.length);
      logEvent(state, '房主強制隨機幫 ' + loser.name + ' 揀失身份。');
      return doChooseLose(state, { uid: loser.uid, index: index }, rng);
    }
    if (state.stage === 'chooseExchange' && state.pending) {
      var actor = playerByUid(state, state.pending.actorUid);
      var poolSize = actor.identities.length + state.pending.exchangeDrawn.length;
      var indexes = shuffle(
        Array.apply(null, { length: poolSize }).map(function (_, i) { return i; }), rng);
      logEvent(state, '房主強制隨機幫 ' + actor.name + ' 揀保留身份。');
      return doChooseExchange(state, {
        uid: actor.uid,
        keepIndexes: indexes.slice(0, state.pending.exchangeKeepCount)
      }, rng);
    }
    if (state.stage === 'chooseAction') {
      var turnPlayer = playerByUid(state, state.turnUid);
      if (turnPlayer.coins >= 10) {
        var targets = alivePlayers(state).filter(function (p) { return p.uid !== turnPlayer.uid; });
        var target = targets[Math.floor(rand() * targets.length)];
        logEvent(state, '房主強制：' + turnPlayer.name + ' 籌碼 ≥10，隨機趕人。');
        return doChooseAction(state,
          { uid: turnPlayer.uid, action: 'coup', targetUid: target.uid }, rng);
      }
      logEvent(state, '房主強制：' + turnPlayer.name + ' 攞 1 籌碼。');
      return doChooseAction(state, { uid: turnPlayer.uid, action: 'income' }, rng);
    }
    return '而家無嘢可以強制推進';
  }

  function applyAction(state, action, rng) {
    if (!state || !action || !action.type) return fail('動作唔完整');
    var next = normalizeState(clone(state));
    if (next.phase === 'gameEnd') return fail('已經完局');
    var err = null;
    var type = action.type;
    if (ACTIONS[type]) { // 容許直接用行動名做 type
      err = doChooseAction(next, Object.assign({}, action, { action: type }), rng);
    } else if (type === 'action') {
      err = doChooseAction(next, action, rng);
    } else if (type === 'pass') {
      err = doPass(next, action, rng);
    } else if (type === 'challenge') {
      err = doChallenge(next, action, rng);
    } else if (type === 'block') {
      err = doBlock(next, action);
    } else if (type === 'chooseLose') {
      err = doChooseLose(next, action, rng);
    } else if (type === 'chooseExchange') {
      err = doChooseExchange(next, action, rng);
    } else if (type === 'forceAdvance') {
      err = doForceAdvance(next, action, rng);
    } else {
      return fail('未知動作：' + type);
    }
    if (err) return fail(err);
    return { ok: true, state: next };
  }

  /* 公開快照：只有籌碼、已失公開身份、當前宣稱/階段、邊個未表態。
   * 絕不含未失身份、牌堆內容、換牌抽到嘅牌。 */
  function publicView(state) {
    var pending = null;
    if (state.pending) {
      pending = {
        actorUid: state.pending.actorUid,
        action: state.pending.action,
        targetUid: state.pending.targetUid || null,
        claimRole: state.pending.claimRole || null,
        block: state.pending.block ? {
          blockerUid: state.pending.block.blockerUid,
          claimRole: state.pending.block.claimRole
        } : null,
        description: describeAction(state, state.pending)
      };
    }
    return {
      version: VERSION,
      phase: state.phase,
      stage: state.stage,
      hostUid: state.hostUid,
      turnUid: state.turnUid,
      turnNumber: state.turnNumber,
      deckCount: state.deck.length,
      players: state.players.map(function (p) {
        return {
          uid: p.uid, name: p.name, coins: p.coins,
          revealed: p.revealed.slice(),
          identityCount: p.identities.length,
          eliminated: p.eliminated
        };
      }),
      pending: pending,
      waitingFor: (state.waitingFor || []).slice(),
      responses: clone(state.responses || {}),
      pendingLose: state.pendingLose ? {
        uid: state.pendingLose.uid, reason: state.pendingLose.reason
      } : null,
      winnerUid: state.winnerUid || null,
      log: (state.log || []).slice(-12),
      lastEvent: state.lastEvent || null
    };
  }

  /* 每人私人資料（只寫入 private/{uid}）：自己身份；
   * 換牌階段行動者另有 exchangePool（現有身份+抽到嘅）同保留數。 */
  function privateData(state) {
    var out = {};
    state.players.forEach(function (p) {
      var entry = { identities: p.identities.slice(), exchangePool: null, exchangeKeepCount: 0 };
      if (state.stage === 'chooseExchange' && state.pending &&
          state.pending.actorUid === p.uid) {
        entry.exchangePool = p.identities.concat(state.pending.exchangeDrawn || []);
        entry.exchangeKeepCount = state.pending.exchangeKeepCount;
      }
      out[p.uid] = entry;
    });
    return out;
  }

  var api = {
    VERSION: VERSION,
    ROLES: ROLES,
    ROLE_IDS: ROLE_IDS,
    ACTIONS: ACTIONS,
    buildDeck: buildDeck,
    shuffle: shuffle,
    createGame: createGame,
    applyAction: applyAction,
    publicView: publicView,
    privateData: privateData,
    normalizeState: normalizeState,
    playerByUid: playerByUid,
    alivePlayers: alivePlayers,
    roleName: roleName
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.TeahouseLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
