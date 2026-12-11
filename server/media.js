// 圖片存取：照片切成小段存進資料庫，讀取時再接回來
import { base64ToBytes, sha256Hex } from './util.js';

const CHUNK = 300_000;   // 每段約 300KB（Base64 文字）

export async function saveMedia(env, { kind, mime, b64, size, by }) {
  const hash = (await sha256Hex(b64)).slice(0, 32);
  const parts = [];
  for (let i = 0; i < b64.length; i += CHUNK) parts.push(b64.slice(i, i + CHUNK));
  const row = await env.DB.prepare('INSERT INTO media (kind, mime, size, chunks, hash, uploaded_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(kind, mime, size, parts.length, hash, by || null).first();
  const id = row.id;
  await env.DB.batch(parts.map((p, i) => env.DB.prepare('INSERT INTO media_chunks (media_id, idx, data) VALUES (?, ?, ?)').bind(id, i, p)));
  return id;
}

export async function deleteMedia(env, id) {
  if (!id) return;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(id),
    env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id)
  ]);
}

export async function mediaResponse(env, id, { cache = 'public, max-age=31536000, immutable' } = {}) {
  const m = await env.DB.prepare('SELECT id, mime, chunks, hash FROM media WHERE id = ?').bind(id).first();
  if (!m) return new Response('Not found', { status: 404 });
  const { results } = await env.DB.prepare('SELECT data FROM media_chunks WHERE media_id = ? ORDER BY idx').bind(id).all();
  if (results.length !== m.chunks) return new Response('Not found', { status: 404 });
  const bytes = base64ToBytes(results.map((r) => r.data).join(''));
  return new Response(bytes, {
    headers: {
      'Content-Type': m.mime,
      'Cache-Control': cache,
      'ETag': `"${m.hash}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox"
    }
  });
}
