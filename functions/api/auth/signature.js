import {
  json, readJson, checkOrigin, getSessionUser, validateSignature
} from '../../_lib/auth.js';

// 修改个性签名：POST /api/auth/signature  { signature }
// 允许留空（清空签名），最多 60 个字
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

    const check = validateSignature(body.signature);
    if (!check.ok) {
      return json({ ok: false, code: check.code, message: check.message }, 400);
    }

    await env.DB.prepare('UPDATE users SET signature = ? WHERE id = ?').bind(check.value, user.id).run();

    return json({ ok: true, unchanged: check.value === (user.signature || ''), user: { ...user, signature: check.value } });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '保存失败，请稍后再试' }, 500);
  }
}
