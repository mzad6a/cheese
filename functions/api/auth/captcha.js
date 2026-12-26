import { json, clientIp, nowSec, randomToken, countAttempts, recordAttempt } from '../../_lib/auth.js';
import { generateCode, renderCaptchaSvg, svgDataUrl } from '../../_lib/captcha.js';

const CAPTCHA_TTL = 300; // 秒

export async function onRequestGet({ request, env }) {
  try {
    const ip = clientIp(request);
    const now = nowSec();
    const ipKey = 'ip:' + ip;

    // 每个 IP 10 分钟内最多生成 40 张验证码
    if (await countAttempts(env, 'captcha', ipKey, now - 600) >= 40) {
      return json({ ok: false, code: 'TOO_MANY_REQUESTS', message: '请求太频繁，请稍后再试' }, 429);
    }
    await recordAttempt(env, 'captcha', ipKey);

    const code = generateCode(4);
    const id = randomToken(12);
    const expiresAt = now + CAPTCHA_TTL;

    await env.DB.prepare(
      'INSERT INTO captchas (id, answer, expires_at) VALUES (?, ?, ?)'
    ).bind(id, code, expiresAt).run();

    // 偶尔清理过期验证码
    if (Math.random() < 0.2) {
      try {
        await env.DB.prepare('DELETE FROM captchas WHERE expires_at < ?').bind(now).run();
      } catch (e) { /* ignore */ }
    }

    const svg = renderCaptchaSvg(code);
    return json({ ok: true, id, image: svgDataUrl(svg), expiresIn: CAPTCHA_TTL });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '验证码加载失败，请稍后再试' }, 500);
  }
}
