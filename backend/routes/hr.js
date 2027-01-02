import fs from 'node:fs/promises';
import path from 'node:path';
// HR - admin side: attendance, leave approvals, holidays, tasks, weekly reports, targets, documents, payroll.
// Employees themselves are added / changed in routes/team.js (login + all their details).
import { Router } from 'express';
import mongoose from 'mongoose';
import { User, getSetting, setSetting } from '../models.js';
import { Attendance, Checklist, HrDocument, HrFile, HrTask, Holiday, Leave, Payslip, Target, WeeklyReport, WorkEvent, EmpNotice } from '../hr-models.js';
import { summary as checkSummary } from '../checklists.js';
import { isDay, isMonth, payroll, splitLeave, weekOf } from '../hr-calc.js';
import { balanceFor, leaveDays, registerFor, timeField, today, atTime } from '../hr-util.js';
import { UPLOAD_DIR, fileRefs } from './files.js';
import { ah, checkId, fail, str } from '../utils.js';
import { RULE_DEFAULTS, breakFlags, breakUsed, dayStats, missedChecks, onBreak, silentNow, planFlags, planDone, trackingNote, rules as attendanceRules, ruleFor } from '../attendance-proof.js';
import { deleteFile } from '../storage.js';

const router = Router();
const employees = (extra = {}) => User.find({ role: 'team', ...extra }).sort({ name: 1 }).lean();
async function employee(idv) {
  const u = await User.findOne({ _id: checkId(idv), role: 'team' }).lean();
  if (!u) throw fail(404, 'Employee not found');
  return u;
}
const names = async () => {
  const list = await employees();
  const map = new Map(list.map((u) => [String(u._id), u.name]));
  map.photos = new Map(list.map((u) => [String(u._id), u.photo || ''])); // profile photo next to the name everywhere
  return map;
};
const withName = (list, map) => list.map((x) => ({ ...x, name: map.get(String(x.user)) || '(deleted)', photo: map.photos?.get(String(x.user)) || '' }));

// overview: who is in today, what waits for the admin
router.get(
  '/overview',
  ah(async (_req, res) => {
    const day = today();
    const [list, todayRows, pendingLeaves, pendingFixes, openTasks, checks] = await Promise.all([
      employees(),
      Attendance.find({ day }).lean(),
      User.distinct('_id').then((ids) => Leave.countDocuments({ status: 'pending', user: { $in: ids } })), // a deleted person's request is not waiting
      Attendance.countDocuments({ 'request.status': 'pending' }),
      HrTask.aggregate([{ $match: { status: { $ne: 'done' } } }, { $group: { _id: '$user', n: { $sum: 1 } } }]),
      Checklist.find({ status: 'open' }).select('kind items.done items.due items.who').lean(),
    ]);
    const att = new Map(todayRows.map((a) => [String(a.user), a]));
    const tasks = new Map(openTasks.map((t) => [String(t._id), t.n]));
    const onLeave = await Leave.find({ status: 'approved', from: { $lte: day }, to: { $gte: day } }).select('user').lean();
    const leaveSet = new Set(onLeave.map((l) => String(l.user)));
    res.json({
      today: day,
      pendingLeaves,
      pendingFixes,
      // joining & exit checklists that are open, and their late items
      checklists: { joining: checks.filter((c) => c.kind === 'join').length, exits: checks.filter((c) => c.kind === 'exit').length, late: checks.reduce((n, c) => n + checkSummary(c).late, 0) },
      people: list.map((u) => {
        const a = att.get(String(u._id));
        return { _id: u._id, name: u.name, title: u.title, active: u.active, photo: u.photo || '', code: u.employee?.code || '', checkIn: a?.checkIn || null, checkOut: a?.checkOut || null, onLeave: leaveSet.has(String(u._id)), openTasks: tasks.get(String(u._id)) || 0 };
      }),
    });
  })
);

// one employee: everything about them
router.get(
  '/employees/:id',
  ah(async (req, res) => {
    const u = await employee(req.params.id);
    const [balance, documents] = await Promise.all([balanceFor(u), HrDocument.find({ user: u._id }).sort({ createdAt: -1 }).lean()]);
    res.json({ ...u, passwordHash: undefined, balance, documents });
  })
);

// one employee on one page (profile): everything, for HR / admin
router.get(
  '/employees/:id/profile',
  ah(async (req, res) => {
    const u = await employee(req.params.id);
    const { profileFor } = await import('../employee-profile.js');
    res.json(await profileFor(u, isMonth(req.query.month) ? req.query.month : today().slice(0, 7), { full: true }));
  })
);

/* ---------------- attendance ---------------- */
router.get(
  '/attendance',
  ah(async (req, res) => {
    const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
    const people = mongoose.isValidObjectId(req.query.user) ? [await employee(req.query.user)] : await employees({ active: true });
    const out = [];
    for (const u of people) out.push({ _id: u._id, name: u.name, photo: u.photo || '', ...(await registerFor(u, month)) });
    res.json({ month, people: out });
  })
);

