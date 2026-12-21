// Joining and exit checklists (HR). Four lists come from the HR checklist sheet: New Joinee, Exit Employee,
// Interns joinee, Exit Intern. HR can change them (settings). Starting a joining or an exit copies the list onto
// that person with a due date on every item; the employee ticks their own items in the portal, HR the rest.
import mongoose from 'mongoose';
import { User, getSetting, setSetting } from './models.js';
import { Checklist, HrDocument } from './hr-models.js';
import { today } from './hr-util.js';
import { str } from './utils.js';

export const KINDS = {
  join_employee: { kind: 'join', type: 'employee', label: 'New joinee (employee)' },
  exit_employee: { kind: 'exit', type: 'employee', label: 'Exit (employee)' },
  join_intern: { kind: 'join', type: 'intern', label: 'Intern joinee' },
  exit_intern: { kind: 'exit', type: 'intern', label: 'Exit (intern)' },
};
export const keyOf = (kind, type) => `${kind}_${type}`;

// who: hr | employee. from: start = joining date / resignation date, end = last working day (exits). days: + after, - before
// file: the item asks for a document (it is saved in the person's Documents too)
const t = (title, who, from, days, file = false) => ({ title, who, from, days, file });
export const DEFAULT_TEMPLATES = {
  join_employee: [
    t('Reference check (call 2 references)', 'hr', 'start', -3),
    t('Sign the offer letter', 'employee', 'start', -1, true),
    t('Fill the joining form + backup contacts', 'employee', 'start', 0),
    t('NDA + other documents', 'employee', 'start', 0, true),
    t('Share original certificates', 'employee', 'start', 0, true),
    t('Create email ID', 'hr', 'start', 0),
    t('Drive folder link', 'hr', 'start', 0),
    t('Add to WhatsApp group + share the holiday list', 'hr', 'start', 0),
    t('Attendance: check in on the portal', 'employee', 'start', 0),
    t('Introduction email to the team', 'hr', 'start', 1),
    t('Folder structure', 'hr', 'start', 1),
    t('Induction PPT', 'hr', 'start', 1),
    t('Daily reporting started', 'employee', 'start', 1),
    t('SOP shared', 'hr', 'start', 3),
    t('KRA meeting', 'hr', 'start', 5),
    t('Weekly review', 'hr', 'start', 7),
    t('Monthly targets scorecard review (1st to 7th of the month)', 'hr', 'start', 30),
  ],
  exit_employee: [
    t('Resignation accepted', 'hr', 'start', 1),
    t('Data protection mail', 'hr', 'start', 1),
    t('Tasks handed over + message in the WhatsApp group', 'employee', 'end', -5),
    t('Exit interview', 'hr', 'end', -3),
    t('Office assets handed over, if any', 'employee', 'end', 0),
    t('30 days notice period served', 'hr', 'end', 0),
    t('Experience letter + payslips', 'hr', 'end', 0, true),
    t('Exit formality on HRMS', 'hr', 'end', 0),
    t('Change email password', 'hr', 'end', 0),
    t('Change other passwords', 'hr', 'end', 0),
    t('Remove from WhatsApp groups', 'hr', 'end', 0),
    t('Employment status: remove from the website', 'hr', 'end', 2),
    t('FNF mail + payment (within 30 days)', 'hr', 'end', 30),
  ],
  join_intern: [
    t('Fill the joining form', 'employee', 'start', 0),
    t('NDA', 'employee', 'start', 0, true),
    t('Add to WhatsApp group', 'hr', 'start', 0),
    t('Attendance: check in on the portal', 'employee', 'start', 0),
    t('Introduction', 'hr', 'start', 1),
    t('Daily reporting started', 'employee', 'start', 1),
  ],
  exit_intern: [
    t('Confirmation from Geek', 'hr', 'end', -2),
    t('Tasks handed over', 'employee', 'end', -2),
    t('Exit interview', 'hr', 'end', -1),
    t('Office assets handed over, if any', 'employee', 'end', 0),
    t('Google review', 'employee', 'end', 0),
    t('Message in the WhatsApp group', 'employee', 'end', 0),
    t('Email of completion', 'hr', 'end', 0),
    t('Remove from WhatsApp groups', 'hr', 'end', 0),
    t('Experience letter', 'hr', 'end', 2, true),
  ],
};

