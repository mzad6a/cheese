import {
  json, readJson, checkOrigin, validateNickname, getSessionUser
} from '../../_lib/auth.js';

// 修改昵称：POST /api/auth/nickname  { nickname }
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

    const nickname = typeof body.nickname === 'string' ? body.nickname : '';
    const check = validateNickname(nickname);
    if (!check.ok) {
      return json({ ok: false, code: 'INVALID_NICKNAME', reason: check.code, message: check.message }, 400);
    }

    if (nickname === user.nickname) {
      return json({ ok: true, user, unchanged: true });
    }

    // 和其他用户的昵称、用户名都不能重复（不区分大小写，允许昵称与自己的用户名相同）
    const findTaken = () => env.DB.prepare(
      'SELECT id FROM users WHERE (nickname = ? COLLATE NOCASE OR username = ? COLLATE NOCASE) AND id <> ?'
    ).bind(nickname, nickname, user.id).first();

    if (await findTaken()) {
      return json({ ok: false, code: 'NICKNAME_TAKEN', message: '这个昵称已经被使用了（不能和其他人的用户名或昵称重复）' }, 409);
    }

    try {
      await env.DB.prepare('UPDATE users SET nickname = ? WHERE id = ?').bind(nickname, user.id).run();
    } catch (e) {
      // 并发修改时由唯一索引兜底
      if (await findTaken()) {
        return json({ ok: false, code: 'NICKNAME_TAKEN', message: '这个昵称已经被使用了（不能和其他人的用户名或昵称重复）' }, 409);
      }
      throw e;
    }

    return json({ ok: true, user: { id: user.id, username: user.username, nickname } });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '保存失败，请稍后再试' }, 500);
  }
}
