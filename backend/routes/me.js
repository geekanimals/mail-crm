// Employee portal - what a team member does for themselves after logging in.
// Only their own data. Everything about others, salaries and approvals stays with the admin.
import { Router } from 'express';
import { Attendance, Checklist, HrDocument, HrTask, Leave, Payslip, Target, WeeklyReport } from '../hr-models.js';
import { autoTick, fileToDocuments, settle, summary as checkSummary } from '../checklists.js';
import { isDay, isMonth, weekOf } from '../hr-calc.js';
import { balanceFor, hiredAsIntern, holidayMap, leaveDays, publicEmployee, registerFor, timeField, today } from '../hr-util.js';
import { fileRefs, photoFor, removeFile } from './files.js';
import { User } from '../models.js';
import { companyInfo } from './hr.js';
import { ah, checkId, fail, str } from '../utils.js';
import { closeDataIssue, reportDataIssue } from '../ops.js';
import { ruleFor, checkInFlags, checkOutFlags, checkTimes, clientIp, distance, dueCheck, ipInfo, keep, missedChecks, onBreak, breakUsed, breakUsedMs, breakFlags, PAUSES_A_DAY, pausesToday, workedMins, planItemsFor, carryFor, pingFlags, point, rules, workSpot, placeName, findAddress, planFlags, autoCheck, clientInfo } from '../attendance-proof.js';

const router = Router();
router.use((req, _res, next) => {
  if (req.role !== 'team') return next(fail(403, 'This is for employees'));
  if (req.account.mustChangePassword) return next(fail(403, 'Please change your password first'));
  next();
});
const me = (req) => req.account;

// first screen: today, open tasks, leave balance, this month's target, this week's report
router.get(
  '/home',
  ah(async (req, res) => {
    const u = me(req);
    const day = today();
    const [att, openTasks, balance, target, report, pendingLeaves, checks] = await Promise.all([
      Attendance.findOne({ user: u._id, day }).lean(),
      HrTask.countDocuments({ user: u._id, status: { $ne: 'done' } }),
      balanceFor(u),
      Target.findOne({ user: u._id, month: day.slice(0, 7) }).lean(),
      WeeklyReport.findOne({ user: u._id, week: weekOf(day) }).select('updatedAt').lean(),
      Leave.countDocuments({ user: u._id, status: 'pending' }),
      Checklist.find({ user: u._id, status: 'open' }).sort({ kind: 1 }).lean(),
    ]);
    res.json({
      me: publicEmployee(u),
      today: day,
      celebrate: await (async () => {
        // the birthday surprise (tomorrow / today is mine) and the team's birthdays today / tomorrow, for the Home card
        const cal = await import('../company-calendar.js');
        const tmr = cal.addDays(day, 1);
        const b = cal.birthdayOf(u);
        const [todayList, tmrList, s] = await Promise.all([cal.birthdaysOn(day), cal.birthdaysOn(tmr), cal.settings()]);
        const others = (list) => list.filter((x) => String(x._id) !== String(u._id)).map((x) => x.name);
        return { mineTomorrow: b === tmr.slice(5), mineToday: b === day.slice(5), gift: s.gift, today: others(todayList), tomorrow: others(tmrList) };
      })(),
      // unfinished tasks of the last working day: filled into today's list (they can remove any) until today's list is written
      carry: att?.plan ? [] : await carryFor(Attendance, u._id, day),
      attendance: att ? { _id: att._id, checkIn: att.checkIn, checkOut: att.checkOut, plan: att.plan || '', planItems: (att.planItems || []).length ? att.planItems : att.plan && !att.checkOut ? planItemsFor(att.plan) : [], planEditedAt: att.planEditedAt || null, planBy: att.checkIn ? new Date(new Date(att.checkIn).getTime() + 3600000) : null, report: att.report || '', request: att.request?.status === 'pending' ? { kind: att.request.kind || 'time', resume: att.request.kind === 'resume' || !!att.request.resume, status: 'pending', note: att.request.note } : null, place: att.moves?.length ? `${att.moves[att.moves.length - 1].place} (moved)` : att.proof?.in ? (att.proof.in.usual ? 'Usual work location' : att.proof.in.place || 'Another place') : '', flags: att.flags || [] } : null,
      workProof: { place: u.workProof?.place || null, devices: (u.workProof?.devices || []).map((d) => ({ id: d.id, label: d.label, at: d.at })) },
      rules: await rules(),
      openTasks,
      balance,
      pendingLeaves,
      target: target ? { title: target.title, done: target.items.filter((i) => i.done).length, total: target.items.length } : null,
      reportThisWeek: report ? report.updatedAt : null,
      week: weekOf(day),
      checklists: checks.map(mine),
    });
  })
);

router.get('/profile', ah(async (req, res) => res.json({ ...publicEmployee(me(req)), photo: me(req).photo || '', history: me(req).history || [] })));
// my whole page (the same one HR sees, without work tracking, access or HR-only details)
/* ---- My team (a head: people whose employee record says they report to me) ---- */
const myTeam = (req) => User.find({ role: 'team', active: { $ne: false }, 'employee.reportsTo': String(me(req)._id) }).select('name email altEmails title position photo employee.code').sort({ name: 1 }).lean();
async function teamMember(req, idv) {
  const u = await User.findOne({ _id: checkId(idv), role: 'team', active: { $ne: false }, 'employee.reportsTo': String(me(req)._id) }).lean();
  if (!u) throw fail(403, 'This person is not in your team');
  return u;
}
const TASK_PRI = ['low', 'normal', 'high'];
const headTask = (b = {}) => ({
  title: str(b.title, 300),
  details: str(b.details, 3000),
  due: isDay(str(b.due, 10)) ? str(b.due, 10) : '',
  priority: TASK_PRI.includes(b.priority) ? b.priority : 'normal',
});

