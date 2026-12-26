// 用户主页路由：/user/:id（例如 /user/2）
// 统一返回静态页面 /user/_profile.html，页面脚本再根据地址里的用户编号加载资料
async function serveProfilePage(request, env) {
  try {
    const assetUrl = new URL('/user/_profile.html', request.url);
    const res = await env.ASSETS.fetch(new Request(assetUrl.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET'
    }));
    if (!res.ok) {
      return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    const headers = new Headers(res.headers);
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'no-cache');
    return new Response(request.method === 'HEAD' ? null : res.body, { status: 200, headers });
  } catch (e) {
    return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}

export function onRequestGet({ request, env }) {
  return serveProfilePage(request, env);
}

export function onRequestHead({ request, env }) {
  return serveProfilePage(request, env);
}
