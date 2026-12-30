import {
  json, readJson, checkOrigin, getSessionUser, nowSec,
  countAttempts, recordAttempt
} from '../_lib/auth.js';

// 反馈内容中禁止出现的不可见字符（换行和制表符除外）
const FEEDBACK_INVISIBLE_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;

function validateFeedback(value) {
  if (typeof value !== 'string') {
    return { ok: false, code: 'INVALID', message: '反馈内容格式不正确' };
  }
  const text = value.replace(/\r\n/g, '\n').trim();
  if (FEEDBACK_INVISIBLE_RE.test(text)) {
    return { ok: false, code: 'INVISIBLE_CHAR', message: '反馈内容不能包含零宽空格、控制字符等不可见字符' };
  }
  const len = Array.from(text).length;
  if (len < 2) return { ok: false, code: 'TOO_SHORT', message: '请至少填写 2 个字的反馈内容' };
  if (len > 1000) return { ok: false, code: 'TOO_LONG', message: '反馈内容最多 1000 个字' };
  return { ok: true, value: text };
}

function selfFeedback(row) {
  return {
    id: row.id,
    content: row.content,
    createdAt: row.created_at
  };
}

// 我的反馈：GET /api/feedback
export async function onRequestGet({ request, env }) {
  try {
    const user = await getSessionUser(request, env);
    if (!user) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    const result = await env.DB.prepare(
      'SELECT id, content, created_at FROM feedback WHERE user_id = ? ORDER BY id DESC LIMIT 50'
    ).bind(user.id).all();
    const rows = (result && result.results) || [];
    return json({ ok: true, feedback: rows.map(selfFeedback) });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '加载反馈失败，请稍后再试' }, 500);
  }
}

// 提交反馈：POST /api/feedback  { content }
export async function onRequestPost({ request, env }) {
  try {
    if (!checkOrigin(request)) {
      return json({ ok: false, code: 'BAD_ORIGIN', message: '请求来源不合法' }, 403);
    }
    const user = await getSessionUser(request, env);
    if (!user) {
      return json({ ok: false, code: 'UNAUTHORIZED', message: '请先登录' }, 401);
    }
    const body = await readJson(request);
    if (!body) {
      return json({ ok: false, code: 'BAD_REQUEST', message: '请求格式不正确' }, 400);
    }
    const check = validateFeedback(body.content);
    if (!check.ok) {
      return json({ ok: false, code: check.code, message: check.message }, 400);
    }

    // 每个用户每小时最多提交 10 条反馈
    const key = 'user:' + user.id;
    const now = nowSec();
    if (await countAttempts(env, 'feedback', key, now - 3600) >= 10) {
      return json({ ok: false, code: 'TOO_MANY_REQUESTS', message: '提交太频繁了，请稍后再试' }, 429);
    }
    await recordAttempt(env, 'feedback', key);

    const info = await env.DB.prepare(
      'INSERT INTO feedback (user_id, content, created_at) VALUES (?, ?, ?)'
    ).bind(user.id, check.value, now).run();
    const id = info && info.meta && info.meta.last_row_id ? Number(info.meta.last_row_id) : null;

    return json({
      ok: true,
      feedback: { id, content: check.value, createdAt: now }
    });
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', message: '提交失败，请稍后再试' }, 500);
  }
}