// admin sets / fixes the times of a day
router.put(
  '/attendance',
  ah(async (req, res) => {
    const u = await employee(req.body?.user);
    const day = str(req.body?.day, 10);
    if (!isDay(day)) throw fail(400, 'Choose a day');
    const checkIn = timeField(day, req.body?.checkIn);
    const checkOut = timeField(day, req.body?.checkOut);
    if (checkIn && checkOut && checkOut <= checkIn) throw fail(400, 'Check-out must be after check-in');
    if (!checkIn && checkOut) throw fail(400, 'Enter the check-in time too');
    const set = { editedBy: req.user };
    if (checkIn !== undefined) set.checkIn = checkIn;
    if (checkOut !== undefined) set.checkOut = checkOut;
    if (req.body?.note !== undefined) set.note = str(req.body.note, 500);
    const a = await Attendance.findOneAndUpdate({ user: u._id, day }, { $set: set, $setOnInsert: { user: u._id, day } }, { upsert: true, new: true });
    // check-out removed by HR: its open flags (early check-out …) go too
    if (checkOut === null && a.flags?.some((f) => OUT_CODES.includes(f.code) && f.status === 'open')) {
      await Attendance.updateOne({ _id: a._id }, { $pull: { flags: { code: { $in: OUT_CODES }, status: 'open' } }, $inc: { __v: 1 } });
      return res.json(await Attendance.findById(a._id).lean());
    }
    res.json(a);
  })
);

router.get(
  '/attendance/requests',
  ah(async (_req, res) => {
    const list = await Attendance.find({ 'request.status': 'pending' }).sort({ day: -1 }).lean();
    res.json(withName(list, await names()));
  })
);

router.post(
  '/attendance/:id/decide',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await Attendance.findOne({ _id: checkId(req.params.id), 'request.status': 'pending' });
    if (!a) throw fail(404, 'Request not found');
    if (req.body?.approve === true) {
      if (a.request.kind !== 'resume') {
        a.checkIn = a.request.checkIn;
        a.checkOut = a.request.checkOut || a.checkOut || null;
        // the fixed check-in is on time: the "late" flag is settled by this approval
        const rule = ruleFor(await attendanceRules(), await User.findById(a.user).select('terms').lean());
        const start = atTime(a.day, rule.start);
        if (start && a.checkIn && a.checkIn <= new Date(start.getTime() + rule.grace * 60000)) {
          for (const f of a.flags) if (f.code === 'late' && ['open', 'explained'].includes(f.status)) Object.assign(f, { status: 'accepted', decidedBy: req.user, decidedAt: new Date(), why: f.why || `Check-in time fixed: ${a.request.note}` });
        }
      }
      if (a.request.kind === 'resume' || a.request.resume) {
        // checked out by mistake: the day goes on — check-out and its flags are removed, tracking starts again
        a.checkOut = null;
        a.flags = a.flags.filter((f) => !(OUT_CODES.includes(f.code) && f.status === 'open'));
      }
      a.editedBy = req.user;
      a.request.status = 'approved';
    } else a.request.status = 'rejected';
    await a.save();
    return res.json(a);
  }))
);

const OUT_CODES = ['no_location_out', 'moved_out', 'net_changed_out', 'device_changed_out', 'early']; // flags that belong to a check-out

/* ---------------- work-from-home proof ---------------- */
// the employee's open portal saves an activity report every few minutes: a decision saved at the same moment reads the row again
const onFreshRow = async (fn) => {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e?.name !== 'VersionError' || i >= 4) throw e;
      await new Promise((r) => setTimeout(r, 40 * i));
    }
  }
};
// one day of everyone: where they checked in / out, the laptop, the selfie, the plan and report, the flags
router.get(
  '/proof',
  ah(async (req, res) => {
    const day = isDay(req.query.day) ? req.query.day : today();
    await settleChecks(day);
    const [list, rows] = await Promise.all([employees({ active: true }), Attendance.find({ day }).lean()]);
    const att = new Map(rows.map((a) => [String(a.user), a]));
    const onLeave = new Set((await Leave.find({ status: 'approved', from: { $lte: day }, to: { $gte: day } }).select('user').lean()).map((l) => String(l.user)));
    const rule = await attendanceRules();
    const work = await workCounts(day);
    res.json({
      day,
      rules: rule,
      people: list.map((u) => {
        const a = att.get(String(u._id));
        const known = new Set((u.workProof?.devices || []).map((d) => d.id));
        const side = (p) => (p ? { ...p, knownDevice: p.device ? known.has(p.device) : false } : null);
        return {
          _id: u._id,
          name: u.name,
          title: u.title,
          photo: u.photo || '',
          onLeave: onLeave.has(String(u._id)),
          workPlace: u.workProof?.place || null,
          devices: u.workProof?.devices || [],
          attendance: a
            ? {
                _id: a._id,
                checkIn: a.checkIn || null,
                checkOut: a.checkOut || null,
                plan: a.plan || '',
                planItems: a.planItems || [],
                planDone: planDone(a),
                planEditedAt: a.planEditedAt || null,
                planEdits: a.planEdits || 0,
                report: a.report || '',
                sites: Object.entries(a.sites || {}).map(([k, secs]) => ({ host: k.replace(/\uff0e/g, '.'), mins: Math.round(secs / 60) })).filter((x) => x.mins > 0).sort((x, y) => y.mins - x.mins),
                ext: !!a.ext?.at,
                in: side(a.proof?.in),
                out: side(a.proof?.out),
                flags: a.flags || [],
                stats: dayStats(a, rule, new Date(), work.get(String(u.email || '').toLowerCase()) || 0),
                result: a.result || null,
                breaks: a.breaks || [],
                moves: a.moves || [],
                away: a.away || [],
                checks: (a.checks || []).filter((c) => new Date(c.ask) <= new Date()),
                route: (a.pings || []).filter((p) => p.loc).map((p) => ({ at: p.at, lat: p.loc.lat, lng: p.loc.lng, d: p.d, far: p.far })),
                timeline: (a.pings || []).map((p) => ({ at: p.at, s: p.s })),
              }
            : null,
          work: work.get(String(u.email || '').toLowerCase()) || 0,
        };
      }),
    });
  })
);

