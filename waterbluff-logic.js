/* 大話酒吧（UNIT-08 / waterbluff）純邏輯層 — 無 Firebase / DOM 依賴，可在瀏覽器與 Node 載入。
 * 原版《騙子酒吧 Liar's Deck》規則：
 *   - 2–4 位存活玩家：20 張（6A / 6K / 6Q / 2 Joker）
 *   - 5–6 位存活玩家：30 張（9A / 9K / 9Q / 3 Joker，比例完全相同）
 *   - 每回合抽本回合點數（A / K / Q），每人派 5 張，中途唔補牌
 *   - 每次蓋住出 1–3 張（Joker 為萬能牌）；清晒手牌即安全跳過
 *   - 全場淨返最後 1 人有手牌時，強制質疑上一手（逼宮）
 *   - 左輪 6 格彈巢：每人獨立暗藏 1 發實彈（bulletSlot 1..6，只存 hostPrivate）
 *     第 1 槍 1/6 → 第 2 槍 1/5 → 第 3 槍 1/4 → 第 4 槍 1/3 → 第 5 槍 1/2 → 第 6 槍必中
 *   - 可選「惡魔牌模式」：每回合 1 張本回合點數標記為 😈 惡魔牌，須單張打出；
 *     若被質疑，除出牌者外全場存活玩家均須扣動扳機！
 */
