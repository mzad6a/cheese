import {
  json, readJson, checkOrigin, nowSec, verifyPassword,
  getSessionUser, destroyAllSessions, clearSessionCookie,
  countAttempts, recordAttempt, clearAttempts
} from '../../_lib/auth.js';

const WINDOW = 900; // 15 分钟
const FAIL_LIMIT = 10;

// 注销账号：POST /api/auth/delete-account  { password }
// 永久删除账号及其所有登录会话，用户名和昵称随之释放
export async function onRequestPost({ request, env }) {
  try {
    if (!checkOrigin(request)) {
      return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
    }
    const user = await getSessionUser(request, env);
    if (!user) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    const body = await readJson(request);
    if (!body) {
      return json({ ok: false, code: 'BAD_REQUEST', message: '请求格式不正确' }, 400);
    }

    const password = typeof body.password === 'string' ? body.password : '';
    if (!password) {
      return json({ ok: false, code: 'INVALID_PASSWORD', message: '请输入当前密码' }, 400);
    }

    const now = nowSec();
    const failKey = 'user:' + user.id;
    if (await countAttempts(env, 'delete_fail', failKey, now - WINDOW) >= FAIL_LIMIT) {
      return json({ ok: false, code: 'TOO_MANY_REQUESTS', message: '尝试次数过多，请 15 分钟后再试' }, 429);
    }

    const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
    if (!row) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    const passwordOk = await verifyPassword(password, row.password_hash);
    if (!passwordOk) {
      await recordAttempt(env, 'delete_fail', failKey);
      return json({ ok: false, code: 'INVALID_PASSWORD', message: '密码不正确，账号未注销' }, 400);
    }

    await clearAttempts(env, 'delete_fail', failKey);
    await clearAttempts(env, 'password_fail', failKey);

    // 先吊销所有会话，再删除用户
    await destroyAllSessions(env, user.id);
    await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();

    // 清理该用户名的登录失败记录，之后重新注册同名账号不会被旧记录限流
    try {
      await env.DB.prepare(
        "DELETE FROM auth_attempts WHERE action = 'login_fail' AND key = ?"
      ).bind('user:' + String(user.username).toLowerCase()).run();
    } catch (e) { /* ignore */ }

    return json(
      { ok: true, message: '账号已注销' },
      200,
      { 'Set-Cookie': clearSessionCookie(request.url) }
    );
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '注销失败，请稍后再试' }, 500);
  }
}
