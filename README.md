# PARTY GAMES ／ 派對遊戲啟動台

一頁選單 + 兩款網頁遊戲。純靜態檔，無後端、無建置步驟、無 npm，雙擊 `index.html` 就能玩。

## 檔案結構

```
.
├── index.html          選單首頁（部署時必須叫這個名）
├── game1.html          射龍門（單檔，無外部素材）
├── game2.html          印加寶藏（素材放 assets/）
├── images/             選單用的主視覺
│   ├── game1.jpg
│   └── game2.jpg
├── assets/             遊戲素材（全部 .webp，檔名 kebab-case）
├── docs/               設計文件、備份、工具（非網站必需，可不上傳）
│   ├── inca-art-spec.md
│   ├── inca-final-and-p1.md
│   ├── inca-art-preview.html
│   ├── inca-v1-backup.html
│   ├── partygames-handbook.md
│   ├── source/         原始 PNG 工作檔（網站不引用）
│   └── tools/palette-picker.html   主視覺抽色小工具
└── README.md
```

## 路徑規則（改名前必看）

- 全部用**相對路徑**，不要以 `/` 開頭（會被當成網域根目錄而 404）。
- 檔名只用小寫英數、`-`、`_`。**不要空格、中文、括號**。
- GitHub Pages 跑 Linux，**大小寫有別**：`Game1.html` ≠ `game1.html`。
- `game2.html` 內的 `assets/xxx.webp` 是相對它自己的位置；它搬到哪一層，`assets/` 就要跟著搬到同層。

## 新增第 4 款（或第 3 款）遊戲

1. 遊戲檔放根目錄，命名 `game3.html`。
2. 主視覺放 `images/game3.jpg`。
3. 開 `index.html`，在 `GAMES` 陣列加一筆（檔案內有現成註解範例，照抄改值）。
4. 它自己的素材放 `assets/`，檔名前綴 `g3-`（例：`g3-board.webp`），避免與印加的檔案撞名。

`GAMES` 每筆的欄位：`code` 編號標籤、`sub` 英文副標、`title` 中文名、`desc` 一句話、`url` 檔案路徑、`accent` 主色、`accent2` 強調色、`meta` 三個標籤、`image` 主視覺路徑、`art` 內建向量圖（圖片載入失敗時自動退回）。

## 主視覺規格

- **比例 4:3**，最小 1152×864，建議母檔 2400×1800。
- JPEG q80 + progressive，sRGB、無透明，單張 100–200 KB。
- 主體落在 **x 44–86% / y 14–70%**（選單右側取景框的位置）。
- 左側 44% 會被暗幕壓暗、下方 72–100% 會被底部漸層吃掉，重要內容別放進去。
- 換圖時用 `docs/tools/palette-picker.html` 抽色核對，但 accent **手動寫進 `GAMES`**，不要在頁面 runtime 自動抽色。

## 部署到 GitHub Pages

1. 新建 public repo → **Add file → Upload files**，拖入 `index.html`、`game1.html`、`game2.html`、`images/`、`assets/`（`docs/` 可略過）。
2. Commit changes。
3. **Settings → Pages → Deploy from a branch → main / (root) → Save**。
4. 等 30–60 秒：`https://<帳號>.github.io/<repo>/`。
5. 更新：再 Upload files 覆蓋同名檔，Ctrl+F5 強制重新整理。

若遊戲用到 Firebase，記得在 Firebase Console → Authentication → Settings → **Authorized domains** 加入 `<帳號>.github.io`，否則線上無法登入。
