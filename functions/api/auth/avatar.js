import {
  json, readJson, checkOrigin, getSessionUser, validateAvatar
} from '../../_lib/auth.js';

// 修改头像：POST /api/auth/avatar  { avatar }
// avatar 为空字符串（默认 👤）、预设表情，或 160×160 图片的 data URL
export async function onRequestPost({ request, env }) {
  try {
    if (!checkOrigin(request)) {
      return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
    }
    const user = await getSessionUser(request, env);
    if (!user) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    // 头像 data URL 最长约 60KB，这里放宽 JSON 体积上限
    const body = await readJson(request, 120000);
    if (!body) {
      return json({ ok: false, code: 'BAD_REQUEST', message: '请求格式不正确或头像太大' }, 400);
    }

    const check = validateAvatar(body.avatar);
    if (!check.ok) {
      return json({ ok: false, code: check.code, message: check.message }, 400);
    }

    await env.DB.prepare('UPDATE users SET avatar = ? WHERE id = ?').bind(check.value, user.id).run();

    return json({ ok: true, unchanged: check.value === (user.avatar || ''), user: { ...user, avatar: check.value } });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '保存失败，请稍后再试' }, 500);
  }
}
