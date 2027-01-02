// One employee on one page: who they are, what they can open, their days (check-in / check-out), work tracking, leaves,
// tasks, reports, targets, pay, documents, joining & exit. HR / admin get everything; the person themselves gets their
// own attendance, leaves, tasks, reports, targets, payslips and documents (no tracking, no access list, no HR notes).
import { User } from './models.js';
import { FULL_ACCESS, POSITIONS } from './models.js';
import { Attendance, Checklist, HrDocument, HrTask, Leave, Payslip, Target, WeeklyReport } from './hr-models.js';
import { balanceFor, hiredAsIntern, registerFor, today } from './hr-util.js';
import { dayStats, rules as attendanceRules, ruleFor, workedMins, planDone } from './attendance-proof.js';
import { toBounty } from './position-sync.js';
import { Onboarding } from './onboarding.js';

const POS = Object.fromEntries(POSITIONS);
const BOUNTY = { super: 'Super Admin', manager: 'Manager', executive: 'Executive', none: 'No access' };
const hm = (d) => (d ? new Date(new Date(d).getTime() + 5.5 * 3600000).toISOString().slice(11, 16) : '');
const mins = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)) : 0);

/** what this login can open, in plain words */
export function accessOf(u) {
  const full = FULL_ACCESS.includes(u.position);
  const hrIntern = u.position === 'hr_intern';
  const bounty = toBounty(u);
  return [
    { area: 'Employee portal', level: u.active === false ? 'Off' : 'Yes', note: 'Check-in / check-out, tasks, leaves, reports, payslips' },
    { area: 'Geek CRM', level: full ? 'Full access' : hrIntern ? 'Limited' : 'No', note: full ? 'Everything, like the admin' : hrIntern ? 'Upload leads, view Contacts, Team Sheet' : 'Employee portal only' },
    { area: 'Team Sheet', level: full || hrIntern ? 'Can edit' : 'No', note: '' },
    { area: 'Employees / HR data', level: full ? 'Yes' : 'No', note: full ? 'Attendance, leaves, payroll of everyone' : 'Only their own' },
    { area: 'Insights', level: full ? 'Yes' : 'No', note: '' },
    { area: 'Bounty', level: BOUNTY[bounty] || 'No access', note: bounty === 'none' ? 'Only marketing roles (Manager / Executive) and full-access positions get Bounty' : '' },
    { area: 'Sign in', level: 'Email + password, or Continue with Google', note: [u.email, ...(u.altEmails || [])].filter(Boolean).join(', ') },
  ];
}

