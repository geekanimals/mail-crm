// The company calendar: main holidays (like Sundays: no attendance, nobody absent), optional holidays, UN days, Geek's own
// days, special days and everyone's birthday. Imported from the "Holiday and Birthday Tracker" sheet, then kept in the CRM.
// Every morning: posting tasks for the calendar's days go to the posting owner (e.g. Atul sir) a set number of days before,
// with an AI post idea; the day before a birthday everyone is reminded (in different words) and the birthday person gets a
// surprise card; a birthday is a paid holiday for that person.
import mongoose from 'mongoose';
import * as XLSX from 'xlsx';
import { config } from './config.js';
import { User, getSetting, setSetting } from './models.js';
import { EmpNotice, Holiday, HrTask } from './hr-models.js';
import { today } from './hr-util.js';
import { write } from './ai.js';

const { Schema, model } = mongoose;

export const KINDS = {
  main: 'Main holiday',
  optional: 'Optional holiday',
  birthday: 'Birthday',
  un: 'UN day',
  owned: 'Geek day',
  special: 'Special day',
};
const FROM_SHEET = { 'main holiday': 'main', 'optional holiday': 'optional', birthday: 'birthday', 'un observance': 'un', 'owned days': 'owned', 'owned day': 'owned', 'special days': 'special', 'special day': 'special' };

// everything but main holidays (those stay in Holiday, which attendance and leave already use) and team birthdays
// (those stay on the employee: employee.birthday)
export const CalEvent = model(
  'CalEvent',
  new Schema(
    {
      day: { type: String, required: true, index: true }, // YYYY-MM-DD
      kind: { type: String, enum: Object.keys(KINDS).filter((k) => k !== 'main'), required: true },
      title: { type: String, required: true },
      notes: String,
      source: { type: String, default: 'crm' }, // sheet | crm
      gcal: { id: String, sig: String }, // the all-day event on everyone's Google Calendar (holidays, Geek / special days)
    },
    { timestamps: true }
  )
);

export const GIFT_DEFAULT = 'As a small thank-you for all you do, Geek has a birthday gift waiting for you, and the whole day is yours: your birthday is a paid day off from Geek.';
export const SETTINGS_DEFAULT = { poster: '', daysBefore: 1, kinds: ['un', 'owned', 'special', 'main', 'optional'], gift: GIFT_DEFAULT };
export async function settings() {
  return { ...SETTINGS_DEFAULT, ...((await getSetting('calendarSettings', null)) || {}) };
}
export async function saveSettings(b = {}) {
  const s = await settings();
  const next = {
    poster: mongoose.isValidObjectId(b.poster) ? String(b.poster) : b.poster === '' ? '' : s.poster,
    daysBefore: [0, 1, 2, 3, 5, 7].includes(Number(b.daysBefore)) ? Number(b.daysBefore) : s.daysBefore,
    kinds: Array.isArray(b.kinds) ? b.kinds.filter((k) => ['un', 'owned', 'special', 'main', 'optional'].includes(k)) : s.kinds,
    gift: String(b.gift ?? s.gift).trim().slice(0, 500) || GIFT_DEFAULT,
  };
  await setSetting('calendarSettings', next);
  return next;
}

/* ---------------- dates ---------------- */
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const addDays = (day, n) => ymd(new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + n)));
const mmdd = (day) => day.slice(5, 10);
export const niceDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const first = (name) => String(name || '').trim().split(/\s+/)[0];

/** a team member's birthday as MM-DD: the calendar's date, else their date of birth */
export const birthdayOf = (u) => (/^\d{2}-\d{2}$/.test(u?.employee?.birthday || '') ? u.employee.birthday : /^\d{4}-\d{2}-\d{2}$/.test(u?.employee?.dob || '') ? u.employee.dob.slice(5) : '');

