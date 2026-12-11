// 管理員登入：密碼雜湊、登入憑證（Cookie）、權限等級
import { HttpError, hmacHex, safeEqual, toHex } from './util.js';

export const ROLE_LEVEL = { basic: 1, editor: 2, super: 3 };
export const ROLE_NAME = { basic: '基礎管理者', editor: '中級管理者', super: '高級管理者' };
const COOKIE = 'oa_session';
const SESSION_HOURS = 12;
const PBKDF2_ITER = 100_000;   // Cloudflare 允許的上限

// ===== 密碼 =====
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(password, salt, PBKDF2_ITER);
  return `pbkdf2$${PBKDF2_ITER}$${toHex(salt)}$${toHex(bits)}`;
}
export async function verifyPassword(password, stored) {
  const [alg, iter, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'pbkdf2') return false;
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const bits = await pbkdf2(password, salt, Number(iter));
  return safeEqual(toHex(bits), hashHex);
}
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

// 密碼規則：至少 10 個字，要同時有英文字母和數字
export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'password_short';
  if (pw.length > 200) return 'password_long';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'password_weak';
  return null;
}

// ===== 登入憑證 =====
function needSecret(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new HttpError(500, 'session_secret_missing');
  return env.SESSION_SECRET;
}
export async function makeSessionCookie(env, admin, secure) {
  const exp = Date.now() + SESSION_HOURS * 3600_000;
  const payload = `${admin.id}.${admin.session_version}.${exp}`;
  const sig = await hmacHex(needSecret(env), 'admin:' + payload);
  return `${COOKIE}=${payload}.${sig}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure ? '; Secure' : ''}`;
}
export const clearCookie = (secure) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;

function readCookie(request) {
  const all = request.headers.get('Cookie') || '';
  for (const part of all.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return '';
}

export async function currentAdmin(env, request) {
  const raw = readCookie(request);
  const m = /^(\d+)\.(\d+)\.(\d+)\.([0-9a-f]{64})$/.exec(raw);
  if (!m) return null;
  const [, id, ver, exp, sig] = m;
  if (Number(exp) < Date.now()) return null;
  const good = await hmacHex(needSecret(env), `admin:${id}.${ver}.${exp}`);
  if (!safeEqual(good, sig)) return null;
  const a = await env.DB.prepare('SELECT id, username, display_name, role, active, session_version FROM admin_users WHERE id = ?').bind(Number(id)).first();
  if (!a || !a.active || String(a.session_version) !== ver) return null;
  return a;
}

export async function requireRole(env, request, minRole) {
  const admin = await currentAdmin(env, request);
  if (!admin) throw new HttpError(401, 'login_required');
  if (ROLE_LEVEL[admin.role] < ROLE_LEVEL[minRole]) throw new HttpError(403, 'forbidden', { need: minRole });
  return admin;
}
export const can = (admin, minRole) => Boolean(admin) && ROLE_LEVEL[admin.role] >= ROLE_LEVEL[minRole];

// 防止別的網站冒用登入狀態送出修改（只接受從自己網站送出的請求）
export function checkSameOrigin(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return;
  const origin = request.headers.get('Origin');
  const host = new URL(request.url).host;
  if (origin && new URL(origin).host !== host) throw new HttpError(403, 'bad_origin');
  if (!origin) {
    const site = request.headers.get('Sec-Fetch-Site');
    if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'bad_origin');
  }
}

export async function audit(env, admin, action, target, detail) {
  await env.DB.prepare('INSERT INTO audit_logs (admin_id, admin_name, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(admin ? admin.id : null, admin ? admin.display_name : null, action, target || null, detail ? JSON.stringify(detail) : null).run();
}