// HR accepts or rejects a flag (with the employee's explanation, if any)
router.post(
  '/attendance/:id/flags/:flagId',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await Attendance.findById(checkId(req.params.id));
    const f = a?.flags.id(req.params.flagId);
    if (!f) throw fail(404, 'Not found');
    f.status = req.body?.accept === true ? 'accepted' : 'rejected';
    f.decidedBy = req.user;
    f.decidedAt = new Date();
    await a.save();
    return res.json(a.toObject());
  }))
);

// usual work locations waiting for approval
router.get(
  '/work-places',
  ah(async (_req, res) => {
    const list = await employees({ active: true, 'workProof.place.status': 'pending' });
    res.json(list.map((u) => ({ _id: u._id, name: u.name, photo: u.photo || '', place: u.workProof.place })));
  })
);
router.post(
  '/employees/:id/work-place',
  ah(async (req, res) => {
    const u = await User.findOne({ _id: checkId(req.params.id), role: 'team' });
    if (!u?.workProof?.place?.lat) throw fail(404, 'No work location saved');
    const wp = { ...u.workProof };
    if (req.body?.approve === true) wp.place = { ...wp.place, status: 'approved', by: req.user, decidedAt: new Date() };
    else wp.place = null;
    u.workProof = wp;
    u.markModified('workProof');
    u.history.push({ date: today(), text: req.body?.approve === true ? `Usual work location approved: ${u.workProof.place?.label || ''}` : 'Usual work location rejected (to be saved again)' });
    await u.save();
    res.json({ place: wp.place });
  })
);

// registered laptops: HR adds one an employee checked in from, or removes one
router.post(
  '/employees/:id/devices',
  ah(async (req, res) => {
    const deviceId = String(req.body?.id || '');
    if (!/^[a-z0-9-]{8,64}$/i.test(deviceId)) throw fail(400, 'Bad laptop id');
    const u = await User.findOne({ _id: checkId(req.params.id), role: 'team' });
    if (!u) throw fail(404, 'Employee not found');
    const wp = { ...(u.workProof || {}) };
    const list = Array.isArray(wp.devices) ? wp.devices : [];
    if (!list.some((d) => d.id === deviceId)) list.push({ id: deviceId, label: str(req.body?.label, 120) || 'Laptop', at: new Date(), by: req.user });
    wp.devices = list;
    u.workProof = wp;
    u.markModified('workProof');
    await u.save();
    res.json({ devices: list });
  })
);
router.delete(
  '/employees/:id/devices/:deviceId',
  ah(async (req, res) => {
    const u = await User.findOne({ _id: checkId(req.params.id), role: 'team' });
    if (!u) throw fail(404, 'Employee not found');
    const wp = { ...(u.workProof || {}) };
    wp.devices = (wp.devices || []).filter((d) => d.id !== req.params.deviceId);
    u.workProof = wp;
    u.markModified('workProof');
    await u.save();
    res.json({ devices: wp.devices });
  })
);

/** "show your face" checks nobody answered (the portal may be closed): flagged when HR looks */
async function settleChecks(day) {
  const rule = await attendanceRules();
  const rows = await Attendance.find({ day, checkIn: { $ne: null } });
  for (const a of rows) {
    const before = (a.flags || []).find((f) => f.code === 'break_over')?.text;
    const flags = [...missedChecks(a, rule), ...planFlags(a, rule), ...breakFlags(a, rule)];
    if (flags.length || (a.flags || []).find((f) => f.code === 'break_over')?.text !== before) {
      a.flags.push(...flags);
      a.markModified('checks');
      // the portal may save at this moment: then the next look adds them (never fails the HR page)
      await a.save().catch((e) => {
        if (e?.name !== 'VersionError') throw e;
      });
    }
  }
}
/** changes saved per person (by login email) on a day */
async function workCounts(day) {
  const rows = await WorkEvent.aggregate([{ $match: { day } }, { $group: { _id: '$email', n: { $sum: 1 }, last: { $max: '$at' } } }]);
  return new Map(rows.map((r) => [r._id, r.n]));
}

