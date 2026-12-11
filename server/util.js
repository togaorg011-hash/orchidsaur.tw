// 共用小工具：回應格式、讀取請求、雜湊、來源辨識
// 這個資料夾（server/）是後台程式，只在 Cloudflare 上執行，不會被民眾直接打開。

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
  });

export const bad = (error, status = 400, extra = {}) => json({ error, ...extra }, status);

export class HttpError extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

// 讀取 JSON（限制大小，避免被塞超大資料）
export async function readJson(request, maxBytes = 200_000) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.includes('application/json')) throw new HttpError(415, 'json_only');
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > maxBytes) throw new HttpError(413, 'too_large');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large');
  try { return JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'bad_json'); }
}

const enc = new TextEncoder();
export const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
export async function hmacHex(secret, text) {
  return toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(text)));
}

// 時間固定的字串比較（避免從比對時間猜出內容）
export function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0].trim() || '0.0.0.0';
}
export function country(request) {
  const c = (request.cf && request.cf.country) || request.headers.get('CF-IPCountry') || '';
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : '--';
}

// 來源代號：IP 加上密鑰後雜湊，只存代號、不存原始 IP
export async function sourceHash(env, request, salt = '') {
  return (await hmacHex(env.SESSION_SECRET, 'src:' + salt + ':' + clientIp(request))).slice(0, 32);
}

export const nowIso = () => new Date().toISOString();
export const today = (d = new Date()) => d.toISOString().slice(0, 10);   // 以 UTC 日期分日；儀表板顯示時換成臺灣時間
export const twDay = (d = new Date()) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);

// 純文字清理：去掉控制字元、統一換行、修剪
export function cleanText(v, max, { multiline = false } = {}) {
  if (typeof v !== 'string') return '';
  let s = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (!multiline) s = s.replace(/\n/g, ' ');
  s = s.trim();
  return [...s].length > max ? null : s;   // 超過長度回傳 null，讓呼叫的地方回報錯誤
}
export const charLen = (s) => [...String(s)].length;

// Base64 照片檢查：只收 JPEG / PNG / WebP，確認檔頭真的是圖片
export function decodeImage(dataUrl, maxBytes) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new HttpError(400, 'bad_photo');
  const b64 = m[2];
  const size = Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
  if (size > maxBytes) throw new HttpError(413, 'photo_too_large');
  if (size < 100) throw new HttpError(400, 'bad_photo');
  const head = atob(b64.slice(0, 24));
  const bytes = [...head].map((c) => c.charCodeAt(0));
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isWebp = head.slice(0, 4) === 'RIFF' && head.slice(8, 12) === 'WEBP';
  const real = isJpeg ? 'image/jpeg' : isPng ? 'image/png' : isWebp ? 'image/webp' : '';
  if (!real) throw new HttpError(400, 'bad_photo');
  return { mime: real, b64, size };
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 簡單的機器人判斷（不計入瀏覽次數）
export const isBot = (ua) => !ua || /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|monitor|curl|wget|python|httpclient/i.test(ua);