/* ---------------- the sheet ---------------- */
function excelDay(v) {
  if (v instanceof Date && !Number.isNaN(+v)) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  if (typeof v === 'number' && v > 0) return ymd(new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000)); // an Excel day number
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  return m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : '';
}
/** the "Calendar" tab's rows: { day, kind, title, notes } (a row without a date comes back with day '') */
export function readTracker(buf) {
  const wb = XLSX.read(buf, { type: 'buffer', cellDates: false }); // dates as Excel day numbers: no time-zone shift
  const ws = wb.Sheets.Calendar || wb.Sheets[wb.SheetNames.find((n) => /calendar/i.test(n)) || ''];
  if (!ws) throw Object.assign(new Error('No “Calendar” tab in this file'), { status: 400 });
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  const h = rows.findIndex((r) => r.some((c) => /^category$/i.test(String(c).trim())));
  if (h < 0) throw Object.assign(new Error('The Calendar tab needs a “Category” column'), { status: 400 });
  const col = (rx) => rows[h].findIndex((c) => rx.test(String(c).trim()));
  const c = { date: col(/^date$/i), kind: col(/^category$/i), title: col(/holiday|event|employee|name/i), notes: col(/^notes?$/i) };
  const out = [];
  for (const r of rows.slice(h + 1)) {
    const kind = FROM_SHEET[String(r[c.kind] || '').trim().toLowerCase()];
    const title = String(r[c.title] || '').trim();
    if (!kind || !title) continue;
    out.push({ day: excelDay(r[c.date]), kind, title: title.slice(0, 200), notes: c.notes >= 0 ? String(r[c.notes] || '').trim().slice(0, 500) : '' });
  }
  return out;
}

/** put the sheet's rows in the CRM (again and again is safe: nothing is doubled) */
export async function importRows(rows) {
  const team = await User.find({ role: 'team' }).select('name employee').lean();
  const out = { holidays: 0, events: 0, birthdays: [], birthdayNotOnTeam: [], noDate: [] };
  for (const r of rows) {
    if (!r.day) { out.noDate.push(`${KINDS[r.kind]}: ${r.title}`); continue; }
    if (r.kind === 'main') {
      await Holiday.updateOne({ day: r.day }, { $set: { name: r.title } }, { upsert: true });
      out.holidays++;
    } else if (r.kind === 'birthday') {
      const name = r.title.toLowerCase();
      const u = team.find((x) => x.name.toLowerCase() === name) || team.find((x) => first(x.name).toLowerCase() === first(name).toLowerCase());
      if (u) {
        await User.updateOne({ _id: u._id }, { $set: { 'employee.birthday': mmdd(r.day) } });
        out.birthdays.push(`${u.name} (${niceDay(r.day)})`);
      } else {
        await CalEvent.updateOne({ day: r.day, kind: 'birthday', title: r.title }, { $set: { notes: r.notes, source: 'sheet' } }, { upsert: true });
        out.birthdayNotOnTeam.push(r.title);
      }
    } else {
      await CalEvent.updateOne({ day: r.day, kind: r.kind, title: r.title }, { $set: { notes: r.notes, source: 'sheet' } }, { upsert: true });
      out.events++;
    }
  }
  return out;
}

