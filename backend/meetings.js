// Meetings made in the CRM (New + → Meeting): now or scheduled, with employees, leads / contacts and outside guests.
// With Google Calendar connected (HR ma'am's account) the CRM makes the real event with a Google Meet link: Google emails
// every guest the invite and reminds them, and it sits on ma'am's calendar. Without it, the invite goes by email from the
// CRM (a calendar file, so Gmail still adds it to calendars). Employees see their meetings on their portal Home.
// A meeting with a lead is also kept as that lead's meeting (Pipeline / lead page), like a meeting found in the calendar.
import mongoose from 'mongoose';
import { config } from './config.js';
import { Contact, User } from './models.js';
import { EmpNotice, HrTask } from './hr-models.js';
import { dayOf } from './hr-calc.js';
import { Meeting } from './actions.js';
import { sendPlain } from './mail.js';
import * as gcal from './google-calendar.js';

const { Schema, model } = mongoose;
const id = Schema.Types.ObjectId;

export const CalMeeting = model(
  'CalMeeting',
  new Schema(
    {
      title: { type: String, required: true },
      at: { type: Date, required: true, index: true },
      mins: { type: Number, default: 30 },
      agenda: String,
      place: String, // an office room or address (when it is not online)
      meet: { type: Boolean, default: true }, // make a Google Meet link
      link: String, // the Meet link (from Google) or a link they typed
      status: { type: String, enum: ['set', 'done', 'cancelled'], default: 'set', index: true },
      people: [{
        _id: false,
        kind: { type: String, enum: ['team', 'lead', 'guest'] },
        user: { type: id, ref: 'User', index: true },
        contact: { type: id, ref: 'Contact' },
        company: { type: id, ref: 'Company' },
        name: String,
        email: String,
      }],
      google: { eventId: String, iCalUID: String, htmlLink: String },
      invitedBy: { type: String, enum: ['google', 'email', 'calendar', ''], default: '' },
      source: { type: String, default: 'crm' }, // crm: made here · calendar: made straight in HR ma'am's Google Calendar (read from it)
      calUid: { type: String, index: true }, // that calendar event's id
      leadMeeting: { type: id, ref: 'Meeting' },
      by: String,
      log: [{ _id: false, at: Date, text: String, by: String }],
    },
    { timestamps: true }
  )
);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (s, n) => String(s ?? '').trim().slice(0, n);
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

/** who joins: employees (ids), leads / contacts (ids), other emails */
export async function peopleFrom({ users = [], contacts = [], emails = [] } = {}) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const key = (p.email || String(p.user || p.contact)).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };
  const ids = (a) => (Array.isArray(a) ? a : []).filter((x) => mongoose.isValidObjectId(x)).slice(0, 60);
  for (const u of await User.find({ _id: { $in: ids(users) }, role: 'team' }).select('name email').lean()) add({ kind: 'team', user: u._id, name: u.name, email: u.email });
  for (const c of await Contact.find({ _id: { $in: ids(contacts) } }).select('name email companyId').lean()) add({ kind: 'lead', contact: c._id, company: c.companyId, name: c.name || '', email: c.email || '' });
  for (const e of (Array.isArray(emails) ? emails : String(emails).split(/[,\s;]+/)).map((x) => clean(x, 160).toLowerCase()).filter(Boolean).slice(0, 30)) {
    if (!EMAIL.test(e)) throw bad(`“${e}” is not an email`);
    add({ kind: 'guest', email: e, name: '' });
  }
  return out;
}

/** "now" = starting now; otherwise "2027-01-05" + "16:30" typed in India time */
export function whenFrom(b) {
  if (b.when === 'now') return new Date();
  const m = `${clean(b.date, 10)}T${clean(b.time, 5)}`.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) throw bad('Choose the date and time');
  const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 330 * 60000);
  if (at.getTime() < Date.now() - 10 * 60000) throw bad('That time has passed — choose a later time, or pick “Now”');
  return at;
}

