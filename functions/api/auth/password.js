import {
  json, readJson, checkOrigin, nowSec, validatePassword,
  verifyPassword, hashPassword, getSessionUser, rotateSession,
  countAttempts, recordAttempt, clearAttempts
} from '../../_lib/auth.js';

const WINDOW = 900; // 15 分钟
const FAIL_LIMIT = 10;

// 修改密码：POST /api/auth/password  { currentPassword, newPassword }
// 成功后吊销该用户所有旧登录凭证，并给当前设备换发新凭证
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

    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!currentPassword) {
      return json({ ok: false, code: 'INVALID_CURRENT_PASSWORD', message: '请输入当前密码' }, 400);
    }
    if (!validatePassword(newPassword)) {
      return json({ ok: false, code: 'INVALID_PASSWORD', message: '新密码长度需为 8~72 位' }, 400);
    }

    const now = nowSec();
    const failKey = 'user:' + user.id;
    if (await countAttempts(env, 'password_fail', failKey, now - WINDOW) >= FAIL_LIMIT) {
      return json({ ok: false, code: 'TOO_MANY_REQUESTS', message: '尝试次数过多，请 15 分钟后再试' }, 429);
    }

    const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
    if (!row) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    const currentOk = await verifyPassword(currentPassword, row.password_hash);
    if (!currentOk) {
      await recordAttempt(env, 'password_fail', failKey);
      return json({ ok: false, code: 'INVALID_CURRENT_PASSWORD', message: '当前密码不正确' }, 400);
    }
    if (newPassword === currentPassword) {
      return json({ ok: false, code: 'SAME_PASSWORD', message: '新密码不能与当前密码相同' }, 400);
    }
    await clearAttempts(env, 'password_fail', failKey);

    const passwordHash = await hashPassword(newPassword);
    await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(passwordHash, user.id).run();

    const headers = await rotateSession(env, user.id, request);
    return json(
      { ok: true, message: '密码已修改，其他设备已退出登录' },
      200,
      headers
    );
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '修改失败，请稍后再试' }, 500);
  }
}
