// Company calendar (admin / HR): the year's holidays, birthdays, UN days and Geek's days; the sheet import; who gets the
// posting tasks and how early; the birthday gift line. Main holidays are kept as Holidays (attendance and leave use them).
import { Router } from 'express';
import mongoose from 'mongoose';
import { User } from '../models.js';
import { Holiday } from '../hr-models.js';
import { CalEvent, KINDS, daysBetween, dropFromGoogle, importRows, morning, pushCompanyDays, readTracker, saveSettings, settings, syncSheet } from '../company-calendar.js';
import { aiReady } from '../ai.js';
import { getSetting } from '../models.js';
import { ah, checkId, fail, str } from '../utils.js';

export const router = Router();
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

router.get(
  '/',
  ah(async (req, res) => {
    const year = /^\d{4}$/.test(String(req.query.year)) ? req.query.year : String(new Date().getFullYear());
    const g = await import('../google-calendar.js');
    const [days, s, team, last, sheet, google] = await Promise.all([
      daysBetween(`${year}-01-01`, `${year}-12-31`),
      settings(),
      User.find({ role: 'team', active: { $ne: false } }).select('name employee.birthday employee.dob').sort({ name: 1 }).lean(),
      getSetting('calendarLastRun', null),
      getSetting('calSheetLast', null),
      g.status(),
    ]);
    res.json({
      year, days, kinds: KINDS, settings: s, ai: aiReady(), lastRun: last, sheet, google: { connected: google.connected },
      team: team.map((u) => ({ _id: u._id, name: u.name, birthday: u.employee?.birthday || (u.employee?.dob ? u.employee.dob.slice(5) : '') })),
    });
  })
);

// one day on the calendar (a main holiday goes to Holidays, a team birthday onto the employee)
router.post(
  '/',
  ah(async (req, res) => {
    const day = str(req.body?.day, 10);
    const kind = str(req.body?.kind, 20);
    const title = str(req.body?.title, 200);
    if (!isDay(day)) throw fail(400, 'Choose a date');
    if (!KINDS[kind]) throw fail(400, 'Choose what kind of day it is');
    if (kind === 'birthday' && mongoose.isValidObjectId(req.body?.user)) {
      const u = await User.findOneAndUpdate({ _id: req.body.user, role: 'team' }, { $set: { 'employee.birthday': day.slice(5) } }, { new: true });
      if (!u) throw fail(404, 'Employee not found');
      return res.status(201).json({ ok: true });
    }
    if (!title) throw fail(400, 'Write the name of the day');
    if (kind === 'main') {
      await Holiday.updateOne({ day }, { $set: { name: title } }, { upsert: true });
      pushCompanyDays().catch(() => {});
      return res.status(201).json({ ok: true });
    }
    const e = await CalEvent.findOneAndUpdate({ day, kind, title }, { $set: { notes: str(req.body?.notes, 500), source: 'crm' } }, { upsert: true, new: true });
    pushCompanyDays().catch(() => {});
    res.status(201).json(e);
  })
);
router.delete(
  '/event/:id',
  ah(async (req, res) => {
    const e = await CalEvent.findById(checkId(req.params.id));
    if (!e) throw fail(404, 'Not found');
    await dropFromGoogle(e);
    await e.deleteOne();
    res.json({ ok: true });
  })
);
router.delete(
  '/holiday/:id',
  ah(async (req, res) => {
    const h = await Holiday.findById(checkId(req.params.id));
    if (!h) throw fail(404, 'Not found');
    await dropFromGoogle(h);
    await h.deleteOne();
    res.json({ ok: true });
  })
);
router.delete(
  '/birthday/:user',
  ah(async (req, res) => {
    await User.updateOne({ _id: checkId(req.params.user), role: 'team' }, { $set: { 'employee.birthday': '' } });
    res.json({ ok: true });
  })
);

// the "Holiday and Birthday Tracker" file (.xlsx / .xlsm), uploaded from the CRM
router.post(
  '/import',
  ah(async (req, res) => {
    const buf = Buffer.from(str(req.body?.data, 8 * 1024 * 1024).replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length) throw fail(400, 'Choose the file');
    const rows = readTracker(buf);
    if (!rows.length) throw fail(400, 'No days found in the Calendar tab');
    const r = await importRows(rows);
    pushCompanyDays().catch(() => {});
    res.json({ rows: rows.length, ...r });
  })
);

router.put('/settings', ah(async (req, res) => res.json(await saveSettings(req.body || {}))));
// run this morning's job now (posting tasks + birthday notices); it never makes anything twice
router.post('/run', ah(async (_req, res) => res.json(await morning())));

/* ---- the calendar Google Sheet's script (header x-sheet-secret = SHEET_SYNC_SECRET, the same as the Team Sheet) ---- */
export const sheetRouter = Router();
sheetRouter.use((req, _res, next) => {
  const want = String(process.env.SHEET_SYNC_SECRET || '').trim();
  if (want.length < 16) return next(fail(503, 'Sheet sync is not set up (SHEET_SYNC_SECRET missing in .env)'));
  if (String(req.get('x-sheet-secret') || '') !== want) return next(fail(401, 'Wrong sheet secret'));
  next();
});
sheetRouter.post('/sync', ah(async (req, res) => res.json(await syncSheet(Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 3000) : []))));
