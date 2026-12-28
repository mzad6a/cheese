// 联机房间页面登录保护：未登录直接打开房间链接时，跳转到登录页并带回原地址
// 统一大厅 /games/ 允许未登录浏览单机游戏，联机房间区在页面内提示登录
import { getSessionUser } from '../../_lib/auth.js';

const PAGE_PATHS = new Set([
  '/games/room',
  '/games/room/',
  '/games/room/index.html'
]);

function normalizeTarget(pathname, search) {
  let path = pathname;
  if (path === '/games/room') path = '/games/room/';
  if (path === '/games/room/index.html') path = '/games/room/';
  return path + search;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (!PAGE_PATHS.has(url.pathname)) return context.next();
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') return context.next();

  let user = null;
  try {
    user = await getSessionUser(context.request, context.env);
  } catch (e) {
    user = null;
  }
  if (user) return context.next();

  const target = normalizeTarget(url.pathname, url.search);
  const location = '/login?=' + encodeURIComponent(target);
  const res = new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store' }
  });
  return res;
}
