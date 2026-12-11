# orchidsaur.tw 蘭獸網站

社團法人台灣蘭花產銷發展協會的蘭獸 Orchidsaur 官方網站。
網站放在 **Cloudflare Workers**（協會 togaorg011 的 Cloudflare 帳號），程式碼放在這個 GitHub repo：在 GitHub 改了檔案，Cloudflare 會自動更新網站。

## 日常維護：用後台

- 後台網址：<https://orchidsaur.tw/admin>
- 每個人用自己的帳號登入，帳號由「高級管理者」在後台的「帳號管理」新增。
- 三種等級：
  - **基礎管理者**：看儀表板、審核投稿
  - **中級管理者**：再加上修改 01 起源傳說、03 冒險足跡、04 生態圖鑑的文字與照片，以及永久刪除投稿
  - **高級管理者**：全部功能（含 02 天賦鑑定、06 知識闖關、排行榜、帳號管理、操作紀錄）
- 後台改的內容存在 Cloudflare 的資料庫（D1），不會改到 GitHub 裡的檔案。

## 檔案說明

| 檔案 / 資料夾 | 用途 |
|---|---|
| `index.html` | 網站本體（六個區塊、遊戲、投稿表單） |
| `content-loader.js` | 讀取網站內容：先用後台存的版本，沒有就用 `content/` 裡的 JSON |
| `submissions.js` | 05 與獸同行的民眾投稿（讀取、送出） |
| `content/*.json` | 最初的網站內容，也是後台還沒存過時的備用版本 |
| `images/` | 網站內建的照片 |
| `admin/` | 管理後台頁面 |
| `worker.js` | Cloudflare 的入口程式（不用改） |
| `server/` | 後台程式：登入、內容、投稿、統計（不用改） |
| `wrangler.jsonc` | Cloudflare 設定：網站名稱、資料庫（不用改） |
| `.assetsignore` | 列出不讓民眾直接打開的程式檔（不用改） |
| `_headers` | 網頁安全標頭設定（不用改） |
| `.pages.yml` | 舊的 Pages CMS 設定，已不使用，可以刪除 |
| `CNAME` | 舊的 GitHub Pages 設定，搬到 Cloudflare 後可以刪除 |

## Cloudflare 需要的設定（Workers 和 Pages → orchidsaur → 設定）

- **D1 資料庫**：寫在 `wrangler.jsonc`（資料庫名稱 `orchidsaur`），不用另外設定
- **變數和祕密**（類型選「祕密 Secret」）：
  - `SESSION_SECRET`：一串至少 32 個字的隨機英數字（登入憑證用，不可外流）
  - `SETUP_CODE`：建立第一個管理員時要輸入的代碼（建好第一個帳號後可刪除）
- 網域：orchidsaur.tw 在「臺灣網域」註冊（老闆名下），名稱伺服器指向協會的 Cloudflare

資料表會在第一次使用時自動建立，不需要手動執行 SQL。

## 安全設計

- 密碼加密儲存（PBKDF2），連續錯 5 次鎖 15 分鐘；同一來源 15 分鐘錯 20 次暫停登入
- 登入憑證放在 HttpOnly Cookie，只接受從本網站送出的修改
- 投稿一律「待審核」，核准後才公開；同一來源一小時最多 5 筆；有隱形防機器人欄位
- 統計只記數字（每日瀏覽、人數、國家、語言），不記 IP、不用追蹤 Cookie
- 每個人的操作都有紀錄；網站內容保留最近 30 個舊版本，可在後台還原
