// 網站前台用的程式（民眾瀏覽時呼叫）
import { json, bad, readJson, HttpError, cleanText, decodeImage, sourceHash, country, isBot, twDay, hmacHex } from './util.js';
import { saveMedia, mediaResponse } from './media.js';

export const CONTENT_KEYS = ['origin', 'journey', 'science', 'personality', 'quiz'];
const LANGS = ['zh', 'en', 'ja'];
const DEFAULT_TYPES = ['附著', '吸收', '適應', '探索', '平衡', '連結', '守護', '再生'];
export const SUB_LIMITS = { title: 40, nickname: 30, location: 60, story: 600, photoBytes: 1_200_000 };

// 同一來源在一段時間內最多做幾次
async function tooMany(env, table, src, minutes, max) {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE source_hash = ? AND created_at > ?`).bind(src, since).first();
  return row.n >= max;
}

// ===== 網站內容 =====
async function getContent(env) {
  const { results } = await env.DB.prepare('SELECT key, value, updated_at FROM content').all();
  const out = {};
  let latest = '';
  for (const r of results) {
    if (!CONTENT_KEYS.includes(r.key)) continue;
    out[r.key] = JSON.parse(r.value);
    if (r.updated_at > latest) latest = r.updated_at;
  }
  return json({ content: out, updated_at: latest || null });
}

// ===== 民眾投稿 =====
async function listApproved(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, created_at, title, nickname, location, story, media_id FROM submissions WHERE status = 'approved' ORDER BY created_at ASC, id ASC LIMIT 500"
  ).all();
  return json({
    items: results.map((r) => ({
      id: r.id, created_at: r.created_at, title: r.title, nickname: r.nickname, location: r.location, story: r.story,
      photo_url: r.media_id ? '/api/photo/' + r.media_id : ''
    }))
  });
}

async function submit(env, request) {
  const body = await readJson(request, 2_000_000);
  // 防機器人：看不見的欄位被填了，就假裝成功但不存
  if (body.website) return json({ ok: true }, 201);
  const title = cleanText(body.title, SUB_LIMITS.title);
  const nickname = cleanText(body.nickname, SUB_LIMITS.nickname);
  const location = cleanText(body.location, SUB_LIMITS.location);
  const story = cleanText(body.story, SUB_LIMITS.story, { multiline: true });
  const missing = [];
  if (!title) missing.push('title');
  if (!nickname) missing.push('nickname');
  if (!location) missing.push('location');
  if (!story) missing.push('story');
  if (!body.photo) missing.push('photo');
  if (body.consent !== true) missing.push('consent');
  if (missing.length) return bad('invalid', 400, { fields: missing });
  const img = decodeImage(body.photo, SUB_LIMITS.photoBytes);

  const src = await sourceHash(env, request, 'submit');
  if (await tooMany(env, 'submissions', src, 60, 5)) return bad('rate_limited', 429);

  const mediaId = await saveMedia(env, { kind: 'submission', mime: img.mime, b64: img.b64, size: img.size });
  const lang = LANGS.includes(body.lang) ? body.lang : 'zh';
  // 不管前端送什麼，狀態一律是「待審核」
  await env.DB.prepare("INSERT INTO submissions (title, nickname, location, story, media_id, status, source_hash, lang) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)")
    .bind(title, nickname, location, story, mediaId, src, lang).run();
  return json({ ok: true }, 201);
}

// 照片：網站內容的照片都能看；投稿照片只有「已核准」的才公開
async function photo(env, id) {
  const m = await env.DB.prepare('SELECT kind FROM media WHERE id = ?').bind(id).first();
  if (!m) return new Response('Not found', { status: 404 });
  if (m.kind === 'submission') {
    const s = await env.DB.prepare("SELECT 1 AS ok FROM submissions WHERE media_id = ? AND status = 'approved'").bind(id).first();
    if (!s) return new Response('Not found', { status: 404 });
    return mediaResponse(env, id, { cache: 'public, max-age=3600' });
  }
  return mediaResponse(env, id);
}

// ===== 瀏覽統計（只記數字，不記是誰） =====
async function hit(env, request) {
  const body = await readJson(request, 2000).catch(() => ({}));
  const ua = request.headers.get('User-Agent') || '';
  if (isBot(ua)) return json({ ok: true });
  const lang = LANGS.includes(body.lang) ? body.lang : 'zh';
  const day = twDay();   // 以臺灣日期分日
  const c = country(request);
  // 當天的匿名代號：IP＋瀏覽器＋日期＋密鑰雜湊，隔天就換一個，無法回推是誰
  const v = (await hmacHex(env.SESSION_SECRET, 'visit:' + day + ':' + (request.headers.get('CF-Connecting-IP') || '') + ':' + ua)).slice(0, 24);
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO stats_seen (day, v) VALUES (?, ?)').bind(day, v).run();
  const isNew = ins.meta && ins.meta.changes > 0 ? 1 : 0;
  await env.DB.prepare(
    'INSERT INTO stats_daily (day, country, lang, views, visitors) VALUES (?, ?, ?, 1, ?) ON CONFLICT (day, country, lang) DO UPDATE SET views = views + 1, visitors = visitors + excluded.visitors'
  ).bind(day, c, lang, isNew).run();
  // 偶爾清掉兩天前的匿名代號
  if (Math.random() < 0.02) {
    const old = twDay(new Date(Date.now() - 2 * 86400_000));
    await env.DB.prepare('DELETE FROM stats_seen WHERE day < ?').bind(old).run();
  }
  return json({ ok: true });
}

async function langSwitch(env, request) {
  const body = await readJson(request, 2000).catch(() => ({}));
  if (!LANGS.includes(body.lang) || isBot(request.headers.get('User-Agent') || '')) return json({ ok: true });
  await env.DB.prepare('INSERT INTO stats_lang (day, lang, n) VALUES (?, ?, 1) ON CONFLICT (day, lang) DO UPDATE SET n = n + 1').bind(twDay(), body.lang).run();
  return json({ ok: true });
}

// ===== 心理測驗統計 =====
async function quizResult(env, request) {
  const body = await readJson(request, 2000);
  let types = DEFAULT_TYPES;
  const row = await env.DB.prepare("SELECT value FROM content WHERE key = 'personality'").first();
  if (row) { try { types = JSON.parse(row.value).types.map((t) => t.key); } catch { /* 用預設 */ } }
  if (!types.includes(body.type)) return bad('bad_type');
  const lang = LANGS.includes(body.lang) ? body.lang : 'zh';
  const src = await sourceHash(env, request, 'quiz');
  if (await tooMany(env, 'quiz_results', src, 60, 20)) return json({ ok: true });
  await env.DB.prepare('INSERT INTO quiz_results (type, lang, source_hash) VALUES (?, ?, ?)').bind(body.type, lang, src).run();
  return json({ ok: true }, 201);
}

// ===== 蘭獸跑酷排行榜 =====
const TOP_SQL = 'SELECT nickname, MAX(score) AS score, MIN(created_at) AS first_at FROM runner_scores GROUP BY nickname ORDER BY score DESC, first_at ASC LIMIT ?';
async function topScores(env) {
  const { results } = await env.DB.prepare(TOP_SQL).bind(10).all();
  // 補上公尺、蘭花數（取該暱稱最高分那一筆）
  const items = [];
  for (const r of results) {
    const d = await env.DB.prepare('SELECT meters, orchids FROM runner_scores WHERE nickname = ? AND score = ? ORDER BY created_at ASC LIMIT 1').bind(r.nickname, r.score).first();
    items.push({ nickname: r.nickname, score: r.score, meters: d ? d.meters : 0, orchids: d ? d.orchids : 0 });
  }
  return items;
}
async function scores(env, request) {
  if (request.method === 'GET') return json({ top: await topScores(env) });
  const body = await readJson(request, 2000);
  const nickname = cleanText(body.nickname, 12);
  if (!nickname) return bad('bad_nickname');
  const score = Number(body.score), meters = Number(body.meters), orchids = Number(body.orchids);
  const ok = [score, meters, orchids].every((n) => Number.isInteger(n) && n >= 0)
    && score >= 1 && score <= 1_000_000 && meters <= 200_000 && orchids <= meters
    && score === meters + orchids * 10;   // 和遊戲的計分方式一致：公尺數＋每朵蘭花 10 分
  if (!ok) return bad('bad_score');
  const src = await sourceHash(env, request, 'run');
  if (await tooMany(env, 'runner_scores', src, 60, 10)) return bad('rate_limited', 429);
  await env.DB.prepare('INSERT INTO runner_scores (nickname, score, meters, orchids, source_hash) VALUES (?, ?, ?, ?, ?)')
    .bind(nickname, score, meters, orchids, src).run();
  const best = await env.DB.prepare('SELECT MAX(score) AS s FROM runner_scores WHERE nickname = ?').bind(nickname).first();
  const rank = await env.DB.prepare('SELECT count(*) + 1 AS r FROM (SELECT nickname, MAX(score) AS s FROM runner_scores GROUP BY nickname) WHERE s > ?').bind(best.s).first();
  return json({ ok: true, best: best.s, improved: best.s === score, rank: rank.r, top: await topScores(env) }, 201);
}

// ===== 路由 =====
export async function handlePublic(env, request, parts) {
  const [name, arg] = parts;
  const method = request.method;
  if (name === 'content' && method === 'GET') return getContent(env);
  if (name === 'submissions' && method === 'GET') return listApproved(env);
  if (name === 'submit' && method === 'POST') return submit(env, request);
  if (name === 'photo' && method === 'GET' && /^\d+$/.test(arg || '')) return photo(env, Number(arg));
  if (name === 'hit' && method === 'POST') return hit(env, request);
  if (name === 'lang' && method === 'POST') return langSwitch(env, request);
  if (name === 'quiz-result' && method === 'POST') return quizResult(env, request);
  if (name === 'scores' && (method === 'GET' || method === 'POST')) return scores(env, request);
  throw new HttpError(404, 'not_found');
}