// each member's day: check-in, the day's task list (done / not done), given tasks, meeting tasks, Bounty campaign tasks
router.get(
  '/team',
  ah(async (req, res) => {
    const team = await myTeam(req);
    if (!team.length) return res.json({ team: [] });
    const day = today();
    const ids = team.map((u) => u._id);
    const [att, tasks] = await Promise.all([
      Attendance.find({ user: { $in: ids }, day }).select('user checkIn checkOut plan planItems report breaks').lean(),
      HrTask.find({ user: { $in: ids }, $or: [{ status: { $ne: 'done' } }, { doneAt: { $gte: new Date(Date.now() - 7 * 86400000) } }] }).sort({ status: 1, due: 1, createdAt: -1 }).lean(),
    ]);
    const { link, linkReady } = await import('../bounty-link.js');
    const { emailsOf } = await import('../models.js');
    const out = [];
    for (const u of team) {
      const a = att.find((x) => String(x.user) === String(u._id));
      const mine = tasks.filter((x) => String(x.user) === String(u._id));
      let bounty = null;
      if (linkReady()) {
        try {
          const emails = emailsOf(u);
          const d = await link('tasks_for', { email: emails[0], emails, state: 'open', limit: 50 });
          const list = (d.items || []).filter((x) => x.state !== 'done');
          bounty = { open: list.length, items: list.slice(0, 8).map((x) => ({ step: x.step || 'Campaign task', campaign: x.campaign || '', count: x.count || 0, late: x.late || 0, due: x.due_at || null, complaint: !!x.complaint })) };
        } catch {
          bounty = { error: true };
        }
      }
      const items = a?.planItems?.length ? a.planItems : [];
      out.push({
        _id: u._id, name: u.name, title: u.title || '', photo: u.photo || '', code: u.employee?.code || '',
        today: a ? { checkIn: a.checkIn, checkOut: a.checkOut || null, onBreak: (a.breaks || []).some((b) => !b.end), paused: (a.breaks || []).some((b) => !b.end && b.kind === 'pause'), plan: a.plan || '', planItems: items, done: items.filter((x) => x.done === true).length, report: a.report || '' } : null,
        given: mine.filter((x) => !x.meeting).map((x) => ({ _id: x._id, title: x.title, details: x.details, due: x.due, priority: x.priority, status: x.status, givenBy: x.givenBy || '', mineToEdit: x.givenBy === me(req).name })),
        meetings: mine.filter((x) => x.meeting && x.due === day).map((x) => ({ _id: x._id, title: x.title, status: x.status })),
        bounty,
      });
    }
    res.json({ team: out, day });
  })
);
router.post(
  '/team/tasks',
  ah(async (req, res) => {
    const u = await teamMember(req, req.body?.user);
    const body = headTask(req.body);
    if (!body.title) throw fail(400, 'Write the task');
    const t = await HrTask.create({ ...body, user: u._id, givenBy: me(req).name });
    const { EmpNotice } = await import('../hr-models.js');
    await EmpNotice.create({ user: u._id, kind: 'task', text: `New task from ${me(req).name}: ${t.title}${t.due ? ` (by ${t.due})` : ''}`, tab: 'tasks' }).catch(() => {});
    res.status(201).json(t);
  })
);
// a head changes or removes a task they gave (HR's tasks stay HR's)
router.put(
  '/team/tasks/:id',
  ah(async (req, res) => {
    const t = await HrTask.findById(checkId(req.params.id));
    if (!t || t.givenBy !== me(req).name) throw fail(404, 'Task not found');
    await teamMember(req, t.user);
    const body = headTask(req.body);
    if (!body.title) throw fail(400, 'Write the task');
    Object.assign(t, body);
    await t.save();
    res.json(t);
  })
);
router.delete(
  '/team/tasks/:id',
  ah(async (req, res) => {
    const t = await HrTask.findById(checkId(req.params.id));
    if (!t || t.givenBy !== me(req).name) throw fail(404, 'Task not found');
    await teamMember(req, t.user);
    await t.deleteOne();
    res.json({ ok: true });
  })
);

// my calendar: holidays, birthdays, Geek / UN days, my leaves and my meetings for a month (?month=YYYY-MM)
router.get(
  '/calendar',
  ah(async (req, res) => {
    const month = isMonth(str(req.query.month, 7)) ? str(req.query.month, 7) : today().slice(0, 7);
    const from = `${month}-01`;
    const to = `${month}-31`;
    const cal = await import('../company-calendar.js');
    const { CalMeeting } = await import('../meetings.js');
    const [days, leaves, meetings] = await Promise.all([
      cal.daysBetween(from, to),
      Leave.find({ user: me(req)._id, status: { $in: ['approved', 'pending'] }, from: { $lte: to }, to: { $gte: from } }).lean(),
      CalMeeting.find({ 'people.user': me(req)._id, status: { $ne: 'cancelled' }, at: { $gte: new Date(`${from}T00:00:00+05:30`), $lte: new Date(`${to}T23:59:59+05:30`) } }).sort({ at: 1 }).lean(),
    ]);
    res.json({
      month, kinds: cal.KINDS, days,
      leaves: leaves.map((l) => ({ from: l.from, to: l.to, half: !!l.half, status: l.status, reason: l.reason || '' })),
      meetings: meetings.map((m) => ({ _id: m._id, title: m.title, at: m.at, mins: m.mins, link: m.link || '', status: m.status, with: m.people.filter((p) => String(p.user) !== String(me(req)._id)).map((p) => p.name || p.email) })),
    });
  })
);

// a head passes a task given to them (e.g. a posting task) to someone in their team
router.post(
  '/tasks/:id/pass',
  ah(async (req, res) => {
    const t = await HrTask.findOne({ _id: checkId(req.params.id), user: me(req)._id });
    if (!t) throw fail(404, 'Task not found');
    if (t.meeting) throw fail(400, 'A meeting task cannot be passed on');
    const to = await teamMember(req, req.body?.to);
    t.user = to._id;
    t.passedFrom = me(req).name;
    t.status = 'todo';
    t.comments.push({ author: me(req).name, text: `Passed to ${to.name}${str(req.body?.note, 300) ? `: ${str(req.body.note, 300)}` : ''}` });
    await t.save();
    const { EmpNotice } = await import('../hr-models.js');
    await EmpNotice.create({ user: to._id, kind: 'task', text: `${me(req).name} passed you a task: ${t.title}${t.due ? ` (by ${t.due})` : ''}`, tab: 'tasks' }).catch(() => {});
    res.json(t);
  })
);

// my notices (the portal bell): added to a meeting, moved, cancelled …
router.get(
  '/notices',
  ah(async (req, res) => {
    const { EmpNotice } = await import('../hr-models.js');
    const [list, unread] = await Promise.all([
      EmpNotice.find({ user: me(req)._id }).sort({ createdAt: -1 }).limit(30).lean(),
      EmpNotice.countDocuments({ user: me(req)._id, read: false }),
    ]);
    res.json({ notices: list, unread });
  })
);
router.post(
  '/notices/read',
  ah(async (req, res) => {
    const { EmpNotice } = await import('../hr-models.js');
    const q = { user: me(req)._id, ...(req.body?.id ? { _id: checkId(req.body.id) } : {}) };
    await EmpNotice.updateMany(q, { $set: { read: true } });
    res.json({ ok: true });
  })
);

// my meetings (today and the next 7 days): the portal Home shows them with a Join button
router.get('/meetings', ah(async (req, res) => res.json({ meetings: await (await import('./meetings.js')).mine(me(req)._id) })));