// "Hiring scales" from the same sheet: shown when a joining is started
export const HIRING_SCALES = [
  { from: 2000, to: 10999, label: '₹2k – 10k', rules: ['Internship', 'Raise after confirmation'] },
  { from: 11000, to: 29999, label: '₹11k – 30k', rules: ['Fixed pay of the last drawn salary', 'After probation: raise / variable'] },
  { from: 30000, to: 49999, label: '₹30k – 50k', rules: ['If the profile is amazing, give project work first', 'Fixed pay of the last drawn salary'] },
  { from: 50000, to: Infinity, label: '₹50k onwards', rules: ['Fixed + variable'] },
];
export const scaleFor = (monthly) => (monthly > 0 ? HIRING_SCALES.find((s) => monthly >= s.from && monthly <= s.to) || null : null);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (v) => DAY.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/* ---------------- templates (settings) ---------------- */
const cleanItem = (x) => ({
  title: str(x?.title, 200),
  who: x?.who === 'employee' ? 'employee' : 'hr',
  from: x?.from === 'end' ? 'end' : 'start',
  days: Math.max(-365, Math.min(365, Math.round(Number(x?.days) || 0))),
  file: x?.file === true,
});
export async function getTemplates() {
  const saved = (await getSetting('hr_checklists', null)) || {};
  return Object.fromEntries(Object.keys(KINDS).map((k) => [k, Array.isArray(saved[k]) ? saved[k] : DEFAULT_TEMPLATES[k]]));
}
export async function saveTemplates(body) {
  const cur = await getTemplates();
  for (const k of Object.keys(KINDS)) {
    if (!Array.isArray(body?.[k])) continue;
    const list = body[k].slice(0, 80).map(cleanItem).filter((x) => x.title);
    // a joining list has no last day: "end" there means the joining date as well
    cur[k] = KINDS[k].kind === 'join' ? list.map((x) => ({ ...x, from: 'start' })) : list;
  }
  await setSetting('hr_checklists', cur);
  return cur;
}

/* ---------------- one person's checklist ---------------- */
export const dueOf = (c, it) => (it.from === 'end' && c.end ? addDays(c.end, it.days) : c.start ? addDays(c.start, it.days) : '');
export const relabel = (c) => {
  for (const it of c.items) if (it.auto !== false) it.due = dueOf(c, it);
};

/** the summary the lists and the dashboards show */
export function summary(c) {
  const day = today();
  const items = c.items || [];
  const open = items.filter((i) => !i.done);
  return {
    total: items.length,
    done: items.length - open.length,
    late: open.filter((i) => i.due && i.due < day).length,
    mine: open.filter((i) => i.who === 'employee').length,
    next: open.filter((i) => i.due).sort((a, b) => (a.due < b.due ? -1 : 1))[0]?.due || '',
  };
}

export async function startChecklist({ user, kind, type, start, end, by }) {
  const u = await User.findOne({ _id: user, role: 'team' });
  if (!u) throw Object.assign(new Error('Employee not found'), { status: 404 });
  if (!['join', 'exit'].includes(kind) || !['employee', 'intern'].includes(type)) throw Object.assign(new Error('Choose joining or exit, employee or intern'), { status: 400 });
  if (!isDay(start)) throw Object.assign(new Error(kind === 'join' ? 'Choose the joining date' : 'Choose the resignation date'), { status: 400 });
  if (kind === 'exit' && !isDay(end)) end = addDays(start, type === 'intern' ? 0 : 30);
  if (kind === 'exit' && end < start) throw Object.assign(new Error('The last working day is before the resignation date'), { status: 400 });
  if (await Checklist.exists({ user: u._id, kind, status: 'open' })) throw Object.assign(new Error(`${u.name} already has an open ${kind === 'join' ? 'joining' : 'exit'} checklist`), { status: 409 });
  const list = (await getTemplates())[keyOf(kind, type)];
  const c = new Checklist({ user: u._id, kind, type, start, end: kind === 'exit' ? end : '', startedBy: by, items: list.map((x) => ({ ...cleanItem(x), auto: true })) });
  relabel(c);
  await c.save();
  // the person's job history
  u.history.push({ date: start, text: kind === 'join' ? `Joining checklist started (${type})` : `Resigned · last working day ${end}` });
  if (kind === 'join' && !u.employee?.joiningDate) u.employee = { ...(u.toObject().employee || {}), joiningDate: start };
  await u.save();
  return c;
}

