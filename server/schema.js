// 資料表（Cloudflare D1 資料庫）
// 第一次有人使用時會自動建立，不需要手動貼 SQL。之後要加欄位，就在 MIGRATIONS 最後面加一行。

const TABLES = [
  // 管理員帳號（每人一個帳號，等級：basic 基礎／editor 中級／super 高級）
  `CREATE TABLE IF NOT EXISTS admin_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('basic','editor','super')),
    active INTEGER NOT NULL DEFAULT 1,
    failed_logins INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_login_at TEXT
  )`,
  // 操作紀錄（誰、什麼時候、做了什麼）
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    admin_id INTEGER, admin_name TEXT,
    action TEXT NOT NULL, target TEXT, detail TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS audit_logs_at ON audit_logs (at DESC)`,
  // 網站內容（origin、journey、science、personality、quiz 各一筆，內容為 JSON）
  `CREATE TABLE IF NOT EXISTS content (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_by TEXT
  )`,
  // 內容的歷史版本（改錯可以還原；每個區塊保留最近 30 版）
  `CREATE TABLE IF NOT EXISTS content_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL, value TEXT NOT NULL,
    saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    saved_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS content_history_key ON content_history (key, id DESC)`,
  // 圖片（後台上傳的照片、民眾投稿照片）；照片切成小段存，避免單筆資料太大
  `CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('content','submission')),
    mime TEXT NOT NULL, size INTEGER NOT NULL, chunks INTEGER NOT NULL,
    hash TEXT,
    uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    uploaded_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS media_chunks (
    media_id INTEGER NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY (media_id, idx)
  )`,
  // 民眾投稿（05 與獸同行）
  `CREATE TABLE IF NOT EXISTS submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL, nickname TEXT NOT NULL, location TEXT NOT NULL, story TEXT NOT NULL,
    media_id INTEGER,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    reason TEXT,
    source_hash TEXT, lang TEXT,
    imported_from TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    reviewed_at TEXT, reviewed_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS submissions_status ON submissions (status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS submissions_src ON submissions (source_hash, created_at)`,
  // 蘭獸跑酷排行榜
  `CREATE TABLE IF NOT EXISTS runner_scores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nickname TEXT NOT NULL, score INTEGER NOT NULL, meters INTEGER NOT NULL, orchids INTEGER NOT NULL,
    source_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `CREATE INDEX IF NOT EXISTS runner_scores_top ON runner_scores (score DESC, created_at ASC)`,
  `CREATE INDEX IF NOT EXISTS runner_scores_src ON runner_scores (source_hash, created_at)`,
  // 心理測驗統計（只記類型、語言、日期，不記個人資料）
  `CREATE TABLE IF NOT EXISTS quiz_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL, lang TEXT NOT NULL, source_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `CREATE INDEX IF NOT EXISTS quiz_results_at ON quiz_results (created_at)`,
  // 瀏覽統計：每天、每個國家、每種語言的瀏覽次數與造訪人數（只有數字）
  `CREATE TABLE IF NOT EXISTS stats_daily (
    day TEXT NOT NULL, country TEXT NOT NULL, lang TEXT NOT NULL,
    views INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, country, lang)
  )`,
  // 用來判斷「今天是不是已經來過」的匿名代號（每天換一次，只保留 2 天）
  `CREATE TABLE IF NOT EXISTS stats_seen (
    day TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (day, v)
  )`,
  // 語言切換次數
  `CREATE TABLE IF NOT EXISTS stats_lang (
    day TEXT NOT NULL, lang TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, lang)
  )`,
  // 登入失敗紀錄（同一來源嘗試太多次就暫停）
  `CREATE TABLE IF NOT EXISTS login_failures (
    source_hash TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `CREATE INDEX IF NOT EXISTS login_failures_src ON login_failures (source_hash, at)`
];

let ready = null;
export function ensureSchema(env) {
  if (!ready) {
    ready = env.DB.batch(TABLES.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
  }
  return ready;
}
export const _resetSchemaFlag = () => { ready = null; };