/* ---------------- a range of days, for the CRM and the portal ---------------- */
/** [{ day, kind, title, notes, user?, _id?, holidayId? }] from `from` to `to` (both YYYY-MM-DD, at most a year) */
export async function daysBetween(from, to) {
  const [holidays, events, team] = await Promise.all([
    Holiday.find({ day: { $gte: from, $lte: to } }).lean(),
    CalEvent.find({ day: { $gte: from, $lte: to } }).sort({ day: 1 }).lean(),
    User.find({ role: 'team', active: { $ne: false } }).select('name photo employee.birthday employee.dob').lean(),
  ]);
  const out = [
    ...holidays.map((h) => ({ day: h.day, kind: 'main', title: h.name, holidayId: h._id })),
    ...events.map((e) => ({ day: e.day, kind: e.kind, title: e.title, notes: e.notes || '', _id: e._id })),
  ];
  // team birthdays repeat every year
  for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) {
    for (const u of team) {
      const b = birthdayOf(u);
      if (!b) continue;
      const day = `${y}-${b}`;
      if (day >= from && day <= to) out.push({ day, kind: 'birthday', title: u.name, user: u._id, photo: u.photo || '' });
    }
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/** the team members whose birthday is on `day` */
export async function birthdaysOn(day) {
  const team = await User.find({ role: 'team', active: { $ne: false } }).select('name email employee').lean();
  return team.filter((u) => birthdayOf(u) === mmdd(day));
}
/** one person's birthday days in a month (a paid holiday for them) */
export function myBirthdayIn(u, month) {
  const b = birthdayOf(u);
  return b && b.slice(0, 2) === month.slice(5, 7) ? `${month}-${b.slice(3)}` : '';
}

/* ---------------- every morning ---------------- */
const postTemplate = (title, day) => `Make a post for ${title} (${niceDay(day)}).\n\nIdea: connect the day to Geek's work with creators and brands, or share a short, thoughtful message about it.\nCaption: A few lines on what ${title} means, ending with a question for the audience.\nHashtags: #${title.replace(/[^a-z0-9]+/gi, '')} #GeekCreativeAgency`;
const remindLines = [
  (to, who) => `Hi ${to}, tomorrow is ${who}'s birthday. Don't forget to wish them!`,
  (to, who) => `A quick heads-up, ${to}: ${who} celebrates their birthday tomorrow. A warm wish will make their day.`,
  (to, who) => `${to}, mark your calendar: tomorrow is ${who}'s birthday. Remember to send them your best wishes.`,
  (to, who) => `Tomorrow is a special day for ${who}, ${to}. It's their birthday, so make sure to wish them.`,
];

/** posting tasks for the days `daysBefore` ahead (and any missed in between), made once each */
export async function makePostingTasks(day = today()) {
  const s = await settings();
  if (!s.poster || !s.kinds.length) return 0;
  const poster = await User.findOne({ _id: s.poster, role: 'team', active: { $ne: false } }).select('name').lean();
  if (!poster) return 0;
  const until = addDays(day, s.daysBefore);
  const list = (await daysBetween(day, until)).filter((x) => s.kinds.includes(x.kind));
  let n = 0;
  for (const x of list) {
    const calKey = `${x.kind}:${x.day}:${x.title}`;
    if (await HrTask.exists({ calKey })) continue;
    const idea = await write(`You write social media posts for Geek Creative Agency, an influencer marketing agency in Bengaluru, India. Suggest one Instagram post for "${x.title}" on ${niceDay(x.day)}. Reply in plain text with exactly three lines: "Idea: …", "Caption: …" (2-3 short sentences, warm and professional, correct English grammar) and "Hashtags: …" (4-6 hashtags).`, { maxTokens: 300, temperature: 0.8 });
    await HrTask.create({
      user: poster._id, title: `Post for ${x.title} · ${niceDay(x.day)}`, details: idea ? `${idea}\n\n(Post idea written by AI — change it as you like.)` : postTemplate(x.title, x.day),
      due: x.day, priority: 'normal', givenBy: 'Company calendar', calKey,
    });
    await EmpNotice.create({ user: poster._id, kind: 'task', text: `New posting task: ${x.title} on ${niceDay(x.day)}. You can do it or pass it to your team.`, tab: 'tasks', ref: `post:${calKey}` }).catch(() => {});
    n++;
  }
  return n;
}

/** the day before a birthday: everyone is reminded (in different words), the birthday person gets a surprise card */
export async function birthdayNotices(day = today()) {
  const s = await settings();
  const tomorrow = addDays(day, 1);
  const people = await birthdaysOn(tomorrow);
  const others = await CalEvent.find({ day: tomorrow, kind: 'birthday' }).lean(); // birthdays of people not on the team list (e.g. Mayank sir)
  const team = await User.find({ role: 'team', active: { $ne: false } }).select('name').lean();
  let n = 0;
  const once = async (user, ref, text, kind = 'birthday') => {
    if (await EmpNotice.exists({ user, ref })) return;
    await EmpNotice.create({ user, kind, text, tab: 'home', ref });
    n++;
  };
  for (const p of people) {
    await once(p._id, `bday-me:${tomorrow}:${p._id}`, `Tomorrow is your birthday! 🎂 ${s.gift}`, 'birthday-me');
  }
  const names = [...people.map((p) => ({ id: String(p._id), name: p.name })), ...others.map((o) => ({ id: '', name: o.title }))];
  for (const b of names) {
    let i = 0;
    for (const t of team) {
      if (String(t._id) === b.id) continue;
      const ref = `bday:${tomorrow}:${b.name}:${t._id}`;
      if (await EmpNotice.exists({ user: t._id, ref })) continue;
      const line = (await write(`Write ONE short, warm, professional sentence in correct English (no emojis, no quotes, max 25 words) telling ${first(t.name)} that tomorrow is their colleague ${b.name}'s birthday and reminding them to wish ${first(b.name)}. Make the wording original.`, { maxTokens: 80 }))
        || remindLines[i % remindLines.length](first(t.name), first(b.name));
      await once(t._id, ref, line);
      i++;
    }
  }
  // on the day: everyone sees it
  for (const p of await birthdaysOn(day)) {
    for (const t of team) {
      if (String(t._id) === String(p._id)) await once(t._id, `bday-today-me:${day}:${p._id}`, `Happy birthday, ${first(p.name)}! 🎉 Everyone at Geek wishes you a wonderful year ahead. Enjoy your day off.`, 'birthday-me');
      else await once(t._id, `bday-today:${day}:${p._id}:${t._id}`, `Today is ${p.name}'s birthday 🎉 Send them your wishes!`);
    }
  }
  return n;
}

export async function morning(day = today()) {
  const posts = await makePostingTasks(day).catch((e) => (console.error('[calendar] posts', e.message), 0));
  const notes = await birthdayNotices(day).catch((e) => (console.error('[calendar] birthdays', e.message), 0));
  const google = await pushCompanyDays().catch((e) => ({ error: e.message }));
  await setSetting('calendarLastRun', { at: new Date(), day, posts, notes, google });
  return { posts, notes, google };
}

export const portalBase = () => `${config.frontendUrls[0]}/portal`;

/* ---------------- two-way sync with the calendar Google Sheet ---------------- */
export const SHEET_LABEL = { main: 'Main Holiday', optional: 'Optional Holiday', birthday: 'Birthday', un: 'UN Observance', owned: 'Owned Days', special: 'Special Days' };
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The sheet sends all its rows ({ r: row number, day, category, title, notes }); the CRM compares with the last sync:
 * a row only in the sheet is new there (added to the CRM) or was deleted in the CRM (removed from the sheet); a day only
 * in the CRM is new in the CRM (appended to the sheet) or was deleted in the sheet (removed from the CRM). Notes: the sheet's win.
 */
export async function syncSheet(rows = []) {
  const team = await User.find({ role: 'team' }).select('name employee').lean();
  const teamOf = (title) => team.find((u) => norm(u.name) === norm(title)) || team.find((u) => norm(first(u.name)) === norm(first(title)));
  const keyOf = (x) => (x.kind === 'birthday' && x.user ? `birthday|${x.day.slice(5)}|u:${x.user}` : `${x.kind}|${x.day}|${norm(x.title)}`);
  // the sheet's rows, with the team member behind each birthday
  const sheet = new Map();
  const noDate = [];
  for (const r of rows) {
    const kind = FROM_SHEET[norm(r.category)];
    const title = String(r.title || '').trim().slice(0, 200);
    if (!kind || !title) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.day || ''))) { noDate.push(title); continue; }
    const u = kind === 'birthday' ? teamOf(title) : null;
    const x = { day: r.day, kind, title, notes: String(r.notes || '').trim().slice(0, 500), r: r.r, user: u ? String(u._id) : '' };
    sheet.set(keyOf(x), x);
  }
  const years = [...new Set([...sheet.values()].map((x) => x.day.slice(0, 4)))];
  if (!years.length) years.push(today().slice(0, 4));
  const from = `${years.sort()[0]}-01-01`;
  const to = `${years.sort().at(-1)}-12-31`;
  const crmList = await daysBetween(from, to);
  const crm = new Map(crmList.map((x) => [keyOf({ ...x, user: x.user ? String(x.user) : '' }), x]));
  const last = new Set((await getSetting('calSheetKeys', null)) || []);
  const out = { added: 0, deleted: 0, append: [], removeRows: [], noDate };
  for (const [k, x] of sheet) {
    if (crm.has(k)) {
      const c = crm.get(k);
      if (c._id && x.notes !== (c.notes || '')) await CalEvent.updateOne({ _id: c._id }, { $set: { notes: x.notes } });
      continue;
    }
    if (last.has(k)) { out.removeRows.push(x.r); continue; } // deleted in the CRM since the last sync
    if (x.kind === 'main') await Holiday.updateOne({ day: x.day }, { $set: { name: x.title } }, { upsert: true });
    else if (x.kind === 'birthday' && x.user) await User.updateOne({ _id: x.user }, { $set: { 'employee.birthday': x.day.slice(5) } });
    else await CalEvent.updateOne({ day: x.day, kind: x.kind, title: x.title }, { $set: { notes: x.notes, source: 'sheet' } }, { upsert: true });
    out.added++;
  }
  for (const [k, c] of crm) {
    if (sheet.has(k)) continue;
    if (last.has(k)) { // deleted in the sheet since the last sync
      if (c.kind === 'main') await Holiday.deleteOne({ _id: c.holidayId });
      else if (c.kind === 'birthday' && c.user) await User.updateOne({ _id: c.user }, { $set: { 'employee.birthday': '' } });
      else await CalEvent.deleteOne({ _id: c._id });
      out.deleted++;
      continue;
    }
    out.append.push({ day: c.day, category: SHEET_LABEL[c.kind], title: c.title, notes: c.notes || '' });
  }
  const after = await daysBetween(from, to);
  await setSetting('calSheetKeys', after.map((x) => keyOf({ ...x, user: x.user ? String(x.user) : '' })));
  await setSetting('calSheetLast', { at: new Date(), rows: rows.length, added: out.added, deleted: out.deleted, appended: out.append.length, removed: out.removeRows.length });
  if (out.added || out.deleted) pushCompanyDays().catch(() => {});
  return out;
}

