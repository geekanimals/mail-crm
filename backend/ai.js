// Google Gemini (free tier) for short writing jobs: birthday reminders in different words for each person, and post
// ideas / captions for the company calendar's days. .env: GEMINI_API_KEY (free key from aistudio.google.com).
// Without a key, or when the free limit is used up, the caller's ready-made English line is used instead — nothing stops.
import { getSetting, setSetting } from './models.js';

const BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const DAILY_CAP = Number(process.env.GEMINI_DAILY_CAP || 150); // stay well inside the free limit

export const aiReady = () => Boolean(process.env.GEMINI_API_KEY);

async function spend() {
  const day = new Date().toISOString().slice(0, 10);
  const s = (await getSetting('aiUse', null)) || {};
  const used = s.day === day ? s.n || 0 : 0;
  if (used >= DAILY_CAP) return false;
  await setSetting('aiUse', { day, n: used + 1 });
  return true;
}

/** one short piece of text, or null (no key, over the daily cap, or Gemini did not answer) */
export async function write(prompt, { maxTokens = 400, temperature = 0.9 } = {}) {
  if (!aiReady() || !(await spend())) return null;
  try {
    const r = await fetch(`${BASE}/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokens, temperature, thinkingConfig: { thinkingBudget: 0 } },
      }),
      signal: AbortSignal.timeout(25000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('[ai]', r.status, j.error?.message || '');
      return null;
    }
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    return text ? text.replace(/^["“]|["”]$/g, '').slice(0, 3000) : null;
  } catch (e) {
    console.error('[ai]', e.message);
    return null;
  }
}