export async function profileFor(u, month, { full = true } = {}) {
  const from = `${month}-01`;
  const head = u.employee?.reportsTo ? await User.findById(u.employee.reportsTo).select('name').lean().catch(() => null) : null;
  const team = await User.find({ role: 'team', active: { $ne: false }, 'employee.reportsTo': String(u._id) }).select('name').sort({ name: 1 }).lean();
  const to = `${month}-31`;
  const rule = ruleFor(await attendanceRules(), u);
  const [register, balance, leaves, rows, tasks, reports, targets, slips, docs, onb, lists] = await Promise.all([
    registerFor(u, month),
    balanceFor(u), // paid leave is always this year's (the month switch is for attendance), same as everywhere else
    Leave.find({ user: u._id, from: { $gte: `${today().slice(0, 4)}-01-01`, $lte: `${today().slice(0, 4)}-12-31` } }).sort({ from: -1 }).lean(),
    Attendance.find({ user: u._id, day: { $gte: from, $lte: to } }).lean(),
    HrTask.find({ user: u._id, $or: [{ status: { $ne: 'done' } }, { updatedAt: { $gte: new Date(Date.now() - 30 * 86400000) } }] }).sort({ status: 1, due: 1 }).limit(100).lean(),
    WeeklyReport.find({ user: u._id }).sort({ week: -1 }).limit(8).lean(),
    Target.find({ user: u._id, month }).lean(),
    Payslip.find({ user: u._id }).sort({ month: -1 }).limit(12).lean(),
    HrDocument.find({ user: u._id }).sort({ createdAt: -1 }).lean(),
    full ? Onboarding.findOne({ $or: [{ user: u._id }, { email: u.email }] }).sort({ createdAt: -1 }).lean() : null,
    full ? Checklist.find({ user: u._id }).lean() : [],
  ]);
  const att = new Map(rows.map((a) => [a.day, a]));
  const now = new Date();
  const track = { active: 0, idle: 0, breaks: 0, paused: 0, pauses: 0, late: 0, early: 0, flags: 0 };
  const sites = {}; // Geek Tracker: minutes per website / app this month
  const days = register.days.map((r) => {
    const a = att.get(r.day);
    const flags = (a?.flags || []).filter((f) => f.status !== 'rejected' && f.status !== 'accepted');
    const late = (a?.flags || []).some((f) => f.code === 'late');
    const early = (a?.flags || []).some((f) => f.code === 'early');
    if (late) track.late++;
    if (early) track.early++;
    const row = { day: r.day, status: r.status, holiday: r.holiday || '', leave: r.leave ? { paid: r.leave.paid, half: !!r.leave.half } : null, in: hm(r.checkIn), out: hm(r.checkOut), worked: a?.checkIn ? workedMins(a, now) : 0,
      pauses: (a?.breaks || []).filter((b) => b.kind === 'pause').map((b) => ({ from: hm(b.start), to: b.end ? hm(b.end) : '', mins: mins(b.start, b.end || now) })), late, early, fixPending: !!r.request, plan: String(a?.plan || '').trim(), planItems: a?.planItems || [], planDone: planDone(a), report: String(a?.report || '').trim() };
    if (full && a?.checkIn) {
      const s = dayStats(a, rule, now, 0);
      track.active += s.active || 0;
      track.idle += (s.idle || 0) + (s.locked || 0);
      track.breaks += Math.max(0, (s.breaks || 0) - (s.paused || 0));
      track.paused += s.paused || 0;
      track.flags += flags.length;
      for (const [k, secs] of Object.entries(a.sites || {})) sites[k.replace(/\uff0e/g, '.')] = (sites[k.replace(/\uff0e/g, '.')] || 0) + secs;
      Object.assign(row, {
        active: s.active || 0,
        idle: (s.idle || 0) + (s.locked || 0),
        breaks: Math.max(0, (s.breaks || 0) - (s.paused || 0)),
        paused: s.paused || 0,
        tracked: s.tracked !== false,
        place: a.moves?.length ? `${a.moves[a.moves.length - 1].place} (moved)` : a.proof?.in ? (a.proof.in.usual ? 'Usual work location' : a.proof.in.place || 'Another place') : '',
        selfie: !!a.proof?.in?.selfie,
        openFlags: flags.map((f) => f.text || f.code),
        result: a.result?.status || '',
      });
    }
    return row;
  });
  const todayRow = days.find((d) => d.day === today()) || null;
  const intern = hiredAsIntern(u);
  const t = u.terms || {};
  const person = {
    _id: u._id,
    name: u.name,
    email: u.email,
    phone: u.employee?.phone || '',
    code: u.employee?.code || '',
    photo: u.photo || '',
    title: u.title || '',
    position: u.position,
    positionLabel: POS[u.position] || u.position,
    type: intern ? 'Intern' : 'Employee',
    active: u.active !== false,
    joiningDate: u.employee?.joiningDate || '',
    hours: `${rule.start}–${rule.end}`,
    days: t.days || '',
    workMode: t.workMode || '',
    leaveRule: intern ? 'Interns get no paid leave (every leave is unpaid)' : `${t.leavesPerMonth ?? 0.5} paid leave a month${Number(t.probationMonths) ? ` after ${t.probationMonths} months' probation` : ''}`,
    reportsTo: head ? { _id: head._id, name: head.name } : null, // their head (gives them tasks, sees their day)
    teamOf: team.map((x) => ({ _id: x._id, name: x.name })), // the people who report to them
    lastLoginAt: u.lastLoginAt || null,
  };
  const out = {
    month,
    person,
    today: todayRow,
    attendance: { summary: register.summary, days },
    leaves: { balance, list: leaves.map((l) => ({ _id: l._id, from: l.from, to: l.to, days: l.days, half: !!l.half, reason: l.reason || '', status: l.status, paidDays: l.paidDays, unpaidDays: l.unpaidDays })) },
    tasks: tasks.map((x) => ({ _id: x._id, title: x.title, due: x.due, status: x.status, priority: x.priority, step: x.step || '' })),
    reports: reports.map((r) => ({ _id: r._id, week: r.week, text: String(r.text || '').slice(0, 400), files: (r.files || []).length, note: r.adminNote || '' })),
    targets: targets.map((x) => ({ _id: x._id, title: x.title, items: (x.items || []).map((i) => ({ text: i.text, done: !!i.done })), note: x.note || '' })),
    payslips: slips.map((s) => ({ _id: s._id, month: s.month, gross: s.gross, net: s.net })),
    documents: docs.map((d) => ({ _id: d._id, name: d.name, category: d.category || '', file: d.file || null, link: d.link || '', at: d.createdAt })),
  };
  if (!full) return out;
  return {
    ...out,
    access: accessOf(u),
    tracking: { ...track, sites: Object.entries(sites).map(([host, secs]) => ({ host, mins: Math.round(secs / 60) })).filter((x) => x.mins > 0).sort((x, y) => y.mins - x.mins).slice(0, 15), devices: (u.workProof?.devices || []).map((d) => ({ id: d.id, name: d.name || d.label || '', at: d.at })), workPlace: u.workProof?.place || null },
    pay: intern ? { kind: 'Stipend', paid: t.pay?.paid !== false, amount: t.pay?.amount || u.salary?.basic || 0 } : { kind: 'Salary', basic: u.salary?.basic || 0, hra: u.salary?.hra || 0, allowances: u.salary?.allowances || 0 },
    joining: onb ? { _id: onb._id, type: onb.type, stage: onb.stage, joiningDate: onb.joiningDate, lastDay: onb.exit?.lastDay || '', leftOn: onb.exit?.leftOn || '' } : null,
    checklists: lists.filter((c) => c.status !== 'cancelled').map((c) => ({ _id: c._id, kind: c.kind, status: c.status, done: (c.items || []).filter((i) => i.done).length, total: (c.items || []).length })),
  };
}
