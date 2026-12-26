import {
  json, readJson, checkOrigin, getSessionUser, validateTitle
} from '../../_lib/auth.js';

// 管理员设置/清除头衔：POST /api/admin/title  { userId, title }
// title 为空字符串表示清除头衔；只有 is_admin = 1 的账号可以调用
export async function onRequestPost({ request, env }) {
  try {
    if (!checkOrigin(request)) {
      return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
    }
    const user = await getSessionUser(request, env);
    if (!user) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    if (!user.isAdmin) {
      return json({ ok: false, code: 'FORBIDDEN', message: '只有管理员可以设置头衔' }, 403);
    }

    const body = await readJson(request);
    if (!body) {
      return json({ ok: false, code: 'BAD_REQUEST', message: '请求格式不正确' }, 400);
    }

    const rawId = typeof body.userId === 'number' || typeof body.userId === 'string' ? body.userId : '';
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return json({ ok: false, code: 'INVALID_USER', message: '用户编号不正确' }, 400);
    }

    const check = validateTitle(body.title);
    if (!check.ok) {
      return json({ ok: false, code: check.code, message: check.message }, 400);
    }

    const target = await env.DB.prepare(
      'SELECT id, username, nickname, title FROM users WHERE id = ?'
    ).bind(id).first();
    if (!target) {
      return json({ ok: false, code: 'NOT_FOUND', message: '用户不存在' }, 404);
    }

    const before = target.title || '';
    if (before !== check.value) {
      await env.DB.prepare('UPDATE users SET title = ? WHERE id = ?').bind(check.value, id).run();
    }

    return json({
      ok: true,
      unchanged: before === check.value,
      target: { id: target.id, username: target.username, nickname: target.nickname, title: check.value }
    });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '保存失败，请稍后再试' }, 500);
  }
}