// live: who is working right now, idle, on a break, offline
router.get(
  '/live',
  ah(async (_req, res) => {
    const day = today();
    await settleChecks(day);
    const rule = await attendanceRules();
    const [list, rows, work, lastWork] = await Promise.all([
      employees({ active: true }),
      Attendance.find({ day }).lean(),
      workCounts(day),
      WorkEvent.aggregate([{ $match: { day } }, { $group: { _id: '$email', last: { $max: '$at' } } }]),
    ]);
    const att = new Map(rows.map((a) => [String(a.user), a]));
    const lastW = new Map(lastWork.map((r) => [r._id, r.last]));
    const now = Date.now();
    res.json({
      day,
      rules: rule,
      people: list.map((u) => {
        const a = att.get(String(u._id));
        const email = String(u.email || '').toLowerCase();
        const last = a?.pings?.length ? a.pings[a.pings.length - 1] : null;
        const lastLoc = a ? [...(a.pings || [])].reverse().find((p) => p.loc) : null;
        let status = 'out';
        if (a?.checkOut) status = 'done';
        else if (a?.checkIn) {
          if (onBreak(a)) { const k = (a.breaks || []).find((b) => !b.end)?.kind; status = k === 'travel' ? 'moving' : k === 'pause' ? 'paused' : 'break'; }
          else if (!last || now - new Date(last.at).getTime() > (rule.ping * 2 + 1) * 60000) status = 'offline';
          else status = last.s === 'idle' ? 'idle' : last.s === 'locked' ? 'locked' : 'active';
        }
        const stats = a ? dayStats(a, rule, new Date(), work.get(email) || 0) : null;
        const quiet = a?.checkIn && !a.checkOut && now - Math.max(new Date(a.checkIn).getTime(), new Date(lastW.get(email) || 0).getTime()) > rule.quietHours * 3600000;
        return {
          _id: u._id,
          name: u.name,
          photo: u.photo || '',
          status,
          checkIn: a?.checkIn || null,
          checkOut: a?.checkOut || null,
          lastSeen: last?.at || null,
          silent: status === 'offline' ? silentNow(a) : null, // why their portal is quiet now: tab closed, signed out, screen locked, no signal
          away: lastLoc ? !!lastLoc.far : null,
          awayBy: lastLoc?.d ?? null,
          stats,
          quiet: !!quiet,
          openFlags: (a?.flags || []).filter((f) => ['open', 'explained'].includes(f.status)).length,
          ext: a?.ext?.at && now - new Date(a.ext.at).getTime() < 5 * 60000, // the Geek Tracker extension is reporting
          note: trackingNote(a, now), // old portal / sound not on: why the board may go quiet for this person
          tab: a?.client ? { tab: a.client.tab, sound: a.client.sound } : null,
        };
      }),
    });
  })
);

// daily task lists: what each person planned for the day (the "Today's tasks" box), how often they edited it, their
// end-of-day report, and the tasks given to them that they finished that day — one person or everyone, for a date range
router.get(
  '/daily-plans',
  ah(async (req, res) => {
    const to = isDay(req.query.to) ? req.query.to : today();
    let from = isDay(req.query.from) ? req.query.from : to;
    if (from > to) from = to;
    // at most 62 days in one look
    const span = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000;
    if (span > 62) throw fail(400, 'Pick at most two months at a time');
    const people = await employees({ active: true });
    const ids = req.query.user && req.query.user !== 'all' ? [checkId(req.query.user)] : people.map((u) => u._id);
    const [rows, tasks] = await Promise.all([
      Attendance.find({ user: { $in: ids }, day: { $gte: from, $lte: to } }).select('user day checkIn checkOut plan planItems planAt planEditedAt planEdits report').lean(),
      HrTask.find({ user: { $in: ids }, status: 'done', doneAt: { $gte: new Date(`${from}T00:00:00+05:30`), $lte: new Date(`${to}T23:59:59+05:30`) } }).select('user title doneAt').lean(),
    ]);
    const name = new Map(people.map((u) => [String(u._id), { name: u.name, photo: u.photo || '' }]));
    const ist = (d) => new Date(new Date(d).getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
    const done = new Map();
    for (const t of tasks) {
      const k = `${t.user}|${ist(t.doneAt)}`;
      if (!done.has(k)) done.set(k, []);
      done.get(k).push({ title: t.title, at: t.doneAt });
    }
    const days = rows
      .map((a) => ({
        user: a.user,
        ...(name.get(String(a.user)) || { name: '', photo: '' }),
        day: a.day,
        checkIn: a.checkIn || null,
        checkOut: a.checkOut || null,
        plan: a.plan || '',
        planItems: a.planItems || [],
        planDone: planDone(a),
        planEdits: a.planEdits || 0,
        planEditedAt: a.planEditedAt || null,
        report: a.report || '',
        doneTasks: done.get(`${a.user}|${a.day}`) || [],
      }))
      .sort((x, y) => y.day.localeCompare(x.day) || x.name.localeCompare(y.name));
    res.json({ from, to, days });
  })
);

// a "show your face" check now, for one person (or everyone checked in)
router.post(
  '/presence',
  ah(async (req, res) => {
    const day = today();
    const rule = await attendanceRules();
    const filter = { day, checkIn: { $ne: null }, checkOut: null };
    if (req.body?.user && req.body.user !== 'all') filter.user = checkId(req.body.user);
    const rows = await Attendance.find(filter).select('_id checks').lean();
    let asked = 0;
    let open = 0;
    for (const r of rows) {
      if ((r.checks || []).some((c) => !c.answered && new Date(c.ask) <= new Date() && Date.now() - new Date(c.ask).getTime() < rule.answerIn * 60000)) {
        open++; // one is open already
        continue;
      }
      // added in one step on the database, so it never clashes with the portal's activity reports
      await Attendance.updateOne({ _id: r._id }, { $push: { checks: { ask: new Date(), by: 'manager' } }, $inc: { __v: 1 } }); // __v: a ping saving at this moment reads the row again instead of overwriting it
      asked++;
    }
    res.json({ asked, open });
  })
);

// delete a day's selfie photos for good (e.g. test photos): the files and every link to them on that day
router.post(
  '/attendance/:id/delete-photos',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await Attendance.findById(checkId(req.params.id));
    if (!a) throw fail(404, 'Not found');
    const ids = new Set();
    for (const side of ['in', 'out']) if (a.proof?.[side]?.selfie) ids.add(String(a.proof[side].selfie));
    for (const c of a.checks || []) if (c.selfie) ids.add(String(c.selfie));
    // selfies taken that day but never sent (e.g. "Take again") are removed too
    const from = new Date(`${a.day}T00:00:00+05:30`);
    const to = new Date(from.getTime() + 24 * 3600000);
    const loose = await HrFile.find({ owner: a.user, name: /^selfie-\d+\.jpg$/, createdAt: { $gte: from, $lt: to } }).select('_id').lean();
    for (const f of loose) ids.add(String(f._id));
    const files = await HrFile.find({ _id: { $in: [...ids] } }).lean();
    for (const f of files) await deleteFile(`files/${path.basename(f.path)}`);
    await HrFile.deleteMany({ _id: { $in: files.map((f) => f._id) } });
    for (const side of ['in', 'out']) if (a.proof?.[side]?.selfie) a.proof[side].selfie = '';
    a.markModified('proof');
    for (const c of a.checks || []) if (c.selfie) c.selfie = '';
    a.markModified('checks');
    await a.save();
    return res.json({ deleted: files.length });
  }))
);

