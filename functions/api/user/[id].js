import { json } from '../../_lib/auth.js';

// 公开的用户主页资料：GET /api/user/:id
// 返回公开字段（用户编号、用户名、昵称、头衔、头像、个性签名、注册时间），不暴露密码与管理标记
export async function onRequestGet({ params, env }) {
  try {
    const raw = String(params.id || '');
    if (!/^\d{1,12}$/.test(raw)) {
      return json({ ok: false, code: 'NOT_FOUND', message: '用户不存在' }, 404);
    }
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return json({ ok: false, code: 'NOT_FOUND', message: '用户不存在' }, 404);
    }

    const row = await env.DB.prepare(
      'SELECT id, username, nickname, title, avatar, signature, created_at FROM users WHERE id = ?'
    ).bind(id).first();
    if (!row) {
      return json({ ok: false, code: 'NOT_FOUND', message: '用户不存在' }, 404);
    }

    return json({
      ok: true,
      user: {
        id: row.id,
        username: row.username,
        nickname: row.nickname,
        title: row.title || '',
        avatar: row.avatar || '',
        signature: row.signature || '',
        createdAt: row.created_at
      }
    });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '加载失败，请稍后再试' }, 500);
  }
}
