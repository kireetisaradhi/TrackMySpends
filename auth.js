const encoder = new TextEncoder();
const SESSION_COOKIE = '__Host-tms_session';
const SESSION_LIFETIME_MS = 48 * 60 * 60 * 1000;
const COOKIE_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders } });
}
export function dbUnavailable(env) { return !env?.DB || typeof env.DB.prepare !== 'function'; }
export function validOrigin(request) { const origin = request.headers.get('Origin'); return !origin || origin === new URL(request.url).origin; }
export async function readJson(request) { const type = request.headers.get('Content-Type') || ''; if (!type.toLowerCase().includes('application/json')) throw new Error('Send data as JSON.'); return await request.json(); }
function encodeBase64(bytes) { let raw = ''; for (const byte of new Uint8Array(bytes)) raw += String.fromCharCode(byte); return btoa(raw); }
function decodeBase64(value) { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }
async function sha256(value) { return encodeBase64(await crypto.subtle.digest('SHA-256', encoder.encode(value))); }
export async function hashPassword(password, saltText) {
  const salt = saltText ? decodeBase64(saltText) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, key, 256);
  return { salt: encodeBase64(salt), hash: encodeBase64(bits) };
}
export function equalText(a, b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let mismatch = 0; for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i); return mismatch === 0; }
function cookieValue(request, name) { const cookie = request.headers.get('Cookie') || ''; for (const part of cookie.split(';')) { const [key, ...rest] = part.trim().split('='); if (key === name) return rest.join('='); } return ''; }
export async function createSession(env, userId) {
  const bytes = crypto.getRandomValues(new Uint8Array(32)), token = encodeBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', ''), tokenHash = await sha256(token), now = Date.now();
  await env.DB.prepare('INSERT INTO cloud_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(tokenHash, userId, now + SESSION_LIFETIME_MS, now).run();
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${COOKIE_LIFETIME_SECONDS}`;
}
export function clearSessionCookie() { return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`; }
export async function currentUser(request, env) {
  const token = cookieValue(request, SESSION_COOKIE); if (!token) return null;
  const tokenHash = await sha256(token), now = Date.now();
  const row = await env.DB.prepare(`SELECT cloud_users.id, cloud_users.phone, cloud_users.display_name FROM cloud_sessions JOIN cloud_users ON cloud_users.id = cloud_sessions.user_id WHERE cloud_sessions.token_hash = ? AND cloud_sessions.expires_at > ?`).bind(tokenHash, now).first();
  if (row) await env.DB.prepare('UPDATE cloud_sessions SET expires_at = ? WHERE token_hash = ?').bind(now + SESSION_LIFETIME_MS, tokenHash).run();
  return row || null;
}
export async function deleteCurrentSession(request, env) { const token = cookieValue(request, SESSION_COOKIE); if (token) await env.DB.prepare('DELETE FROM cloud_sessions WHERE token_hash = ?').bind(await sha256(token)).run(); }
