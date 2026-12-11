// 管理後台用的程式（需要登入）
import { json, bad, readJson, HttpError, cleanText, decodeImage, sourceHash, nowIso, twDay } from './util.js';
import {
  ROLE_LEVEL, ROLE_NAME, hashPassword, verifyPassword, passwordProblem,
  makeSessionCookie, clearCookie, currentAdmin, requireRole, audit
} from './auth.js';
import { saveMedia, deleteMedia, mediaResponse } from './media.js';
import { CONTENT_KEYS } from './public.js';

const isHttps = (request) => new URL(request.url).protocol === 'https:';
const USERNAME_RE = /^[a-z0-9_.-]{3,30}$/;
// 各區塊誰可以改：起源、足跡、圖鑑＝中級以上；天賦鑑定、知識問答＝高級
const CONTENT_ROLE = { origin: 'editor', journey: 'editor', science: 'editor', personality: 'super', quiz: 'super' };
const CONTENT_NAME = { origin: '01 起源傳說', personality: '02 天賦鑑定', journey: '03 冒險足跡', science: '04 生態圖鑑', quiz: '06 蘭獸樂園・知識闖關' };
const publicAdmin = (a) => ({ id: a.id, username: a.username, display_name: a.display_name, role: a.role });

// ===== 第一次使用：建立第一個高級管理員 =====
async function status(env, request) {
  const n = await env.DB.prepare('SELECT count(*) AS n FROM admin_users').first();
  const admin = await currentAdmin(env, request);
  return json({ needsSetup: n.n === 0, admin: admin ? publicAdmin(admin) : null, roleNames: ROLE_NAME });
}

async function setup(env, request) {
  const body = await readJson(request);
  const n = await env.DB.prepare('SELECT count(*) AS n FROM admin_users').first();
  if (n.n > 0) return bad('already_setup', 409);
  if (!env.SETUP_CODE || env.SETUP_CODE.length < 8) return bad('setup_code_missing', 500);
  const src = await sourceHash(env, request, 'login');
  if (await loginBlocked(env, src)) return bad('too_many_attempts', 429);
  if (String(body.code || '') !== env.SETUP_CODE) { await failLogin(env, src); return bad('bad_setup_code', 403); }
  const user = await newUserFields(body);
  const row = await env.DB.prepare("INSERT INTO admin_users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'super') RETURNING id, username, display_name, role, session_version")
    .bind(user.username, user.display_name, user.password_hash).first();
  await audit(env, row, 'setup', '建立第一個高級管理員 ' + row.username);
  return json({ ok: true, admin: publicAdmin(row) }, 201, { 'Set-Cookie': await makeSessionCookie(env, row, isHttps(request)) });
}

async function newUserFields(body) {
  const username = String(body.username || '').trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new HttpError(400, 'bad_username');
  const display_name = cleanText(body.display_name, 30);
  if (!display_name) throw new HttpError(400, 'bad_display_name');
  const p = passwordProblem(body.password);
  if (p) throw new HttpError(400, p);
  return { username, display_name, password_hash: await hashPassword(body.password) };
}

// ===== 登入、登出、改密碼 =====
async function loginBlocked(env, src) {
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const r = await env.DB.prepare('SELECT count(*) AS n FROM login_failures WHERE source_hash = ? AND at > ?').bind(src, since).first();
  return r.n >= 20;
}
async function failLogin(env, src) {
  await env.DB.prepare('INSERT INTO login_failures (source_hash) VALUES (?)').bind(src).run();
  if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM login_failures WHERE at < ?').bind(new Date(Date.now() - 86400_000).toISOString()).run();
}

