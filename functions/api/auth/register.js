import {
  json, readJson, checkOrigin, clientIp, nowSec,
  validateUsername, validateNickname, validatePassword, sanitizeRedirect,
  hashPassword, createSession, sessionCookie, selfUser,
  countAttempts, recordAttempt, SESSION_TTL
} from '../../_lib/auth.js';
import { verifyTurnstile } from '../../_lib/turnstile.js';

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

    // 不做 trim：空白、零宽字符等都必须原样暴露给严格校验
    const username = typeof body.username === 'string' ? body.username : '';
    const nickname = typeof body.nickname === 'string' ? body.nickname : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const redirect = sanitizeRedirect(body.redirect);

    /* ---------- 用户名 / 昵称 / 密码规则 ---------- */
    const usernameCheck = validateUsername(username);
    if (!usernameCheck.ok) {
      return json({ ok: false, code: 'INVALID_USERNAME', reason: usernameCheck.code, message: usernameCheck.message }, 400);
    }
    const nicknameCheck = validateNickname(nickname);
    if (!nicknameCheck.ok) {
      return json({ ok: false, code: 'INVALID_NICKNAME', reason: nicknameCheck.code, message: nicknameCheck.message }, 400);
    }
    if (!validatePassword(password)) {
      return json({ ok: false, code: 'INVALID_PASSWORD', message: '密码长度需为 8~72 位' }, 400);
    }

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

    /* ---------- 用户名 / 昵称查重（均不区分大小写，且用户名与昵称之间也不能互相重复） ---------- */
    const findName = (value) => env.DB.prepare(
      'SELECT id FROM users WHERE username = ? COLLATE NOCASE OR nickname = ? COLLATE NOCASE'
    ).bind(value, value).first();

    if (await findName(username)) {
      return json({ ok: false, code: 'USERNAME_TAKEN', message: '这个用户名已经被使用了（不能和其他人的用户名或昵称重复）' }, 409);
    }
    if (await findName(nickname)) {
      return json({ ok: false, code: 'NICKNAME_TAKEN', message: '这个昵称已经被使用了（不能和其他人的用户名或昵称重复）' }, 409);
    }

    /* ---------- 创建用户 ---------- */
    const passwordHash = await hashPassword(password);
    let result;
    try {
      result = await env.DB.prepare(
        'INSERT INTO users (username, nickname, password_hash, created_at) VALUES (?, ?, ?, ?)'
      ).bind(username, nickname, passwordHash, now).run();
    } catch (e) {
      // 并发注册时由数据库唯一索引兜底，再查一次判断是哪个冲突
      if (await findName(username)) {
        return json({ ok: false, code: 'USERNAME_TAKEN', message: '这个用户名已经被使用了（不能和其他人的用户名或昵称重复）' }, 409);
      }
      if (await findName(nickname)) {
        return json({ ok: false, code: 'NICKNAME_TAKEN', message: '这个昵称已经被使用了（不能和其他人的用户名或昵称重复）' }, 409);
      }
      throw e;
    }

    const userId = result.meta && result.meta.last_row_id;
    if (!userId) {
      return json({ ok: false, code: 'SERVER_ERROR', message: '注册失败，请稍后再试' }, 500);
    }

    /* ---------- 自动登录 ---------- */
    const session = await createSession(env, userId, request);
    return json(
      { ok: true, user: selfUser({ id: userId, username, nickname, title: '', avatar: '', signature: '', is_admin: 0, created_at: now }), redirect },
      201,
      { 'Set-Cookie': sessionCookie(session.token, SESSION_TTL, request.url) }
    );
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '服务器开小差了，请稍后再试' }, 500);
  }
}
