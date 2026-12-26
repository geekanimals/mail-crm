// Issues: every error in Geek CRM goes to the shared Issues feed (kept in Bounty, the same place as Bounty's own),
// and the System health page in the employee portal reads every software's issues from there.
// .env: BOUNTY_SUPABASE_URL, BOUNTY_SUPABASE_ANON_KEY (already there for the client-login sync) + OPS_FEED_KEY
// Never throws: reporting an error must never cause another one.
const env = (k) => String(process.env[k] || '').trim();
const URL_ = () => env('BOUNTY_SUPABASE_URL').replace(/\/+$/, '');
export const opsReady = () => Boolean(URL_() && env('BOUNTY_SUPABASE_ANON_KEY') && env('OPS_FEED_KEY'));

async function rpc(fn, args, timeout = 10000) {
  const res = await fetch(`${URL_()}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: env('BOUNTY_SUPABASE_ANON_KEY'), 'Content-Type': 'application/json' }, // public.ops_ext_* (anon can call)
    body: JSON.stringify({ p_key: env('OPS_FEED_KEY'), ...args }),
    signal: AbortSignal.timeout(timeout),
  });
  const out = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(out?.message || `Issues feed error ${res.status}`), { status: res.status === 401 || res.status === 403 ? 502 : 502 });
  return out;
}

// the same error from here is sent at most once in 10 minutes (the feed counts repeats itself)
const sent = new Map();
const NOISE = /ECONNRESET|socket hang up|EPIPE|aborted|Please log in again/i;
export function reportError(source, error, details = {}) {
  try {
    if (!opsReady()) return;
    const message = String(error?.stack || error?.message || error || '').slice(0, 1500);
    const first = message.split('\n')[0];
    if (!first || NOISE.test(first)) return;
    const k = source + '|' + first;
    if (Date.now() - (sent.get(k) || 0) < 600000) return;
    sent.set(k, Date.now());
    if (sent.size > 500) sent.clear();
    rpc('ops_ext_report', { p_source: String(source).slice(0, 80), p_message: message, p_details: { ...details, server: process.env.NODE_ENV || 'development', at: new Date().toISOString() }, p_title: `Geek CRM error — ${first.slice(0, 140)}` }).catch(() => {});
  } catch {
    /* never */
  }
}

export const opsFeed = (q = {}) =>
  rpc('ops_ext_feed', { p_project: q.project || null, p_status: q.status || 'open', p_limit: Math.min(Math.max(Number(q.limit) || 50, 1), 200), p_q: q.q || null }, 15000);
export const opsResolve = (id, note, by) => rpc('ops_ext_resolve', { p_id: Number(id), p_note: note || null, p_by: by || null });

// every console.error in the CRM (mail server down, sheet sync, Bounty sync, Insights fetch …) is an issue too
let hooked = false;
export function hookConsole() {
  if (hooked) return;
  hooked = true;
  const orig = console.error.bind(console);
  console.error = (...args) => {
    orig(...args);
    try {
      const err = args.find((a) => a instanceof Error);
      if (err?.reported) return; // already sent with more detail (API error handler)
      const text = args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ');
      const src = (String(args[0] || '').match(/^\[([a-z0-9 _-]+)\]/i) || [])[1] || 'server';
      reportError(src, err ? Object.assign(new Error(text), { stack: err.stack ? text + '\n' + err.stack.split('\n').slice(1, 8).join('\n') : text }) : text);
    } catch {
      /* never */
    }
  };
  process.on('uncaughtException', (e) => {
    reportError('crash', e, { kind: 'uncaughtException' });
    orig('[fatal] uncaught:', e);
    setTimeout(() => process.exit(1), 1500); // as before: the process restarts (pm2) — just after the report is sent
  });
}