router.get(
  '/overview',
  ah(async (req, res) => {
    const { profileFor } = await import('../employee-profile.js');
    res.json(await profileFor(me(req), isMonth(req.query.month) ? req.query.month : today().slice(0, 7), { full: false }));
  })
);

// Employees may correct their own personal details and photo. Job, salary, bank and ID details stay with the admin.
export const SELF_FIELDS = ['phone', 'personalEmail', 'dob', 'gender', 'address', 'emergencyName', 'emergencyPhone'];
const LABEL = { phone: 'phone', personalEmail: 'personal email', dob: 'date of birth', gender: 'gender', address: 'address', emergencyName: 'emergency contact name', emergencyPhone: 'emergency contact phone' };
router.put(
  '/profile',
  ah(async (req, res) => {
    const u = await User.findById(me(req)._id);
    const e = u.toObject().employee || {};
    const changed = [];
    for (const k of SELF_FIELDS) {
      if (req.body?.[k] === undefined) continue;
      const v = str(req.body[k], k === 'address' ? 1000 : 150);
      if (v && (k === 'phone' || k === 'emergencyPhone') && !/^[+\d][\d\s()-]{6,19}$/.test(v)) throw fail(400, `Enter a valid ${LABEL[k]}`);
      if (v && k === 'personalEmail' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) throw fail(400, 'Enter a valid personal email');
      if (v && k === 'dob' && (!isDay(v) || v > today() || v < '1940-01-01')) throw fail(400, 'Enter a valid date of birth');
      if ((e[k] || '') !== v) {
        e[k] = v;
        changed.push(LABEL[k]);
      }
    }
    if (changed.length) {
      u.employee = e;
      u.history.push({ date: today(), text: `Updated their own ${changed.join(', ')}` });
    }
    if (req.body?.photo !== undefined) {
      const photo = await photoFor(req.body.photo, u._id);
      if (u.photo && u.photo !== photo) await removeFile(u.photo);
      u.photo = photo;
    }
    await u.save();
    res.json({ ...publicEmployee(u.toObject()), photo: u.photo || '', history: u.history || [] });
  })
);

/* ---------------- attendance ---------------- */
// the open portal reports activity every few minutes (from one or more tabs), so the day's row can change while a
// break, a check answer, tasks or a check-out is being saved → the day's row
// changes under us and mongoose throws VersionError; read the row again and redo the step (a few tries)
const VERSION_TRIES = 4;
const onFreshRow = async (fn) => {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e?.name !== 'VersionError' || i >= VERSION_TRIES) throw e;
      await new Promise((r) => setTimeout(r, 40 * i));
    }
  }
};


// what the portal sends with a check-in / check-out: live location (or why there is none), the laptop's id, a selfie
async function proofFrom(req) {
  const b = req.body || {};
  const ip = clientIp(req);
  const selfie = b.selfie ? await photoFor(b.selfie, me(req)._id).catch(() => '') : '';
  return {
    at: new Date(),
    usual: b.usual !== false,
    place: str(b.place, 200),
    reason: str(b.reason, 500),
    loc: point(b.loc),
    locError: point(b.loc) ? '' : str(b.locError, 200) || 'not shared',
    ip,
    net: await ipInfo(ip),
    addr: await placeName(point(b.loc)),
    device: /^[a-z0-9-]{8,64}$/i.test(String(b.device || '')) ? String(b.device) : '',
    deviceLabel: str(b.deviceLabel, 120),
    selfie,
  };
}
/** a laptop seen for the first time is registered (HR sees it; HR can remove it) */
async function registerDevice(proof) {
  if (!proof.device) return;
  const u = await User.findById(proof.userId);
  const wp = { ...(u.workProof || {}) };
  const list = Array.isArray(wp.devices) ? wp.devices : [];
  if (list.some((d) => d.id === proof.device)) return;
  if (list.length) return; // a second laptop is only flagged; HR registers it (or the employee asks)
  wp.devices = [{ id: proof.device, label: proof.deviceLabel || 'Laptop', at: new Date() }];
  u.workProof = wp;
  u.markModified('workProof');
  await u.save();
}

router.post(
  '/check-in',
  ah(async (req, res) => {
    const day = today();
    const plan = str(req.body?.plan, 3000); // can also be added within 1 hour after check-in (POST /plan)
    if (req.body?.usual === false && (!str(req.body?.place, 200) || !str(req.body?.reason, 500))) throw fail(400, 'Write where you are working from today and why');
    const existing = await Attendance.findOne({ user: me(req)._id, day }).lean();
    if (existing?.checkIn) return res.json(existing); // checked in already: the first check-in stays
    const proof = await proofFrom(req);
    const flags = checkInFlags({ proof, workProof: me(req).workProof || {}, day, when: proof.at, rule: ruleFor(await rules(), me(req)) });
    // the face check in the browser found no face, and they sent the photo anyway after trying again: HR looks at it
    if (req.body?.noFace === true && proof.selfie) flags.push({ code: 'no_face', text: 'Check-in selfie: no face found (sent anyway after trying again)', at: new Date(), status: 'open' });
    let a;
    try {
      // only a row without a check-in is filled: a second click at the same moment keeps the first check-in
      a = await Attendance.findOneAndUpdate(
        { user: me(req)._id, day, checkIn: null },
        { $set: { checkIn: proof.at, plan, planItems: planItemsFor(plan, [], await carryFor(Attendance, me(req)._id, day)), 'proof.in': keep(proof), flags, checks: checkTimes(proof.at, day, ruleFor(await rules(), me(req))) }, $setOnInsert: { user: me(req)._id, day } },
        { upsert: true, new: true }
      );
    } catch (e) {
      if (e?.code !== 11000) throw e;
      return res.json(await Attendance.findOne({ user: me(req)._id, day }).lean());
    }
    await registerDevice({ ...proof, userId: me(req)._id });
    await autoTick(me(req)._id, 'join', /check in on the portal/i, { note: 'First check-in done' }).catch(() => {}); // joining checklist
    res.json(a.toObject());
  })
);

