import {
  json, readJson, checkOrigin, clientIp, nowSec,
  validateUsername, validatePassword, sanitizeRedirect,
  hashPassword, createSession, sessionCookie,
  countAttempts, recordAttempt, SESSION_TTL
} from '../../_lib/auth.js';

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

    // 每个 IP 每小时最多尝试注册 15 次
    if (await countAttempts(env, 'register', ipKey, now - 3600) >= 15) {
      return json({ ok: false, code: 'TOO_MANY_REQUESTS', message: '注册太频繁，请稍后再试' }, 429);
    }
    await recordAttempt(env, 'register', ipKey);

    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const redirect = sanitizeRedirect(body.redirect);

    if (!validateUsername(username)) {
      return json({ ok: false, code: 'INVALID_USERNAME', message: '用户名需为 3~20 位中文、字母、数字或下划线' }, 400);
    }
    if (!validatePassword(password)) {
      return json({ ok: false, code: 'INVALID_PASSWORD', message: '密码长度需为 8~72 位' }, 400);
    }

    /* ---------- 图形验证码校验（一次性） ---------- */
    const captchaId = typeof body.captchaId === 'string' ? body.captchaId : '';
    const captchaCode = typeof body.captchaCode === 'string' ? body.captchaCode.trim().toUpperCase() : '';
    if (!captchaId || !captchaCode) {
      return json({ ok: false, code: 'CAPTCHA_REQUIRED', message: '请输入图片验证码' }, 400);
    }

    let row = null;
    try {
      row = await env.DB.prepare('SELECT answer, expires_at FROM captchas WHERE id = ?').bind(captchaId).first();
    } catch (e) { /* ignore */ }
    // 不管对错都删除，防止同一张验证码被反复尝试
    try {
      await env.DB.prepare('DELETE FROM captchas WHERE id = ?').bind(captchaId).run();
    } catch (e) { /* ignore */ }

    if (!row || row.expires_at < now) {
      return json({ ok: false, code: 'CAPTCHA_EXPIRED', message: '验证码已过期，请点击图片刷新' }, 400);
    }
    if (row.answer !== captchaCode) {
      return json({ ok: false, code: 'CAPTCHA_INVALID', message: '验证码不正确，请重新输入' }, 400);
    }

    /* ---------- 用户名查重 ---------- */
    const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    if (exists) {
      return json({ ok: false, code: 'USERNAME_TAKEN', message: '这个用户名已经被注册了' }, 409);
    }

    /* ---------- 创建用户 ---------- */
    const passwordHash = await hashPassword(password);
    let result;
    try {
      result = await env.DB.prepare(
        'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
      ).bind(username, passwordHash, now).run();
    } catch (e) {
      return json({ ok: false, code: 'USERNAME_TAKEN', message: '这个用户名已经被注册了' }, 409);
    }

    const userId = result.meta && result.meta.last_row_id;
    if (!userId) {
      return json({ ok: false, code: 'SERVER_ERROR', message: '注册失败，请稍后再试' }, 500);
    }

    /* ---------- 自动登录 ---------- */
    const session = await createSession(env, userId, request);
    return json(
      { ok: true, user: { id: userId, username }, redirect },
      201,
      { 'Set-Cookie': sessionCookie(session.token, SESSION_TTL, request.url) }
    );
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '服务器开小差了，请稍后再试' }, 500);
  }
}