(function (global) {
  'use strict';

  var RANKS = ['A', 'K', 'Q'];
  var SUITS = ['♠', '♥', '♦', '♣'];
  var JOKER = 'JOKER';
  var CHAMBERS = 6;

  function toArray(x) {
    if (!x) return [];
    if (Array.isArray(x)) return x.filter(function (v) { return v !== undefined && v !== null; });
    if (typeof x === 'object') {
      return Object.keys(x)
        .sort(function (a, b) { return Number(a) - Number(b); })
        .map(function (k) { return x[k]; })
        .filter(function (v) { return v !== undefined && v !== null; });
    }
    return [];
  }

  function clone(x) {
    return JSON.parse(JSON.stringify(x));
  }

  function shuffle(arr, rng) {
    var r = rng || Math.random;
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(r() * (i + 1));
      var t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  function findPlayer(st, uid) {
    var ps = (st && st.players) || [];
    for (var i = 0; i < ps.length; i++) {
      if (ps[i].uid === uid) return ps[i];
    }
    return null;
  }

  function alivePlayers(st) {
    return ((st && st.players) || []).filter(function (p) { return !p.out; });
  }

  function nameOf(st, uid) {
    var p = findPlayer(st, uid);
    return p ? p.name : '玩家';
  }

  function pushLog(st, text) {
    if (!Array.isArray(st.log)) st.log = [];
    st.log.unshift(String(text || ''));
    if (st.log.length > 14) st.log.length = 14;
  }

  function isCardValid(card, claimRank) {
    if (!card) return false;
    return card.k === claimRank || card.k === JOKER;
  }

  function normalizeSettings(raw) {
    var s = raw || {};
    return {
      devilMode: !!s.devilMode,
      maxPlayers: Math.max(2, Math.min(6, parseInt(s.maxPlayers, 10) || 6))
    };
  }

  /* Firebase 唔存空陣列，且陣列可能轉成數字鍵物件；房主還原時必須呼叫此函數 */
  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var st = clone(raw);
    st.phase = st.phase || 'playing';
    st.round = Number(st.round) || 0;
    st.rank = RANKS.indexOf(st.rank) >= 0 ? st.rank : 'A';
    st.turn = st.turn || '';
    st.winner = st.winner || '';
    st.deckSize = Number(st.deckSize) || 20;
    st.endLogged = !!st.endLogged;
    st.settings = normalizeSettings(st.settings);
    st.deck = toArray(st.deck).map(normalizeCard);
    st.log = toArray(st.log).map(function (x) { return String(x); });
    st.table = toArray(st.table).map(function (t) {
      return {
        uid: String(t.uid || ''),
        name: String(t.name || '玩家'),
        claim: String(t.claim || st.rank),
        cards: toArray(t.cards).map(normalizeCard)
      };
    });
    st.players = toArray(st.players).map(function (p) {
      var shots = Math.max(0, Math.min(CHAMBERS, Number(p.shots) || 0));
      var slot = Number(p.bulletSlot);
      if (!slot || slot < 1 || slot > CHAMBERS) slot = Math.min(CHAMBERS, shots + 1);
      return {
        uid: String(p.uid || ''),
        name: String(p.name || '玩家'),
        bot: !!p.bot,
        out: !!p.out,
        shots: shots,
        bulletSlot: slot,
        hand: toArray(p.hand).map(normalizeCard)
      };
    });
    if (st.reveal && typeof st.reveal === 'object') {
      st.reveal.cards = toArray(st.reveal.cards).map(function (c) {
        return {
          id: String(c.id || ''),
          k: String(c.k || ''),
          s: String(c.s || ''),
          devil: !!c.devil,
          valid: !!c.valid
        };
      });
      st.reveal.shots = toArray(st.reveal.shots).map(function (sh) {
        return {
          uid: String(sh.uid || ''),
          name: String(sh.name || '玩家'),
          shotsBefore: Number(sh.shotsBefore) || 0,
          shotsAfter: Number(sh.shotsAfter) || 1,
          oddsDen: Math.max(1, Number(sh.oddsDen) || 6),
          dead: !!sh.dead
        };
      });
      st.reveal.liar = !!st.reveal.liar;
      st.reveal.devilTriggered = !!st.reveal.devilTriggered;
      st.reveal.dead = !!st.reveal.dead;
    } else {
      st.reveal = null;
    }
    if (!st.nods || typeof st.nods !== 'object') st.nods = {};
    if (!st.lastEmoji || typeof st.lastEmoji !== 'object') st.lastEmoji = null;
    st.mustChallenge = mustChallengeNow(st, st.turn);
    return st;
  }

  function normalizeCard(c) {
    if (!c || typeof c !== 'object') return { id: 'x', k: 'A', s: '♠', devil: false };
    return {
      id: String(c.id || ''),
      k: String(c.k || 'A'),
      s: String(c.s || ''),
      devil: !!c.devil
    };
  }

  var deckSeq = 0;
  function buildDeck(aliveCount, targetRank, devilMode, rng) {
    var r = rng || Math.random;
    var large = aliveCount >= 5;
    var perRank = large ? 9 : 6;
    var jokers = large ? 3 : 2;
    var salt = (++deckSeq) + '-' + Math.floor(r() * 1e6).toString(36);
    var deck = [];
    for (var i = 0; i < RANKS.length; i++) {
      var rk = RANKS[i];
      for (var n = 0; n < perRank; n++) {
        deck.push({
          id: rk + '#' + salt + '-' + n,
          k: rk,
          s: SUITS[n % 4],
          devil: false
        });
      }
    }
    for (var j = 0; j < jokers; j++) {
      deck.push({
        id: JOKER + '#' + salt + '-' + j,
        k: JOKER,
        s: '★',
        devil: false
      });
    }
    if (devilMode) {
      var candidates = deck.filter(function (c) { return c.k === targetRank; });
      if (candidates.length) {
        var pick = candidates[Math.floor(r() * candidates.length)];
        pick.devil = true;
      }
    }
    return shuffle(deck, r);
  }

  function randomBulletSlot(rng) {
    var r = rng || Math.random;
    return 1 + Math.floor(r() * CHAMBERS);
  }

  function createGame(players, settings, rng) {
    var r = rng || Math.random;
    var cfg = normalizeSettings(settings);
    var ps = (players || []).map(function (p) {
      return {
        uid: String(p.uid),
        name: String(p.name || '玩家'),
        bot: !!p.bot,
        out: false,
        shots: 0,
        bulletSlot: randomBulletSlot(r),
        hand: []
      };
    });
    return {
      phase: 'playing',
      round: 0,
      rank: 'A',
      turn: '',
      deckSize: ps.length >= 5 ? 30 : 20,
      deck: [],
      table: [],
      log: [],
      reveal: null,
      winner: '',
      mustChallenge: false,
      endLogged: false,
      settings: cfg,
      nods: {},
      lastEmoji: null,
      players: ps
    };
  }

  function otherAliveWithCards(st, uid) {
    var count = 0;
    var ps = (st && st.players) || [];
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      if (!p.out && p.uid !== uid && (p.hand || []).length > 0) count++;
    }
    return count;
  }

  function mustChallengeNow(st, uid) {
    if (!st || st.phase !== 'playing' || st.turn !== uid) return false;
    var last = st.table && st.table.length ? st.table[st.table.length - 1] : null;
    if (!last || last.uid === uid) return false;
    var p = findPlayer(st, uid);
    if (!p || p.out) return false;
    return (p.hand || []).length === 0 || otherAliveWithCards(st, uid) === 0;
  }

  function nextAliveUid(st, fromUid, requireCards) {
    var ps = st.players || [];
    var idx = -1;
    for (var i = 0; i < ps.length; i++) {
      if (ps[i].uid === fromUid) { idx = i; break; }
    }
    if (idx < 0) idx = 0;
    for (var step = 1; step <= ps.length; step++) {
      var p = ps[(idx + step) % ps.length];
      if (p.out) continue;
      if (requireCards && (!p.hand || p.hand.length === 0)) continue;
      if (p.uid !== fromUid) return p.uid;
    }
    return '';
  }

  function startRound(st, firstUid, rng) {
    var r = rng || Math.random;
    var alive = alivePlayers(st);
    st.round = (st.round || 0) + 1;
    st.phase = 'playing';
    st.reveal = null;
    st.winner = '';
    st.endLogged = false;
    st.table = [];

    var rank = RANKS[Math.floor(r() * RANKS.length)];
    st.rank = rank;

    var deck = buildDeck(alive.length, rank, !!(st.settings && st.settings.devilMode), r);
    st.deckSize = deck.length;

    st.players.forEach(function (p) {
      p.hand = [];
      if (p.out) return;
      for (var i = 0; i < 5 && deck.length; i++) {
        p.hand.push(deck.pop());
      }
      sortHand(p.hand, rank);
    });
    st.deck = deck;

    var starter = firstUid || '';
    var sp = findPlayer(st, starter);
    if (!sp || sp.out) {
      starter = alive.length ? alive[0].uid : '';
    }
    st.turn = starter;
    st.mustChallenge = false;

    pushLog(
      st,
      '🎲 第 ' + st.round + ' 回合 · 本回合點數 ' + rank +
      (st.settings && st.settings.devilMode ? '（😈 惡魔牌啟用）' : '') +
      ' · ' + nameOf(st, starter) + ' 先出'
    );
    return st;
  }

  /* 手牌整理：本回合點數（含惡魔牌）→ Joker → 其他牌 */
  function sortHand(hand, targetRank) {
    if (!Array.isArray(hand)) return hand;
    var order = { A: 1, K: 2, Q: 3, JOKER: 0 };
    hand.sort(function (a, b) {
      var aMatch = a.k === targetRank ? 0 : (a.k === JOKER ? 1 : 2);
      var bMatch = b.k === targetRank ? 0 : (b.k === JOKER ? 1 : 2);
      if (aMatch !== bMatch) return aMatch - bMatch;
      if (!!a.devil !== !!b.devil) return a.devil ? -1 : 1;
      var oa = order[a.k] != null ? order[a.k] : 9;
      var ob = order[b.k] != null ? order[b.k] : 9;
      if (oa !== ob) return oa - ob;
      return String(a.id).localeCompare(String(b.id));
    });
    return hand;
  }

  function applyPlay(st, uid, act) {
    if (!st || st.phase !== 'playing') return { ok: false, err: '而家唔係出牌時間' };
    if (st.turn !== uid) return { ok: false, err: '未輪到你' };
    var p = findPlayer(st, uid);
    if (!p || p.out) return { ok: false, err: '你已經出局' };
    if (mustChallengeNow(st, uid)) {
      return { ok: false, err: '全場其他人已清晒手牌，你必須質疑上一手！' };
    }
    var ids = (act && Array.isArray(act.cards)) ? act.cards.slice() : [];
    if (ids.length < 1) return { ok: false, err: '最少要出 1 張牌' };
    if (ids.length > 3) return { ok: false, err: '一次最多出 3 張牌' };
    var seen = {};
    for (var s = 0; s < ids.length; s++) {
      if (seen[ids[s]]) return { ok: false, err: '唔可以重複揀同一張牌' };
      seen[ids[s]] = true;
    }

    var picked = [];
    for (var i = 0; i < ids.length; i++) {
      var found = null;
      for (var j = 0; j < p.hand.length; j++) {
        if (p.hand[j].id === ids[i]) { found = p.hand[j]; break; }
      }
      if (!found) return { ok: false, err: '手上冇呢張牌' };
      picked.push(found);
    }

    var hasDevil = picked.some(function (c) { return !!c.devil; });
    if (hasDevil && picked.length > 1) {
      return { ok: false, err: '😈 惡魔牌必須單張打出，唔可以配其他牌' };
    }

    p.hand = p.hand.filter(function (c) { return !seen[c.id]; });
    st.table.push({
      uid: uid,
      name: p.name,
      cards: picked,
      claim: st.rank
    });

    if (p.hand.length === 0) {
      pushLog(st, '🃏 ' + p.name + ' 打出最後 ' + picked.length + ' 張（聲明 ' + st.rank + '），手牌清空！');
    } else {
      pushLog(st, '🃏 ' + p.name + ' 蓋住出 ' + picked.length + ' 張，聲明係 ' + st.rank);
    }

    var next = nextAliveUid(st, uid, true);
    if (!next) next = nextAliveUid(st, uid, false);
    st.turn = next;
    st.mustChallenge = mustChallengeNow(st, st.turn);
    if (st.mustChallenge) {
      pushLog(st, '⚠️ 其他人已清晒手牌，' + nameOf(st, st.turn) + ' 必須質疑！');
    }
    return { ok: true };
  }

  function pullTrigger(player) {
    var before = Math.max(0, Math.min(CHAMBERS - 1, Number(player.shots) || 0));
    var oddsDen = CHAMBERS - before; // 6, 5, 4, 3, 2, 1
    player.shots = before + 1;
    var dead = player.shots >= player.bulletSlot;
    if (dead) player.out = true;
    return {
      uid: player.uid,
      name: player.name,
      shotsBefore: before,
      shotsAfter: player.shots,
      oddsDen: oddsDen,
      dead: dead
    };
  }

  function applyChallenge(st, uid) {
    if (!st || st.phase !== 'playing') return { ok: false, err: '而家唔可以質疑' };
    if (st.turn !== uid) return { ok: false, err: '未輪到你' };
    var last = st.table && st.table.length ? st.table[st.table.length - 1] : null;
    if (!last) return { ok: false, err: '枱面未有牌可以質疑' };
    if (last.uid === uid) return { ok: false, err: '唔可以質疑自己' };

    var devilTriggered = last.cards.length === 1 && !!last.cards[0].devil;
    var bad = last.cards.filter(function (c) { return !isCardValid(c, last.claim); });
    var liar = !devilTriggered && bad.length > 0;

    var shooters = [];
    if (devilTriggered) {
      pushLog(st, '😈 ' + nameOf(st, uid) + ' 質疑到 ' + last.name + ' 嘅惡魔牌！全場其他人受罰！');
      var ps = st.players;
      var startIdx = 0;
      for (var i = 0; i < ps.length; i++) {
        if (ps[i].uid === uid) { startIdx = i; break; }
      }
      for (var k = 0; k < ps.length; k++) {
        var cand = ps[(startIdx + k) % ps.length];
        if (!cand.out && cand.uid !== last.uid) shooters.push(cand);
      }
    } else if (liar) {
      pushLog(st, '🚨 ' + nameOf(st, uid) + ' 質疑 ' + last.name + ' → 捉到講大話！');
      var tp = findPlayer(st, last.uid);
      if (tp && !tp.out) shooters.push(tp);
    } else {
      pushLog(st, '🚨 ' + nameOf(st, uid) + ' 質疑 ' + last.name + ' → 全部真牌！質疑失敗');
      var cp = findPlayer(st, uid);
      if (cp && !cp.out) shooters.push(cp);
    }

    var shots = shooters.map(function (sp) {
      var res = pullTrigger(sp);
      if (res.dead) {
        pushLog(st, '💦 ' + sp.name + ' 第 ' + res.shotsAfter + ' 槍中彈出局！（機率 1/' + res.oddsDen + '）');
      } else {
        pushLog(st, '😮‍💨 ' + sp.name + ' 第 ' + res.shotsAfter + ' 槍空槍生還（已扣 ' + res.shotsAfter + '/6）');
      }
      return res;
    });

    var primary = shots[0] || {
      uid: liar ? last.uid : uid,
      name: nameOf(st, liar ? last.uid : uid),
      shotsBefore: 0,
      shotsAfter: 1,
      oddsDen: 6,
      dead: false
    };

    st.reveal = {
      by: uid,
      byName: nameOf(st, uid),
      target: last.uid,
      targetName: last.name,
      cards: last.cards.map(function (c) {
        return { id: c.id, k: c.k, s: c.s, devil: !!c.devil, valid: isCardValid(c, last.claim) };
      }),
      claim: last.claim,
      liar: liar,
      devilTriggered: devilTriggered,
      shots: shots,
      shooter: primary.uid,
      shooterName: primary.name,
      spins: primary.shotsAfter,
      oddsDen: primary.oddsDen,
      dead: shots.some(function (s) { return s.dead; }),
      ts: Date.now()
    };

    st.phase = 'reveal';
    st.mustChallenge = false;

    var alive = alivePlayers(st);
    if (alive.length <= 1) {
      st.phase = 'gameEnd';
      st.winner = alive.length ? alive[0].uid : '';
      if (st.winner) pushLog(st, '👑 ' + nameOf(st, st.winner) + ' 成為最後生還者，贏咗成場！');
    }
    return { ok: true };
  }

  function nextAfterReveal(st, rng) {
    if (!st || st.phase === 'gameEnd') return st;
    var rv = st.reveal || {};
    var first = '';
    if (rv.devilTriggered) {
      var dp = findPlayer(st, rv.target);
      first = (dp && !dp.out) ? dp.uid : nextAliveUid(st, rv.target, false);
    } else {
      var sp = findPlayer(st, rv.shooter);
      first = (sp && !sp.out) ? sp.uid : nextAliveUid(st, rv.shooter, false);
    }
    if (!first) {
      var alive = alivePlayers(st);
      first = alive.length ? alive[0].uid : '';
    }
    return startRound(st, first, rng);
  }

  /* 牌局防卡死檢查（理論上由 mustChallengeNow 保證，此處作雙重保險） */
  function unstick(st, rng) {
    if (!st || st.phase !== 'playing') return false;
    var p = findPlayer(st, st.turn);
    if (!p || p.out) {
      var nxt = nextAliveUid(st, st.turn, true) || nextAliveUid(st, st.turn, false);
      if (nxt) { st.turn = nxt; st.mustChallenge = mustChallengeNow(st, nxt); return true; }
      return false;
    }
    if (p.hand.length === 0) {
      var last = st.table && st.table.length ? st.table[st.table.length - 1] : null;
      if (last && last.uid !== p.uid) {
        applyChallenge(st, p.uid);
      } else {
        startRound(st, p.uid, rng);
      }
      return true;
    }
    return false;
  }

  /* ---------- 電腦 AI ---------- */
  function aiAction(st, uid, rng) {
    var r = rng || Math.random;
    var p = findPlayer(st, uid);
    if (!p || p.out || st.turn !== uid || st.phase !== 'playing') return null;

    if (mustChallengeNow(st, uid)) {
      return { type: 'challenge' };
    }

    var last = st.table && st.table.length ? st.table[st.table.length - 1] : null;
    if (last && last.uid !== uid) {
      var myValid = p.hand.filter(function (c) { return isCardValid(c, st.rank); }).length;
      var totalValid = (st.deckSize >= 30) ? 12 : 8;
      var maxOtherValid = Math.max(0, totalValid - myValid);
      var lastPlayer = findPlayer(st, last.uid);
      var emptied = !!(lastPlayer && lastPlayer.hand.length === 0);

      var prob;
      if (last.cards.length > maxOtherValid) {
        prob = 0.95; // 數學上對方必講大話
      } else {
        prob = last.cards.length === 1 ? 0.14 : (last.cards.length === 2 ? 0.30 : 0.56);
        if (myValid >= 3) prob += 0.16;
        if (myValid >= 4) prob += 0.14;
        if (emptied) prob += 0.22; // 對方清晒手牌，更有動機阻止
        if (p.shots >= 4) prob -= 0.08; // 自己快中彈，略謹慎
        if (prob < 0.08) prob = 0.08;
        if (prob > 0.88) prob = 0.88;
      }
      if (r() < prob) return { type: 'challenge' };
    }

    var devils = p.hand.filter(function (c) { return !!c.devil; });
    var regulars = p.hand.filter(function (c) { return !c.devil && c.k === st.rank; });
    var jokers = p.hand.filter(function (c) { return c.k === JOKER; });
    var bluffs = p.hand.filter(function (c) { return !isCardValid(c, st.rank); });

    // 有惡魔牌：高機率單張引誘質疑
    if (devils.length && (p.hand.length === 1 || r() < 0.65)) {
      return { type: 'play', cards: [devils[0].id] };
    }

    // 唔含惡魔牌嘅真實牌（優先用普通點數牌，保留 Joker）
    var honest = regulars.concat(jokers);
    if (honest.length > 0 && (bluffs.length === 0 || r() < 0.80)) {
      var pick = [honest[0]];
      if (honest.length >= 2 && (p.hand.length <= 2 || r() < 0.38)) pick.push(honest[1]);
      if (honest.length >= 3 && (p.hand.length === 3 || r() < 0.15)) pick.push(honest[2]);
      return { type: 'play', cards: pick.map(function (c) { return c.id; }) };
    }

    // 吹牛（揀 1–2 張假牌，避免混入惡魔牌）
    var bluffPool = bluffs.length ? bluffs : honest;
    if (!bluffPool.length && devils.length) {
      return { type: 'play', cards: [devils[0].id] };
    }
    var shuffledBluff = shuffle(bluffPool, r);
    var cnt = 1;
    if (shuffledBluff.length >= 2 && r() < 0.28) cnt = 2;
    return {
      type: 'play',
      cards: shuffledBluff.slice(0, cnt).map(function (c) { return c.id; })
    };
  }

  /* 公開視圖：絕不洩露 bulletSlot 或任何手牌內容 */
  function publicView(st) {
    return {
      phase: st.phase,
      round: st.round,
      rank: st.rank,
      turn: st.turn,
      deckSize: st.deckSize || 20,
      mustChallenge: mustChallengeNow(st, st.turn),
      settings: normalizeSettings(st.settings),
      table: (st.table || []).map(function (t) {
        return { uid: t.uid, name: t.name, n: (t.cards || []).length, claim: t.claim };
      }),
      reveal: st.reveal || null,
      winner: st.winner || '',
      log: (st.log || []).slice(0, 10),
      lastEmoji: st.lastEmoji || null,
      players: (st.players || []).map(function (p) {
        return {
          uid: p.uid,
          name: p.name,
          bot: !!p.bot,
          out: !!p.out,
          shots: p.shots || 0,
          spins: p.shots || 0, // 相容舊欄位名
          handN: (p.hand || []).length
        };
      })
    };
  }

  var api = {
    RANKS: RANKS,
    SUITS: SUITS,
    JOKER: JOKER,
    CHAMBERS: CHAMBERS,
    toArray: toArray,
    shuffle: shuffle,
    findPlayer: findPlayer,
    alivePlayers: alivePlayers,
    nameOf: nameOf,
    isCardValid: isCardValid,
    normalizeSettings: normalizeSettings,
    normalizeState: normalizeState,
    buildDeck: buildDeck,
    createGame: createGame,
    startRound: startRound,
    sortHand: sortHand,
    otherAliveWithCards: otherAliveWithCards,
    mustChallengeNow: mustChallengeNow,
    nextAliveUid: nextAliveUid,
    applyPlay: applyPlay,
    applyChallenge: applyChallenge,
    nextAfterReveal: nextAfterReveal,
    unstick: unstick,
    aiAction: aiAction,
    publicView: publicView
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.WaterBluffLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
