import { json, checkOrigin, getSessionUser, rotateSession } from '../../_lib/auth.js';

// 重置登录凭证：POST /api/auth/reset-credential
// 吊销该用户全部旧会话（其他设备会被登出），当前设备换发新的会话 token
export async function onRequestPost({ request, env }) {
  try {
    if (!checkOrigin(request)) {
      return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
    }
    const user = await getSessionUser(request, env);
    if (!user) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    const headers = await rotateSession(env, user.id, request);
    return json(
      { ok: true, message: '登录凭证已重置，其他设备需要重新登录' },
      200,
      headers
    );
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '重置失败，请稍后再试' }, 500);
  }
}
