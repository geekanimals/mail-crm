// Work-from-home attendance proof: where a check-in / check-out happened (live location + internet), from which laptop, a
// selfie, the day's plan and end-of-day report, and the flags HR sees. Nothing is blocked: everything is recorded and
// flagged, and an employee can explain a flag (HR accepts or rejects it).
import { getSetting } from './models.js';
import { atTime } from './hr-util.js';

export const RULE_DEFAULTS = {
  start: '10:00', // work starts (late after start + grace)
  end: '19:00', // work ends (early check-out before this)
  grace: 15, // minutes
  radius: 500, // metres: how far from the work location still counts as "there" (laptop location is not exact)
  ipFar: 150, // km: the internet's city this far from the live location looks like a VPN / fake location
  ping: 5, // minutes between activity reports from the open portal
  locEvery: 15, // minutes between location checks during the day
  checks: 2, // random "show your face" checks a day
  answerIn: 5, // minutes to answer a check
  idleAsk: 15, // minutes away after which the portal asks "break or work?"
  fullHours: 6, // active hours for a full day (suggested; HR decides)
  halfHours: 3, // active hours for a half day
  quietHours: 2, // checked in this long with no work at all: alert
  autoChecks: 3, // automatic "show your face" checks a day when someone seems away (0 = off)
  autoIdle: 20, // minutes idle / screen locked (not on a break) before an automatic check
  breakMax: 30, // minutes of break allowed a day — short breaks add up; more: the portal beeps and HR gets a flag (0 = no limit)
};
export async function rules() {
  const saved = (await getSetting('attendanceRules', null)) || {};
  return { ...RULE_DEFAULTS, ...saved };
}

/** metres between two { lat, lng } */
export function distance(a, b) {
  if (!a || !b) return null;
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(x)));
}

/** a location sent by the browser: { lat, lng, acc } (or null when it was refused / failed) */
export function point(v) {
  const lat = Number(v?.lat);
  const lng = Number(v?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  const acc = Math.max(0, Math.round(Number(v?.acc) || 0));
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, acc };
}

const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i;
/** the person's internet address (behind nginx the last address it added is the real one) */
export function clientIp(req) {
  const strip = (s) => String(s || '').trim().replace(/^::ffff:/, '');
  let ip = strip(req.ip);
  if (!ip || PRIVATE.test(ip)) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(strip).filter(Boolean);
    if (xff.length) ip = xff[xff.length - 1];
  }
  return ip;
}