router.post(
  '/check-out',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await Attendance.findOne({ user: me(req)._id, day: today() });
    if (!a?.checkIn) throw fail(400, 'Check in first');
    const report = str(req.body?.report, 5000);
    if (!report) throw fail(400, 'Write what you did today (end-of-day report) to check out');
    // each of today's tasks is marked Done / Not done at check-out (sent with the report; a reason for each not done one)
    if (a.plan && !a.planItems?.length) a.planItems = planItemsFor(a.plan);
    const marks = Array.isArray(req.body?.items) ? req.body.items : [];
    a.planItems.forEach((x, i) => {
      const m = marks[i];
      if (m && (m.done === true || m.done === false)) { x.done = m.done; x.note = m.done ? '' : str(m.note, 300); x.at = new Date(); }
    });
    if (a.planItems.some((x) => x.done !== true && x.done !== false)) throw fail(400, "Mark each of today's tasks Done or Not done to check out");
    a.markModified('planItems');
    const proof = await proofFrom(req);
    const flags = checkOutFlags({ proof, inProof: a.proof?.in || {}, day: a.day, when: proof.at, rule: ruleFor(await rules(), me(req)) });
    for (const b of a.breaks) if (!b.end) b.end = proof.at; // a break still open ends at check-out
    a.checkOut = proof.at; // checking out again updates the time (and the check-out flags)
    a.flags.push(...breakFlags(a, await rules(), proof.at));
    a.report = report;
    a.proof = { ...(a.proof?.toObject?.() || a.proof || {}), out: keep(proof) };
    const outCodes = ['no_location_out', 'moved_out', 'net_changed_out', 'device_changed_out', 'early'];
    a.flags = [...a.flags.filter((f) => !outCodes.includes(f.code) || f.status !== 'open'), ...flags.filter((f) => !a.flags.some((o) => o.code === f.code && o.status !== 'open'))];
    a.markModified('proof');
    await a.save();
    return res.json(a.toObject());
  }))
);

/* ---- during the day: the open portal reports activity; breaks, moves, "show your face" checks ---- */
const todayRow = (req) => Attendance.findOne({ user: me(req)._id, day: today() });
const tracking = (a, rule, u = null) => ({
  checkedIn: !!a?.checkIn,
  checkedOut: !!a?.checkOut,
  onBreak: a ? onBreak(a) : false,
  breakKind: a ? (a.breaks || []).find((b) => !b.end)?.kind || '' : '',
  breakUsedSec: a ? Math.floor(breakUsedMs(a) / 1000) : 0, // seconds, for the break countdown
  breakUsed: a ? breakUsed(a) : 0, // minutes so far today (the portal counts on from here while a break is open)
  breakMax: rule.breakMax || 0,
  // Pause / Resume (employees only): how many used, and the minutes worked so far (pauses not counted)
  canPause: !!u && !hiredAsIntern(u),
  paused: a ? (a.breaks || []).some((b) => !b.end && b.kind === 'pause') : false,
  pausesUsed: pausesToday(a),
  pausesMax: PAUSES_A_DAY,
  pauses: a ? (a.breaks || []).filter((b) => b.kind === 'pause').map((b) => ({ start: b.start, end: b.end || null })) : [],
  workedMins: workedMins(a),
  workedAt: new Date(),
  check: a && !a.checkOut ? dueCheck(a, rule) : null,
  rule: { ping: rule.ping, locEvery: rule.locEvery, answerIn: rule.answerIn, idleAsk: rule.idleAsk },
  lastLocAt: a ? [...(a.pings || [])].reverse().find((p) => p.loc || p.wantLoc)?.at || null : null,
  lastPingAt: a?.pings?.length ? a.pings[a.pings.length - 1].at : null, // another open tab reports when this is too old
});
router.get(
  '/tracking',
  ah(async (req, res) => res.json(tracking(await todayRow(req), await rules(), me(req))))
);

// one employee's reports run one after another (two tabs ping together) — the retry above stays for a
// ping that meets a break / check save
const chains = new Map();
const oneAtATime = (key, fn) => {
  const run = (chains.get(key) || Promise.resolve()).catch(() => {}).then(fn);
  chains.set(key, run);
  run.finally(() => chains.get(key) === run && chains.delete(key)).catch(() => {});
  return run;
};

router.post(
  '/ping',
  ah(async (req, res) => res.json(await oneAtATime(String(me(req)._id), () => onFreshRow(async () => {
    const rule = await rules();
    const a = await todayRow(req);
    if (!a?.checkIn || a.checkOut) return tracking(a, rule, me(req));
    const last = a.pings[a.pings.length - 1];
    const client = clientInfo(req.body?.client);
    if (client) a.client = client;
    // why the portal was silent, told now that it is back (no internet, laptop asleep, tab paused, screen locked)
    for (const g of silentGaps(req.body?.gaps, a)) a.gaps.push(g);
    // Chrome threw the sleeping tab away and loaded it again (Memory Saver): everything since the last report was that
    if (req.body?.discarded === true && last) {
      for (const g of silentGaps([{ from: last.at, to: new Date(), why: 'background' }], a)) a.gaps.push(g);
    }
    const wantLoc = req.body?.wantLoc === true;
    const state = ['active', 'idle', 'locked'].includes(req.body?.state) ? req.body.state : 'unknown';
    // one report a minute at most — a location check, or a change (working → idle / locked), always counts
    if (!last || Date.now() - new Date(last.at).getTime() > 55000 || wantLoc || last.s !== state) {
      const ip = clientIp(req);
      const ping = {
        at: new Date(),
        s: state,
        ip,
        ...(wantLoc ? { wantLoc: true, loc: point(req.body?.loc), locError: point(req.body?.loc) ? '' : str(req.body?.locError, 120) || 'not shared' } : {}),
      };
      if (!ping.loc) delete ping.loc;
      const net = ip !== last?.ip || wantLoc ? await ipInfo(ip) : null;
      const flags = pingFlags(a, { ...ping, net: net || { isp: last?.isp, city: last?.city } }, rule);
      if (net) Object.assign(ping, { isp: net.isp || '', city: net.city || '' });
      else Object.assign(ping, { isp: last?.isp || '', city: last?.city || '' });
      const d = ping.loc && workSpot(a) ? distance(workSpot(a), ping.loc) : undefined;
      if (d !== undefined) Object.assign(ping, { d, far: d > rule.radius + Math.min(ping.loc.acc || 0, 1000) });
      a.pings.push(ping);
      a.flags.push(...flags);
      const auto = autoCheck(a, last, ping, rule);
      if (auto) a.checks.push(auto);
    }
    a.flags.push(...missedChecks(a, rule), ...planFlags(a, rule), ...breakFlags(a, rule));
    a.markModified('checks');
    await a.save();
    return tracking(a, rule, me(req));
  }))))
);

