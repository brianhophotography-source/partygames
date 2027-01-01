/* ============================================================
   玫瑰情書（Love Letter / Classic 2–4p + Premium 5–8p）純規則與 AI 引擎
   零 DOM / Firebase 依賴，同時支援瀏覽器（window.LL7）同 Node.js 測試。
   ============================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LL7 = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var K_ORDER = ['G', 'P', 'B', 'H', 'R', 'K', 'C', 'S'];
  var PREM_ORDER = ['J', 'A', 'G', 'P', 'D', 'B', 'E', 'H', 'Y', 'R', 'T', 'K', 'L', 'C', 'Q', 'S', 'I'];

  var CARD = {
    G: { r: 1, n: '護衛', en: 'GUARD', e: '⚔️', copy: 5, target: 1, guess: 1, txt: '指認一位對手手牌（不可猜護衛），猜中即退場' },
    P: { r: 2, n: '神父', en: 'PRIEST', e: '📖', copy: 2, target: 1, txt: '拉開絲絨簾幕，靜靜窺探一位對手嘅手牌' },
    B: { r: 3, n: '男爵', en: 'BARON', e: '⚖️', copy: 2, target: 1, txt: '與對手暗中對峙比大細，較小者退場（同點無事）' },
    H: { r: 4, n: '侍女', en: 'HANDMAID', e: '🛡️', copy: 2, txt: '金盾護體，至下回合前任何人都唔可以指認你' },
    R: { r: 5, n: '王子', en: 'PRINCE', e: '👑', copy: 2, target: 1, self: 1, txt: '命一人棄牌重抽（可指自己）；棄到公主即退場' },
    K: { r: 6, n: '國王', en: 'KING', e: '🤝', copy: 1, target: 1, txt: '與一位對手私下交換手牌' },
    C: { r: 7, n: '伯爵夫人', en: 'COUNTESS', e: '💃', copy: 1, txt: '手上同時有國王或王子時，必須派佢登場' },
    S: { r: 8, n: '公主', en: 'PRINCESS', e: '🌹', copy: 1, txt: '絕不可派出（或被迫棄掉），否則即時退場' },
    J: { r: 0, n: '小丑', en: 'JESTER', e: '🃏', copy: 1, prem: 1, target: 1, txt: '押注一位對手：佢贏呢局，你都 +1 心' },
    A: { r: 0, n: '刺客', en: 'ASSASSIN', e: '🗡️', copy: 1, prem: 1, txt: '被動：揸住時俾護衛揀中，護衛玩家反而退場，你抽新牌' },
    D: { r: 2, n: '樞機', en: 'CARDINAL', e: '🔑', copy: 2, prem: 1, multi: 2, self: 1, txt: '揀兩位玩家交換手牌，再私下偷睇其中一位（可揀少過兩位）' },
    E: { r: 3, n: '男爵夫人', en: 'BARONESS', e: '🔭', copy: 2, prem: 1, multi: 2, txt: '私下偷睇 1–2 位對手手牌' },
    Y: { r: 4, n: '奉承者', en: 'SYCOPHANT', e: '🎭', copy: 2, prem: 1, target: 1, self: 1, txt: '指定一位玩家：下一張揀人嘅牌必須包括佢（可指自己）' },
    T: { r: 5, n: '伯爵', en: 'COUNT', e: '🕰️', copy: 2, prem: 1, txt: '喺棄牌堆時，燭盡比大細你手牌 +1（兩個 +2）' },
    L: { r: 6, n: '警長', en: 'CONSTABLE', e: '⭐', copy: 1, prem: 1, txt: '喺棄牌堆而你退場，+1 心' },
    Q: { r: 7, n: '太后', en: 'DOWAGER QUEEN', e: '👑', copy: 1, prem: 1, target: 1, txt: '同對手暗中比大細，大嗰個退場（反男爵）' },
    I: { r: 9, n: '主教', en: 'BISHOP', e: '⛪', copy: 1, prem: 1, target: 1, guess: 1, txt: '猜對手點數（不可猜 1），猜中 +1 心；結算輸俾公主' }
  };

  var RANK_KEY = {};
  var RANK_KEYS = {};
  PREM_ORDER.forEach(function (k) {
    var r = CARD[k].r;
    (RANK_KEYS[r] = RANK_KEYS[r] || []).push(k);
    if (!RANK_KEY[r] || K_ORDER.indexOf(k) >= 0) RANK_KEY[r] = k;
  });

  function rankNames(r) {
    return (RANK_KEYS[r] || []).map(function (k) { return CARD[k].n; }).join('／');
  }

  function guessRanks(prem) {
    return prem ? [0, 2, 3, 4, 5, 6, 7, 8, 9] : [2, 3, 4, 5, 6, 7, 8];
  }

  function totalCopies(k, premium) {
    if (!CARD[k]) return 0;
    if (!premium && CARD[k].prem) return 0;
    return CARD[k].copy + (premium && k === 'G' ? 3 : 0);
  }

  function buildDeck(premium) {
    var d = [], j, n, k, order = premium ? PREM_ORDER : K_ORDER;
    for (j = 0; j < order.length; j++) {
      k = order[j];
      var copies = totalCopies(k, premium);
      for (n = 0; n < copies; n++) d.push({ id: k + '#' + n, k: k });
    }
    return d;
  }

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function findP(st, u) {
    for (var i = 0; i < st.players.length; i++) if (st.players[i].uid === u) return st.players[i];
    return null;
  }

  function aliveList(st) {
    return st.players.filter(function (p) { return p.alive; });
  }

  function pushLog(st, txt) {
    st.log.unshift(txt);
    if (st.log.length > 12) st.log.length = 12;
  }

  function drawFor(st, u) {
    var p = findP(st, u);
    if (p && p.hand.length < 2 && st.deck.length) p.hand.push(st.deck.pop());
  }

  function targetTokens(n) {
    if (n >= 5) return 4; /* Premium 多人版目標 4 心 */
    if (n <= 2) return 7;
    if (n === 3) return 5;
    return 4;
  }

  function clearMemFor(st, targetUid) {
    if (!st || !st.botMem || !targetUid) return;
    Object.keys(st.botMem).forEach(function (bUid) {
      if (st.botMem[bUid]) delete st.botMem[bUid][targetUid];
    });
  }

  function rememberPeek(st, botUid, targetUid, cardKey) {
    if (!st || !botUid || !targetUid || !cardKey) return;
    var bp = findP(st, botUid);
    if (!bp || !bp.bot) return;
    st.botMem = st.botMem || {};
    st.botMem[botUid] = st.botMem[botUid] || {};
    st.botMem[botUid][targetUid] = cardKey;
  }

  function newGame(players) {
    return {
      gameId: 'g_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
      phase: 'playing', round: 0, turn: '', deck: [], burn: [], burnUp: [], log: [], result: null, winner: '',
      premium: players.length >= 5, jesterBets: {}, sycophant: '', pendingBishop: null, instantWinner: '',
      lastEvent: null, lastWinFx: null, botMem: {}, target: targetTokens(players.length),
      players: players.map(function (p) {
        return { uid: p.uid, name: p.name, bot: !!p.bot, tokens: 0, alive: true, protect: false, hand: [], disc: [] };
      })
    };
  }

  function startRound(st, firstUid) {
    st.round++;
    st.phase = 'playing'; st.result = null; st.winner = ''; st.burn = []; st.burnUp = []; st.log = []; st.endLogged = false;
    st.lastEvent = null;
    st.botMem = {};
    st.players.forEach(function (p) { p.hand = []; p.disc = []; p.alive = true; p.protect = false; });
    st.peeks = {};
    st.premium = st.players.length >= 5; st.target = targetTokens(st.players.length);
    st.jesterBets = {}; st.sycophant = ''; st.pendingBishop = null; st.instantWinner = '';
    st.deck = shuffle(buildDeck(st.premium));
    st.players.forEach(function (p) { if (st.deck.length) p.hand.push(st.deck.pop()); });
    if (st.deck.length) st.burn.push(st.deck.pop());
    if (st.players.length === 2) {
      for (var i = 0; i < 3; i++) { if (st.deck.length) st.burnUp.push(st.deck.pop()); }
    }
    var first = firstUid || st.players[0].uid;
    st.turn = first;
    drawFor(st, first);
    var fp = findP(st, first);
    pushLog(st, '🏰 第 ' + st.round + ' 局啟幕 · ' + (fp ? fp.name : '貴族') + ' 率先進殿');
  }

  function awardHeart(st, p, why) {
    p.tokens++;
    pushLog(st, '🌹 ' + p.name + ' +1 心（' + why + '）· 現有 ' + p.tokens + '/' + st.target);
    if (st.premium && p.tokens >= st.target && !st.instantWinner) st.instantWinner = p.uid;
  }

  function eliminate(st, p, why) {
    if (!p.alive) return;
    var constableInDisc = st.premium && p.disc.some(function (c) { return c.k === 'L'; });
    p.alive = false;
    p.disc = p.disc.concat(p.hand);
    p.hand = [];
    clearMemFor(st, p.uid);
    pushLog(st, '💔 ' + p.name + ' 退場（' + why + '）');
    if (constableInDisc) awardHeart(st, p, '警長喺棄牌堆守候');
  }

  function effRank(st, p) {
    var k = p.hand[0] ? p.hand[0].k : '';
    var base = (k === 'S') ? 10 : (k === 'I') ? 9 : (CARD[k] ? CARD[k].r : 0); /* 主教 9 點但結算輸俾公主 */
    var bonus = st.premium ? p.disc.filter(function (c) { return c.k === 'T'; }).length : 0;
    return base + bonus;
  }

  function endRound(st, winnerUid, reason) {
    if (st.phase !== 'playing') return;
    var winners = winnerUid ? [winnerUid] : [];
    if (!winners.length) {
      var bestR = -1, bestSum = -1;
      aliveList(st).forEach(function (p) {
        var r = effRank(st, p);
        var sum = p.disc.reduce(function (a, c) { return a + CARD[c.k].r; }, 0);
        if (r > bestR || (r === bestR && sum > bestSum)) { bestR = r; bestSum = sum; winners = [p.uid]; }
        else if (r === bestR && sum === bestSum) { winners.push(p.uid); }
      });
    }
    winners.forEach(function (u) { var w = findP(st, u); if (w) w.tokens++; });
    if (st.premium && st.jesterBets) {
      Object.keys(st.jesterBets).forEach(function (bettor) {
        if (winners.indexOf(st.jesterBets[bettor]) >= 0 && winners.indexOf(bettor) < 0) {
          var bp = findP(st, bettor); if (bp) awardHeart(st, bp, '小丑押中贏家');
        }
      });
    }
    st.result = {
      winner: winners[0] || '', winners: winners, reason: reason || '',
      reveal: st.players.map(function (p) {
        return { uid: p.uid, name: p.name, k: (p.hand[0] ? p.hand[0].k : ''), alive: p.alive, tokens: p.tokens };
      })
    };
    st.lastWinFx = { ts: Date.now(), winnerUid: winners[0] || '', round: st.round };
    st.phase = 'roundEnd';
    winners.forEach(function (u) { pushLog(st, '💌 ' + nameOf(st, u) + ' 成功送出火漆情書上高塔 +1 🌹'); });
    var champ = st.players.filter(function (p) { return p.tokens >= st.target; }).map(function (p) { return p.uid; });
    if (champ.length) {
      st.phase = 'gameEnd'; st.winner = champ[0]; st.winners = champ;
      pushLog(st, '👑 ' + champ.map(function (u) { return nameOf(st, u); }).join('、') + ' 贏得高塔公主芳心！');
    }
  }

  function nextAliveUid(st, u) {
    var idx = -1, i;
    for (i = 0; i < st.players.length; i++) if (st.players[i].uid === u) { idx = i; break; }
    if (idx < 0) return '';
    for (i = 1; i <= st.players.length; i++) {
      var p = st.players[(idx + i) % st.players.length];
      if (p.alive) return p.uid;
    }
    return '';
  }

  function endTurn(st) {
    if (st.phase !== 'playing') return;
    var alive = aliveList(st);
    if (alive.length <= 1) { endRound(st, alive.length ? alive[0].uid : '', '最後生還'); return; }
    if (st.deck.length === 0) { endRound(st, '', '殘燭已盡，手牌最大者送出情書'); return; }
    var nx = nextAliveUid(st, st.turn);
    if (!nx) { endRound(st, '', ''); return; }
    var np = findP(st, nx);
    np.protect = false;
    st.turn = nx;
    drawFor(st, nx);
  }

  function validTargets(st, u, card) {
    return st.players.filter(function (p) {
      if (!p.alive) return false;
      if (p.uid === u) return !!card.self;
      if (p.protect) return false;
      return true;
    }).map(function (p) { return { uid: p.uid, name: p.name, self: p.uid === u }; });
  }

  function forcedTarget(st, u, card) {
    if (!st.premium || !st.sycophant) return '';
    var f = findP(st, st.sycophant);
    if (!f || !f.alive) return '';
    if (f.uid === u) return card.self ? f.uid : '';
    if (f.protect) return '';
    return f.uid;
  }

  function applyPlay(st, u, act) {
    if (st.phase !== 'playing') return { ok: false, err: '而家唔係出牌時間' };
    if (st.pendingBishop) return { ok: false, err: '等緊被主教猜中嘅玩家決定棄唔棄牌' };
    if (st.turn !== u) return { ok: false, err: '未輪到你' };
    var p = findP(st, u);
    if (!p || !p.alive) return { ok: false, err: '你今局已經退場' };
    var idx = -1, i;
    for (i = 0; i < p.hand.length; i++) if (p.hand[i].id === act.cardId) { idx = i; break; }
    if (idx < 0) return { ok: false, err: '手上冇呢張牌' };
    var card = p.hand[idx], d = CARD[card.k];

    var hasC = false, hasKR = false;
    p.hand.forEach(function (c) { if (c.k === 'C') hasC = true; if (c.k === 'K' || c.k === 'R') hasKR = true; });
    if (hasC && hasKR && card.k !== 'C') return { ok: false, err: '同時有伯爵夫人與國王／王子，必須派伯爵夫人登場' };

    var chooses = !!(d.target || d.multi);
    var forced = chooses ? forcedTarget(st, u, d) : '';
    var tgt = null, tgts = [];
    if (d.multi) {
      var raw = Array.isArray(act.targets) ? act.targets : (act.target ? [act.target] : []);
      var seen = {};
      raw.forEach(function (tu) { if (tu && !seen[tu]) { seen[tu] = 1; tgts.push(tu); } });
      if (tgts.length > d.multi) return { ok: false, err: '最多揀 ' + d.multi + ' 位' };
      for (i = 0; i < tgts.length; i++) {
        var tp = findP(st, tgts[i]);
        if (!tp || !tp.alive) return { ok: false, err: '對象唔喺場上' };
        if (tp.uid === u && !d.self) return { ok: false, err: '呢位人物唔可以指自己' };
        if (tp.uid !== u && tp.protect) return { ok: false, err: tp.name + ' 有侍女金盾護體' };
      }
      if (forced && tgts.indexOf(forced) < 0) return { ok: false, err: '奉承者指定：今次必須包括 ' + nameOf(st, forced) };
      tgt = tgts.length ? findP(st, tgts[0]) : null;
    } else if (d.target) {
      if (!act.target) {
        if (validTargets(st, u, d).length) return { ok: false, err: '請揀一位對象' };
        p.hand.splice(idx, 1); p.disc.push(card);
        clearMemFor(st, u);
        st.lastEvent = { ts: Date.now(), kind: card.k, actorUid: u, actorName: p.name, targetUid: '', targetName: '', noEffect: true };
        pushLog(st, p.name + ' 化身' + d.n + '，但全場受護，未生效果');
        if (forced) st.sycophant = '';
        if (aliveList(st).length <= 1) endRound(st, aliveList(st)[0].uid, '最後生還'); else endTurn(st);
        return { ok: true };
      }
      tgt = findP(st, act.target);
      if (!tgt || !tgt.alive) return { ok: false, err: '對象唔喺場上' };
      if (tgt.uid === u && !d.self) return { ok: false, err: '呢位人物唔可以指自己' };
      if (tgt.uid !== u && tgt.protect) return { ok: false, err: tgt.name + ' 有侍女金盾護體' };
      if (forced && tgt.uid !== forced) return { ok: false, err: '奉承者指定：今次必須揀 ' + nameOf(st, forced) };
      tgts = [tgt.uid];
    }
    var guess = -1;
    if (d.guess) {
      guess = parseInt(act.guess, 10);
      if (isNaN(guess) || guessRanks(st.premium).indexOf(guess) < 0) return { ok: false, err: '請揀指認點數（不可猜 1）' };
    }
    if (chooses && forced) st.sycophant = '';

    var tgtRoleBefore = tgt && tgt.disc.length ? tgt.disc[tgt.disc.length - 1].k : 'SUITOR';
    p.hand.splice(idx, 1);
    p.disc.push(card);
    clearMemFor(st, u);

    var evTxt = '', evMeta = {
      ts: Date.now(), kind: card.k, actorUid: u, actorName: p.name,
      targetUid: tgt ? tgt.uid : '', targetName: tgt ? tgt.name : '', targetRole: tgtRoleBefore,
      targetUids: tgts.slice(), guess: guess, hit: false, elimUid: '', baronLoser: ''
    };

    if (card.k === 'G') {
      if (st.premium && tgt.hand[0] && tgt.hand[0].k === 'A') {
        evMeta.hit = false; evMeta.assassin = true; evMeta.elimUid = p.uid;
        evTxt = '🗡️ ' + p.name + ' 護衛指認 ' + tgt.name + '，點知撞正刺客！護衛玩家反而退場';
        var assassinCard = tgt.hand.splice(0, 1)[0];
        tgt.disc.push(assassinCard);
        clearMemFor(st, tgt.uid);
        if (st.deck.length) tgt.hand.push(st.deck.pop());
        else if (st.burn && st.burn.length) tgt.hand.push(st.burn.pop());
        eliminate(st, p, '護衛撞正刺客');
      } else {
        var hit = (tgt.hand[0] && CARD[tgt.hand[0].k].r === guess);
        evMeta.hit = hit;
        evTxt = '⚔️ ' + p.name + ' 化身護衛指認 ' + tgt.name + ' 為「' + guess + ' ' + rankNames(guess) + '」';
        if (hit) { evMeta.elimUid = tgt.uid; eliminate(st, tgt, '被護衛識破為' + CARD[tgt.hand[0].k].n); evTxt += ' → 一擊識破！'; }
        else evTxt += ' → 估錯了';
      }
    } else if (card.k === 'I') {
      var bHit = (tgt.hand[0] && CARD[tgt.hand[0].k].r === guess);
      evMeta.hit = bHit;
      evTxt = '⛪ ' + p.name + ' 化身主教，猜 ' + tgt.name + ' 係「' + guess + ' ' + rankNames(guess) + '」';
      if (bHit) {
        evTxt += ' → 猜中！';
        awardHeart(st, p, '主教猜中');
        if (!st.instantWinner) st.pendingBishop = { uid: tgt.uid, actorUid: u };
      } else evTxt += ' → 猜唔中';
    } else if (card.k === 'P') {
      evTxt = '📖 ' + p.name + ' 化身神父，拉簾窺探 ' + tgt.name + ' 嘅秘密';
      st.peeks = st.peeks || {};
      var pkKey = tgt.hand[0] ? tgt.hand[0].k : '';
      st.peeks[u] = { name: tgt.name, k: pkKey, ts: Date.now() };
      rememberPeek(st, u, tgt.uid, pkKey);
    } else if (card.k === 'E') {
      evTxt = '🔭 ' + p.name + ' 化身男爵夫人，私下偷睇 ' + (tgts.map(function (tu) { return nameOf(st, tu); }).join('、') || '（無人可睇）');
      st.peeks = st.peeks || {};
      st.peeks[u] = {
        list: tgts.map(function (tu) {
          var tp2 = findP(st, tu);
          var ek = tp2.hand[0] ? tp2.hand[0].k : '';
          rememberPeek(st, u, tu, ek);
          return { name: tp2.name, k: ek };
        }),
        ts: Date.now()
      };
    } else if (card.k === 'D') {
      evTxt = '🔑 ' + p.name + ' 化身樞機';
      if (tgts.length === 2) {
        var pa = findP(st, tgts[0]), pb = findP(st, tgts[1]);
        var tmpH = pa.hand.slice(); pa.hand = pb.hand.slice(); pb.hand = tmpH;
        clearMemFor(st, pa.uid); clearMemFor(st, pb.uid);
        evTxt += '，令 ' + pa.name + ' 同 ' + pb.name + ' 交換手牌';
      } else if (tgts.length === 1) {
        evTxt += '，只揀咗 ' + nameOf(st, tgts[0]) + '（無交換）';
      } else evTxt += '，無人可揀';
      var peekUid = (act.peekTarget && tgts.indexOf(act.peekTarget) >= 0) ? act.peekTarget : (tgts[0] || '');
      if (peekUid) {
        var pp = findP(st, peekUid);
        var dk = pp.hand[0] ? pp.hand[0].k : '';
        st.peeks = st.peeks || {};
        st.peeks[u] = { name: pp.name, k: dk, ts: Date.now() };
        rememberPeek(st, u, peekUid, dk);
        evTxt += '，再私下偷睇其中一位';
      }
    } else if (card.k === 'B' || card.k === 'Q') {
      var mr = CARD[p.hand[0] ? p.hand[0].k : 'S'].r, tr = CARD[tgt.hand[0] ? tgt.hand[0].k : 'S'].r;
      var dowager = (card.k === 'Q');
      evTxt = (dowager ? '👑 ' : '⚖️ ') + p.name + ' 化身' + d.n + '，與 ' + tgt.name + ' 暗中比大細' + (dowager ? '（大者退場）' : '');
      var loser = null;
      if (mr !== tr) loser = dowager ? (mr > tr ? p : tgt) : (mr > tr ? tgt : p);
      if (loser) { evMeta.baronLoser = loser.uid; evMeta.elimUid = loser.uid; eliminate(st, loser, d.n + '比大細落敗'); }
      else {
        evTxt += '（平手，無事）';
        /* 平手代表對方手牌點數同自己一樣：電腦可記低 */
        if (p.hand[0] && tgt.hand[0]) {
          rememberPeek(st, p.uid, tgt.uid, tgt.hand[0].k);
          rememberPeek(st, tgt.uid, p.uid, p.hand[0].k);
        }
      }
    } else if (card.k === 'H') {
      p.protect = true;
      evTxt = '🛡️ ' + p.name + ' 化身侍女，張開金色結界護體';
    } else if (card.k === 'R') {
      evTxt = '👑 ' + p.name + ' 化身王子，命 ' + tgt.name + ' 棄牌重抽';
      var old = tgt.hand.splice(0, tgt.hand.length);
      tgt.disc = tgt.disc.concat(old);
      clearMemFor(st, tgt.uid);
      if (old.length && old[0].k === 'S') { evMeta.elimUid = tgt.uid; eliminate(st, tgt, '被迫棄掉公主'); }
      else if (st.deck.length) { tgt.hand.push(st.deck.pop()); }
      else if (st.burn && st.burn.length) { tgt.hand.push(st.burn.pop()); }
    } else if (card.k === 'K') {
      var myOldKey = p.hand[0] ? p.hand[0].k : '';
      var tgtOldKey = tgt.hand[0] ? tgt.hand[0].k : '';
      var tmp = p.hand.slice(); p.hand = tgt.hand.slice(); tgt.hand = tmp;
      clearMemFor(st, p.uid); clearMemFor(st, tgt.uid);
      /* 換牌後雙方都知道對方揸住自己啱啱交出去嗰張！ */
      if (myOldKey) rememberPeek(st, p.uid, tgt.uid, myOldKey);
      if (tgtOldKey) rememberPeek(st, tgt.uid, p.uid, tgtOldKey);
      evTxt = '🤝 ' + p.name + ' 化身國王，與 ' + tgt.name + ' 交換手牌';
    } else if (card.k === 'J') {
      st.jesterBets = st.jesterBets || {};
      st.jesterBets[u] = tgt.uid;
      evTxt = '🃏 ' + p.name + ' 化身小丑，押注 ' + tgt.name + ' 贏呢局';
    } else if (card.k === 'Y') {
      st.sycophant = tgt.uid;
      evTxt = '🎭 ' + p.name + ' 化身奉承者，指定下一張揀人嘅牌必須包括 ' + tgt.name;
    } else if (card.k === 'S') {
      evTxt = '🌹 ' + p.name + ' 竟派出公主…當場退場！';
      evMeta.elimUid = p.uid;
      eliminate(st, p, '派出公主');
    } else if (card.k === 'A') {
      evTxt = '🗡️ ' + p.name + ' 派出刺客（被動保護就此消失）';
    } else if (card.k === 'T') {
      evTxt = '🕰️ ' + p.name + ' 派出伯爵，棄牌堆為結算加持';
    } else if (card.k === 'L') {
      evTxt = '⭐ ' + p.name + ' 派出警長守候棄牌堆';
    } else {
      evTxt = '💃 ' + p.name + ' 化身伯爵夫人優雅現身';
    }

    st.lastEvent = evMeta;
    pushLog(st, evTxt);

    if (st.instantWinner && st.phase === 'playing') {
      st.pendingBishop = null;
      endRound(st, aliveList(st).length === 1 ? aliveList(st)[0].uid : '', '有人即時集齊 ' + st.target + ' 心');
      if (st.phase !== 'gameEnd') { st.phase = 'gameEnd'; st.winner = st.instantWinner; }
      return { ok: true };
    }
    if (st.phase === 'playing' && !st.pendingBishop) {
      if (aliveList(st).length <= 1) endRound(st, aliveList(st)[0].uid, '最後生還');
      else endTurn(st);
    }
    return { ok: true };
  }

  function applyBishopChoice(st, u, redraw) {
    if (!st.pendingBishop || st.pendingBishop.uid !== u) return { ok: false, err: '唔係你決定' };
    var p = findP(st, u);
    st.pendingBishop = null;
    if (redraw && p && p.alive) {
      var old = p.hand.splice(0, p.hand.length);
      p.disc = p.disc.concat(old);
      clearMemFor(st, u);
      if (old.length && old[0].k === 'S') { eliminate(st, p, '主教猜中後棄掉公主'); }
      else if (st.deck.length) p.hand.push(st.deck.pop());
      else if (st.burn && st.burn.length) p.hand.push(st.burn.pop());
      pushLog(st, p.name + ' 被主教猜中後揀棄牌重抽');
    } else if (p) {
      pushLog(st, p.name + ' 被主教猜中，決定留住手牌');
    }
    if (st.instantWinner && st.phase === 'playing') {
      endRound(st, aliveList(st).length === 1 ? aliveList(st)[0].uid : '', '有人即時集齊 ' + st.target + ' 心');
      if (st.phase !== 'gameEnd') { st.phase = 'gameEnd'; st.winner = st.instantWinner; }
      return { ok: true };
    }
    if (st.phase === 'playing') {
      if (aliveList(st).length <= 1) endRound(st, aliveList(st)[0].uid, '最後生還');
      else endTurn(st);
    }
    return { ok: true };
  }

  function nameOf(st, u) {
    var p = findP(st, u);
    return p ? p.name : '貴族';
  }

  /* 公開記牌統計（僅計棄牌堆＋2 人局明燒牌＋自己手牌，絕唔偷窺牌庫／對手暗牌） */
  function countRemainingCards(pub, myHand) {
    var prem = !!(pub && pub.premium);
    var order = prem ? PREM_ORDER : K_ORDER;
    var seen = {};
    order.forEach(function (k) { seen[k] = 0; });
    if (pub && Array.isArray(pub.players)) {
      pub.players.forEach(function (p) {
        (p.disc || []).forEach(function (c) {
          var k = typeof c === 'string' ? c : (c && c.k);
          if (k && seen[k] != null) seen[k]++;
        });
      });
    }
    if (pub && Array.isArray(pub.burn)) {
      pub.burn.forEach(function (c) {
        var k = typeof c === 'string' ? c : (c && c.k);
        if (k && seen[k] != null) seen[k]++;
      });
    }
    if (Array.isArray(myHand)) {
      myHand.forEach(function (c) {
        var k = typeof c === 'string' ? c : (c && c.k);
        if (k && seen[k] != null) seen[k]++;
      });
    }
    var byKey = {}, totalAll = 0, seenAll = 0;
    order.forEach(function (k) {
      var tot = totalCopies(k, prem);
      var s = Math.min(tot, seen[k] || 0);
      byKey[k] = { total: tot, seen: s, rem: Math.max(0, tot - s) };
      totalAll += tot;
      seenAll += s;
    });
    return { total: totalAll, seen: seenAll, remaining: Math.max(0, totalAll - seenAll), byKey: byKey };
  }

  /* 升級版電腦 AI：記牌推算、避開王子棄公主自殺、記住神父/國王資訊、評估男爵/太后勝率 */
  function botAct(st, u) {
    var p = findP(st, u);
    if (!p || !p.alive || st.turn !== u || st.phase !== 'playing' || st.pendingBishop) return null;
    var hand = p.hand.slice();
    if (hand.length < 2) return null;

    var mem = (st.botMem && st.botMem[u]) ? st.botMem[u] : {};
    var validG = guessRanks(st.premium);

    function scoreCardChoice(idx) {
      var c = hand[idx], other = hand[1 - idx];
      var k = c.k, ok = other.k;
      var or = CARD[ok].r;
      if (k === 'S') return -1000; /* 絕唔主動出公主 */
      if (k === 'A') return -300;  /* 留刺客做護衛陷阱 */
      var sc = 20 - CARD[k].r * 2;
      if (k === 'H') sc += 8;      /* 侍女護體穩陣 */
      if (k === 'P' || k === 'E') sc += 6; /* 偵察實用 */
      if (k === 'L' || k === 'T') sc += 7; /* 棄牌堆被動早出有著數 */
      if (k === 'J') sc += 5;
      if (k === 'B') {
        /* 男爵：另一張牌細就極危險，大牌（>=5）就超強 */
        if (or <= 2) sc -= 35;
        else if (or === 3) sc -= 8;
        else if (or >= 5) sc += 14 + (or - 5) * 3;
      }
      if (k === 'Q') {
        /* 太后（反男爵，大者出局）：另一張牌細反而強 */
        if (or >= 6) sc -= 35;
        else if (or <= 3) sc += 14;
      }
      if (k === 'K') {
        /* 國王：唔好送走大牌（>=6） */
        if (or >= 6) sc -= 28;
        else if (or <= 2) sc += 10;
      }
      if (k === 'R') {
        /* 王子：若另一張係公主，只有喺有對手可揀時先安全 */
        var oppTargets = validTargets(st, u, CARD.R).filter(function (o) { return !o.self; });
        if (ok === 'S' && !oppTargets.length) sc -= 800; /* 避免被迫指自己自殺 */
      }
      if (k === 'G' || k === 'I') {
        /* 若記得有可揀對手嘅手牌點數可猜中，大幅加分 */
        var tList = validTargets(st, u, CARD[k]);
        var hasKnown = tList.some(function (o) {
          var mk = mem[o.uid];
          return mk && validG.indexOf(CARD[mk].r) >= 0;
        });
        if (hasKnown) sc += 25;
      }
      return sc + Math.random() * 4;
    }

    var pick = null, otherCard = null;
    var hasC = hand.some(function (c) { return c.k === 'C'; });
    var hasKR = hand.some(function (c) { return c.k === 'K' || c.k === 'R'; });
    if (hasC && hasKR) {
      pick = hand[0].k === 'C' ? hand[0] : hand[1];
      otherCard = hand[0].k === 'C' ? hand[1] : hand[0];
    } else {
      var s0 = scoreCardChoice(0), s1 = scoreCardChoice(1);
      pick = (s0 >= s1) ? hand[0] : hand[1];
      otherCard = (s0 >= s1) ? hand[1] : hand[0];
    }

    var d = CARD[pick.k], act = { cardId: pick.id, target: '', targets: [], peekTarget: '', guess: '' };
    var forced = (d.target || d.multi) ? forcedTarget(st, u, d) : '';

    function pickOrderedTargets(opts) {
      /* 領先者（心數多）同已知手牌者優先，再混少少隨機避免太機械 */
      return opts.slice().sort(function (a, b) {
        var pa = findP(st, a), pb = findP(st, b);
        var sa = (pa ? pa.tokens * 3 : 0) + (mem[a] ? 2 : 0) + Math.random() * 2.5;
        var sb = (pb ? pb.tokens * 3 : 0) + (mem[b] ? 2 : 0) + Math.random() * 2.5;
        return sb - sa;
      });
    }

    if (d.multi) {
      var allOpts = validTargets(st, u, d).map(function (o) { return o.uid; });
      /* 樞機：揸大牌盡量唔換自己，揸細牌先考慮包自己 */
      var filtered = allOpts.filter(function (uid2) {
        if (pick.k === 'D' && uid2 === u && CARD[otherCard.k].r >= 5 && allOpts.length > 2) return false;
        return true;
      });
      var ordered = pickOrderedTargets(filtered.length ? filtered : allOpts);
      if (forced) ordered = [forced].concat(ordered.filter(function (x) { return x !== forced; }));
      act.targets = ordered.slice(0, Math.min(d.multi, ordered.length));
      act.target = act.targets[0] || '';
      var nonSelf = act.targets.filter(function (x) { return x !== u; });
      act.peekTarget = (nonSelf[0] || act.targets[0] || '');
    } else if (d.target) {
      var opts2 = validTargets(st, u, d).map(function (o) { return o.uid; });
      if (!opts2.length) return act;
      if (forced) {
        act.target = forced;
      } else if (pick.k === 'R') {
        /* 王子：絕不喺揸公主時指自己（除非無其他選擇）；一般亦優先指對手（除非對手無得揀或自己揸 0/1 點想換） */
        var nonSelfR = opts2.filter(function (x) { return x !== u; });
        var knownS = nonSelfR.filter(function (x) { return mem[x] === 'S'; });
        if (knownS.length) act.target = knownS[0];
        else if (nonSelfR.length && (otherCard.k === 'S' || CARD[otherCard.k].r >= 3)) act.target = pickOrderedTargets(nonSelfR)[0];
        else if (nonSelfR.length && Math.random() < 0.8) act.target = pickOrderedTargets(nonSelfR)[0];
        else act.target = opts2[0];
      } else if (pick.k === 'G' || pick.k === 'I') {
        /* 護衛／主教：優先狙擊已知手牌嘅對手 */
        var knownTargets = opts2.filter(function (x) {
          var mk = mem[x];
          return mk && validG.indexOf(CARD[mk].r) >= 0;
        });
        act.target = knownTargets.length ? knownTargets[0] : pickOrderedTargets(opts2)[0];
      } else if (pick.k === 'B' || pick.k === 'Q') {
        /* 男爵／太后：若知道對手細/大牌，精準挑選必贏對手 */
        var or2 = CARD[otherCard.k].r;
        var winT = opts2.filter(function (x) {
          var mk = mem[x];
          if (!mk) return false;
          return pick.k === 'B' ? (CARD[mk].r < or2) : (CARD[mk].r > or2);
        });
        act.target = winT.length ? winT[0] : pickOrderedTargets(opts2)[0];
      } else {
        act.target = pickOrderedTargets(opts2)[0];
      }
      act.targets = [act.target];
    }

    if (d.guess) {
      var knownK = act.target ? mem[act.target] : '';
      if (knownK && validG.indexOf(CARD[knownK].r) >= 0 && Math.random() < 0.88) {
        act.guess = CARD[knownK].r;
      } else {
        /* 真實棄牌＋手牌記牌推算：按各點數剩餘未現身張數加權 */
        var counts = countRemainingCards({
          premium: st.premium,
          burn: (st.burnUp || []).map(function (c) { return c.k; }),
          players: st.players.map(function (pl) { return { disc: pl.disc.map(function (c) { return c.k; }) }; })
        }, [pick, otherCard]);
        var weighted = [];
        validG.forEach(function (r) {
          var keys = (RANK_KEYS[r] || []).filter(function (k) { return st.premium || !CARD[k].prem; });
          var rem = 0;
          keys.forEach(function (k) { rem += (counts.byKey[k] ? counts.byKey[k].rem : 0); });
          for (var w = 0; w < rem; w++) weighted.push(r);
        });
        if (!weighted.length) weighted = validG.slice();
        act.guess = weighted[Math.floor(Math.random() * weighted.length)];
      }
    }
    return act;
  }

  function botBishopChoice(st, u) {
    var p = findP(st, u);
    if (!p || !p.hand[0]) return false;
    if (p.hand[0].k === 'S') return false; /* 絕不棄公主 */
    return CARD[p.hand[0].k].r <= 4; /* 細牌先重抽，大牌留住 */
  }

  function publicView(st) {
    return {
      gameId: st.gameId || '',
      phase: st.phase, round: st.round, target: st.target, deckN: st.deck.length, premium: !!st.premium,
      jesterBets: st.jesterBets || {}, sycophant: st.sycophant || '',
      pendingBishop: st.pendingBishop ? { uid: st.pendingBishop.uid, actorUid: st.pendingBishop.actorUid } : null,
      burn: (st.burnUp || []).map(function (c) { return c.k; }), burnN: (st.burn || []).length,
      turn: st.turn, result: st.result, winner: st.winner || '', winners: st.winners || null, log: st.log.slice(0, 10),
      lastEmoji: st.lastEmoji || null, lastEvent: st.lastEvent || null, lastWinFx: st.lastWinFx || null,
      players: st.players.map(function (p) {
        return {
          uid: p.uid, name: p.name, bot: p.bot, tokens: p.tokens, alive: p.alive,
          protect: p.protect, handN: p.hand.length, disc: p.disc.map(function (c) { return c.k; })
        };
      })
    };
  }

  function nextRoundFirst(st) {
    var p = findP(st, st.result && st.result.winner ? st.result.winner : st.turn);
    return p ? p.uid : st.players[0].uid;
  }

  return {
    K_ORDER: K_ORDER,
    PREM_ORDER: PREM_ORDER,
    CARD: CARD,
    RANK_KEY: RANK_KEY,
    RANK_KEYS: RANK_KEYS,
    rankNames: rankNames,
    guessRanks: guessRanks,
    totalCopies: totalCopies,
    buildDeck: buildDeck,
    shuffle: shuffle,
    findP: findP,
    aliveList: aliveList,
    pushLog: pushLog,
    drawFor: drawFor,
    targetTokens: targetTokens,
    newGame: newGame,
    startRound: startRound,
    awardHeart: awardHeart,
    eliminate: eliminate,
    effRank: effRank,
    endRound: endRound,
    nextAliveUid: nextAliveUid,
    endTurn: endTurn,
    validTargets: validTargets,
    forcedTarget: forcedTarget,
    applyPlay: applyPlay,
    applyBishopChoice: applyBishopChoice,
    nameOf: nameOf,
    countRemainingCards: countRemainingCards,
    botAct: botAct,
    botBishopChoice: botBishopChoice,
    publicView: publicView,
    nextRoundFirst: nextRoundFirst
  };
});