// where an internet address is (city, provider): kept for a day per address
const ipCache = new Map();
export async function ipInfo(ip) {
  if (!ip || PRIVATE.test(ip)) return { ip, city: '', isp: '', local: true };
  const hit = ipCache.get(ip);
  if (hit && Date.now() - hit.at < 24 * 3600000) return hit.v;
  let v = { ip, city: '', isp: '' };
  try {
    const r = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,city,region,country,latitude,longitude,connection`, { signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    if (j?.success) v = { ip, city: [j.city, j.region].filter(Boolean).join(', '), country: j.country || '', isp: j.connection?.isp || j.connection?.org || '', lat: j.latitude, lng: j.longitude };
  } catch {
    /* no city: the address alone is kept */
  }
  ipCache.set(ip, { at: Date.now(), v });
  if (ipCache.size > 2000) ipCache.clear();
  return v;
}

/** the street address of a GPS point (OpenStreetMap), cached; '' when it can't be found */
const addrCache = new Map();
/** one search on the map services (OpenStreetMap, then Photon) */
async function searchOnce(q) {
  const out = [];
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5&countrycodes=in&q=${encodeURIComponent(q)}`, {
      headers: { 'User-Agent': 'GeekCRM/1.0 (crm.geekcreativeagency.com)', 'Accept-Language': 'en' },
      signal: AbortSignal.timeout(6000),
    });
    for (const j of (await r.json()) || []) out.push({ label: String(j.display_name || '').slice(0, 200), lat: Number(j.lat), lng: Number(j.lon) });
  } catch {
    /* try the next service */
  }
  if (!out.length) {
    try {
      const r = await fetch(`https://photon.komoot.io/api/?limit=5&lang=en&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(6000) });
      for (const f of (await r.json())?.features || []) {
        const p = f.properties || {};
        const [lng, lat] = f.geometry?.coordinates || [];
        if (p.countrycode && p.countrycode !== 'IN') continue;
        out.push({ label: [...new Set([p.name, p.street, p.district || p.locality, p.city, p.state, p.postcode].filter(Boolean))].join(', '), lat, lng });
      }
    } catch {
      /* nothing found */
    }
  }
  return out.filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
}
/**
 * a typed address → up to 5 matches with their map point. Maps rarely know house / flat numbers ("A-175", "Flat 3B"),
 * so when the full address finds nothing it tries again without them, then without the first part, then the PIN code;
 * those matches are marked near: true ("nearest match" — the typed address itself is still saved as written)
 */
export async function findAddress(q) {
  const clean = q.replace(/\s+/g, ' ').trim();
  const noHouse = clean
    .replace(/^\s*(?:(?:house|flat|plot|h)\.?\s*(?:no|number)?\.?\s*|no\.?\s*|#\s*)?[a-z]?[-\/]?\d+[a-z]?(?:[-\/]\d+)?[a-z]?\s*,?\s*/i, '')
    .replace(/^\s*(?:flat|house|plot|floor|tower|block)\s+[\w-]+\s*,?\s*/i, '')
    .trim();
  const parts = clean.split(',').map((x) => x.trim()).filter(Boolean);
  const pin = clean.match(/\b\d{6}\b/)?.[0];
  const state = parts.length > 1 ? parts[parts.length - 1].replace(/\b\d{6}\b/, '').trim() || parts[parts.length - 2] : '';
  const tries = [...new Set([clean, noHouse, parts.slice(1).join(', '), pin ? `${pin} ${state}`.trim() : ''].filter((x) => x && x.length >= 5))];
  for (let i = 0; i < tries.length; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1100)); // the free map service allows one search a second
    const found = await searchOnce(tries[i]);
    if (found.length) return found.slice(0, 5).map((x) => (i ? { ...x, near: true } : x));
  }
  return [];
}

export async function placeName(loc) {
  if (!loc || loc.lat == null) return '';
  const key = `${loc.lat.toFixed(4)},${loc.lng.toFixed(4)}`;
  if (addrCache.has(key)) return addrCache.get(key);
  let name = '';
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${loc.lat}&lon=${loc.lng}`, {
      headers: { 'User-Agent': 'GeekCRM/1.0 (crm.geekcreativeagency.com)', 'Accept-Language': 'en' },
      signal: AbortSignal.timeout(5000),
    });
    const j = await r.json();
    const a = j?.address || {};
    const parts = [a.house_number && a.road ? `${a.house_number} ${a.road}` : a.road, a.neighbourhood || a.suburb || a.quarter, a.city || a.town || a.village || a.county, a.state, a.postcode];
    name = [...new Set(parts.filter(Boolean))].join(', ') || String(j?.display_name || '').slice(0, 200);
  } catch {
    /* try the next service */
  }
  if (!name) {
    try {
      const r = await fetch(`https://photon.komoot.io/reverse?lat=${loc.lat}&lon=${loc.lng}&lang=en`, { signal: AbortSignal.timeout(5000) });
      const p = (await r.json())?.features?.[0]?.properties || {};
      name = [...new Set([p.housenumber && p.street ? `${p.housenumber} ${p.street}` : p.street || p.name, p.district || p.locality, p.city || p.county, p.state, p.postcode].filter(Boolean))].join(', ');
    } catch {
      /* no address: the GPS point alone is kept */
    }
  }
  if (!name) return ''; // not cached, so it is tried again next time
  addrCache.set(key, name);
  if (addrCache.size > 5000) addrCache.clear();
  return name;
}

