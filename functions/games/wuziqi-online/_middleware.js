// 联机五子棋页面登录保护：未登录直接打开大厅或房间链接时，跳转到登录页并带回原地址
import { getSessionUser } from '../../_lib/auth.js';

const PAGE_PATHS = new Set([
  '/games/wuziqi-online',
  '/games/wuziqi-online/',
  '/games/wuziqi-online/index.html',
  '/games/wuziqi-online/room',
  '/games/wuziqi-online/room/',
  '/games/wuziqi-online/room/index.html'
]);

function normalizeTarget(pathname, search) {
  let path = pathname;
  if (path === '/games/wuziqi-online') path = '/games/wuziqi-online/';
  if (path === '/games/wuziqi-online/index.html') path = '/games/wuziqi-online/';
  if (path === '/games/wuziqi-online/room') path = '/games/wuziqi-online/room/';
  if (path === '/games/wuziqi-online/room/index.html') path = '/games/wuziqi-online/room/';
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
