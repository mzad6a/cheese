import { json, getSessionUser } from '../../_lib/auth.js';

// 查看全部用户反馈：GET /api/admin/feedback
// 仅用户编号 #1（站长）可以访问
export async function onRequestGet({ request, env }) {
  try {
    const user = await getSessionUser(request, env);
    if (!user) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    if (Number(user.id) !== 1) {
      return json({ ok: false, code: 'FORBIDDEN', message: '只有用户编号 #1 可以查看全部反馈' }, 403);
    }

    const totalRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM feedback').first();
    const total = totalRow ? Number(totalRow.c) || 0 : 0;

    const result = await env.DB.prepare(
      'SELECT f.id AS id, f.user_id AS user_id, f.content AS content, f.created_at AS created_at, ' +
      'u.username AS username, u.nickname AS nickname, u.title AS title ' +
      'FROM feedback f LEFT JOIN users u ON u.id = f.user_id ' +
      'ORDER BY f.id DESC LIMIT 300'
    ).all();
    const rows = (result && result.results) || [];

    return json({
      ok: true,
      total,
      feedback: rows.map(function (row) {
        return {
          id: row.id,
          userId: row.user_id,
          username: row.username || '',
          nickname: row.nickname || '',
          title: row.title || '',
          content: row.content,
          createdAt: row.created_at
        };
      })
    });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '加载反馈失败，请稍后再试' }, 500);
  }
}
