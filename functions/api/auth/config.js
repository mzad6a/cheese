import { json } from '../../_lib/auth.js';

export async function onRequestGet({ env }) {
  return json({
    ok: true,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || ''
  });
}
