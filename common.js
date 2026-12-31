/* ============================================================
   partygames 共用層 common.js
   全域 window.PG —— 三款遊戲共用：Firebase 載入、匿名登入、
   開房/入房、presence、adminLog、暱稱、QR 分享。
   資料佈局見 yaniv-design.md：rooms2/{6位房號}/{meta,seats,public,
   private/{uid},hostPrivate,actions}，另有 presence/、adminLog/。
   ============================================================ */
(function () {
  'use strict';

  /* Firebase web config：沿用 game1/game2 原值，勿改 */
  var CONFIG = {
    apiKey: "AIzaSyDGOfw7L1hi1VkzphU5GVF6aTp4vbc4sz4",
    authDomain: "partygames-54d1e.firebaseapp.com",
    databaseURL: "https://partygames-54d1e-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "partygames-54d1e",
    storageBucket: "partygames-54d1e.firebasestorage.app",
    messagingSenderId: "832782957250",
    appId: "1:832782957250:web:791e69fb2b8605c8b5d95b"
  };

  var SDK_BASE = 'https://fastly.jsdelivr.net/npm/firebase@10.12.5/';
  var QR_CDN = 'https://fastly.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';

  /* 房號字元集：避開易混淆 I L O 0 1，共 31 個字元，6 位 ≈ 8.9 億組合 */
  var ROOM_CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var ROOM_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

  var _db = null;          /* firebase.database() 實例 */
  var _sdkPromise = null;  /* loadSdk 單例 */
  var _readyPromise = null;/* ready 單例 */
  var _presence = null;    /* {code, game} 目前所在房，畀重連補寫用 */
  var _connectedBound = false;

  /* ---------- 工具 ---------- */

  var _scriptCache = {};
  function loadScript(src) {
    if (_scriptCache[src]) return _scriptCache[src];
    _scriptCache[src] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () {
        delete _scriptCache[src];
        reject(new Error('載入唔到 ' + src));
      };
      document.head.appendChild(s);
    });
    return _scriptCache[src];
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setText(el, s) {
    if (el) el.textContent = String(s == null ? '' : s);
  }

  /* 暱稱清洗：trim、上限 12 字；空則「玩家」+隨機數 */
  function cleanNickname(name) {
    var n = String(name == null ? '' : name).trim().slice(0, 12);
    if (!n) n = '玩家' + Math.floor(100 + Math.random() * 900);
    return n;
  }

  function genRoomCode() {
    var out = '';
    var buf = null;
    if (window.crypto && window.crypto.getRandomValues) {
      buf = new Uint32Array(6);
      window.crypto.getRandomValues(buf);
    }
    for (var i = 0; i < 6; i++) {
      var r = buf ? buf[i] : Math.floor(Math.random() * 4294967296);
      out += ROOM_CHARSET[r % ROOM_CHARSET.length];
    }
    return out;
  }

  function normalizeCode(code) {
    return String(code == null ? '' : code).trim().toUpperCase();
  }

  /* ---------- Firebase 載入 / 登入 ---------- */

  /* 只載 SDK + initializeApp，唔登入（admin 頁用，唔想觸發匿名登入） */
  function loadSdk() {
    if (_sdkPromise) return _sdkPromise;
    _sdkPromise = (async function () {
      if (typeof window.firebase === 'undefined' || !window.firebase.initializeApp) {
        await loadScript(SDK_BASE + 'firebase-app-compat.js');
      }
      var jobs = [];
      if (!window.firebase.auth) jobs.push(loadScript(SDK_BASE + 'firebase-auth-compat.js'));
      if (!window.firebase.database) jobs.push(loadScript(SDK_BASE + 'firebase-database-compat.js'));
      await Promise.all(jobs);
      var fb = window.firebase;
      if (!fb.apps || !fb.apps.length) fb.initializeApp(CONFIG);
      _db = fb.database();
      return { db: _db, firebase: fb, auth: fb.auth() };
    })();
    _sdkPromise.catch(function () { _sdkPromise = null; });
    return _sdkPromise;
  }

  /* 等 auth 還原既有 session 後第一個狀態（避免誤判未登入而開新匿名帳） */
  function firstAuthState(auth) {
    return new Promise(function (resolve) {
      var off = auth.onAuthStateChanged(
        function (user) { off(); resolve(user); },
        function () { off(); resolve(null); }
      );
    });
  }

  /* 載 SDK + 確保已登入（已有 user 重用，否則匿名登入）。重複呼叫同一 Promise。 */
  function ready() {
    if (_readyPromise) return _readyPromise;
    _readyPromise = (async function () {
      var sdk = await loadSdk();
      var user = sdk.auth.currentUser || (await firstAuthState(sdk.auth));
      if (!user) {
        var cred = await sdk.auth.signInAnonymously();
        user = cred.user;
      }
      return { uid: user.uid, db: sdk.db, firebase: sdk.firebase };
    })();
    _readyPromise.catch(function () { _readyPromise = null; });
    return _readyPromise;
  }

  function uid() {
    if (typeof window.firebase === 'undefined' || !window.firebase.apps || !window.firebase.apps.length) return null;
    var u = window.firebase.auth().currentUser;
    return u ? u.uid : null;
  }

  function db() { return _db; }

  function auth() {
    if (typeof window.firebase === 'undefined' || !window.firebase.apps || !window.firebase.apps.length) return null;
    return window.firebase.auth();
  }

  function roomRef(code) {
    if (!_db) throw new Error('未連線，請先等 PG.ready()');
    return _db.ref('rooms2/' + normalizeCode(code));
  }

  /* ---------- adminLog ---------- */

  /* type: 'room_created' | 'join' | 'game_start' | 'game_end'。失敗靜默，唔阻遊戲。 */
  function logEvent(type, game, code, extra) {
    try {
      if (!_db || !uid()) return Promise.resolve(false);
      var payload = {};
      if (extra && typeof extra === 'object') {
        Object.keys(extra).forEach(function (k) {
          if (k !== 'uid' && k !== 'ts' && k !== 'type') payload[k] = extra[k];
        });
      }
      payload.type = String(type || '');
      payload.game = String(game || '');
      payload.room = normalizeCode(code);
      payload.uid = uid();
      payload.ts = window.firebase.database.ServerValue.TIMESTAMP;
      return _db.ref('adminLog').push(payload)
        .then(function () { return true; })
        .catch(function () { return false; });
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  /* ---------- presence ---------- */

  function applyPresence() {
    if (!_db || !uid() || !_presence) return;
    var SV = window.firebase.database.ServerValue;
    var seatOnline = _db.ref('rooms2/' + _presence.code + '/seats/' + uid() + '/online');
    seatOnline.onDisconnect().set(false);
    seatOnline.set(true).catch(function () {});
    var pres = _db.ref('presence/' + uid());
    pres.onDisconnect().remove();
    pres.set({ game: _presence.game || '', room: _presence.code, ts: SV.TIMESTAMP })
      .catch(function () {});
  }

  /* 斷線重連後 onDisconnect 已喺 server 執行過，要補寫返 online/presence */
  function bindConnected() {
    if (_connectedBound || !_db) return;
    _connectedBound = true;
    _db.ref('.info/connected').on('value', function (snap) {
      if (snap.val() === true) applyPresence();
    });
  }

  function setPresence(code, game) {
    _presence = { code: normalizeCode(code), game: game || '' };
    bindConnected();
    applyPresence();
  }

  function leaveRoom(code) {
    var c = normalizeCode(code);
    if (_presence && _presence.code === c) _presence = null;
    if (!_db || !uid()) return Promise.resolve();
    var seatOnline = _db.ref('rooms2/' + c + '/seats/' + uid() + '/online');
    var pres = _db.ref('presence/' + uid());
    seatOnline.onDisconnect().cancel();
    pres.onDisconnect().cancel();
    return Promise.all([
      seatOnline.set(false).catch(function () {}),
      pres.remove().catch(function () {})
    ]).then(function () {});
  }

  /* ---------- 開房 / 入房 ---------- */

  function seatPayload(name) {
    return {
      name: name,
      online: true,
      joinedAt: window.firebase.database.ServerValue.TIMESTAMP,
      ready: false
    };
  }

  /* 開房：撞號重試最多 5 次。resolve 房號。 */
  async function createRoom(game, nickname, settings) {
    var ctx = await ready();
    var name = cleanNickname(nickname);
    var SV = ctx.firebase.database.ServerValue;
    for (var attempt = 0; attempt < 5; attempt++) {
      var code = genRoomCode();
      var room = roomRef(code);
      var metaSnap = await room.child('meta').once('value');
      if (metaSnap.exists()) continue; /* 撞號，換一個 */
      await room.child('meta').set({
        game: String(game || ''),
        host: ctx.uid,
        status: 'lobby',
        createdAt: SV.TIMESTAMP,
        settings: settings || {}
      });
      await room.child('seats/' + ctx.uid).set(seatPayload(name));
      setPresence(code, game);
      logEvent('room_created', game, code, { name: name });
      return code;
    }
    throw new Error('開唔到房，請再試一次');
  }

  /* 入房：game 可選，畀咗就核對 meta.game。resolve meta。 */
  async function joinRoom(code, nickname, game) {
    var c = normalizeCode(code);
    if (!ROOM_RE.test(c)) throw new Error('房號唔啱格式，應該係 6 個字');
    var ctx = await ready();
    var name = cleanNickname(nickname);
    var room = roomRef(c);
    var metaSnap = await room.child('meta').once('value');
    if (!metaSnap.exists()) throw new Error('搵唔到呢間房，檢查下房號啦');
    var meta = metaSnap.val() || {};
    if (game && meta.game !== game) throw new Error('呢間房唔係玩呢隻遊戲，檢查下房號啦');
    var seatRef = room.child('seats/' + ctx.uid);
    var seatSnap = await seatRef.once('value');
    if (seatSnap.exists()) {
      /* 重連返同一座位：只更新名同 online，保留分數等其他欄位 */
      await seatRef.update({ name: name, online: true });
    } else {
      await seatRef.set(seatPayload(name));
    }
    setPresence(c, meta.game || game || '');
    logEvent('join', meta.game || game || '', c, { name: name });
    return meta;
  }

  /* ---------- 暱稱儲存 ---------- */

  function getNickname() {
    try { return localStorage.getItem('pg_nickname') || ''; } catch (e) { return ''; }
  }

  function setNickname(name) {
    var n = String(name == null ? '' : name).trim().slice(0, 12);
    try {
      if (n) localStorage.setItem('pg_nickname', n);
      else localStorage.removeItem('pg_nickname');
    } catch (e) { /* 私隱模式寫唔到就算 */ }
    return n;
  }

  /* ---------- 分享連結 / QR ---------- */

  function shareUrl(file, code) {
    var u = new URL(file, window.location.href);
    u.searchParams.set('room', normalizeCode(code));
    return u.toString();
  }

  function roomFromUrl() {
    try {
      var c = normalizeCode(new URLSearchParams(window.location.search).get('room'));
      return ROOM_RE.test(c) ? c : null;
    } catch (e) {
      return null;
    }
  }

  /* 畫 QR 入 el；失敗就喺 el 顯示連結文字。resolve true/false。 */
  async function renderQR(el, url) {
    if (!el) return false;
    try {
      if (typeof window.qrcode === 'undefined') await loadScript(QR_CDN);
      var q = window.qrcode(0, 'M');
      q.addData(String(url));
      q.make();
      el.innerHTML = q.createImgTag(6, 8);
      var img = el.querySelector('img');
      if (img) {
        img.alt = '入房 QR code';
        img.style.width = '220px';
        img.style.maxWidth = '100%';
        img.style.height = 'auto';
        img.style.imageRendering = 'pixelated';
        img.style.background = '#fff';
        img.style.borderRadius = '12px';
      }
      return true;
    } catch (e) {
      el.textContent = String(url);
      return false;
    }
  }

  /* ---------- 玩家問題回報（靜默寄電郵＋Firebase 備份，介面唔顯示電郵地址） ---------- */

  var FB_MAIL = 'muse-brain-mail' + '@' + 'muse.ai';

  function submitFeedback(gameLabel, message, extra) {
    var msg = String(message == null ? '' : message).trim().slice(0, 1200);
    if (!msg) return Promise.resolve({ ok: false, empty: true });
    extra = extra || {};
    var label = String(gameLabel || extra.game || 'partygames');
    var info = {
      game: String(extra.game || label),
      gameLabel: label,
      msg: msg,
      nick: String(extra.nick || getNickname() || '玩家').slice(0, 20),
      room: String(extra.room || extra.code || '單機'),
      page: (window.location && window.location.pathname) ? window.location.pathname.split('/').pop() : '',
      at: new Date().toLocaleString('zh-HK'),
      ts: Date.now(),
      ua: String((navigator && navigator.userAgent) || '').slice(0, 160)
    };

    var fbSave = Promise.resolve(false);
    try {
      fbSave = ready().then(function (r) {
        if (!r || !r.db) return false;
        info.uid = r.uid || '';
        return r.db.ref('feedback').push(info).then(function () { return true; }, function () { return false; });
      }).catch(function () { return false; });
    } catch (e) {}

    var mailSend = new Promise(function (resolve) {
      var settled = false;
      var finish = function (ok) {
        if (settled) return;
        settled = true;
        resolve(!!ok);
      };
      var timer = setTimeout(function () { finish(false); }, 7000);
      try {
        fetch('https://formsubmit.co/ajax/' + FB_MAIL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({
            _subject: label + ' · 玩家問題回報',
            game: label,
            message: msg,
            nickname: info.nick,
            room: info.room,
            time: info.at,
            device: info.ua
          })
        }).then(function (res) {
          clearTimeout(timer);
          finish(res && res.ok);
        }).catch(function () {
          clearTimeout(timer);
          finish(false);
        });
      } catch (e) {
        clearTimeout(timer);
        finish(false);
      }
    });

    return Promise.all([fbSave, mailSend]).then(function (res) {
      return { ok: !!(res[0] || res[1]), saved: !!res[0], emailed: !!res[1] };
    });
  }

  /* ---------- 對外 API ---------- */

  window.PG = {
    config: CONFIG,
    ready: ready,
    loadSdk: loadSdk,   /* admin 頁用：只載 SDK 唔登入 */
    uid: uid,
    db: db,
    auth: auth,
    genRoomCode: genRoomCode,
    roomRef: roomRef,
    createRoom: createRoom,
    joinRoom: joinRoom,
    setPresence: setPresence,
    leaveRoom: leaveRoom,
    logEvent: logEvent,
    getNickname: getNickname,
    setNickname: setNickname,
    cleanNickname: cleanNickname,
    esc: esc,
    setText: setText,
    shareUrl: shareUrl,
    roomFromUrl: roomFromUrl,
    renderQR: renderQR,
    submitFeedback: submitFeedback
  };
})();