// HR decides the day: full / half / absent (payroll follows it); empty = back to normal (present when checked in)
router.post(
  '/attendance/:id/result',
  ah(async (req, res) => onFreshRow(async () => {
    const a = await Attendance.findById(checkId(req.params.id));
    if (!a) throw fail(404, 'Not found');
    const final = ['full', 'half', 'absent'].includes(req.body?.final) ? req.body.final : '';
    const rule = await attendanceRules();
    const u = await User.findById(a.user).select('email').lean();
    const work = (await workCounts(a.day)).get(String(u?.email || '').toLowerCase()) || 0;
    a.result = { suggested: dayStats(a.toObject(), rule, new Date(), work).suggested, final, by: req.user, at: new Date() };
    await a.save();
    return res.json(a.toObject());
  }))
);

// a month of everyone: hours, active time, flags, work done — the report card
router.get(
  '/report-card',
  ah(async (req, res) => {
    const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
    const rule = await attendanceRules();
    const [list, rows, events] = await Promise.all([
      employees({ active: true }),
      Attendance.find({ day: { $gte: `${month}-01`, $lte: `${month}-31` } }).lean(),
      WorkEvent.aggregate([{ $match: { day: { $gte: `${month}-01`, $lte: `${month}-31` } } }, { $group: { _id: { e: '$email', d: '$day' }, n: { $sum: 1 } } }]),
    ]);
    const work = new Map(events.map((e) => [`${e._id.e}|${e._id.d}`, e.n]));
    res.json({
      month,
      people: list.map((u) => {
        const email = String(u.email || '').toLowerCase();
        const mine = rows.filter((a) => String(a.user) === String(u._id) && a.checkIn);
        const t = { untracked: 0, days: mine.length, checkedIn: 0, active: 0, idle: 0, offline: 0, closedWhy: {}, breaks: 0, breakUsed: 0, breakOver: 0, work: 0, flags: 0, rejected: 0, missedChecks: 0, outside: 0, late: 0, full: 0, half: 0, absent: 0 };
        for (const a of mine) {
          const st = dayStats(a, rule, new Date(), work.get(`${email}|${a.day}`) || 0);
          if (!st.tracked) {
            t.untracked = (t.untracked || 0) + 1; // old check-in button days: present, no activity data
            t[a.result?.final || 'full']++;
            continue;
          }
          t.checkedIn += st.checkedIn;
          t.active += st.active + st.unknown;
          t.idle += st.idle + st.locked;
          t.offline += st.offline;
          t.breaks += st.breaks;
          t.breakUsed += st.breakUsed;
          for (const [k, v] of Object.entries(st.closedWhy || {})) t.closedWhy[k] = (t.closedWhy[k] || 0) + v; // why the portal was closed, over the month
          if (st.breakMax && st.breakUsed > st.breakMax) t.breakOver++; // days over the break limit
          t.work += st.work;
          t.flags += (a.flags || []).length;
          t.rejected += (a.flags || []).filter((f) => f.status === 'rejected').length;
          t.missedChecks += (a.flags || []).filter((f) => f.code === 'missed_check').length;
          t.outside += a.proof?.in?.usual === false ? 1 : 0;
          t.late += (a.flags || []).some((f) => f.code === 'late') ? 1 : 0;
          const r = a.result?.final || st.suggested;
          t[r] = (t[r] || 0) + 1;
        }
        return { _id: u._id, name: u.name, photo: u.photo || '', ...t, activePct: t.checkedIn ? Math.round((t.active / Math.max(1, t.checkedIn - t.breaks)) * 100) : 0 };
      }),
    });
  })
);