// the Geek Tracker extension: every minute while Chrome is open, only "active / idle / locked" (Chrome's own reading of
// the laptop) — no sites, no tabs. Chrome never pauses an extension the way it pauses a tab, so this keeps reporting
// during Meet, Sheets or Gmail even when the portal tab is asleep.
router.post(
  '/ext-ping',
  ah(async (req, res) => res.json(await oneAtATime(String(me(req)._id), () => onFreshRow(async () => {
    const rule = await rules();
    const a = await todayRow(req);
    const who = { name: me(req).name || '', checkedIn: Boolean(a?.checkIn && !a.checkOut) };
    if (!a?.checkIn || a.checkOut) return who;
    const state = ['active', 'idle', 'locked'].includes(req.body?.state) ? req.body.state : 'unknown';
    a.ext = { at: new Date(), state, v: str(req.body?.v, 20) };
    // time per website (site name only) since the last report
    if (Array.isArray(req.body?.sites)) {
      const sites = { ...(a.sites || {}) };
      for (const x of req.body.sites.slice(0, 60)) {
        const host = String(x?.host || '').toLowerCase().slice(0, 80);
        const secs = Math.round(Number(x?.secs) || 0);
        if (!host || !/^([a-z0-9-]+\.)*[a-z0-9-]+$|^\(another app\)$|^browser settings \/ new tab$/.test(host) || secs <= 0 || secs > 4 * 3600) continue;
        const key = host.replace(/\./g, '\uff0e'); // dots can't be in a stored field name
        sites[key] = (sites[key] || 0) + secs;
      }
      if (Object.keys(sites).length <= 300) {
        a.sites = sites;
        a.markModified('sites');
      }
    }
    const last = a.pings[a.pings.length - 1];
    // same one-a-minute rule as the portal; the location and selfie checks stay with the portal
    if (!last || Date.now() - new Date(last.at).getTime() > 55000 || last.s !== state) {
      const ip = clientIp(req);
      const ping = { at: new Date(), s: state, ip, src: 'ext', isp: last?.isp || '', city: last?.city || '' };
      a.pings.push(ping);
      const auto = autoCheck(a, last, ping, rule);
      if (auto) a.checks.push(auto);
    }
    a.flags.push(...missedChecks(a, rule), ...planFlags(a, rule), ...breakFlags(a, rule));
    a.markModified('checks');
    await a.save();
    return { ...who, state };
  }))))
);

