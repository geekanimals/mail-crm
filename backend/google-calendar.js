// Google Calendar connection: the CRM makes real events (with a Google Meet link) in the connected account's calendar —
// HR ma'am's — and Google invites everyone and reminds them. Connected once from Meetings → "Connect Google Calendar".
// .env: GOOGLE_CLIENT_ID (already there for Google login) + GOOGLE_CLIENT_SECRET (same OAuth client, Google Cloud).
// The OAuth client needs this redirect URI: <PUBLIC_BACKEND_URL>/api/google-calendar/callback
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { getSetting, setSetting } from './models.js';

const OAUTH = (process.env.GOOGLE_OAUTH_BASE || 'https://accounts.google.com').replace(/\/$/, '');
const TOKEN = (process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token');
const API = (process.env.GOOGLE_API_BASE || 'https://www.googleapis.com').replace(/\/$/, '');
const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events'];
const KEY = 'googleCalendar';

const secret = () => process.env.GOOGLE_CLIENT_SECRET || '';
export const redirectUri = () => `${config.publicUrl}/api/google-calendar/callback`;
export const configured = () => Boolean(config.googleClientId && secret());

/** { connected, email, configured } for the Meetings page (never the tokens) */
export async function status() {
  const s = (await getSetting(KEY, null)) || {};
  return { configured: configured(), connected: Boolean(configured() && s.refresh), email: s.email || '', at: s.at || null, redirectUri: redirectUri() };
}

/** the Google page where the account owner allows the CRM to add calendar events */
export function connectUrl(by) {
  const state = jwt.sign({ by, n: crypto.randomBytes(8).toString('hex') }, config.jwtSecret, { expiresIn: '15m' });
  const q = new URLSearchParams({
    client_id: config.googleClientId, redirect_uri: redirectUri(), response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
  });
  return `${OAUTH}/o/oauth2/v2/auth?${q}`;
}

async function tokenCall(body) {
  const r = await fetch(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: config.googleClientId, client_secret: secret(), ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Google: ${j.error_description || j.error || r.status}`), { status: 502, google: j.error });
  return j;
}

/** Google came back with ?code&state: keep the refresh token (the CRM can add events from now on) */
export async function finishConnect(code, state) {
  let who;
  try {
    who = jwt.verify(String(state || ''), config.jwtSecret);
  } catch {
    throw Object.assign(new Error('The link expired — press Connect Google Calendar again'), { status: 400 });
  }
  const t = await tokenCall({ code: String(code || ''), grant_type: 'authorization_code', redirect_uri: redirectUri() });
  if (!t.refresh_token) throw Object.assign(new Error('Google did not give lasting access — press Connect again and allow it'), { status: 400 });
  let email = '';
  try {
    email = JSON.parse(Buffer.from(String(t.id_token).split('.')[1], 'base64url').toString()).email || '';
  } catch { /* the email is only for showing who is connected */ }
  await setSetting(KEY, { refresh: t.refresh_token, email, at: new Date(), by: who.by });
  cache = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
  return email;
}

export async function disconnect() {
  const s = (await getSetting(KEY, null)) || {};
  if (s.refresh) await fetch(`${OAUTH.replace('accounts.google.com', 'oauth2.googleapis.com')}/revoke?token=${encodeURIComponent(s.refresh)}`, { method: 'POST' }).catch(() => {});
  await setSetting(KEY, {});
  cache = null;
}

let cache = null;
async function accessToken() {
  if (cache && cache.until > Date.now()) return cache.token;
  const s = (await getSetting(KEY, null)) || {};
  if (!configured() || !s.refresh) return null;
  try {
    const t = await tokenCall({ refresh_token: s.refresh, grant_type: 'refresh_token' });
    cache = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
    return cache.token;
  } catch (e) {
    if (e.google === 'invalid_grant') await setSetting(KEY, { ...s, refresh: '', lost: new Date() }); // access was taken back: show "Connect" again
    throw e;
  }
}

async function calendar(method, path, body) {
  const token = await accessToken();
  if (!token) return null;
  const r = await fetch(`${API}/calendar/v3/calendars/primary/events${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  if (method === 'DELETE' && (r.status === 204 || r.status === 410 || r.status === 404)) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Google Calendar: ${j.error?.message || r.status}`), { status: 502 });
  return j;
}

const eventBody = (m, withMeet) => ({
  summary: m.title,
  description: [m.agenda, 'Made in Geek CRM'].filter(Boolean).join('\n\n'),
  location: m.place || undefined,
  start: { dateTime: new Date(m.at).toISOString(), timeZone: config.timezone || 'Asia/Kolkata' },
  end: { dateTime: new Date(new Date(m.at).getTime() + (m.mins || 30) * 60000).toISOString(), timeZone: config.timezone || 'Asia/Kolkata' },
  attendees: m.people.filter((p) => p.email).map((p) => ({ email: p.email, displayName: p.name || undefined })),
  reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }, { method: 'email', minutes: 30 }] },
  guestsCanSeeOtherGuests: true,
  ...(withMeet ? { conferenceData: { createRequest: { requestId: crypto.randomBytes(10).toString('hex'), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
});
const picked = (e) => (e ? { eventId: e.id, iCalUID: e.iCalUID, htmlLink: e.htmlLink, meetLink: e.hangoutLink || e.conferenceData?.entryPoints?.find((x) => x.entryPointType === 'video')?.uri || '' } : null);

/** make the event (Google emails every guest the invite); null when the calendar is not connected */
export async function createEvent(m) {
  return picked(await calendar('POST', '?conferenceDataVersion=1&sendUpdates=all', eventBody(m, m.meet !== false)));
}
/** new time / people / words: Google tells the guests */
export async function updateEvent(m) {
  if (!m.google?.eventId) return createEvent(m);
  const body = eventBody(m, m.meet !== false && !m.link);
  return picked(await calendar('PATCH', `/${encodeURIComponent(m.google.eventId)}?conferenceDataVersion=1&sendUpdates=all`, body));
}
/** cancelled: Google tells the guests */
export async function cancelEvent(m) {
  if (m.google?.eventId) await calendar('DELETE', `/${encodeURIComponent(m.google.eventId)}?sendUpdates=all`);
}

/* all-day events for the company calendar (holidays, Geek / special days) with the team invited */
const allDayBody = (ev) => {
  const next = new Date(`${ev.day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return {
    summary: ev.title, description: ev.description || '', start: { date: ev.day }, end: { date: next.toISOString().slice(0, 10) },
    attendees: ev.emails.map((email) => ({ email })), transparency: 'transparent', guestsCanModify: false, guestsCanInviteOthers: false,
    reminders: { useDefault: false, overrides: [] },
  };
};
export async function createAllDay(ev) {
  return calendar('POST', '?sendUpdates=all', allDayBody(ev));
}
export async function updateAllDay(id, ev) {
  return calendar('PATCH', `/${encodeURIComponent(id)}?sendUpdates=all`, allDayBody(ev));
}
export async function deleteAllDay(id) {
  return calendar('DELETE', `/${encodeURIComponent(id)}?sendUpdates=all`);
}