// working hours and how strict the location check is
router.get('/attendance-rules', ah(async (_req, res) => res.json(await attendanceRules())));
router.put(
  '/attendance-rules',
  ah(async (req, res) => {
    const b = req.body || {};
    const hhmm = (v, d) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : d);
    const n = (v, d, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);
    const cur = await attendanceRules();
    const next = {
      start: hhmm(b.start, cur.start),
      end: hhmm(b.end, cur.end),
      grace: n(b.grace, cur.grace, 0, 180),
      radius: n(b.radius, cur.radius, 100, 5000),
      ipFar: n(b.ipFar, cur.ipFar, 20, 2000),
      checks: n(b.checks, cur.checks, 0, 6),
      answerIn: n(b.answerIn, cur.answerIn, 2, 30),
      idleAsk: n(b.idleAsk, cur.idleAsk, 5, 120),
      fullHours: n(b.fullHours, cur.fullHours, 1, 12),
      halfHours: n(b.halfHours, cur.halfHours, 1, 12),
      quietHours: n(b.quietHours, cur.quietHours, 1, 8),
      autoChecks: n(b.autoChecks, cur.autoChecks, 0, 6),
      autoIdle: n(b.autoIdle, cur.autoIdle, 5, 120),
      breakMax: n(b.breakMax, cur.breakMax, 0, 240),
      ping: cur.ping,
      locEvery: cur.locEvery,
    };
    if (next.end <= next.start) throw fail(400, 'Work must end after it starts');
    if (next.halfHours >= next.fullHours) throw fail(400, 'Half-day hours must be less than full-day hours');
    await setSetting('attendanceRules', next);
    res.json({ ...RULE_DEFAULTS, ...next });
  })
);

/* ---------------- leaves ---------------- */
router.get(
  '/leaves',
  ah(async (req, res) => {
    const filter = {};
    if (['pending', 'approved', 'rejected', 'cancelled'].includes(req.query.status)) filter.status = req.query.status;
    if (mongoose.isValidObjectId(req.query.user)) filter.user = req.query.user;
    const list = await Leave.find(filter).sort({ status: 1, from: -1 }).limit(300).lean();
    const map = await names();
    // balance next to each pending request, so the admin sees what will be paid
    const people = new Map();
    for (const l of list.filter((x) => x.status === 'pending')) if (!people.has(String(l.user))) people.set(String(l.user), await User.findById(l.user).lean());
    const out = [];
    for (const l of withName(list, map)) {
      const u = people.get(String(l.user));
      if (l.status === 'pending' && !u) continue; // the person was deleted: nothing to decide
      out.push(u ? { ...l, balance: await balanceFor(u, +l.from.slice(0, 4)) } : l);
    }
    res.json(out);
  })
);

router.post(
  '/leaves/:id/decide',
  ah(async (req, res) => {
    const l = await Leave.findOne({ _id: checkId(req.params.id), status: 'pending' });
    if (!l) throw fail(404, 'Leave request not found');
    l.adminNote = str(req.body?.note, 500);
    l.decidedAt = new Date();
    if (req.body?.approve === true) {
      const u = await User.findById(l.user).lean();
      const bal = await balanceFor(u, +l.from.slice(0, 4));
      Object.assign(l, splitLeave(l.days, bal.available), { status: 'approved' });
    } else l.status = 'rejected';
    await l.save();
    res.json(l);
  })
);

// admin adds a leave for someone (approved straight away)
router.post(
  '/leaves',
  ah(async (req, res) => {
    const u = await employee(req.body?.user);
    const from = str(req.body?.from, 10);
    const to = str(req.body?.to, 10) || from;
    const half = req.body?.half === true;
    const days = await leaveDays(from, to, half);
    if (await Leave.exists({ user: u._id, status: { $in: ['pending', 'approved'] }, from: { $lte: to }, to: { $gte: from } })) throw fail(409, 'There is already a leave on these dates');
    const bal = await balanceFor(u, +from.slice(0, 4));
    const l = await Leave.create({ user: u._id, from, to, half, days, reason: str(req.body?.reason, 1000) || 'Added by admin', status: 'approved', decidedAt: new Date(), ...splitLeave(days, bal.available) });
    res.status(201).json(l);
  })
);

/* ---------------- holidays ---------------- */
router.get(
  '/holidays',
  ah(async (req, res) => {
    const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : today().slice(0, 4);
    res.json(await Holiday.find({ day: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } }).sort({ day: 1 }).lean());
  })
);
router.post(
  '/holidays',
  ah(async (req, res) => {
    const day = str(req.body?.day, 10);
    const name = str(req.body?.name, 100);
    if (!isDay(day) || !name) throw fail(400, 'Choose a date and write the holiday name');
    res.status(201).json(await Holiday.findOneAndUpdate({ day }, { $set: { name } }, { upsert: true, new: true }));
  })
);
router.delete(
  '/holidays/:id',
  ah(async (req, res) => {
    if (!(await Holiday.findByIdAndDelete(checkId(req.params.id)))) throw fail(404, 'Holiday not found');
    res.json({ ok: true });
  })
);