async function login(env, request) {
  const body = await readJson(request);
  const src = await sourceHash(env, request, 'login');
  if (await loginBlocked(env, src)) return bad('too_many_attempts', 429);
  const username = String(body.username || '').trim().toLowerCase();
  const u = await env.DB.prepare('SELECT * FROM admin_users WHERE username = ?').bind(username).first();
  const fail = async () => { await failLogin(env, src); return bad('bad_login', 401); };
  if (!u) { await verifyPassword(String(body.password || ''), 'pbkdf2$1000$00$00'); return fail(); }
  if (u.locked_until && u.locked_until > nowIso()) return bad('locked', 423, { until: u.locked_until });
  if (!(await verifyPassword(String(body.password || ''), u.password_hash))) {
    const n = u.failed_logins + 1;
    const lock = n >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null;
    await env.DB.prepare('UPDATE admin_users SET failed_logins = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : n, lock, u.id).run();
    if (lock) await audit(env, null, 'login_locked', '帳號 ' + u.username);
    return fail();
  }
  if (!u.active) return bad('disabled', 403);
  await env.DB.prepare('UPDATE admin_users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').bind(nowIso(), u.id).run();
  return json({ ok: true, admin: publicAdmin(u) }, 200, { 'Set-Cookie': await makeSessionCookie(env, u, isHttps(request)) });
}

async function logout(env, request) {
  return json({ ok: true }, 200, { 'Set-Cookie': clearCookie(isHttps(request)) });
}

async function password(env, request) {
  const admin = await requireRole(env, request, 'basic');
  const body = await readJson(request);
  const u = await env.DB.prepare('SELECT password_hash FROM admin_users WHERE id = ?').bind(admin.id).first();
  if (!(await verifyPassword(String(body.current || ''), u.password_hash))) return bad('bad_current_password', 400);
  const p = passwordProblem(body.next);
  if (p) return bad(p);
  // 改密碼後，其他裝置上的登入一起失效
  const row = await env.DB.prepare('UPDATE admin_users SET password_hash = ?, session_version = session_version + 1 WHERE id = ? RETURNING id, session_version')
    .bind(await hashPassword(body.next), admin.id).first();
  await audit(env, admin, 'change_password', '自己的密碼');
  return json({ ok: true }, 200, { 'Set-Cookie': await makeSessionCookie(env, row, isHttps(request)) });
}

// ===== 儀表板 =====
async function dashboard(env, request) {
  const admin = await requireRole(env, request, 'basic');
  const d0 = twDay();
  const dayAgo = (n) => twDay(new Date(Date.now() - n * 86400_000));
  const since30 = dayAgo(29), since7 = dayAgo(6);
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  const [daily, countries, langs, switches, subs, quizAll, quiz30, top] = await env.DB.batch([
    q('SELECT day, SUM(views) AS views, SUM(visitors) AS visitors FROM stats_daily WHERE day >= ? GROUP BY day ORDER BY day', since30),
    q('SELECT country, SUM(views) AS views, SUM(visitors) AS visitors FROM stats_daily WHERE day >= ? GROUP BY country ORDER BY visitors DESC, views DESC LIMIT 12', since30),
    q('SELECT lang, SUM(views) AS views, SUM(visitors) AS visitors FROM stats_daily WHERE day >= ? GROUP BY lang', since30),
    q('SELECT lang, SUM(n) AS n FROM stats_lang WHERE day >= ? GROUP BY lang', since30),
    q('SELECT status, count(*) AS n FROM submissions GROUP BY status'),
    q('SELECT type, count(*) AS n FROM quiz_results GROUP BY type ORDER BY n DESC'),
    q('SELECT type, count(*) AS n FROM quiz_results WHERE created_at >= ? GROUP BY type ORDER BY n DESC', new Date(Date.now() - 30 * 86400_000).toISOString()),
    q('SELECT nickname, MAX(score) AS score FROM runner_scores GROUP BY nickname ORDER BY score DESC LIMIT 5')
  ]);
  const series = [];
  const byDay = Object.fromEntries(daily.results.map((r) => [r.day, r]));
  for (let i = 29; i >= 0; i--) {
    const d = dayAgo(i);
    series.push({ day: d, views: byDay[d]?.views || 0, visitors: byDay[d]?.visitors || 0 });
  }
  const sum = (from) => series.filter((s) => s.day >= from).reduce((a, s) => ({ views: a.views + s.views, visitors: a.visitors + s.visitors }), { views: 0, visitors: 0 });
  const subCount = Object.fromEntries(subs.results.map((r) => [r.status, r.n]));
  return json({
    me: publicAdmin(admin),
    totals: { today: sum(d0), d7: sum(since7), d30: sum(since30) },
    series, countries: countries.results, langs: langs.results, switches: switches.results,
    submissions: { pending: subCount.pending || 0, approved: subCount.approved || 0, rejected: subCount.rejected || 0 },
    quiz: { all: quizAll.results, d30: quiz30.results },
    runnerTop: top.results
  });
}

// ===== 網站內容 =====
function validateContent(key, value) {
  const s = JSON.stringify(value);
  if (s.length > 1_500_000) throw new HttpError(413, 'content_too_large');
  const isArr = Array.isArray(value);
  if (['origin', 'journey', 'science', 'quiz'].includes(key)) {
    if (!isArr || value.some((it) => !it || typeof it !== 'object' || Array.isArray(it))) throw new HttpError(400, 'bad_content');
    if (key !== 'quiz' && value.some((it) => !it.title || typeof it.title !== 'object')) throw new HttpError(400, 'bad_content');
  }
  if (key === 'personality') {
    if (!value || !Array.isArray(value.questions) || !Array.isArray(value.types) || !value.types.length) throw new HttpError(400, 'bad_content');
    const keys = new Set(value.types.map((t) => t.key));
    if (keys.size !== value.types.length || [...keys].some((k) => !k)) throw new HttpError(400, 'bad_types');
    for (const qn of value.questions) {
      if (!qn || !Array.isArray(qn.options) || !qn.options.length) throw new HttpError(400, 'bad_content');
      if (qn.options.some((o) => !keys.has(o.type))) throw new HttpError(400, 'bad_option_type');
    }
  }
  // 圖片位址只能是網站自己的圖（images/…）或後台上傳的圖（/api/photo/…），不接受外部網址或程式碼
  const badSrc = [];
  JSON.stringify(value, (k, v) => {
    if (k === 'src' && typeof v === 'string' && !/^\/?(images\/[\w\-./]+|api\/photo\/\d+)$/.test(v)) badSrc.push(v);
    return v;
  });
  if (badSrc.length) throw new HttpError(400, 'bad_photo_src', { src: badSrc.slice(0, 3) });
}

async function content(env, request, key) {
  if (!CONTENT_KEYS.includes(key)) throw new HttpError(404, 'not_found');
  const admin = await requireRole(env, request, CONTENT_ROLE[key]);
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT value, updated_at, updated_by FROM content WHERE key = ?').bind(key).first();
    const { results } = await env.DB.prepare('SELECT id, saved_at, saved_by FROM content_history WHERE key = ? ORDER BY id DESC LIMIT 30').bind(key).all();
    return json({ key, value: row ? JSON.parse(row.value) : null, updated_at: row?.updated_at || null, updated_by: row?.updated_by || null, history: results });
  }
  const body = await readJson(request, 1_600_000);
  validateContent(key, body.value);
  const old = await env.DB.prepare('SELECT value, updated_at FROM content WHERE key = ?').bind(key).first();
  // 避免兩個人同時編輯時互相蓋掉：送出時要附上「開始編輯時的版本時間」
  if (old && body.base !== undefined && body.base !== old.updated_at) return bad('conflict', 409, { updated_at: old.updated_at });
  const value = JSON.stringify(body.value);
  const t = nowIso();
  const stmts = [];
  if (old) stmts.push(env.DB.prepare('INSERT INTO content_history (key, value, saved_by) VALUES (?, ?, ?)').bind(key, old.value, admin.display_name));
  stmts.push(env.DB.prepare('INSERT INTO content (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
    .bind(key, value, t, admin.display_name));
  stmts.push(env.DB.prepare('DELETE FROM content_history WHERE key = ? AND id NOT IN (SELECT id FROM content_history WHERE key = ? ORDER BY id DESC LIMIT 30)').bind(key, key));
  await env.DB.batch(stmts);
  await audit(env, admin, 'update_content', CONTENT_NAME[key]);
  return json({ ok: true, updated_at: t });
}

async function contentVersion(env, request, key, id) {
  if (!CONTENT_KEYS.includes(key)) throw new HttpError(404, 'not_found');
  await requireRole(env, request, CONTENT_ROLE[key]);
  const row = await env.DB.prepare('SELECT value, saved_at, saved_by FROM content_history WHERE key = ? AND id = ?').bind(key, id).first();
  if (!row) throw new HttpError(404, 'not_found');
  return json({ value: JSON.parse(row.value), saved_at: row.saved_at, saved_by: row.saved_by });
}

async function uploadMedia(env, request) {
  const admin = await requireRole(env, request, 'editor');
  const body = await readJson(request, 3_000_000);
  const img = decodeImage(body.photo, 2_000_000);
  const id = await saveMedia(env, { kind: 'content', mime: img.mime, b64: img.b64, size: img.size, by: admin.display_name });
  await audit(env, admin, 'upload_photo', '圖片 #' + id, { size: img.size });
  return json({ ok: true, id, src: '/api/photo/' + id }, 201);
}

// ===== 投稿審核 =====
async function submissions(env, request) {
  await requireRole(env, request, 'basic');
  const url = new URL(request.url);
  const st = ['pending', 'approved', 'rejected'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'pending';
  const order = st === 'pending' ? 'ASC' : 'DESC';
  const { results } = await env.DB.prepare(`SELECT id, title, nickname, location, story, media_id, status, reason, lang, imported_from, created_at, reviewed_at, reviewed_by FROM submissions WHERE status = ? ORDER BY created_at ${order} LIMIT 200`).bind(st).all();
  const counts = await env.DB.prepare('SELECT status, count(*) AS n FROM submissions GROUP BY status').all();
  return json({ status: st, items: results, counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])) });
}

