import {
  json, readJson, checkOrigin, clientIp, nowSec, sanitizeRedirect,
  verifyPassword, createSession, sessionCookie, selfUser,
  countAttempts, recordAttempt, clearAttempts, SESSION_TTL
} from '../../_lib/auth.js';
import { verifyTurnstile } from '../../_lib/turnstile.js';

const WINDOW = 900; // 15 分钟
const IP_LIMIT = 20;
const USER_LIMIT = 8;

export async function onRequestPost({ request, env }) {
  try {
    if (!checkOrigin(request)) {
      return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
    }
    const body = await readJson(request);
    if (!body) {
      return json({ ok: false, code: 'BAD_REQUEST', message: '请求格式不正确' }, 400);
    }

    const ip = clientIp(request);
    const now = nowSec();
    const ipKey = 'ip:' + ip;
    // 登录只认用户名（不认昵称），也不做 trim
    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const redirect = sanitizeRedirect(body.redirect);

    /* ---------- Turnstile 人机校验 ---------- */
    const ts = await verifyTurnstile(env, body.turnstileToken, ip);
    if (!ts.ok) {
      const unavailable = ts.code === 'server_misconfigured' || ts.code === 'network';
      return json({
        ok: false,
        code: unavailable ? 'TURNSTILE_UNAVAILABLE' : 'TURNSTILE_FAILED',
        message: unavailable ? '人机验证服务暂时不可用，请稍后再试' : '人机验证未通过，请重新完成验证'
      }, unavailable ? 503 : 400);
    }

    if (!username || !password) {
      return json({ ok: false, code: 'BAD_REQUEST', message: '请输入用户名和密码' }, 400);
    }

    /* ---------- 频率限制 ---------- */
    if (await countAttempts(env, 'login_fail', ipKey, now - WINDOW) >= IP_LIMIT) {
      return json({ ok: false, code: 'TOO_MANY_REQUESTS', message: '尝试次数过多，请 15 分钟后再试' }, 429);
    }
    const userKey = 'user:' + username.toLowerCase();
    if (await countAttempts(env, 'login_fail', userKey, now - WINDOW) >= USER_LIMIT) {
      return json({ ok: false, code: 'TOO_MANY_REQUESTS', message: '该账号尝试次数过多，请 15 分钟后再试' }, 429);
    }

    /* ---------- 校验账号密码 ---------- */
    const user = await env.DB.prepare(
      'SELECT id, username, nickname, title, avatar, signature, is_admin, created_at, password_hash FROM users WHERE username = ? COLLATE NOCASE'
    ).bind(username).first();

    let passwordOk = false;
    if (user) passwordOk = await verifyPassword(password, user.password_hash);

    if (!user || !passwordOk) {
      await recordAttempt(env, 'login_fail', ipKey);
      if (user) await recordAttempt(env, 'login_fail', userKey);
      return json({ ok: false, code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' }, 401);
    }

    await clearAttempts(env, 'login_fail', userKey);
    const session = await createSession(env, user.id, request);
    return json(
      { ok: true, user: selfUser(user), redirect },
      200,
      { 'Set-Cookie': sessionCookie(session.token, SESSION_TTL, request.url) }
    );
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '服务器开小差了，请稍后再试' }, 500);
  }
}
