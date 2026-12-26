import { json, getSessionUser } from '../../_lib/auth.js';

export async function onRequestGet({ request, env }) {
  try {
    const user = await getSessionUser(request, env);
    if (!user) return json({ ok: false, user: null }, 401);
    return json({ ok: true, user });
  } catch (e) {
    return json({ ok: false, user: null }, 500);
  }
}
