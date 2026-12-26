// Issues: every error in Geek CRM goes to the shared Issues feed (kept in Bounty, the same place as Bounty's own),
// and the System health page in the employee portal reads every software's issues from there.
// Goes through Geek Link (bounty-link.js) — the one key between the CRM and Bounty.
// Never throws: reporting an error must never cause another one.
import { link, linkReady } from './bounty-link.js';

export const opsReady = linkReady;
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
    link('issues_report', { source: String(source).slice(0, 80), message, details: { ...details, server: process.env.NODE_ENV || 'development', at: new Date().toISOString() }, title: `Geek CRM error — ${first.slice(0, 140)}` }, { timeout: 10000 }).catch(() => {});
  } catch {
    /* never */
  }
}

export const opsFeed = (q = {}) => link('issues_feed', { project: q.project || null, status: q.status || 'open', limit: Math.min(Math.max(Number(q.limit) || 50, 1), 200), q: q.q || null });
export const opsResolve = (id, note, by) => link('issues_resolve', { id: Number(id), note: note || null, by: by || null });
export const opsHistory = (id) => link('issues_history', { id: Number(id), limit: 300 });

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
