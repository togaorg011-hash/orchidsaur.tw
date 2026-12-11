// 所有 /api/… 的請求都交給這支程式處理
import { json, HttpError } from './util.js';
import { ensureSchema } from './schema.js';
import { handlePublic } from './public.js';
import { handleAdmin } from './admin.js';
import { checkSameOrigin } from './auth.js';

export async function handleApi(request, env) {
  try {
    if (!env.DB) throw new HttpError(500, 'db_not_connected');
    if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new HttpError(500, 'session_secret_missing');
    checkSameOrigin(request);
    await ensureSchema(env);
    const parts = new URL(request.url).pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    let res;
    if (parts[0] === 'admin') {
      res = await handleAdmin(env, request, parts.slice(1));
      res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    } else {
      res = await handlePublic(env, request, parts);
    }
    return res;
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code, ...e.extra }, e.status);
    console.error(e);
    return json({ error: 'server_error' }, 500);
  }
}