async function adminPhoto(env, request, id) {
  await requireRole(env, request, 'basic');
  return mediaResponse(env, id, { cache: 'private, no-store' });
}

async function review(env, request) {
  const admin = await requireRole(env, request, 'basic');
  const body = await readJson(request);
  const id = Number(body.id);
  const next = { approve: 'approved', reject: 'rejected', pending: 'pending' }[body.action];
  if (!Number.isInteger(id) || !next) return bad('bad_request');
  const reason = next === 'rejected' ? cleanText(body.reason || '', 200) : null;
  if (reason === null && next === 'rejected') return bad('reason_too_long');
  const s = await env.DB.prepare('SELECT id, title FROM submissions WHERE id = ?').bind(id).first();
  if (!s) return bad('not_found', 404);
  await env.DB.prepare('UPDATE submissions SET status = ?, reason = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?')
    .bind(next, reason || null, nowIso(), admin.display_name, id).run();
  await audit(env, admin, { approved: 'approve_submission', rejected: 'reject_submission', pending: 'unreview_submission' }[next], `投稿 #${id}「${s.title}」`, reason ? { reason } : null);
  return json({ ok: true });
}

async function deleteSubmission(env, request) {
  const admin = await requireRole(env, request, 'editor');
  const body = await readJson(request);
  const id = Number(body.id);
  const s = await env.DB.prepare('SELECT id, title, nickname, media_id FROM submissions WHERE id = ?').bind(id).first();
  if (!s) return bad('not_found', 404);
  await audit(env, admin, 'delete_submission', `投稿 #${id}「${s.title}」`, { nickname: s.nickname });
  await env.DB.prepare('DELETE FROM submissions WHERE id = ?').bind(id).run();
  await deleteMedia(env, s.media_id);
  return json({ ok: true });
}