const GAP_WHY = ['offline', 'asleep', 'background', 'locked'];
/** the portal's own account of a silent stretch: only today's checked-in time, nothing in the future, no repeats */
function silentGaps(list, a) {
  if (!Array.isArray(list)) return [];
  const start = new Date(a.checkIn).getTime();
  const now = Date.now();
  const out = [];
  for (const g of list.slice(0, 20)) {
    const from = new Date(g?.from).getTime();
    const to = new Date(g?.to).getTime();
    if (!GAP_WHY.includes(g?.why) || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    const f = Math.max(from, start);
    const t = Math.min(to, now);
    if (t - f < 60000 || t - f > 14 * 3600000) continue;
    if ((a.gaps || []).some((x) => Math.abs(new Date(x.from).getTime() - f) < 60000 && x.why === g.why)) continue;
    out.push({ from: new Date(f), to: new Date(t), why: g.why });
  }
  return out;
}

// something on the employee's computer stops work tracking (camera / location / activity check blocked, or a browser that
// cannot check activity): not a software bug, so it goes to HR's portal (Data issues) with how to fix it, and closes by
// itself as soon as that thing works again on their computer
const SETUP = {
  activity: ['Activity check blocked in Chrome', 'Their activity shows as "not readable". Ask them to click the icon at the left of the address bar, set "Your device use" (idle detection) to Allow, then refresh the portal.'],
  camera: ['Camera not working for the portal', 'Selfies (check-in and checks) cannot be taken. Ask them to allow the camera (icon at the left of the address bar → Camera → Allow) and close other apps using it (Zoom, Meet …).'],
  location: ['Location blocked or switched off', 'Check-ins and location checks have no location. Ask them to allow Location for the site (icon at the left of the address bar), and turn on Location for Chrome in Windows (Settings › Privacy & security › Location) or Mac (System Settings › Privacy & Security › Location Services).'],
  browser: ['Not using Chrome / Edge', 'Their browser cannot check activity — ask them to use Google Chrome for work.'],
  sleep: ['Chrome keeps pausing the portal', 'Their Chrome puts the portal tab to sleep while it is in the background (Memory Saver / Energy Saver), so that time shows as paused. Ask them to open chrome://settings/performance, add crm.geekcreativeagency.com under "Always keep these sites active", and turn off Energy Saver.'],
};
router.post(
  '/blocked',
  ah(async (req, res) => {
    const kind = Object.keys(SETUP).includes(req.body?.kind) ? req.body.kind : null;
    if (!kind || !me(req)) return res.json({ ok: true });
    const key = `setup:${me(req)._id}:${kind}`;
    if (req.body?.ok === true) {
      closeDataIssue(key, 'works again on their computer — closed by itself', true);
      return res.json({ ok: true });
    }
    const [title, fix] = SETUP[kind];
    const detail = str(req.body?.detail, 300);
    reportDataIssue(key, `${me(req).name} — ${title}`, `${me(req).name}: ${title.toLowerCase()}${detail ? ` (${detail})` : ''}. ${fix}`, { who: me(req).name, kind: `work tracking — ${kind}`, detail });
    res.json({ ok: true });
  })
);

// the portal is going away: the tab is closing, or they signed out (sent as the page closes, so it must be quick)
router.post(
  '/bye',
  ah(async (req, res) => {
    if (!me(req)) return res.json({ ok: true });
    const why = req.body?.why === 'signed_out' ? 'signed_out' : 'closed';
    await Attendance.updateOne(
      { user: me(req)._id, day: today(), checkIn: { $ne: null }, checkOut: null },
      { $push: { byes: { $each: [{ at: new Date(), why }], $slice: -100 } }, $inc: { __v: 1 } }
    );
    res.json({ ok: true });
  })
);

// answer a "show your face" check: selfie + live location
router.post(
  '/presence',
  ah(async (req, res) => onFreshRow(async () => {
    const rule = await rules();
    const a = await todayRow(req);
    const c = a?.checks.id(req.body?.check);
    if (!c) throw fail(404, 'This check is not open');
    if (c.answered) return res.json(tracking(a, rule, me(req)));
    if (new Date(c.ask).getTime() + rule.answerIn * 60000 < Date.now() - 30000) throw fail(400, 'The time to answer this check is over');
    const selfie = req.body?.selfie ? await photoFor(req.body.selfie, me(req)._id).catch(() => '') : '';
    if (!selfie) throw fail(400, 'Take the selfie first');
    const loc = point(req.body?.loc);
    c.answered = new Date();
    c.selfie = selfie;
    if (req.body?.noFace === true) {
      c.noFace = true;
      a.flags.push({ code: 'no_face', text: `Selfie check at ${new Date(c.ask).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}: no face found (sent anyway after trying again)`, at: new Date(), status: 'open', check: String(c._id) });
    }
    if (c.missedFlag) {
      // answered in the last seconds after it was already marked missed: not missed after all
      a.flags = a.flags.filter((f) => !(f.code === 'missed_check' && f.check === String(c._id) && f.status === 'open'));
      c.missedFlag = false;
    }
    if (loc) {
      c.loc = loc;
      if (workSpot(a)) c.d = distance(workSpot(a), loc);
    }
    if (loc && c.d > rule.radius + Math.min(loc.acc || 0, 1000)) a.flags.push({ code: 'check_far', text: `Answered a "show your face" check ${c.d >= 1000 ? `${Math.round(c.d / 100) / 10} km` : `${c.d} m`} away from today's work location`, at: new Date(), status: 'open' });
    if (!loc) a.flags.push({ code: 'check_no_location', text: 'Answered a "show your face" check without location', at: new Date(), status: 'open' });
    await a.save();
    return res.json(tracking(a, rule, me(req)));
  }))
);

// breaks (lunch, tea): break time is not counted as idle
router.post(
  '/break',
  ah(async (req, res) => onFreshRow(async () => {
    const rule = await rules();
    const a = await todayRow(req);
    if (!a?.checkIn || a.checkOut) throw fail(400, 'Check in first');
    if (!['start', 'end'].includes(req.body?.action)) throw fail(400, 'Unknown break action');
    const open = a.breaks.find((b) => !b.end);
    if (req.body?.action === 'start') {
      if (!open) a.breaks.push({ start: new Date(), kind: 'break' });
    } else if (open) open.end = new Date();
    a.flags.push(...breakFlags(a, rule));
    await a.save();
    return res.json(tracking(a, rule, me(req)));
  }))
);

// Pause / Resume (employees, not interns): stop work for a while and start again — twice a day, any length.
// While paused there is no tracking, no checks and no idle; the time is not counted as work (nor as break).
router.post(
  '/pause',
  ah(async (req, res) => onFreshRow(async () => {
    const rule = await rules();
    const u = me(req);
    if (hiredAsIntern(u)) throw fail(403, 'Pause is for employees only');
    const a = await todayRow(req);
    if (!a?.checkIn || a.checkOut) throw fail(400, 'Check in first');
    const open = a.breaks.find((b) => !b.end);
    if (req.body?.action === 'pause') {
      if (open?.kind === 'pause') return res.json(tracking(a, rule, u));
      if (open) throw fail(400, open.kind === 'travel' ? 'Finish moving to the new place first' : 'End your break first');
      if (pausesToday(a) >= PAUSES_A_DAY) throw fail(400, `You can pause ${PAUSES_A_DAY} times a day — both are used today`);
      a.breaks.push({ start: new Date(), kind: 'pause' });
    } else if (req.body?.action === 'resume') {
      if (open?.kind === 'pause') open.end = new Date();
    } else throw fail(400, 'Unknown action');
    await a.save();
    return res.json(tracking(a, rule, u));
  }))
);

// moving to another place on purpose: the travel is a break; at the new place, its live location is today's work location
router.post(
  '/move',
  ah(async (req, res) => onFreshRow(async () => {
    const rule = await rules();
    const a = await todayRow(req);
    if (!a?.checkIn || a.checkOut) throw fail(400, 'Check in first');
    const open = a.breaks.find((b) => !b.end);
    if (req.body?.phase === 'start') {
      if (!open) a.breaks.push({ start: new Date(), kind: 'travel' });
    } else {
      const place = str(req.body?.place, 200);
      const reason = str(req.body?.reason, 500);
      if (!place || !reason) throw fail(400, 'Write the new place and why you moved');
      const loc = point(req.body?.loc);
      if (!loc) throw fail(400, 'Allow location — the new place is saved from your live location');
      if (open) open.end = new Date();
      a.moves.push({ at: new Date(), place, reason, loc });
      a.awayOpen = false;
      a.flags.push({ code: 'moved', text: `Changed work location to ${place}`, at: new Date(), status: 'explained', why: reason });
    }
    await a.save();
    return res.json(tracking(a, rule, me(req)));
  }))
);

// after a long time away the portal asks: was it a break, or work away from the laptop (a call, a meeting)?
router.post(
  '/away',
  ah(async (req, res) => onFreshRow(async () => {
    const rule = await rules();
    const a = await todayRow(req);
    if (!a?.checkIn) throw fail(400, 'Check in first');
    const from = new Date(req.body?.from);
    const to = new Date(req.body?.to);
    if (!(from < to) || to - from > 12 * 3600000) throw fail(400, 'Bad time');
    const kind = req.body?.kind === 'work' ? 'work' : 'break';
    const note = str(req.body?.note, 500);
    if (kind === 'work' && !note) throw fail(400, 'Write what you were doing');
    const mins = Math.round((to - from) / 60000);
    if (kind === 'break') {
      a.away.push({ from, to, kind, note });
      a.breaks.push({ start: from, end: to, kind: 'break' });
      a.flags.push(...breakFlags(a, rule));
    } else {
      // counted as working time once HR accepts it
      a.flags.push({ code: 'away_work', text: `Away from the laptop ${mins} min — says it was work`, at: new Date(), status: 'explained', why: note });
      a.away.push({ from, to, kind, note, flagId: String(a.flags[a.flags.length - 1]._id) });
    }
    await a.save();
    return res.json(tracking(a, rule, me(req)));
  }))
);

// today's tasks: written at check-in, or within 1 hour after it (later is still saved, and HR sees it was late)
router.post(
  '/plan',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await todayRow(req);
    if (!a?.checkIn) throw fail(400, 'Check in first');
    if (a.checkOut) throw fail(400, 'You have already checked out today');
    const plan = str(req.body?.plan, 3000);
    if (!plan) throw fail(400, "Write today's tasks (2-3 lines)");
    if (a.plan) {
      // an edit: the first time stays (the 1-hour rule looks at when tasks were first added); HR sees it was edited
      if (a.plan === plan) return res.json({ plan: a.plan });
      a.planEdits = (a.planEdits || 0) + 1;
      a.planEditedAt = new Date();
      if (!a.planAt) a.planAt = a.checkIn; // written at check-in
    } else a.planAt = new Date();
    a.plan = plan;
    a.planItems = planItemsFor(plan, a.planItems, await carryFor(Attendance, me(req)._id, a.day));
    a.flags.push(...planFlags(a, await rules()));
    await a.save();
    return res.json({ plan: a.plan, planItems: a.planItems });
  }))
);