/* ---------------- everyone's own Google Calendar: holidays, optional holidays, Geek / special days ---------------- */
const TO_GOOGLE = ['main', 'optional', 'owned', 'special'];
const sigOf = (x, emails) => `${x.day}|${x.title}|${x.kind}|${emails.join(',')}`;
/** the next 90 days on the connected Google Calendar (HR ma'am's), with every active team member invited */
export async function pushCompanyDays() {
  const g = await import('./google-calendar.js');
  if (!(await g.status()).connected) return { skipped: 'Google Calendar not connected' };
  const team = await User.find({ role: 'team', active: { $ne: false } }).select('email').lean();
  const emails = [...new Set(team.map((u) => String(u.email || '').toLowerCase()).filter(Boolean))].sort();
  const from = addDays(today(), -1);
  const to = addDays(today(), 90);
  const list = (await daysBetween(from, to)).filter((x) => TO_GOOGLE.includes(x.kind));
  let made = 0;
  for (const x of list) {
    const doc = x.kind === 'main' ? await Holiday.findById(x.holidayId) : await CalEvent.findById(x._id);
    if (!doc) continue;
    const sig = sigOf(x, emails);
    if (doc.gcal?.id && doc.gcal.sig === sig) continue;
    const ev = { title: x.kind === 'main' ? `Holiday: ${x.title}` : x.kind === 'optional' ? `Optional holiday: ${x.title}` : x.title, day: x.day, emails, description: x.kind === 'main' ? 'Geek holiday — no attendance needed. (Geek CRM company calendar)' : x.kind === 'optional' ? 'Optional holiday — take it as leave if you like. (Geek CRM company calendar)' : 'Geek company calendar' };
    const r = doc.gcal?.id ? await g.updateAllDay(doc.gcal.id, ev) : await g.createAllDay(ev);
    if (r?.id) { doc.gcal = { id: r.id, sig }; await doc.save(); made++; }
  }
  return { made };
}
/** a day taken off the calendar: taken off everyone's Google Calendar too */
export async function dropFromGoogle(doc) {
  if (!doc?.gcal?.id) return;
  const g = await import('./google-calendar.js');
  await g.deleteAllDay(doc.gcal.id).catch(() => {});
}