// ===== 跑酷排行榜管理 =====
async function adminScores(env, request) {
  const admin = await requireRole(env, request, 'super');
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, nickname, score, meters, orchids, created_at FROM runner_scores ORDER BY score DESC, created_at ASC LIMIT 200').all();
    return json({ items: results });
  }
  const body = await readJson(request);
  if (body.nickname) {
    const r = await env.DB.prepare('DELETE FROM runner_scores WHERE nickname = ?').bind(String(body.nickname)).run();
    await audit(env, admin, 'delete_scores', '排行榜暱稱「' + body.nickname + '」', { removed: r.meta.changes });
    return json({ ok: true, removed: r.meta.changes });
  }
  const id = Number(body.id);
  const s = await env.DB.prepare('SELECT nickname, score FROM runner_scores WHERE id = ?').bind(id).first();
  if (!s) return bad('not_found', 404);
  await env.DB.prepare('DELETE FROM runner_scores WHERE id = ?').bind(id).run();
  await audit(env, admin, 'delete_score', `排行榜「${s.nickname}」${s.score} 分`);
  return json({ ok: true });
}

// ===== 帳號管理（高級） =====
async function users(env, request) {
  const admin = await requireRole(env, request, 'super');
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, username, display_name, role, active, created_at, last_login_at, locked_until FROM admin_users ORDER BY id').all();
    return json({ items: results, me: admin.id });
  }
  const body = await readJson(request);
  if (body.op === 'create') {
    if (!ROLE_LEVEL[body.role]) return bad('bad_role');
    const u = await newUserFields(body);
    const exists = await env.DB.prepare('SELECT 1 FROM admin_users WHERE username = ?').bind(u.username).first();
    if (exists) return bad('username_taken', 409);
    await env.DB.prepare('INSERT INTO admin_users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)').bind(u.username, u.display_name, u.password_hash, body.role).run();
    await audit(env, admin, 'create_admin', '帳號 ' + u.username, { role: body.role });
    return json({ ok: true }, 201);
  }
  const id = Number(body.id);
  const target = await env.DB.prepare('SELECT id, username, role, active FROM admin_users WHERE id = ?').bind(id).first();
  if (!target) return bad('not_found', 404);
  if (body.op === 'update') {
    const role = body.role === undefined ? target.role : body.role;
    const active = body.active === undefined ? target.active : (body.active ? 1 : 0);
    if (!ROLE_LEVEL[role]) return bad('bad_role');
    if (id === admin.id && (role !== target.role || !active)) return bad('cannot_change_self');
    if (target.role === 'super' && target.active && (role !== 'super' || !active)) {
      const n = await env.DB.prepare("SELECT count(*) AS n FROM admin_users WHERE role = 'super' AND active = 1").first();
      if (n.n <= 1) return bad('last_super');
    }
    const name = body.display_name === undefined ? null : cleanText(body.display_name, 30);
    if (body.display_name !== undefined && !name) return bad('bad_display_name');
    await env.DB.prepare('UPDATE admin_users SET role = ?, active = ?, display_name = COALESCE(?, display_name), session_version = session_version + CASE WHEN ? THEN 1 ELSE 0 END WHERE id = ?')
      .bind(role, active, name, (role !== target.role || active !== target.active) ? 1 : 0, id).run();
    await audit(env, admin, 'update_admin', '帳號 ' + target.username, { role, active: !!active });
    return json({ ok: true });
  }
  if (body.op === 'reset_password') {
    const p = passwordProblem(body.password);
    if (p) return bad(p);
    await env.DB.prepare('UPDATE admin_users SET password_hash = ?, failed_logins = 0, locked_until = NULL, session_version = session_version + 1 WHERE id = ?')
      .bind(await hashPassword(body.password), id).run();
    await audit(env, admin, 'reset_password', '帳號 ' + target.username);
    return json({ ok: true });
  }
  if (body.op === 'unlock') {
    await env.DB.prepare('UPDATE admin_users SET failed_logins = 0, locked_until = NULL WHERE id = ?').bind(id).run();
    await audit(env, admin, 'unlock_admin', '帳號 ' + target.username);
    return json({ ok: true });
  }
  return bad('bad_request');
}