// tick one of today's tasks during the day: done true / false (with a reason) / null (unmark)
router.post(
  '/plan/tick',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await todayRow(req);
    if (!a?.checkIn) throw fail(400, 'Check in first');
    if (a.checkOut) throw fail(400, 'You have already checked out today');
    if (a.plan && !a.planItems?.length) a.planItems = planItemsFor(a.plan);
    const x = a.planItems[Number(req.body?.i)];
    if (!x) throw fail(404, 'Task not found — refresh the page');
    const d = req.body?.done;
    x.done = d === true || d === false ? d : null;
    x.note = d === false ? str(req.body?.note, 300) : '';
    x.at = new Date();
    a.markModified('planItems');
    await a.save();
    return res.json({ planItems: a.planItems });
  }))
);

// the address of the employee's live GPS point (shown in the form before saving)
router.post(
  '/address',
  ah(async (req, res) => res.json({ address: await placeName(point(req.body?.loc)) }))
);

// a typed address → its point on the map (when the live location is rough, e.g. a desktop without GPS)
router.post(
  '/find-address',
  ah(async (req, res) => {
    const q = str(req.body?.q, 200);
    if (q.length < 5) throw fail(400, 'Type the full address (area, city, PIN code)');
    res.json({ results: await findAddress(q) });
  })
);

// the usual work location (home): saved by the employee, approved by HR
router.put(
  '/work-place',
  ah(async (req, res) => {
    const typed = req.body?.typed === true;
    const loc = point(req.body?.loc);
    if (!loc) throw fail(400, typed ? 'Pick your address from the list first' : 'Allow location in the browser, then try again');
    // the address comes from the GPS point itself; a typed address (picked from the map search) keeps the employee's words
    const label = typed ? str(req.body?.label, 200) || (await placeName(loc)) : (await placeName(loc)) || str(req.body?.label, 200) || `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}`;
    const u = await User.findById(me(req)._id);
    const wp = { ...(u.workProof || {}) };
    const before = wp.place;
    wp.place = { ...loc, label, status: 'pending', at: new Date(), ...(typed ? { typed: true, liveAcc: Number(req.body?.liveAcc) || null } : {}) };
    u.workProof = wp;
    u.markModified('workProof');
    u.history.push({ date: today(), text: `${before?.lat ? `Changed the usual work location (${distance(before, loc)} m away)` : 'Saved the usual work location'}${typed ? ' (address typed — live location was rough)' : ''}: ${label} — waits for HR` });
    await u.save();
    res.json({ place: wp.place });
  })
);

// the employee explains a flag of their own day (HR then accepts or rejects it)
router.post(
  '/attendance/:id/flags/:flagId',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await Attendance.findOne({ _id: checkId(req.params.id), user: me(req)._id });
    const f = a?.flags.id(req.params.flagId);
    if (!f) throw fail(404, 'Not found');
    if (['accepted', 'rejected'].includes(f.status)) throw fail(400, 'HR has already decided this one');
    const why = str(req.body?.why, 1000);
    if (!why) throw fail(400, 'Write the reason');
    f.why = why;
    f.status = 'explained';
    await a.save();
    return res.json(a.toObject());
  }))
);

router.get(
  '/attendance',
  ah(async (req, res) => {
    const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
    res.json(await registerFor(me(req), month));
  })
);

// forgot to check out / wrong time / missed a day: ask the admin to fix it
router.post(
  '/attendance/request',
  ah(async (req, res) => {
    const day = str(req.body?.day, 10);
    if (!isDay(day) || day > today()) throw fail(400, 'Choose a day up to today');
    const checkIn = timeField(day, req.body?.checkIn);
    const checkOut = timeField(day, req.body?.checkOut);
    if (!checkIn) throw fail(400, 'Enter the check-in time');
    if (checkOut && checkOut <= checkIn) throw fail(400, 'Check-out must be after check-in');
    const note = str(req.body?.note, 500);
    if (!note) throw fail(400, 'Write why the time needs fixing');
    const kind = req.body?.kind === 'late' ? 'late' : 'time';
    const a = await Attendance.findOneAndUpdate(
      { user: me(req)._id, day },
      { $set: { request: { kind, checkIn, checkOut: checkOut || null, note, status: 'pending', at: new Date() } }, $setOnInsert: { user: me(req)._id, day } },
      { upsert: true, new: true }
    );
    res.status(201).json(a);
  })
);

// checked out by mistake: ask HR to start the day again (after approval the check-out is removed and tracking starts again)
router.post(
  '/attendance/resume',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await todayRow(req);
    if (!a?.checkOut) throw fail(400, 'You have not checked out today');
    const note = str(req.body?.note, 500);
    if (!note) throw fail(400, 'Write why you need to start again');
    const waiting = a.request?.status === 'pending' ? a.request.toObject?.() || a.request : null;
    if (waiting && (waiting.kind === 'resume' || waiting.resume)) throw fail(400, 'Already asked — waiting for HR');
    // a time fix already waiting: one request, HR approves both together
    a.request = waiting ? { ...waiting, resume: true, note: `${waiting.note} · Start again: ${note}` } : { kind: 'resume', checkIn: a.checkIn, checkOut: null, note, status: 'pending', at: new Date() };
    await a.save();
    return res.status(201).json({ request: a.request });
  }))
);

/* ---------------- leaves ---------------- */
router.get(
  '/leaves',
  ah(async (req, res) => {
    const year = +today().slice(0, 4);
    const [list, balance, holidays] = await Promise.all([
      Leave.find({ user: me(req)._id }).sort({ from: -1 }).limit(100).lean(),
      balanceFor(me(req), year),
      holidayMap(`${year}-01-01`, `${year}-12-31`),
    ]);
    res.json({ list, balance, holidays: [...holidays].map(([day, name]) => ({ day, name })) });
  })
);

router.post(
  '/leaves',
  ah(async (req, res) => {
    const from = str(req.body?.from, 10);
    const to = str(req.body?.to, 10) || from;
    const half = req.body?.half === true;
    const days = await leaveDays(from, to, half);
    const clash = await Leave.exists({ user: me(req)._id, status: { $in: ['pending', 'approved'] }, from: { $lte: to }, to: { $gte: from } });
    if (clash) throw fail(409, 'You already have a leave on these dates');
    const reason = str(req.body?.reason, 1000);
    if (!reason) throw fail(400, 'Write a reason');
    const l = await Leave.create({ user: me(req)._id, from, to, half, days, reason });
    res.status(201).json(l);
  })
);

router.delete(
  '/leaves/:id',
  ah(async (req, res) => {
    const l = await Leave.findOneAndUpdate({ _id: checkId(req.params.id), user: me(req)._id, status: 'pending' }, { $set: { status: 'cancelled' } }, { new: true });
    if (!l) throw fail(404, 'Only a pending leave can be cancelled');
    res.json(l);
  })
);

/* ---------------- tasks ---------------- */
router.get('/tasks', ah(async (req, res) => res.json(await HrTask.find({ user: me(req)._id }).sort({ status: 1, due: 1, createdAt: -1 }).limit(300).lean())));