/** files on an item also go to the person's Documents (once each) */
export async function fileToDocuments(c, it, by) {
  const have = new Set((it.docs || []).map(String));
  for (const f of it.files || []) {
    const key = String(f.id);
    if (have.has(key)) continue;
    const d = await HrDocument.create({ user: c.user, name: `${it.title} - ${f.name}`.slice(0, 200), category: c.kind === 'join' ? 'Joining' : 'Exit', file: f, uploadedBy: by });
    it.docs = [...(it.docs || []), key];
    have.add(key);
    void d;
  }
}

/** after a change: done when every item is ticked (HR can still open it again) */
export function settle(c) {
  const all = c.items.length > 0 && c.items.every((i) => i.done);
  if (all && c.status === 'open') (c.status = 'done'), (c.closedAt = new Date());
  if (!all && c.status === 'done') (c.status = 'open'), (c.closedAt = undefined);
}

/* ---------------- morning reminder ---------------- */
// once a day (after 9:30 office time): HR gets the late items of everyone, each employee their own late items
export async function morningReminder({ send, force = false } = {}) {
  const day = today();
  if (!force && (await getSetting('checklist_reminder_day', '')) === day) return { skipped: 'already sent today' };
  const open = await Checklist.find({ status: 'open' }).lean();
  const people = new Map((await User.find({ _id: { $in: open.map((c) => c.user) } }).select('name email active').lean()).map((u) => [String(u._id), u]));
  const late = [];
  for (const c of open) {
    const u = people.get(String(c.user));
    if (!u) continue;
    for (const it of c.items) if (!it.done && it.due && it.due < day) late.push({ c, u, it });
  }
  await setSetting('checklist_reminder_day', day);
  if (!late.length) return { sent: 0, late: 0 };
  const line = (x) => `- ${x.u.name} (${x.c.kind === 'join' ? 'joining' : 'exit'}): ${x.it.title} · due ${x.it.due} · ${x.it.who === 'employee' ? 'employee' : 'HR'}`;
  const hr = await User.find({ role: 'team', position: 'hr', active: true }).select('email').lean();
  let sent = 0;
  const go = async (to, subject, lines) => {
    if (!to) return;
    try {
      await send({ to, subject, text: `${lines.join('\n')}\n\nOpen the CRM to tick them: Employees > Joining & Exit (HR) or the Home page of the portal (employees).` });
      sent++;
    } catch (e) {
      console.error('[checklists] reminder', to, e.message);
    }
  };
  if (hr.length) await go(hr.map((h) => h.email).join(', '), `Joining / exit: ${late.length} item${late.length === 1 ? '' : 's'} late`, late.map(line));
  const byPerson = new Map();
  for (const x of late) if (x.it.who === 'employee' && x.u.active !== false) byPerson.set(String(x.u._id), [...(byPerson.get(String(x.u._id)) || []), x]);
  for (const list of byPerson.values()) {
    const u = list[0].u;
    await go(u.email, `Your ${list[0].c.kind === 'join' ? 'joining' : 'exit'} checklist: ${list.length} item${list.length === 1 ? '' : 's'} pending`, [`Hi ${u.name.split(' ')[0]},`, '', 'These items on your checklist are past their date:', ...list.map((x) => `- ${x.it.title} (due ${x.it.due})`)]);
  }
  return { sent, late: late.length };
}

export const isId = (v) => mongoose.isValidObjectId(v);
