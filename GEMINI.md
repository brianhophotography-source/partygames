# PartyGames Repo Map (`brianhophotography-source/partygames`)

Pure static frontend (vanilla HTML/CSS/JS + Firebase RTDB + GitHub Pages, no build step).
Always reply in concise **Cantonese / Traditional Chinese** (`zh-HK`).
Before modifying or creating games, activate skill `partygames-dev-standards` (and `partygames-new-game` when building a new game).

## File Map (Never read whole 100KB+ HTML files — use `rg` / targeted line slices)
- Menu / Admin / Shared: `index.html` (`var GAMES` at ~L600), `admin.html`, `common.js` (`window.PG`)
- `game1.html` (~244KB) — 新春射龍門 (single-file)
- `game2.html` (~248KB) — 印加尋寶 (`assets/*.webp`)
- `game3.html` (~134KB) — 尼泊爾啤牌 Yaniv | `yaniv-logic.js` | `assets/g3-*.webp`
- `game4.html` (~137KB) — 污糟小豬 | `mudpig-logic.js` | `images/game4-farm-bg.jpg`
- `game5.html` (~100KB) — 政變茶餐廳 | `teahouse-logic.js`
- `game6.html` (~104KB) — 誰是叉燒王 | `queue-logic.js`
- `game7.html` (~136KB) — 玫瑰情書 | `loveletter-logic.js` | `images/g7/*.webp`
- `game8.html` (~112KB) — 大話酒吧 | `waterbluff-logic.js` | `assets/g8-*.webp`
- `game9.html` (~134KB) — 香料之路 | `spiceroad-logic.js` | `images/g9/`
- `game10.html` (~166KB) — 幫龍刷牙 | `dragon-logic.js`
- `game11.html` (~206KB) — 九旗戰線 | `battleline-logic.js`
- `game12.html` (~159KB) — 衝上雲霄 | `skyteam-logic.js` | `images/g12/`

## Shared Layer (`common.js` -> `window.PG`)
- Auth/DB: `PG.ready()` -> `{ uid, db, firebase }`, `PG.uid()`, `PG.db()`, `PG.roomRef(code)` (`rooms2/{code}`)
- Rooms: `PG.createRoom(game, nick, settings)`, `PG.joinRoom(code, nick, game)`, `PG.setPresence(code, game)`, `PG.leaveRoom(code)`, `PG.logEvent(type, game, code, extra)`
- UI/Utils: `PG.getNickname()`, `PG.setNickname(n)`, `PG.cleanNickname(n)`, `PG.esc(s)`, `PG.setText(el, s)`, `PG.shareUrl(file, code)`, `PG.roomFromUrl()`, `PG.renderQR(el, url)`
- Feedback: `PG.submitFeedback(gameLabel, msg, { game, nick, code })`
- Firebase schema: `rooms2/{6-char}/{meta, seats, public, private/{uid}, hostPrivate, actions}`; host-synced tutorial timestamp at `meta/settings/tutTs` (or `tutorialTs`).

## Fast QA & Ship Commands
- Validate changed files: `node scripts/qa-check.mjs --changed` (or specific files, or `--all`)
- Ship PR & auto-merge to `main`: `./scripts/ship.sh <branch-name> "<commit-msg>" "<pr-title>"`
- Relative paths only (never leading `/`); Linux case-sensitive filenames; zero `alert`/`confirm`/`prompt`.
