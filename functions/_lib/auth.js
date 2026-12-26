// 账号 / 会话 / 频率限制相关的公共工具（运行在 Cloudflare Pages Functions）

const encoder = new TextEncoder();

export const COOKIE_NAME = 'cheese_session';
export const SESSION_TTL = 30 * 24 * 3600; // 30 天（秒）
const PBKDF2_ITERATIONS = 100000;
const DEFAULT_REDIRECT = '/games/';

/* ---------------- 基础工具 ---------------- */

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers
    }
  });
}

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function hex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(str) {
  if (typeof str !== 'string' || str.length % 2 !== 0) return null;
  const out = new Uint8Array(str.length / 2);
  for (let i = 0; i < out.length; i++) {
    const b = parseInt(str.substr(i * 2, 2), 16);
    if (Number.isNaN(b)) return null;
    out[i] = b;
  }
  return out;
}

function base64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function randomToken(byteLength = 32) {
  const arr = new Uint8Array(byteLength);
  crypto.getRandomValues(arr);
  return base64Url(arr);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return hex(new Uint8Array(digest));
}

/* ---------------- 请求解析 ---------------- */

export async function readJson(request) {
  try {
    const ct = request.headers.get('content-type') || '';
    if (!ct.toLowerCase().includes('application/json')) return null;
    const text = await request.text();
    if (!text || text.length > 8192) return null;
    const data = JSON.parse(text);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch (e) {
    return null;
  }
}

export function checkOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // 非浏览器请求没有 Origin，交由 SameSite Cookie 防护
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch (e) {
    return false;
  }
}

export function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || '0.0.0.0';
}

/* ---------------- 校验规则 ---------------- */

export function validateUsername(username) {
  return typeof username === 'string' && /^[A-Za-z0-9_\u4e00-\u9fa5]{3,20}$/.test(username);
}

export function validatePassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 72;
}

// 只允许站内路径，防止开放重定向
export function sanitizeRedirect(input) {
  if (typeof input !== 'string') return DEFAULT_REDIRECT;
  const s = input.trim();
  if (!s || s.length > 512) return DEFAULT_REDIRECT;
  if (!s.startsWith('/') || s.startsWith('//')) return DEFAULT_REDIRECT;
  if (s.includes('\\') || /[\u0000-\u001f\u007f]/.test(s)) return DEFAULT_REDIRECT;
  try {
    const base = 'https://internal.invalid';
    const u = new URL(s, base);
    if (u.origin !== base) return DEFAULT_REDIRECT;
    // 不允许跳回登录页 / 接口，避免已登录状态下来回重定向
    if (/^\/(login|api)(\/|$)/.test(u.pathname)) return DEFAULT_REDIRECT;
    return u.pathname + u.search + u.hash;
  } catch (e) {
    return DEFAULT_REDIRECT;
  }
}

/* ---------------- 密码哈希（PBKDF2-SHA256） ---------------- */

async function deriveBits(password, salt, iterations) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256
  );
}

export async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const bits = await deriveBits(password, salt, PBKDF2_ITERATIONS);
  return 'pbkdf2$sha256$' + PBKDF2_ITERATIONS + '$' + hex(salt) + '$' + hex(new Uint8Array(bits));
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 5 || parts[0] !== 'pbkdf2' || parts[1] !== 'sha256') return false;
  const iterations = Number(parts[2]);
  const salt = hexToBytes(parts[3]);
  const expected = parts[4];
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000000 || !salt || !expected) return false;
  let actual;
  try {
    actual = hex(new Uint8Array(await deriveBits(password, salt, iterations)));
  } catch (e) {
    return false;
  }
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/* ---------------- Cookie ---------------- */

function isLocalHost(urlStr) {
  try {
    const host = new URL(urlStr).hostname;
    return host === 'localhost' || host === '127.0.0.1';
  } catch (e) {
    return false;
  }
}

export function sessionCookie(token, maxAge, requestUrl) {
  const attrs = [
    COOKIE_NAME + '=' + token,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + maxAge
  ];
  if (!isLocalHost(requestUrl)) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearSessionCookie(requestUrl) {
  return sessionCookie('', 0, requestUrl);
}

export function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  const parts = header.split(';');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim();
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq) === name) return part.slice(eq + 1);
  }
  return null;
}

/* ---------------- 会话 ---------------- */

export async function createSession(env, userId, request) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const now = nowSec();
  const expires = now + SESSION_TTL;
  await env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(tokenHash, userId, now, expires).run();
  // 偶尔顺手清理过期会话
  if (Math.random() < 0.05) {
    try {
      await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
    } catch (e) { /* ignore */ }
  }
  return { token, expires };
}

export async function getSessionUser(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    'SELECT u.id AS id, u.username AS username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
  ).bind(tokenHash, nowSec()).first();
  if (!row) return null;
  return { id: row.id, username: row.username };
}

export async function destroySession(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return;
  const tokenHash = await sha256Hex(token);
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

/* ---------------- 频率限制 ---------------- */

export async function countAttempts(env, action, key, sinceSec) {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS c FROM auth_attempts WHERE action = ? AND key = ? AND created_at > ?'
  ).bind(action, key, sinceSec).first();
  return row ? Number(row.c) || 0 : 0;
}

export async function recordAttempt(env, action, key) {
  const now = nowSec();
  await env.DB.prepare(
    'INSERT INTO auth_attempts (action, key, created_at) VALUES (?, ?, ?)'
  ).bind(action, key, now).run();
  try {
    await env.DB.prepare('DELETE FROM auth_attempts WHERE created_at < ?').bind(now - 86400).run();
  } catch (e) { /* ignore */ }
}

export async function clearAttempts(env, action, key) {
  try {
    await env.DB.prepare('DELETE FROM auth_attempts WHERE action = ? AND key = ?').bind(action, key).run();
  } catch (e) { /* ignore */ }
}