/* ---------------- tasks ---------------- */
const taskBody = (b = {}) => {
  const out = {};
  if (b.title !== undefined) out.title = str(b.title, 300);
  if (b.details !== undefined) out.details = str(b.details, 5000);
  if (b.due !== undefined) out.due = isDay(b.due) ? b.due : '';
  if (b.priority !== undefined) out.priority = ['low', 'normal', 'high'].includes(b.priority) ? b.priority : 'normal';
  if (b.status !== undefined) {
    if (!['todo', 'doing', 'done'].includes(b.status)) throw fail(400, 'Unknown status');
    out.status = b.status;
    out.doneAt = b.status === 'done' ? new Date() : null;
  }
  return out;
};
router.get(
  '/tasks',
  ah(async (req, res) => {
    const filter = {};
    if (mongoose.isValidObjectId(req.query.user)) filter.user = req.query.user;
    if (['todo', 'doing', 'done'].includes(req.query.status)) filter.status = req.query.status;
    else if (req.query.status === 'open') filter.status = { $ne: 'done' };
    const list = await HrTask.find(filter).sort({ status: 1, due: 1, createdAt: -1 }).limit(500).lean();
    res.json(withName(list, await names()));
  })
);
router.post(
  '/tasks',
  ah(async (req, res) => {
    const u = await employee(req.body?.user);
    const body = taskBody(req.body);
    if (!body.title) throw fail(400, 'Write the task');
    const t = await HrTask.create({ ...body, user: u._id, givenBy: req.user });
    await EmpNotice.create({ user: u._id, kind: 'task', text: `New task from ${req.user}: ${t.title}${t.due ? ` (by ${t.due})` : ''}`, tab: 'tasks' }).catch(() => {});
    res.status(201).json(t);
  })
);
router.put(
  '/tasks/:id',
  ah(async (req, res) => {
    const body = taskBody(req.body);
    if (req.body?.user !== undefined) body.user = (await employee(req.body.user))._id;
    if (body.title === '') throw fail(400, 'Write the task');
    const t = await HrTask.findByIdAndUpdate(checkId(req.params.id), { $set: body }, { new: true });
    if (!t) throw fail(404, 'Task not found');
    res.json(t);
  })
);
router.post(
  '/tasks/:id/comments',
  ah(async (req, res) => {
    const text = str(req.body?.text, 2000);
    if (!text) throw fail(400, 'Write a comment');
    const t = await HrTask.findByIdAndUpdate(checkId(req.params.id), { $push: { comments: { author: req.user, text } } }, { new: true });
    if (!t) throw fail(404, 'Task not found');
    res.status(201).json(t);
  })
);
router.delete(
  '/tasks/:id',
  ah(async (req, res) => {
    if (!(await HrTask.findByIdAndDelete(checkId(req.params.id)))) throw fail(404, 'Task not found');
    res.json({ ok: true });
  })
);

/* ---------------- weekly reports ---------------- */
router.get(
  '/reports',
  ah(async (req, res) => {
    const week = isDay(req.query.week) ? weekOf(req.query.week) : weekOf(today());
    const [people, list] = await Promise.all([employees({ active: true }), WeeklyReport.find({ week }).lean()]);
    const byUser = new Map(list.map((r) => [String(r.user), r]));
    res.json({ week, people: people.map((u) => ({ _id: u._id, name: u.name, photo: u.photo || '', report: byUser.get(String(u._id)) || null })) });
  })
);
router.get(
  '/reports/user/:id',
  ah(async (req, res) => {
    const u = await employee(req.params.id);
    res.json(await WeeklyReport.find({ user: u._id }).sort({ week: -1 }).limit(60).lean());
  })
);
router.put(
  '/reports/:id/note',
  ah(async (req, res) => {
    const r = await WeeklyReport.findByIdAndUpdate(checkId(req.params.id), { $set: { adminNote: str(req.body?.note, 2000) } }, { new: true });
    if (!r) throw fail(404, 'Report not found');
    res.json(r);
  })
);

/* ---------------- monthly targets ---------------- */
const items = (list) => (Array.isArray(list) ? list : [])
  .map((i) => (typeof i === 'string' ? { text: str(i, 500) } : { _id: mongoose.isValidObjectId(i?._id) ? i._id : undefined, text: str(i?.text, 500), done: i?.done === true }))
  .filter((i) => i.text)
  .slice(0, 100);
router.get(
  '/targets',
  ah(async (req, res) => {
    const filter = {};
    filter.month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
    if (mongoose.isValidObjectId(req.query.user)) filter.user = req.query.user;
    res.json(withName(await Target.find(filter).sort({ createdAt: 1 }).lean(), await names()));
  })
);
router.post(
  '/targets',
  ah(async (req, res) => {
    const u = await employee(req.body?.user);
    const month = str(req.body?.month, 7);
    if (!isMonth(month)) throw fail(400, 'Choose the month');
    const list = items(req.body?.items);
    const files = await fileRefs(req.body?.files, u._id);
    if (!list.length && !files.length) throw fail(400, 'Add at least one target point or a file');
    res.status(201).json(await Target.create({ user: u._id, month, title: str(req.body?.title, 200), items: list, files, note: str(req.body?.note, 2000) }));
  })
);
router.put(
  '/targets/:id',
  ah(async (req, res) => {
    const t = await Target.findById(checkId(req.params.id));
    if (!t) throw fail(404, 'Target not found');
    if (req.body?.title !== undefined) t.title = str(req.body.title, 200);
    if (req.body?.note !== undefined) t.note = str(req.body.note, 2000);
    if (req.body?.items !== undefined) {
      const old = new Map(t.items.map((i) => [String(i._id), i]));
      t.items = items(req.body.items).map((i) => {
        const was = i._id && old.get(String(i._id));
        return was ? { _id: was._id, text: i.text, done: req.body.keepTicks === false ? i.done : was.done, doneAt: was.doneAt } : { text: i.text, done: i.done };
      });
    }
    if (req.body?.files !== undefined) t.files = await fileRefs(req.body.files, t.user);
    await t.save();
    res.json(t);
  })
);
router.delete(
  '/targets/:id',
  ah(async (req, res) => {
    if (!(await Target.findByIdAndDelete(checkId(req.params.id)))) throw fail(404, 'Target not found');
    res.json({ ok: true });
  })
);

