import { json, checkOrigin, destroySession, clearSessionCookie } from '../../_lib/auth.js';

export async function onRequestPost({ request, env }) {
  try {
    if (!checkOrigin(request)) {
      return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
    }
    await destroySession(request, env);
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(request.url) });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '退出失败，请稍后再试' }, 500);
  }
}