const km = (m) => (m >= 1000 ? `${Math.round(m / 100) / 10} km` : `${m} m`);
const flag = (code, text) => ({ code, text, at: new Date(), status: 'open' });

/**
 * the flags of a check-in.
 * proof: { usual, place, reason, loc, locError, ip, net: ipInfo, device, selfie }
 * workProof: the person's saved work location and laptops
 */
export function checkInFlags({ proof, workProof = {}, day, when, rule }) {
  const out = [];
  const home = workProof.place;
  if (!proof.loc) out.push(flag('no_location', `Location was not shared at check-in${proof.locError ? ` (${proof.locError})` : ''}`));
  if (proof.usual) {
    if (!home?.lat) out.push(flag('no_home', 'Said "usual work location", but no usual location is saved yet'));
    else {
      if (home.status !== 'approved') out.push(flag('home_not_approved', 'The usual work location is not approved by HR yet'));
      const d = proof.loc ? distance(home, proof.loc) : null;
      if (d !== null && d > rule.radius + Math.min(proof.loc.acc || 0, 1000)) out.push(flag('not_at_home', `Said "usual work location", but checked in ${km(d)} away from it`));
    }
  } else out.push({ ...flag('outside', `Working from another place today: ${proof.place || '(no place given)'}`), status: 'explained', why: proof.reason || '' }); // the reason is given at check-in: HR accepts or rejects
  const known = (workProof.devices || []).some((d) => d.id === proof.device);
  if (!proof.device) out.push(flag('no_device', 'The laptop could not be identified'));
  else if (!known && (workProof.devices || []).length) out.push(flag('new_device', 'Checked in from a laptop / browser that is not registered'));
  if (proof.loc && proof.net?.lat != null) {
    const far = distance(proof.loc, { lat: proof.net.lat, lng: proof.net.lng });
    if (far !== null && far > rule.ipFar * 1000) out.push(flag('ip_far', `The internet is in ${proof.net.city || 'another city'} but the location is ${km(far)} away — VPN or fake location?`));
  }
  if (!proof.selfie) out.push(flag('no_selfie', 'No selfie at check-in'));
  const late = atTime(day, rule.start);
  if (late && when > new Date(late.getTime() + rule.grace * 60000)) out.push(flag('late', `Late check-in (work starts ${rule.start})`));
  return out;
}

/** the flags of a check-out, against the day's check-in */
export function checkOutFlags({ proof, inProof = {}, day, when, rule }) {
  const out = [];
  if (!proof.loc) out.push(flag('no_location_out', `Location was not shared at check-out${proof.locError ? ` (${proof.locError})` : ''}`));
  else if (inProof.loc) {
    const d = distance(inProof.loc, proof.loc);
    if (d > rule.radius + Math.min((proof.loc.acc || 0) + (inProof.loc.acc || 0), 1500)) out.push(flag('moved_out', `Checked out ${km(d)} away from where they checked in`));
  }
  if (inProof.ip && proof.ip && inProof.ip !== proof.ip && (inProof.net?.isp || '') !== (proof.net?.isp || '')) out.push(flag('net_changed_out', `Checked out on another internet (${proof.net?.isp || proof.ip}) than the check-in (${inProof.net?.isp || inProof.ip})`));
  if (inProof.device && proof.device && inProof.device !== proof.device) out.push(flag('device_changed_out', 'Checked out from another laptop / browser than the check-in'));
  const end = atTime(day, rule.end);
  if (end && when < end) out.push(flag('early', `Early check-out (work ends ${rule.end})`));
  return out;
}

/** what is kept of a check-in / check-out (the selfie is a stored file id) */
export const keep = (p) => ({ at: p.at, usual: p.usual, place: p.place, reason: p.reason, loc: p.loc, addr: p.addr || '', locError: p.locError, ip: p.ip, net: p.net, device: p.device, deviceLabel: p.deviceLabel, selfie: p.selfie });