/* ---------------- documents ---------------- */
router.get(
  '/documents',
  ah(async (req, res) => {
    const filter = mongoose.isValidObjectId(req.query.user) ? { user: req.query.user } : {};
    res.json(withName(await HrDocument.find(filter).sort({ createdAt: -1 }).limit(500).lean(), await names()));
  })
);
router.post(
  '/documents',
  ah(async (req, res) => {
    const u = await employee(req.body?.user);
    const name = str(req.body?.name, 200);
    const link = str(req.body?.link, 1000);
    const [file] = await fileRefs(req.body?.file ? [req.body.file] : [], u._id);
    if (!name) throw fail(400, 'Give the document a name');
    if (!file && !/^https?:\/\//i.test(link)) throw fail(400, 'Attach a file or paste a link');
    res.status(201).json(await HrDocument.create({ user: u._id, name, category: str(req.body?.category, 60) || 'Other', file, link: file ? '' : link, uploadedBy: req.user }));
  })
);
router.delete(
  '/documents/:id',
  ah(async (req, res) => {
    if (!(await HrDocument.findByIdAndDelete(checkId(req.params.id)))) throw fail(404, 'Document not found');
    res.json({ ok: true });
  })
);

/* ---------------- payroll ---------------- */
// company name + address printed on payslips
export const companyInfo = async () => ({ name: 'Geek Creative Agency', address: '', ...((await getSetting('payslipCompany', null)) || {}) });
router.get('/company', ah(async (_req, res) => res.json(await companyInfo())));
router.put(
  '/company',
  ah(async (req, res) => {
    const v = { name: str(req.body?.name, 150) || 'Geek Creative Agency', address: str(req.body?.address, 500) };
    await setSetting('payslipCompany', v);
    res.json(v);
  })
);

// salary for a month: the first month's amount in the joining month (Joining & Exit terms), else the monthly salary
const salaryFor = (u, month) => {
  const s = { ...(u.salary || {}) };
  const first = u.terms?.pay?.firstMonth;
  if (first && String(u.employee?.joiningDate || '').slice(0, 7) === month) s.basic = first;
  return s;
};
// an unpaid intern gets no payslip
const unpaidIntern = (u) => u.terms?.type === 'intern' && u.terms?.pay && u.terms.pay.paid === false;

// the month for everyone: the saved slip if there is one, else what the CRM works out now
router.get(
  '/payroll',
  ah(async (req, res) => {
    const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
    const [people, slips] = await Promise.all([employees(), Payslip.find({ month }).lean()]);
    const saved = new Map(slips.map((s) => [String(s.user), s]));
    const out = [];
    for (const u of people) {
      const s = saved.get(String(u._id));
      if (!s && !u.active) continue;
      if (!s && unpaidIntern(u)) continue; // unpaid intern: no payslip
      const reg = await registerFor(u, month);
      out.push({ _id: u._id, name: u.name, photo: u.photo || '', title: u.title, code: u.employee?.code || '', calc: payroll({ month, summary: reg.summary, salary: salaryFor(u, month) }), summary: reg.summary, slip: s || null });
    }
    res.json({ month, people: out });
  })
);

// make / update the slip (a snapshot). Body may change pt / tds / otherDeductions for this month only.
router.post(
  '/payroll/:user/:month',
  ah(async (req, res) => {
    const u = await employee(req.params.user);
    const month = req.params.month;
    if (!isMonth(month)) throw fail(400, 'Choose the month');
    const old = await Payslip.findOne({ user: u._id, month }).lean();
    if (old?.status === 'paid') throw fail(409, 'This slip is already marked paid');
    if (unpaidIntern(u)) throw fail(400, `${u.name} is an unpaid intern – no payslip`);
    const reg = await registerFor(u, month);
    const salary = salaryFor(u, month);
    for (const k of ['pt', 'tds', 'otherDeductions']) if (req.body?.[k] !== undefined && req.body[k] !== '') salary[k] = Math.max(0, Number(req.body[k]) || 0);
    const calc = payroll({ month, summary: reg.summary, salary });
    const status = ['draft', 'final'].includes(req.body?.status) ? req.body.status : old?.status || 'draft';
    const e = u.employee || {};
    const slip = await Payslip.findOneAndUpdate(
      { user: u._id, month },
      { $set: { ...calc, status, name: u.name, code: e.code, designation: u.title, department: e.department, bank: [e.bankName, e.bankAccount && `A/c ${e.bankAccount}`, e.ifsc].filter(Boolean).join(' · '), pan: e.pan } },
      { upsert: true, new: true }
    );
    res.json(slip);
  })
);

router.put(
  '/payroll/slip/:id',
  ah(async (req, res) => {
    const s = await Payslip.findById(checkId(req.params.id));
    if (!s) throw fail(404, 'Slip not found');
    const status = str(req.body?.status, 10);
    if (!['draft', 'final', 'paid'].includes(status)) throw fail(400, 'Unknown status');
    s.status = status;
    s.paidOn = status === 'paid' ? (isDay(req.body?.paidOn) ? req.body.paidOn : today()) : '';
    await s.save();
    res.json(s);
  })
);

router.delete(
  '/payroll/slip/:id',
  ah(async (req, res) => {
    const s = await Payslip.findOneAndDelete({ _id: checkId(req.params.id), status: { $ne: 'paid' } });
    if (!s) throw fail(404, 'Slip not found (a paid slip cannot be deleted)');
    res.json({ ok: true });
  })
);

router.get(
  '/payroll/slip/:id',
  ah(async (req, res) => {
    const s = await Payslip.findById(checkId(req.params.id)).lean();
    if (!s) throw fail(404, 'Slip not found');
    res.json({ ...s, company: await companyInfo() });
  })
);

export default router;