async function auditLog(env, request) {
  await requireRole(env, request, 'super');
  const { results } = await env.DB.prepare('SELECT id, at, admin_name, action, target, detail FROM audit_logs ORDER BY id DESC LIMIT 300').all();
  return json({ items: results });
}

// ===== 從舊的 Supabase 投稿系統搬資料（只搬「已核准」的，搬過的不會重複） =====
const SB = { url: 'https://fcdovmbqawnwgbrwvyhe.supabase.co', key: 'sb_publishable_QxJVNBjZXRV9mRH12vqnGw_2k48rOjy', bucket: 'submission-photos' };
async function importSupabase(env, request) {
  const admin = await requireRole(env, request, 'super');
  const h = { apikey: SB.key, Authorization: 'Bearer ' + SB.key };
  const r = await fetch(SB.url + '/rest/v1/submissions?select=id,created_at,title,nickname,location,story,photo_path,status&order=created_at.asc&limit=500', { headers: h });
  if (!r.ok) return bad('supabase_failed', 502, { status: r.status });
  const rows = await r.json();
  let added = 0, skipped = 0;
  const failed = [];
  for (const row of rows) {
    const tag = 'supabase:' + row.id;
    const exists = await env.DB.prepare('SELECT 1 FROM submissions WHERE imported_from = ?').bind(tag).first();
    if (exists) { skipped++; continue; }
    let mediaId = null;
    if (row.photo_path) {
      const p = await fetch(SB.url + '/storage/v1/object/public/' + SB.bucket + '/' + encodeURIComponent(row.photo_path));
      if (!p.ok) { failed.push(row.id); continue; }
      const buf = new Uint8Array(await p.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
      const img = decodeImage('data:image/jpeg;base64,' + btoa(bin), 5_000_000);
      mediaId = await saveMedia(env, { kind: 'submission', mime: img.mime, b64: img.b64, size: img.size, by: '舊投稿系統' });
    }
    const status = ['pending', 'approved', 'rejected'].includes(row.status) ? row.status : 'approved';
    await env.DB.prepare('INSERT INTO submissions (title, nickname, location, story, media_id, status, imported_from, created_at, reviewed_at, reviewed_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(String(row.title || row.location || '（無標題）').slice(0, 40), String(row.nickname || '').slice(0, 30), String(row.location || '').slice(0, 60), String(row.story || ''), mediaId, status, tag,
        new Date(row.created_at || Date.now()).toISOString(), status === 'pending' ? null : nowIso(), status === 'pending' ? null : '舊投稿系統').run();
    added++;
  }
  await audit(env, admin, 'import_supabase', '從舊投稿系統搬入', { added, skipped, failed });
  return json({ ok: true, found: rows.length, added, skipped, failed });
}

// ===== 路由 =====
export async function handleAdmin(env, request, parts) {
  const [name, a, b] = parts;
  const m = request.method;
  if (name === 'status' && m === 'GET') return status(env, request);
  if (name === 'setup' && m === 'POST') return setup(env, request);
  if (name === 'login' && m === 'POST') return login(env, request);
  if (name === 'logout' && m === 'POST') return logout(env, request);
  if (name === 'password' && m === 'POST') return password(env, request);
  if (name === 'dashboard' && m === 'GET') return dashboard(env, request);
  if (name === 'content' && a && !b && (m === 'GET' || m === 'POST')) return content(env, request, a);
  if (name === 'content' && a && /^\d+$/.test(b || '') && m === 'GET') return contentVersion(env, request, a, Number(b));
  if (name === 'media' && m === 'POST') return uploadMedia(env, request);
  if (name === 'submissions' && m === 'GET') return submissions(env, request);
  if (name === 'photo' && m === 'GET' && /^\d+$/.test(a || '')) return adminPhoto(env, request, Number(a));
  if (name === 'review' && m === 'POST') return review(env, request);
  if (name === 'delete-submission' && m === 'POST') return deleteSubmission(env, request);
  if (name === 'scores' && (m === 'GET' || m === 'POST')) return adminScores(env, request);
  if (name === 'users' && (m === 'GET' || m === 'POST')) return users(env, request);
  if (name === 'audit' && m === 'GET') return auditLog(env, request);
  if (name === 'import-supabase' && m === 'POST') return importSupabase(env, request);
  throw new HttpError(404, 'not_found');
}
