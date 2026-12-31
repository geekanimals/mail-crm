// Geek Tracker. While you are checked in, every minute (and whenever it changes) it tells the Geek portal:
//  - whether this laptop is in use: "active" | "idle" | "locked" (Chrome's own reading)
//  - how long each website was in front, by site name only (e.g. youtube.com, docs.google.com), and how long Chrome was
//    not in front at all ("another app"). Time only counts while the laptop is in use.
// Not sent: full addresses, page titles or content, incognito tabs, anything from before check-in or after check-out.
const BASE = 'https://crm.geekcreativeagency.com';
const API = `${BASE}/api/me/ext-ping`;
const IDLE_AFTER = 600; // seconds without keyboard / mouse = idle (same as the portal: 10 minutes)
const V = chrome.runtime.getManifest().version;
const OTHER = '(another app)';

chrome.idle.setDetectionInterval(IDLE_AFTER);
const setStatus = (s) => chrome.storage.local.set({ status: { ...s, at: Date.now() } });

/** what is in front right now: a site name, another app, or nothing (idle / locked / not checked in) */
async function inFront() {
  const { checkedIn } = await chrome.storage.local.get('checkedIn');
  if (!checkedIn) return '';
  if ((await chrome.idle.queryState(IDLE_AFTER)) !== 'active') return '';
  try {
    const w = await chrome.windows.getLastFocused({ populate: true });
    if (!w || !w.focused) return OTHER;
    if (w.incognito) return '';
    const tab = (w.tabs || []).find((t) => t.active);
    const u = new URL(tab?.url || '');
    if (u.protocol === 'chrome:' || u.protocol === 'edge:' || u.protocol === 'about:') return 'browser settings / new tab';
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** add the time since the last look to what was in front then, and start timing what is in front now */
async function tally() {
  const { cur, sites = {} } = await chrome.storage.local.get(['cur', 'sites']);
  const now = Date.now();
  if (cur?.host && cur.since) {
    const secs = Math.min(Math.round((now - cur.since) / 1000), 180); // a gap longer than 3 minutes is not counted (laptop slept)
    if (secs > 0) sites[cur.host] = (sites[cur.host] || 0) + secs;
  }
  await chrome.storage.local.set({ sites, cur: { host: await inFront(), since: now } });
}

async function report(state) {
  await tally();
  const { token, sites = {} } = await chrome.storage.local.get(['token', 'sites']);
  if (!token) return setStatus({ ok: false, msg: 'Open the Geek portal once to connect' });
  const now = state || (await chrome.idle.queryState(IDLE_AFTER));
  const list = Object.entries(sites).map(([host, secs]) => ({ host, secs })).slice(0, 60);
  try {
    const r = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ state: now, v: V, sites: list }),
    });
    if (r.status === 401 || r.status === 403) {
      await chrome.storage.local.remove(['token', 'checkedIn']);
      return setStatus({ ok: false, msg: 'Signed out — open the Geek portal and sign in again' });
    }
    const j = await r.json().catch(() => ({}));
    if (r.ok) await chrome.storage.local.set({ sites: {}, checkedIn: !!j.checkedIn });
    setStatus({ ok: r.ok, name: j.name || '', checkedIn: !!j.checkedIn, state: now, msg: r.ok ? '' : `Server said ${r.status}` });
  } catch {
    setStatus({ ok: false, msg: 'No internet — will try again in a minute' });
  }
}

const start = () => chrome.alarms.create('geek-report', { periodInMinutes: 1 });
chrome.runtime.onInstalled.addListener(() => (start(), report()));
chrome.runtime.onStartup.addListener(() => (start(), report()));
chrome.alarms.onAlarm.addListener((a) => a.name === 'geek-report' && report());
chrome.idle.onStateChanged.addListener((s) => report(s));
// what is in front changed: count the time so far for the old one
chrome.tabs.onActivated.addListener(() => tally());
chrome.tabs.onUpdated.addListener((_id, info, tab) => info.url && tab.active && tally());
chrome.windows.onFocusChanged.addListener(() => tally());

// the login, from the Geek site (content.js)
chrome.runtime.onMessage.addListener((m, sender) => {
  if (m?.type !== 'geek-login' || !sender.url?.startsWith(`${BASE}/`)) return;
  chrome.storage.local.get('token').then(({ token }) => {
    if (m.token && m.token !== token) chrome.storage.local.set({ token: m.token }).then(() => report());
    if (!m.token && token) chrome.storage.local.remove(['token', 'checkedIn']).then(() => setStatus({ ok: false, msg: 'Signed out of the Geek portal' }));
  });
});
start();
