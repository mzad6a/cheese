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

export async function readJson(request, maxBytes = 8192) {
  try {
    const ct = request.headers.get('content-type') || '';
    if (!ct.toLowerCase().includes('application/json')) return null;
    const text = await request.text();
    if (!text || text.length > maxBytes) return null;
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

// 用户名：只允许 ASCII 字母、数字、下划线，3~20 位（登录用，注册后不可修改）
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
// 昵称：在用户名允许的字符之外，还可以包含中文汉字，2~20 位
const NICKNAME_RE = /^[A-Za-z0-9_\u4e00-\u9fff]{2,20}$/;

// 零宽字符、方向控制符、组合附加符号、各种不可见填充符等
// 这些字符即使混在合法字符中间也会被这里拦下，防止用“看起来一样”的名字冒充
const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/;

function checkName(value, kind) {
  const isUsername = kind === 'username';
  const label = isUsername ? '用户名' : '昵称';
  const fallback = isUsername
    ? '用户名只能包含字母、数字和下划线，长度 3~20 位'
    : '昵称只能包含中文、字母、数字和下划线，长度 2~20 位';

  if (typeof value !== 'string' || !value) return { ok: false, code: 'INVALID', message: fallback };
  if (INVISIBLE_RE.test(value)) {
    return { ok: false, code: 'INVISIBLE_CHAR', message: label + '不能包含零宽空格、控制字符等不可见字符' };
  }
  if (/\s/.test(value)) {
    return { ok: false, code: 'WHITESPACE', message: label + '不能包含空格' };
  }
  // 严格白名单：整串必须全部由允许的字符组成
  if (!(isUsername ? USERNAME_RE : NICKNAME_RE).test(value)) {
    return { ok: false, code: 'INVALID', message: fallback };
  }
  return { ok: true, value };
}

export function validateUsername(username) {
  return checkName(username, 'username');
}

export function validateNickname(nickname) {
  return checkName(nickname, 'nickname');
}

export function validatePassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 72;
}

/* ---------------- 头像 / 个性签名 ---------------- */

// 预设头像（默认头像是 ''，界面显示为 👤）
export const AVATAR_PRESETS = ['🐱', '🐶', '🐼', '🦊', '🐸', '🐵', '🦁', '🐯', '🐰', '🐨', '🐷', '🐧', '🦄', '🐙', '🐳', '⭐'];

const AVATAR_DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const AVATAR_MAX_DATA_URL = 60000;  // data URL 字符数上限
const AVATAR_MAX_BYTES = 45000;     // 解码后的图片大小上限

function base64ToBytes(b64) {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch (e) {
    return null;
  }
}

function imageMagicOk(type, bytes) {
  if (!bytes || bytes.length < 12) return false;
  if (type === 'jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  if (type === 'webp') return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  return false;
}

// 头像只能是：空字符串（默认 👤）、预设表情，或前端压缩后的 160×160 图片 data URL
export function validateAvatar(value) {
  const fail = { ok: false, code: 'INVALID_AVATAR', message: '头像格式不支持，请选择预设头像或上传 JPG/PNG/WebP 图片' };
  if (typeof value !== 'string') return fail;
  if (value === '' || AVATAR_PRESETS.includes(value)) return { ok: true, value };
  if (value.length > AVATAR_MAX_DATA_URL) {
    return { ok: false, code: 'AVATAR_TOO_LARGE', message: '头像图片太大了（最大约 45KB），请换一张小一点的图片' };
  }
  const m = AVATAR_DATA_URL_RE.exec(value);
  if (!m) return fail;
  const bytes = base64ToBytes(m[2]);
  if (!bytes || bytes.length > AVATAR_MAX_BYTES || !imageMagicOk(m[1], bytes)) return fail;
  return { ok: true, value };
}

// 个性签名里禁止出现的字符：换行/控制字符、零宽空格、方向控制符等
const SIGNATURE_INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;

export function validateSignature(signature) {
  if (typeof signature !== 'string') {
    return { ok: false, code: 'INVALID', message: '个性签名格式不正确' };
  }
  const value = signature.trim();
  if (SIGNATURE_INVISIBLE_RE.test(value)) {
    return { ok: false, code: 'INVISIBLE_CHAR', message: '个性签名不能包含换行、控制字符或零宽空格等不可见字符' };
  }
  if (Array.from(value).length > 60) {
    return { ok: false, code: 'TOO_LONG', message: '个性签名最多 60 个字' };
  }
  return { ok: true, value };
}

/* ---------------- 头衔 ---------------- */

const TITLE_RE = /^[A-Za-z0-9_\u4e00-\u9fff-]{1,10}$/;

// 头衔（由管理员授予）：空字符串表示没有头衔；1~10 位中文、字母、数字、下划线或短横线
export function validateTitle(title) {
  if (typeof title !== 'string') {
    return { ok: false, code: 'INVALID', message: '头衔格式不正确' };
  }
  const value = title.trim();
  if (value === '') return { ok: true, value: '' };
  if (INVISIBLE_RE.test(value)) {
    return { ok: false, code: 'INVISIBLE_CHAR', message: '头衔不能包含零宽空格、控制字符等不可见字符' };
  }
  if (/\s/.test(value)) {
    return { ok: false, code: 'WHITESPACE', message: '头衔不能包含空格' };
  }
  if (!TITLE_RE.test(value)) {
    return { ok: false, code: 'INVALID', message: '头衔只能包含中文、字母、数字、下划线和短横线，长度 1~10 位' };
  }
  return { ok: true, value };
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

// 登录用户自己的完整信息（包含用户名、头衔、是否管理员，仅返回给本人）
export function selfUser(row) {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    title: row.title || '',
    avatar: row.avatar || '',
    signature: row.signature || '',
    isAdmin: Number(row.is_admin) === 1,
    createdAt: row.created_at === undefined ? null : row.created_at
  };
}

export async function getSessionUser(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    'SELECT u.id AS id, u.username AS username, u.nickname AS nickname, u.title AS title, u.avatar AS avatar, u.signature AS signature, u.is_admin AS is_admin, u.created_at AS created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
  ).bind(tokenHash, nowSec()).first();
  if (!row) return null;
  return selfUser(row);
}

export async function destroySession(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return;
  const tokenHash = await sha256Hex(token);
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export async function destroyAllSessions(env, userId) {
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
}

// 重置登录凭证：吊销该用户所有旧 token（含其他设备），给当前设备签发新 token
export async function rotateSession(env, userId, request) {
  await destroyAllSessions(env, userId);
  const session = await createSession(env, userId, request);
  return { 'Set-Cookie': sessionCookie(session.token, SESSION_TTL, request.url) };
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
