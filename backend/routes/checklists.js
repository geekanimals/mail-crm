// Joining & exit checklists - HR side (the admin, and HR logins with the whole CRM). Employees use /api/me/checklists.
import { Router } from 'express';
import { User } from '../models.js';
import { Checklist } from '../hr-models.js';
import { HIRING_SCALES, KINDS, addDays, getTemplates, isDay, fileToDocuments, relabel, saveTemplates, scaleFor, settle, startChecklist, summary } from '../checklists.js';
import { fileRefs } from './files.js';
import { ah, checkId, fail, str } from '../utils.js';

const router = Router();
const monthly = (u) => (u?.salary ? (u.salary.basic || 0) + (u.salary.hra || 0) + (u.salary.allowances || 0) : 0);
const person = (u) => (u ? { _id: u._id, name: u.name, title: u.title, email: u.email, photo: u.photo || '', active: u.active !== false, position: u.position, joiningDate: u.employee?.joiningDate || '' } : { name: '(deleted)' });
async function one(idv) {
  const c = await Checklist.findById(checkId(idv));
  if (!c) throw fail(404, 'Checklist not found');
  return c;
}
const full = async (c) => {
  const u = await User.findById(c.user).lean();
  return { ...c.toObject(), person: person(u), summary: summary(c), scale: c.kind === 'join' ? scaleFor(monthly(u)) : null };
};

// the lists in the settings + the hiring scales
router.get('/templates', ah(async (_req, res) => res.json({ kinds: KINDS, templates: await getTemplates(), scales: HIRING_SCALES.map((s) => ({ ...s, to: Number.isFinite(s.to) ? s.to : null })) })));
router.put('/templates', ah(async (req, res) => res.json({ kinds: KINDS, templates: await saveTemplates(req.body?.templates) })));

// all checklists (open first), with the person
router.get(
  '/',
  ah(async (req, res) => {
    const q = req.query.status === 'all' ? {} : req.query.status === 'closed' ? { status: { $ne: 'open' } } : { status: 'open' };
    const list = await Checklist.find(q).sort({ status: 1, updatedAt: -1 }).limit(300).lean();
    const users = new Map((await User.find({ _id: { $in: list.map((c) => c.user) } }).lean()).map((u) => [String(u._id), u]));
    const { Onboarding } = await import('../onboarding.js');
    const flows = new Map((await Onboarding.find({ user: { $in: list.map((c) => c.user) } }).sort({ createdAt: 1 }).select('user').lean()).map((o) => [String(o.user), String(o._id)]));
    res.json(list.map((c) => ({ flow: flows.get(String(c.user)) || null, _id: c._id, kind: c.kind, type: c.type, start: c.start, end: c.end, status: c.status, startedBy: c.startedBy, createdAt: c.createdAt, closedAt: c.closedAt, person: person(users.get(String(c.user))), summary: summary(c) })));
  })
);

// the hint shown when a joining is started for someone (their salary band)
router.get(
  '/scale/:userId',
  ah(async (req, res) => {
    const u = await User.findOne({ _id: checkId(req.params.userId), role: 'team' }).lean();
    if (!u) throw fail(404, 'Employee not found');
    res.json({ monthly: monthly(u), scale: scaleFor(monthly(u)), joiningDate: u.employee?.joiningDate || '', open: await Checklist.find({ user: u._id, status: 'open' }).select('kind').lean() });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    const b = req.body || {};
    const c = await startChecklist({ user: checkId(b.user), kind: b.kind, type: b.type, start: str(b.start, 10), end: str(b.end, 10), by: req.user });
    res.status(201).json(await full(c));
  })
);

router.get('/:id', ah(async (req, res) => res.json(await full(await one(req.params.id)))));

// dates (the due dates move with them), or cancel / open again
router.put(
  '/:id',
  ah(async (req, res) => {
    const c = await one(req.params.id);
    const b = req.body || {};
    if (b.start !== undefined) {
      if (!isDay(b.start)) throw fail(400, 'Choose a date');
      c.start = b.start;
    }
    if (b.end !== undefined && c.kind === 'exit') {
      if (!isDay(b.end)) throw fail(400, 'Choose the last working day');
      c.end = b.end;
    }
    if (c.kind === 'exit' && c.end < c.start) throw fail(400, 'The last working day is before the resignation date');
    relabel(c);
    if (b.status === 'cancelled') (c.status = 'cancelled'), (c.closedAt = new Date());
    else if (b.status === 'open' && c.status === 'cancelled') {
      if (await Checklist.exists({ _id: { $ne: c._id }, user: c.user, kind: c.kind, status: 'open' })) throw fail(409, 'This person has another open checklist of this kind');
      (c.status = 'open'), (c.closedAt = undefined), settle(c);
    }
    await c.save();
    res.json(await full(c));
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    const c = await one(req.params.id);
    await c.deleteOne();
    res.json({ ok: true });
  })
);

// an item: tick, note, link, files, title / who / date
router.put(
  '/:id/items/:itemId',
  ah(async (req, res) => {
    const c = await one(req.params.id);
    if (c.status === 'cancelled') throw fail(409, 'This checklist is cancelled');
    const it = c.items.id(checkId(req.params.itemId));
    if (!it) throw fail(404, 'Item not found');
    const b = req.body || {};
    if (b.title !== undefined) it.title = str(b.title, 200) || it.title;
    if (b.who !== undefined) it.who = b.who === 'employee' ? 'employee' : 'hr';
    if (b.due !== undefined) {
      if (b.due === '') (it.auto = true), relabel(c);
      else if (!isDay(b.due)) throw fail(400, 'Choose a date');
      else (it.due = b.due), (it.auto = false);
    }
    if (b.note !== undefined) it.note = str(b.note, 2000);
    if (b.link !== undefined) {
      const l = str(b.link, 1000);
      if (l && !/^https?:\/\//i.test(l)) throw fail(400, 'A link starts with http:// or https://');
      it.link = l;
    }
    if (b.files !== undefined) it.files = await fileRefs(b.files, c.user);
    if (b.done !== undefined) {
      it.done = b.done === true;
      it.doneBy = it.done ? req.user : undefined;
      it.doneAt = it.done ? new Date() : undefined;
    }
    await fileToDocuments(c, it, req.user);
    settle(c);
    await c.save();
    res.json(await full(c));
  })
);

router.post(
  '/:id/items',
  ah(async (req, res) => {
    const c = await one(req.params.id);
    const title = str(req.body?.title, 200);
    if (!title) throw fail(400, 'Write the item');
    const due = str(req.body?.due, 10);
    c.items.push({ title, who: req.body?.who === 'employee' ? 'employee' : 'hr', from: 'start', days: 0, auto: !isDay(due), due: isDay(due) ? due : c.kind === 'exit' ? c.end : addDays(c.start, 0), file: req.body?.file === true });
    settle(c);
    await c.save();
    res.status(201).json(await full(c));
  })
);

router.delete(
  '/:id/items/:itemId',
  ah(async (req, res) => {
    const c = await one(req.params.id);
    const it = c.items.id(checkId(req.params.itemId));
    if (!it) throw fail(404, 'Item not found');
    it.deleteOne();
    settle(c);
    await c.save();
    res.json(await full(c));
  })
);

export default router;
