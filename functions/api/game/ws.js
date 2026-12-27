// 联机五子棋 WebSocket 同源入口：GET /api/game/ws?room=房间号（不传 room 就是大厅）
// 先用现有登录 Cookie 鉴权，再把用户公开资料与升级请求转发给 Durable Object。
// 浏览器只连接本站同源地址，不需要跨域 Cookie，也不需要把 DO 暴露到公网。

import { json, checkOrigin, getSessionUser } from '../../_lib/auth.js';

const ROOM_ID_RE = /^\d{6}$/;

function compactProfile(user) {
  const rawAvatar = typeof user.avatar === 'string' ? user.avatar : '';
  const hasImg = rawAvatar.startsWith('data:image/');
  return {
    id: user.id,
    username: user.username || '',
    nickname: user.nickname || user.username || ('玩家' + user.id),
    title: user.title || '',
    // 大头像 data URL 不放进实时消息，前端按需走 /api/user/:id 加载
    avatar: hasImg ? '' : rawAvatar,
    hasImg
  };
}

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') {
    return json({ ok: false, code: 'METHOD_NOT_ALLOWED', message: '请求方法不支持' }, 405);
  }
  const upgrade = String(request.headers.get('Upgrade') || '').toLowerCase();
  if (upgrade !== 'websocket') {
    return json({ ok: false, code: 'UPGRADE_REQUIRED', message: '需要通过 WebSocket 连接联机服务' }, 426);
  }
  if (!checkOrigin(request)) {
    return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
  }

  let user = null;
  try {
    user = await getSessionUser(request, env);
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '服务器开小差了，请稍后再试' }, 500);
  }
  if (!user) {
    return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录后再进入联机五子棋' }, 401);
  }

  const url = new URL(request.url);
  const roomId = String(url.searchParams.get('room') || '').trim();
  if (roomId && !ROOM_ID_RE.test(roomId)) {
    return json({ ok: false, code: 'BAD_ROOM', message: '房间号不正确' }, 400);
  }

  // 用户信息只信服务端从 D1 会话查出来的结果，覆盖掉客户端可能传入的同名参数
  url.searchParams.delete('_u');
  url.searchParams.set('_u', JSON.stringify(compactProfile(user)));

  let stub;
  if (roomId) {
    if (!env.WUZIQI_ROOM) {
      return json({ ok: false, code: 'GAME_UNAVAILABLE', message: '联机服务暂时不可用，请稍后再试' }, 503);
    }
    stub = env.WUZIQI_ROOM.getByName('room:' + roomId);
  } else {
    if (!env.WUZIQI_LOBBY) {
      return json({ ok: false, code: 'GAME_UNAVAILABLE', message: '联机服务暂时不可用，请稍后再试' }, 503);
    }
    stub = env.WUZIQI_LOBBY.getByName('main');
  }

  try {
    const headers = new Headers(request.headers);
    const forward = new Request(url.toString(), { method: 'GET', headers });
    return await stub.fetch(forward);
  } catch (e) {
    return json({ ok: false, code: 'GAME_UNAVAILABLE', message: '联机服务暂时不可用，请稍后再试' }, 503);
  }
}