/* ---------------- during the day ---------------- */

/** random times for the day's "show your face" checks: after the first 45 minutes, before the end of work */
export function checkTimes(checkIn, day, rule) {
  const from = new Date(checkIn).getTime() + 45 * 60000;
  const endAt = atTime(day, rule.end);
  const to = Math.min((endAt ? endAt.getTime() : from + 8 * 3600000) - 30 * 60000, from + 9 * 3600000);
  const n = Math.max(0, Math.min(6, Number(rule.checks) || 0));
  if (to <= from || !n) return [];
  const slot = (to - from) / n;
  return Array.from({ length: n }, (_, i) => ({ ask: new Date(from + slot * i + Math.random() * slot * 0.8), by: 'random' }));
}

/** today's work location: the check-in place, or the last place they moved to on purpose */
export const workSpot = (a) => {
  const moves = (a.moves || []).filter((m) => m.loc);
  return moves.length ? moves[moves.length - 1].loc : a.proof?.in?.loc || null;
};
/** minutes of break taken on the day (travel to a new place is not a break); an open break counts up to now */
export function breakUsed(a, now = new Date()) {
  return Math.floor(breakUsedMs(a, now) / 60000);
}
/** break time so far today in ms (travel between places is not a break) */
export function breakUsedMs(a, now = new Date()) {
  const end = a?.checkOut ? new Date(a.checkOut).getTime() : now.getTime();
  const ms = (a?.breaks || [])
    .filter((b) => b.kind !== 'travel' && b.kind !== 'pause') // a pause (employees) is not break time
    .reduce((n, b) => n + Math.max(0, Math.min(b.end ? new Date(b.end).getTime() : end, end) - new Date(b.start).getTime()), 0);
  return ms;
}
/** break over the day's limit: one flag a day, its text kept up to date while HR has not looked at it yet */
export function breakFlags(a, rule, now = new Date()) {
  if (!rule.breakMax) return [];
  const used = breakUsed(a, now);
  const over = used - rule.breakMax;
  if (over <= 0) return [];
  const text = `Break ${used} min today — ${over} min over the ${rule.breakMax} min allowed`;
  const had = (a.flags || []).find((f) => f.code === 'break_over');
  if (had) {
    if (had.status === 'open' && had.text !== text) had.text = text;
    return [];
  }
  return [{ code: 'break_over', text, at: now, status: 'open' }];
}
export const onBreak = (a) => (a.breaks || []).some((b) => !b.end);
/** Pause / Resume (employees, not interns): at most this many pauses a day, any length */
export const PAUSES_A_DAY = 2;
export const pausesToday = (a) => (a?.breaks || []).filter((b) => b.kind === 'pause').length;
/** minutes worked so far: check-in to check-out (or now), minus pauses */
export function workedMins(a, now = new Date()) {
  if (!a?.checkIn) return 0;
  const end = a.checkOut ? new Date(a.checkOut).getTime() : now.getTime();
  const paused = (a.breaks || []).filter((b) => b.kind === 'pause').reduce((n, b) => n + Math.max(0, Math.min(b.end ? new Date(b.end).getTime() : end, end) - new Date(b.start).getTime()), 0);
  return Math.max(0, Math.round((end - new Date(a.checkIn).getTime() - paused) / 60000));
}

/** a random check that falls in a break (or travel to a new place) is skipped: the person is away on purpose */
const inBreakAt = (a, t) => (a.breaks || []).some((b) => new Date(b.start) <= t && (!b.end || new Date(b.end) >= t));
const skipped = (a, c) => c.by !== 'manager' && inBreakAt(a, new Date(c.ask));

