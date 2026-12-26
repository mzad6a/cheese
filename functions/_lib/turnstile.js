// Cloudflare Turnstile 服务端校验

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export async function verifyTurnstile(env, token, ip) {
  if (typeof token !== 'string' || !token || token.length > 2048) {
    return { ok: false, code: 'missing' };
  }
  const secret = env.TURNSTILE_SECRET;
  if (!secret) {
    return { ok: false, code: 'server_misconfigured' };
  }

  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip && ip !== '0.0.0.0') form.append('remoteip', ip);

  try {
    const res = await fetch(SITEVERIFY_URL, { method: 'POST', body: form });
    const data = await res.json();
    if (data && data.success === true) return { ok: true };
    return { ok: false, code: 'rejected', errors: (data && data['error-codes']) || [] };
  } catch (e) {
    return { ok: false, code: 'network' };
  }
}