const istTime = (d) => new Date(d).toLocaleString('en-IN', { timeZone: config.timezone || 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/* ---------- invite by email (when Google Calendar is not connected): a calendar file Gmail adds to calendars ---------- */
function ics(m, method = 'REQUEST') {
  const z = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (t) => String(t || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Geek CRM//Meetings//EN', `METHOD:${method}`, 'BEGIN:VEVENT',
    `UID:meeting-${m._id}@geekcrm`, `SEQUENCE:${m.log.length}`, `DTSTAMP:${z(new Date())}`, `DTSTART:${z(m.at)}`, `DTEND:${z(new Date(m.at).getTime() + m.mins * 60000)}`,
    `SUMMARY:${esc(m.title)}`, (m.link || m.place) ? `LOCATION:${esc(m.link || m.place)}` : '', `DESCRIPTION:${esc([m.agenda, m.link && `Join: ${m.link}`].filter(Boolean).join('\n'))}`,
    method === 'CANCEL' ? 'STATUS:CANCELLED' : '',
    `ORGANIZER;CN=Geek Creative Agency:mailto:${config.fromEmail}`,
    ...m.people.filter((p) => p.email).map((p) => `ATTENDEE;CN=${esc(p.name || p.email)};RSVP=TRUE:mailto:${p.email}`),
    'BEGIN:VALARM', 'TRIGGER:-PT10M', 'ACTION:DISPLAY', `DESCRIPTION:${esc(m.title)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean).join('\r\n');
}
async function emailInvite(m, kind = 'new') {
  const to = [...new Set([config.fromEmail, ...m.people.map((p) => p.email)].filter(Boolean))]; // the HR mailbox too: it lands on ma'am's calendar
  const head = kind === 'cancel' ? 'Cancelled' : kind === 'update' ? 'Changed' : 'Invitation';
  const text = kind === 'cancel'
    ? `The meeting "${m.title}" on ${istTime(m.at)} is cancelled.`
    : `${m.title}\n${istTime(m.at)} (${m.mins} min)\n${m.link ? `Join: ${m.link}\n` : ''}${m.place ? `Place: ${m.place}\n` : ''}${m.agenda ? `\n${m.agenda}\n` : ''}\nThe calendar invite is attached.`;
  for (const addr of to) {
    await sendPlain({
      to: addr, subject: `${head}: ${m.title} · ${istTime(m.at)}`, text,
      attachments: [{ filename: 'invite.ics', content: ics(m, kind === 'cancel' ? 'CANCEL' : 'REQUEST'), contentType: `text/calendar; charset=utf-8; method=${kind === 'cancel' ? 'CANCEL' : 'REQUEST'}` }],
    }).catch(() => {});
  }
}

/* ---------- the lead's own meeting (so Pipeline / the lead page know) ---------- */
async function syncLead(m) {
  const lead = m.people.find((p) => p.kind === 'lead' && p.company);
  if (!lead) return;
  const set = { company: lead.company, contact: lead.contact, at: m.at, title: m.title, status: m.status, by: m.by, ...(m.google?.iCalUID ? { calendarUid: m.google.iCalUID } : {}) };
  if (m.leadMeeting) await Meeting.updateOne({ _id: m.leadMeeting }, { $set: set });
  else m.leadMeeting = (await Meeting.create({ ...set, sources: ['crm'] }))._id;
}

/** save + invite everyone (Google, or email when Google is not connected). Returns { meeting, warning } */
export async function invite(m, kind = 'new', before = null) {
  let warning = '';
  const g = await gcal.status();
  if (m.source === 'calendar') {
    // made in HR ma'am's calendar: change it there (the CRM only reads it); the team's tasks and notices still follow
    warning = kind === 'new' ? '' : 'This meeting was made in Google Calendar — change or cancel it there too, so the guests are told.';
  } else if (g.connected) {
    try {
      const e = kind === 'cancel' ? await gcal.cancelEvent(m) : kind === 'new' ? await gcal.createEvent(m) : await gcal.updateEvent(m);
      if (e) {
        m.google = { eventId: e.eventId, iCalUID: e.iCalUID, htmlLink: e.htmlLink };
        if (e.meetLink) m.link = e.meetLink;
      }
      m.invitedBy = 'google';
    } catch (err) {
      warning = `${err.message} — the invite went by email instead`;
      await emailInvite(m, kind);
      m.invitedBy = 'email';
    }
  } else {
    await emailInvite(m, kind);
    m.invitedBy = 'email';
    if (kind === 'new' && m.meet !== false) warning = 'Google Calendar is not connected, so there is no Meet link — the invite went by email. Connect it on the Meetings page.';
  }
  await syncLead(m);
  await m.save();
  await syncTasks(m, kind, before).catch((e) => console.error('[meetings] tasks', e.message));
  return { meeting: m, warning };
}

/* ---------- each invited employee: a task "Meeting: … · 4:00 pm" and a notice on their portal bell ---------- */
const timeOnly = (d) => new Date(d).toLocaleTimeString('en-IN', { timeZone: config.timezone || 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
export async function syncTasks(m, kind = 'update', before = null) {
  const team = m.people.filter((p) => p.kind === 'team' && p.user);
  const old = await HrTask.find({ meeting: m._id }).lean();
  const had = new Set(old.map((t) => String(t.user)));
  const notice = (user, text) => EmpNotice.create({ user, kind: 'meeting', text, link: m.status === 'set' ? m.link || '' : '', tab: 'home' }).catch(() => {});
  if (m.status === 'cancelled') {
    await HrTask.deleteMany({ meeting: m._id });
    for (const u of had) await notice(u, `Meeting cancelled: ${m.title} (${istTime(m.at)})`);
    return;
  }
  const others = (u) => m.people.filter((p) => String(p.user) !== String(u)).map((p) => p.name || p.email);
  const ended = new Date(m.at).getTime() + (m.mins || 30) * 60000 < Date.now();
  for (const p of team) {
    const details = [`${istTime(m.at)} · ${m.mins} min`, m.link && `Join: ${m.link}`, m.place && `Place: ${m.place}`, others(p.user).length && `With: ${others(p.user).join(', ')}`, m.agenda].filter(Boolean).join('\n');
    const set = { title: `Meeting: ${m.title} · ${timeOnly(m.at)}`, details, due: dayOf(m.at, config.timezone || 'Asia/Kolkata'), ...(ended || m.status === 'done' ? { status: 'done', doneAt: new Date() } : {}) };
    await HrTask.updateOne({ meeting: m._id, user: p.user }, { $set: set, $setOnInsert: { priority: 'normal', ...(ended ? {} : { status: 'todo' }) } }, { upsert: true });
    if (ended) continue; // a meeting already over (e.g. read from the calendar late): the task, no notice
    if (!had.has(String(p.user))) await notice(p.user, `You are added to a meeting: ${m.title} · ${istTime(m.at)}`);
    else if (before && +before !== +new Date(m.at)) await notice(p.user, `Meeting moved: ${m.title} · now ${istTime(m.at)}`);
    else if (kind === 'update' && !before) await notice(p.user, `Meeting changed: ${m.title} · ${istTime(m.at)}`);
  }
  // taken off the meeting: their task goes
  const keep = new Set(team.map((p) => String(p.user)));
  for (const u of had) {
    if (keep.has(u)) continue;
    await HrTask.deleteMany({ meeting: m._id, user: u });
    await notice(u, `You are no longer in the meeting: ${m.title}`);
  }
}

/** a meeting that has ended: its tasks are ticked done (every 10 minutes) */
export async function tickEndedMeetings() {
  const now = Date.now();
  const list = await CalMeeting.find({ status: 'set', at: { $gte: new Date(now - 3 * 86400000), $lte: new Date(now) } }).select('at mins').lean();
  const ended = list.filter((m) => new Date(m.at).getTime() + (m.mins || 30) * 60000 <= now).map((m) => m._id);
  if (!ended.length) return 0;
  const r = await HrTask.updateMany({ meeting: { $in: ended }, status: { $ne: 'done' } }, { $set: { status: 'done', doneAt: new Date() } });
  return r.modifiedCount || 0;
}

/* ---------- meetings made straight in HR ma'am's Google Calendar (read every 10 minutes) ---------- */
export async function teamMeetings(events) {
  const team = await User.find({ role: 'team', active: { $ne: false } }).select('name email').lean();
  const byEmail = new Map(team.filter((u) => u.email).map((u) => [u.email.toLowerCase(), u]));
  const owner = String(config.fromEmail || '').toLowerCase();
  let n = 0;
  for (const ev of events) {
    if (!ev.uid || !ev.start) continue;
    const emails = [...new Set(ev.emails || [])];
    const crmId = (ev.uid.match(/^meeting-([a-f0-9]{24})@geekcrm$/) || [])[1];
    let m = await CalMeeting.findOne(crmId ? { _id: crmId } : { $or: [{ 'google.iCalUID': ev.uid }, { calUid: ev.uid }] });
    const mins = ev.end ? Math.max(5, Math.min(600, Math.round((ev.end - ev.start) / 60000))) : 30;
    if (m && m.source !== 'calendar') {
      // made in the CRM: the calendar only tells us if HR moved or cancelled it there
      const before = m.at;
      let changed = false;
      if (ev.cancelled && m.status === 'set') { m.status = 'cancelled'; changed = true; }
      if (!ev.cancelled && Math.abs(new Date(m.at) - ev.start) > 60000) { m.at = ev.start; m.mins = mins; changed = true; }
      if (changed) {
        m.log.push({ at: new Date(), text: m.status === 'cancelled' ? 'Cancelled in Google Calendar' : 'Time changed in Google Calendar', by: 'Google Calendar' });
        await m.save();
        await syncTasks(m, m.status === 'cancelled' ? 'cancel' : 'update', before);
        n++;
      }
      continue;
    }
    const mates = emails.filter((e) => byEmail.has(e) && e !== owner);
    if (!m && (!mates.length || ev.cancelled)) continue; // nobody from the team (or HR ma'am's own block): not a team meeting
    const people = [];
    for (const e of emails) {
      if (e === owner && !byEmail.has(e)) continue;
      const u = byEmail.get(e);
      if (u) { people.push({ kind: 'team', user: u._id, name: u.name, email: e }); continue; }
      const c = await Contact.findOne({ email: e }).select('name companyId').lean();
      people.push(c ? { kind: 'lead', contact: c._id, company: c.companyId, name: c.name || ev.names?.[e] || '', email: e } : { kind: 'guest', name: ev.names?.[e] || '', email: e });
    }
    const fresh = { title: ev.title || 'Meeting', at: ev.start, mins, link: ev.link || '', place: ev.place && !/^https?:/i.test(ev.place) ? ev.place : '', meet: !!ev.link, people, status: ev.cancelled ? 'cancelled' : m?.status === 'done' ? 'done' : 'set' };
    if (!m) {
      m = new CalMeeting({ ...fresh, source: 'calendar', calUid: ev.uid, invitedBy: 'calendar', by: 'Google Calendar', log: [{ at: new Date(), text: 'Made in Google Calendar', by: 'Google Calendar' }] });
      await m.save();
      await syncTasks(m, 'new');
      n++;
      continue;
    }
    const before = m.at;
    const same = m.title === fresh.title && +new Date(m.at) === +fresh.at && m.mins === fresh.mins && m.link === fresh.link && m.status === fresh.status
      && JSON.stringify(m.people.map((p) => p.email).sort()) === JSON.stringify(people.map((p) => p.email).sort());
    if (same) continue;
    Object.assign(m, fresh);
    m.log.push({ at: new Date(), text: fresh.status === 'cancelled' ? 'Cancelled in Google Calendar' : 'Changed in Google Calendar', by: 'Google Calendar' });
    await m.save();
    await syncTasks(m, fresh.status === 'cancelled' ? 'cancel' : 'update', before);
    n++;
  }
  return n;
}

export const view = (m) => ({
  _id: m._id, title: m.title, at: m.at, mins: m.mins, agenda: m.agenda || '', place: m.place || '', meet: m.meet, link: m.link || '', status: m.status,
  people: m.people, google: m.google?.htmlLink ? { htmlLink: m.google.htmlLink } : null, invitedBy: m.invitedBy || '', source: m.source || 'crm', by: m.by, log: m.log || [], leadMeeting: m.leadMeeting || null,
});