/** checks whose time to answer is over: flagged once */
export function missedChecks(a, rule, now = new Date()) {
  const out = [];
  for (const c of a.checks || []) {
    if (c.answered || c.missedFlag || skipped(a, c)) continue;
    if (new Date(c.ask).getTime() + rule.answerIn * 60000 < now.getTime() && !(a.checkOut && new Date(c.ask) > new Date(a.checkOut))) {
      c.missedFlag = true;
      out.push({ ...flag('missed_check', `Did not answer the ${c.by === 'manager' ? "manager's" : c.by === 'auto' ? `automatic (${c.why === 'back' ? 'portal opened again' : 'idle'})` : 'random'} "show your face" check at ${new Date(c.ask).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}`), check: String(c._id || '') });
    }
  }
  return out;
}

/** today's tasks not written within 1 hour of check-in: flagged once (also when they are added late) */
export function planFlags(a, rule, now = new Date()) {
  if (!a?.checkIn || (a.flags || []).some((f) => f.code === 'no_plan')) return [];
  const due = new Date(a.checkIn).getTime() + 3600000;
  const lateAdd = a.plan && a.planAt && new Date(a.planAt).getTime() > due;
  if ((!a.plan && now.getTime() > due) || lateAdd) return [flag('no_plan', lateAdd ? "Today's tasks were added more than 1 hour after check-in" : "Today's tasks not added within 1 hour of check-in")];
  return [];
}

/**
 * someone seems away (idle / screen locked for a while without a break): an automatic "show your face" check — at most rule.autoChecks a day, 45 minutes apart, never on a break or with one open
 */
export function autoCheck(a, prev, ping, rule, now = new Date()) {
  const max = Number(rule.autoChecks) || 0;
  if (!max || onBreak(a) || a.checkOut) return null;
  const checks = a.checks || [];
  if (checks.filter((c) => c.by === 'auto').length >= max) return null;
  if (checks.some((c) => !c.answered && new Date(c.ask) <= now && now - new Date(c.ask) < (rule.answerIn + 1) * 60000)) return null; // one is open
  if (checks.some((c) => Math.abs(now - new Date(c.ask)) < 45 * 60000)) return null; // one was asked lately (or comes soon)
  // coming back (after a break, or the portal opened again) needs nothing more: End break is enough — no new check-in, no selfie
  // idle or locked for autoIdle minutes in a row
  if (['idle', 'locked'].includes(ping.s)) {
    let since = now;
    for (const p of [...(a.pings || [])].reverse()) {
      if (!['idle', 'locked'].includes(p.s)) break;
      since = new Date(p.at);
    }
    if (now - since >= (Number(rule.autoIdle) || 20) * 60000) return { ask: now, by: 'auto', why: 'idle' };
  }
  return null;
}

/** a check that should be answered now (asked, not answered, still in time) */
export function dueCheck(a, rule, now = new Date()) {
  return (a.checks || []).find((c) => !c.answered && !skipped(a, c) && new Date(c.ask) <= now && new Date(c.ask).getTime() + rule.answerIn * 60000 >= now.getTime()) || null;
}

/**
 * one activity report from the open portal: { s: active | idle | locked | unknown, loc?, locError?, ip, net }.
 * Returns new flags (each kind once per episode).
 */