router.put(
  '/tasks/:id',
  ah(async (req, res) => {
    const status = str(req.body?.status, 10);
    if (!['todo', 'doing', 'done'].includes(status)) throw fail(400, 'Unknown status');
    const lc = await HrTask.findOne({ _id: checkId(req.params.id), user: me(req)._id }).select('step deal').lean();
    if (lc?.step && status === 'done') throw fail(400, lc.deal ? 'Finish this step from its form (Open deal) - it needs the proof first' : 'This task finishes by itself when the company moves to the next stage');
    const t = await HrTask.findOneAndUpdate({ _id: checkId(req.params.id), user: me(req)._id }, { $set: { status, doneAt: status === 'done' ? new Date() : null } }, { new: true });
    if (!t) throw fail(404, 'Task not found');
    res.json(t);
  })
);

router.post(
  '/tasks/:id/comments',
  ah(async (req, res) => {
    const text = str(req.body?.text, 2000);
    if (!text) throw fail(400, 'Write a comment');
    const t = await HrTask.findOneAndUpdate({ _id: checkId(req.params.id), user: me(req)._id }, { $push: { comments: { author: req.user, text } } }, { new: true });
    if (!t) throw fail(404, 'Task not found');
    res.status(201).json(t);
  })
);

/* ---------------- weekly reports ---------------- */
router.get('/reports', ah(async (req, res) => res.json({ week: weekOf(today()), list: await WeeklyReport.find({ user: me(req)._id }).sort({ week: -1 }).limit(60).lean() })));

// write / update the report of a week (this week or a past one)
router.put(
  '/reports/:week',
  ah(async (req, res) => {
    const week = str(req.params.week, 10);
    if (!isDay(week) || weekOf(week) !== week || week > weekOf(today())) throw fail(400, 'Choose a week up to this week');
    const text = str(req.body?.text, 20000);
    const files = await fileRefs(req.body?.files, me(req)._id);
    if (!text && !files.length) throw fail(400, 'Write the report or attach a file');
    const r = await WeeklyReport.findOneAndUpdate({ user: me(req)._id, week }, { $set: { text, files } }, { upsert: true, new: true });
    res.json(r);
  })
);

/* ---------------- monthly targets (set by the admin, ticked by the employee) ---------------- */
router.get(
  '/targets',
  ah(async (req, res) => {
    const filter = { user: me(req)._id };
    if (isMonth(req.query.month)) filter.month = req.query.month;
    res.json(await Target.find(filter).sort({ month: -1 }).limit(24).lean());
  })
);

router.put(
  '/targets/:id/items/:itemId',
  ah(async (req, res) => {
    const done = req.body?.done === true;
    const t = await Target.findOneAndUpdate(
      { _id: checkId(req.params.id), user: me(req)._id, 'items._id': checkId(req.params.itemId) },
      { $set: { 'items.$.done': done, 'items.$.doneAt': done ? new Date() : null } },
      { new: true }
    );
    if (!t) throw fail(404, 'Target not found');
    res.json(t);
  })
);

// attach proof / achievement files to a target
router.post(
  '/targets/:id/files',
  ah(async (req, res) => {
    const files = await fileRefs(req.body?.files, me(req)._id);
    if (!files.length) throw fail(400, 'Attach a file');
    const t = await Target.findOneAndUpdate({ _id: checkId(req.params.id), user: me(req)._id }, { $push: { files: { $each: files } } }, { new: true });
    if (!t) throw fail(404, 'Target not found');
    res.json(t);
  })
);

/* ---------------- joining / exit checklist (their own) ---------------- */
// the employee sees every item (what HR does too, so they know what is done) and ticks only their own
const mine = (c) => ({
  _id: c._id,
  kind: c.kind,
  type: c.type,
  start: c.start,
  end: c.end,
  status: c.status,
  summary: checkSummary(c),
  items: c.items.map((i) => ({ _id: i._id, title: i.title, who: i.who, due: i.due, file: i.file, done: i.done, doneAt: i.doneAt, note: i.note, link: i.link, files: i.files })),
});
router.get('/checklists', ah(async (req, res) => res.json((await Checklist.find({ user: me(req)._id, status: { $ne: 'cancelled' } }).sort({ createdAt: -1 }).limit(10).lean()).map(mine))));

router.put(
  '/checklists/:id/items/:itemId',
  ah(async (req, res) => {
    const c = await Checklist.findOne({ _id: checkId(req.params.id), user: me(req)._id, status: { $ne: 'cancelled' } });
    if (!c) throw fail(404, 'Checklist not found');
    const it = c.items.id(checkId(req.params.itemId));
    if (!it) throw fail(404, 'Item not found');
    if (it.who !== 'employee') throw fail(403, 'HR ticks this one');
    const b = req.body || {};
    if (b.note !== undefined) it.note = str(b.note, 2000);
    if (b.link !== undefined) {
      const l = str(b.link, 1000);
      if (l && !/^https?:\/\//i.test(l)) throw fail(400, 'A link starts with http:// or https://');
      it.link = l;
    }
    if (b.files !== undefined) it.files = await fileRefs(b.files, me(req)._id);
    if (b.done !== undefined) {
      if (b.done === true && it.file && !it.files.length && !it.link) throw fail(400, 'Attach the document (or paste its link) first');
      it.done = b.done === true;
      it.doneBy = it.done ? req.user : undefined;
      it.doneAt = it.done ? new Date() : undefined;
    }
    await fileToDocuments(c, it, req.user);
    settle(c);
    await c.save();
    res.json(mine(c));
  })
);

/* ---------------- documents ---------------- */
router.get('/documents', ah(async (req, res) => res.json(await HrDocument.find({ user: me(req)._id }).sort({ createdAt: -1 }).lean())));

router.post(
  '/documents',
  ah(async (req, res) => {
    const name = str(req.body?.name, 200);
    const link = str(req.body?.link, 1000);
    const [file] = await fileRefs(req.body?.file ? [req.body.file] : [], me(req)._id);
    if (!name) throw fail(400, 'Give the document a name');
    if (!file && !/^https?:\/\//i.test(link)) throw fail(400, 'Attach a file or paste a link');
    res.status(201).json(await HrDocument.create({ user: me(req)._id, name, category: str(req.body?.category, 60) || 'Other', file, link: file ? '' : link, uploadedBy: req.user }));
  })
);

/* ---------------- payslips (only the ones the admin finalised) ---------------- */
router.get(
  '/payslips',
  ah(async (req, res) => {
    const list = await Payslip.find({ user: me(req)._id, status: { $in: ['final', 'paid'] } }).sort({ month: -1 }).limit(36).lean();
    res.json({ company: await companyInfo(), list });
  })
);

export default router;
