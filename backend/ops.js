// Issues: every error in Geek CRM goes to the shared Issues feed (kept in Bounty, the same place as Bounty's own),
// and the System health page in the employee portal reads every software's issues from there.
// Goes through Geek Link (bounty-link.js) — the one key between the CRM and Bounty.
// Never throws: reporting an error must never cause another one.
import { link, linkReady } from './bounty-link.js';

export const opsReady = linkReady;
// the same error from here is sent at most once in 10 minutes (the feed counts repeats itself)
const sent = new Map();
const NOISE = /ECONNRESET|socket hang up|EPIPE|aborted|Please log in again/i;
const BLIP = /Service Spreadsheets timed out|Service [\w ]+ timed out|Service error: Spreadsheets|server error occurred\. Please wait|Service invoked too many times|Unexpected close|Couldn't reach Meta \(network\)|Address unavailable|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|Connection timeout|Timed out while connecting/i;
const BLIP_TIMES = 3; // the same blip 3 times …
const BLIP_WINDOW = 60 * 60000; // … within an hour = a real problem
const blips = new Map();
export function reportError(source, error, details = {}) {
  try {
    if (!opsReady()) return;
    const message = String(error?.stack || error?.message || error || '').slice(0, 1500);
    const first = message.split('\n')[0];
    if (!first || NOISE.test(first)) return;
    const k = source + '|' + first;
    // short network blips fix themselves on the next run (mail server closed the line, Meta not reachable for a
    // moment, the sheet could not reach the CRM while it restarted) — an issue only when it keeps happening
    if (BLIP.test(first)) {
      const now = Date.now(), seen = (blips.get(k) || []).filter((t) => now - t < BLIP_WINDOW);
      seen.push(now);
      blips.set(k, seen);
      if (blips.size > 500) blips.clear();
      if (seen.length < BLIP_TIMES) return;
    }
    if (Date.now() - (sent.get(k) || 0) < 600000) return;
    sent.set(k, Date.now());
    if (sent.size > 500) sent.clear();
    link('issues_report', { source: String(source).slice(0, 80), message, details: { ...details, server: process.env.NODE_ENV || 'development', at: new Date().toISOString() }, title: `Geek CRM error — ${first.slice(0, 140)}` }, { timeout: 10000 }).catch(() => {});
  } catch {
    /* never */
  }
}

// A data problem (not a software bug): a Team Sheet row the CRM could not take because of what was typed (e.g. a wrong
// GST number). It goes to the HR portal, not System health, and closes itself once the row saves / the sheet is clean.
// A refusal that is really an error (server error, crash, timeout …) still goes to System health as a bug.
const REAL_ERROR = /server error|internal error|exception|TypeError|ReferenceError|is not a function|Cannot read|E11000|duplicate key|timed? ?out|ECONN|ETIMEDOUT/i;
export const looksLikeBug = (text) => REAL_ERROR.test(String(text || ''));
const dataOpen = new Set(); // keys reported open from this server (so a clean save only calls the feed when needed)
export function reportDataIssue(key, title, message, details = {}) {
  try {
    if (!opsReady() || !key) return;
    dataOpen.add(key);
    if (dataOpen.size > 2000) dataOpen.clear();
    link('issues_report', { audience: 'hr', key, source: 'crm-sheet', message: String(message).slice(0, 1500), title: String(title).slice(0, 280),
      details: { ...details, server: process.env.NODE_ENV || 'development', at: new Date().toISOString() } }, { timeout: 10000 }).catch(() => {});
  } catch {
    /* never */
  }
}
export function closeDataIssue(key, note, force = false) {
  try {
    if (!opsReady() || !key || (!force && !dataOpen.has(key))) return; // force: it may have been opened before this server started
    dataOpen.delete(key);
    link('issues_close', { key, note: note || 'the row saved — closed by itself' }, { timeout: 10000 }).catch(() => {});
  } catch {
    /* never */
  }
}
// the sheet says nothing waits in its "Not saved" tab → every open sheet data issue is done
export function closeAllSheetDataIssues() {
  try {
    if (!opsReady()) return;
    dataOpen.clear();
    link('issues_close', { source: 'crm-sheet', audience: 'hr', note: 'nothing waits in the sheet any more — closed by itself' }, { timeout: 10000 }).catch(() => {});
  } catch {
    /* never */
  }
}

export const opsFeed = (q = {}) => link('issues_feed', { audience: q.audience === 'hr' ? 'hr' : 'dev', project: q.project || null, status: q.status || 'open', limit: Math.min(Math.max(Number(q.limit) || 50, 1), 200), q: q.q || null });
export const opsResolve = (id, note, by, audience) => link('issues_resolve', { id: Number(id), note: note || null, by: by || null, ...(audience ? { audience } : {}) });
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