export function pingFlags(a, ping, rule) {
  const out = [];
  const spot = workSpot(a);
  if (ping.loc && spot) {
    const d = distance(spot, ping.loc);
    ping.d = d;
    ping.far = d > rule.radius + Math.min(ping.loc.acc || 0, 1000);
    const lastLoc = [...(a.pings || [])].reverse().find((p) => p.loc);
    if (ping.far && lastLoc?.far && !a.awayOpen) {
      a.awayOpen = true;
      out.push(flag('moved_away', `Moved ${km(d)} away from today's work location (without "Change location")`));
    }
    if (!ping.far) a.awayOpen = false;
  }
  // location off: one flag per time it is off (not again every 15 minutes, even after it was explained)
  if (ping.wantLoc && !ping.loc && !a.locOffOpen) {
    a.locOffOpen = true;
    out.push(flag('location_off', `Location was off during work${ping.locError ? ` (${ping.locError})` : ''}`));
  }
  if (ping.loc) a.locOffOpen = false;
  const first = a.proof?.in;
  // local / private addresses (testing on a laptop, office network inside) are not an internet change
  if (first?.ip && ping.ip && ping.ip !== first.ip && !PRIVATE.test(first.ip) && !PRIVATE.test(ping.ip) && (first.net?.isp || '') !== (ping.net?.isp || '') && !(a.flags || []).some((f) => f.code === 'net_changed' && f.text.includes(ping.ip))) {
    out.push(flag('net_changed', `Changed internet during work: now ${ping.net?.isp || 'another provider'}${ping.net?.city ? ` (${ping.net.city})` : ''} · ${ping.ip}`));
  }
  if (ping.loc && ping.net?.lat != null && !(a.flags || []).some((f) => f.code === 'ip_far')) { // once a day
    const far = distance(ping.loc, { lat: ping.net.lat, lng: ping.net.lng });
    if (far > rule.ipFar * 1000) out.push(flag('ip_far', `The internet is in ${ping.net.city || 'another city'} but the location is ${km(far)} away — VPN or fake location?`));
  }
  return out;
}

/** minutes of the day: active, idle, screen locked, not known, on break, portal closed; and the suggested day result */
/** [s, e] with the breaks cut out */
function minusBreaks(s, e, brk) {
  let parts = [[s, e]];
  for (const [bs, be] of brk) {
    parts = parts.flatMap(([ps, pe]) => (be <= ps || bs >= pe ? [[ps, pe]] : [[ps, bs], [be, pe]].filter(([x, y]) => y - x > 0)));
  }
  return parts;
}
export const SILENT_WHY = {
  closed: 'Tab closed',
  signed_out: 'Signed out',
  offline: 'No internet',
  asleep: 'Laptop asleep',
  background: 'Tab in the background (Chrome paused it)',
  locked: 'Screen locked',
  nosignal: 'No signal (Chrome closed, laptop off or asleep, or no internet)',
};
/** the reason for one silent stretch: what the portal told us, else its goodbye, else the last thing it saw */
function silentWhy(a, s, e, lastState, per) {
  let best = null;
  let most = 0;
  for (const g of a.gaps || []) {
    const o = Math.min(e, new Date(g.to).getTime()) - Math.max(s, new Date(g.from).getTime());
    if (o > most) (most = o), (best = g.why);
  }
  if (best && most >= 30000) return best;
  const bye = (a.byes || []).filter((b) => {
    const t = new Date(b.at).getTime();
    return t >= s - (per + 1) * 60000 && t <= e;
  }).pop();
  if (bye) return bye.why;
  if (lastState === 'locked') return 'locked';
  return 'nosignal';
}
/** right now: why someone's portal is silent (for the live board) */
export function silentNow(a) {
  const last = a?.pings?.length ? a.pings[a.pings.length - 1] : null;
  const lastAt = last ? new Date(last.at).getTime() : new Date(a.checkIn).getTime();
  const bye = (a.byes || []).filter((b) => new Date(b.at).getTime() >= lastAt).pop();
  if (bye) return { why: bye.why, since: bye.at };
  if (last?.s === 'locked') return { why: 'locked', since: last.at };
  // nothing heard, but Chrome already paused this person's tab today: most likely the same again
  if ((a.gaps || []).some((g) => g.why === 'background')) return { why: 'paused_likely', since: last?.at || a.checkIn };
  return { why: 'nosignal', since: last?.at || a.checkIn };
}

export function dayStats(a, rule, now = new Date(), work = 0) {
  const stats = { checkedIn: 0, active: 0, idle: 0, locked: 0, unknown: 0, breaks: 0, offline: 0, atSpot: 0, locChecks: 0, work };
  if (!a?.checkIn) return { ...stats, suggested: 'absent' };
  const start = new Date(a.checkIn).getTime();
  // never checked out: the day ends at most 14 hours after check-in
  const end = a.checkOut ? new Date(a.checkOut).getTime() : Math.min(now.getTime(), start + 14 * 3600000);
  // days from before tracking started (plain check-in button): nothing to judge, they stay present
  if (!a.pings?.length && !a.proof?.in) {
    return { ...stats, checkedIn: Math.max(0, Math.round((end - start) / 60000)), tracked: false, suggested: 'full' };
  }
  stats.tracked = true;
  stats.checkedIn = Math.max(0, Math.round((end - start) / 60000));
  const per = rule.ping;
  const brk = (a.breaks || []).map((b) => [new Date(b.start).getTime(), b.end ? new Date(b.end).getTime() : end]);
  stats.breaks = Math.round(brk.reduce((n, [s, e]) => n + Math.max(0, Math.min(e, end) - s), 0) / 60000);
  stats.breakUsed = breakUsed(a, new Date(end)); // real breaks only (travel to a new place is shown as moving)
  // paused by the employee (Pause / Resume): not work time, not break time
  stats.paused = Math.round((a.breaks || []).filter((b) => b.kind === 'pause').reduce((n, b) => n + Math.max(0, Math.min(b.end ? new Date(b.end).getTime() : end, end) - new Date(b.start).getTime()), 0) / 60000);
  stats.breakMax = rule.breakMax || 0;
  const inBreak = (t) => brk.some(([s, e]) => t >= s && t <= e);
  // each report counts until the next one, at most one report interval (so extra location checks are not counted twice)
  const pings = (a.pings || []).filter((p) => {
    const t = new Date(p.at).getTime();
    return t >= start && t <= end + 60000 && !inBreak(t);
  });
  let covered = 0;
  const silent = []; // stretches with no report: [from, to] — labelled with the reason below
  pings.forEach((p, i) => {
    const t = new Date(p.at).getTime();
    const next = i + 1 < pings.length ? new Date(pings[i + 1].at).getTime() : end;
    // one missed report between two Active reports (Chrome paused the background tab for a few minutes): still active.
    // Longer gaps stay "portal closed".
    const working = (x) => x && (x.s === 'active' || x.s === 'unknown'); // "unknown" = activity not readable, counted as working
    const shortGap = working(p) && working(pings[i + 1]) && next - t <= (2 * per + 1) * 60000;
    // the latest report keeps counting for one interval + 1 minute (a report can arrive a little late)
    const cover = shortGap ? next - t : (per + (i + 1 === pings.length ? 1 : 0)) * 60000;
    const mins = Math.max(0, Math.min(cover, next - t, end - t)) / 60000;
    const stop = Math.min(next, end);
    if (stop - (t + mins * 60000) >= 60000) silent.push([t + mins * 60000, stop, p.s]);
    covered += mins;
    if (p.s === 'active') stats.active += mins;
    else if (p.s === 'idle') stats.idle += mins;
    else if (p.s === 'locked') stats.locked += mins;
    else stats.unknown += mins;
    if (p.loc) {
      stats.locChecks++;
      if (!p.far) stats.atSpot++;
    }
  });
  // "I was away for work (a call, a meeting)": counted as working once HR accepted it
  const accepted = new Set((a.flags || []).filter((f) => f.code === 'away_work' && f.status === 'accepted').map((f) => String(f._id)));
  let awayWork = 0;
  for (const w of a.away || []) if (w.kind === 'work' && accepted.has(String(w.flagId))) awayWork += Math.max(0, new Date(w.to) - new Date(w.from)) / 60000;
  const fromIdle = Math.min(awayWork, stats.idle + stats.locked);
  const takeIdle = Math.min(fromIdle, stats.idle);
  stats.idle -= takeIdle;
  stats.locked -= fromIdle - takeIdle;
  stats.active += fromIdle;
  stats.awayWork = Math.round(fromIdle);
  for (const k of ['active', 'idle', 'locked', 'unknown']) stats[k] = Math.round(stats[k]);
  covered = Math.round(covered);
  stats.offline = Math.max(0, stats.checkedIn - stats.breaks - covered);
  // why each silent stretch happened (tab closed, no internet, laptop asleep …) — the portal tells this when it can
  stats.gaps = [];
  stats.closedWhy = {};
  for (const [s0, e0, lastState] of silent) {
    for (const [s, e] of minusBreaks(s0, e0, brk)) {
      if (e - s < 60000) continue;
      const why = silentWhy(a, s, e, lastState, per);
      const mins = Math.round((e - s) / 60000);
      stats.closedWhy[why] = (stats.closedWhy[why] || 0) + mins;
      if (stats.gaps.length < 60) stats.gaps.push({ from: new Date(s), to: new Date(e), why, mins });
    }
  }
  const activeH = (stats.active + stats.unknown) / 60;
  stats.suggested = activeH >= rule.fullHours ? 'full' : activeH >= rule.halfHours ? 'half' : 'absent';
  return stats;
}

/** the portal version in use now: a report from an older one means that tab was not refreshed after an update */
export const PORTAL_V = '2026-12-31';
/** what the tracking tab says about itself with each report */
export function clientInfo(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    tab: c.tab === 'crm' ? 'crm' : 'portal',
    sound: c.sound === true,
    visible: c.visible === true,
    v: String(c.v || '').slice(0, 20),
    at: new Date(),
  };
}
/** the reason HR sees beside "No signal", from what the tab and the extension last said */
export function trackingNote(a, now = Date.now()) {
  if (!a?.checkIn || a.checkOut) return null;
  const ext = a.ext?.at && now - new Date(a.ext.at).getTime() < 5 * 60000;
  if (ext) return null; // the extension is reporting: nothing to explain
  const c = a.client;
  if (!c) return 'old'; // reports came from a portal that does not tell its state yet
  if (c.v !== PORTAL_V) return 'old';
  if (!c.sound) return 'nosound';
  return null;
}

/** the rules with this person's own working hours (Joining & Exit terms), when they have them */
export function ruleFor(rule, user) {
  const h = user?.terms?.hours;
  const ok = (v) => /^\d{2}:\d{2}$/.test(String(v || ''));
  return h && (ok(h.from) || ok(h.to)) ? { ...rule, ...(ok(h.from) ? { start: h.from } : {}), ...(ok(h.to) ? { end: h.to } : {}) } : rule;
}


/* ---- the day's task list as tick boxes ---- */
/** the lines of a task list, without "1." / "-" / "•" in front; empty lines dropped */
export const planLines = (plan) => String(plan || '').split(/\r?\n/).map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•–])\s*/, '').trim()).filter(Boolean).slice(0, 30);
/** rebuild the tick boxes from the plan text, keeping what was already marked for the same task */
export function planItemsFor(plan, old = [], carry = []) {
  const was = new Map((old || []).map((x) => [String(x.text).toLowerCase(), x]));
  const carried = new Map((carry || []).map((x) => [String(x.text).toLowerCase(), x.from]));
  return planLines(plan).map((text) => {
    const o = was.get(text.toLowerCase());
    const from = o?.from || carried.get(text.toLowerCase());
    return { text, done: o ? o.done ?? null : null, note: o?.note || '', at: o?.at || undefined, ...(from ? { from } : {}) };
  });
}
/** the unfinished tasks (not done / not marked) of the person's last working day before `day`: they come to today's list */
export async function carryFor(Attendance, user, day) {
  const last = await Attendance.findOne({ user, day: { $lt: day }, checkIn: { $ne: null } }).sort({ day: -1 }).select('day planItems').lean();
  return (last?.planItems || []).filter((x) => x.done !== true && x.text).map((x) => ({ text: x.text, from: x.from || last.day }));
}
/** "3 of 4 done" numbers for a day (null when the day has no tick boxes, e.g. older days) */
export function planDone(a) {
  const items = a?.planItems || [];
  if (!items.length) return null;
  return { done: items.filter((x) => x.done === true).length, notDone: items.filter((x) => x.done === false).length, total: items.length };
}
