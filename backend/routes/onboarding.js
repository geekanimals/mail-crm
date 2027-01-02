// Joining & exit (HR side): joinees, emails with preview, letters (make or upload), exit. See ../onboarding.js.
import crypto from 'node:crypto';
import { Router } from 'express';
import { User } from '../models.js';
import { Checklist, HrFile } from '../hr-models.js';
import { summary as checkSummary } from '../checklists.js';
import {
  Onboarding,
  STAGES,
  LETTER_NAME,
  TEMPLATE_DEFAULTS,
  bountyAllowed,
  closeAccess,
  draft,
  fieldsOf,
  formAnswered,
  formFile,
  fromTeamMember,
  pastPerson,
  getTemplates,
  giveAccess,
  keepFile,
  letterKind,
  makeLetter,
  positionFor,
  saveTemplates,
  send,
  setOwnPassword,
  startExit,
} from '../onboarding.js';
import { ah, checkId, fail, str, validEmail } from '../utils.js';

const router = Router();
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
const hm = (v, d) => (/^\d{2}:\d{2}$/.test(String(v || '')) ? String(v) : d);
const num = (v) => Math.max(0, Math.round(Number(v) || 0));
async function one(idv) {
  const o = await Onboarding.findById(checkId(idv));
  if (!o) throw fail(404, 'Not found');
  return o;
}
const view = (o, checklists) => {
  const x = o.toObject ? o.toObject() : o;
  return { ...x, bounty: bountyAllowed(x), position: positionFor(x), letter: letterKind(x), letterName: LETTER_NAME[letterKind(x)], ...(checklists ? { checklists } : {}) };
};
// the person's joining / exit checklists, newest first (shown inside their panel)
async function checklistsOf(o) {
  if (!o.user) return [];
  const list = await Checklist.find({ user: o.user }).sort({ createdAt: -1 }).lean();
  return list.map((c) => ({ _id: c._id, kind: c.kind, type: c.type, start: c.start, end: c.end, status: c.status, summary: checkSummary(c), items: c.items.map((i) => ({ _id: i._id, title: i.title, who: i.who, due: i.due, done: i.done, doneBy: i.doneBy, files: (i.files || []).length, file: i.file })) }));
}
const full = async (o) => view(o, await checklistsOf(o));
function fields(b, o = {}) {
  const type = b.type === 'intern' || b.type === 'employee' ? b.type : o.type;
  return {
    type,
    name: str(b.name ?? o.name, 80),
    email: b.email !== undefined ? validEmail(b.email) : o.email,
    phone: str(b.phone ?? o.phone, 20),
    designation: str(b.designation ?? o.designation, 100),
    department: str(b.department ?? o.department, 100),
    joiningDate: b.joiningDate !== undefined ? day(b.joiningDate) : o.joiningDate,
    days: str(b.days ?? o.days ?? 'Monday to Saturday (6 days a week)', 80) || 'Monday to Saturday (6 days a week)',
    workMode: str(b.workMode ?? o.workMode ?? 'Work From Office', 60) || 'Work From Office',
    // interns get no paid leave
    leavesPerMonth: type === 'intern' ? 0 : b.leavesPerMonth !== undefined && b.leavesPerMonth !== '' ? Math.min(5, Math.max(0, Number(b.leavesPerMonth) || 0)) : o.leavesPerMonth ?? 0.5,
    hours: { from: hm(b.hours?.from, o.hours?.from || (type === 'intern' ? '10:00' : '09:30')), to: hm(b.hours?.to, o.hours?.to || (type === 'intern' ? '18:00' : '18:30')) },
    pay: { paid: b.pay ? b.pay.paid !== false : o.pay?.paid ?? true, amount: b.pay ? num(b.pay.amount) : o.pay?.amount || 0, firstMonth: b.pay ? num(b.pay.firstMonth) : o.pay?.firstMonth || 0 },
    durationMonths: b.durationMonths !== undefined ? Math.min(24, num(b.durationMonths)) : o.durationMonths || 0,
    probationMonths: b.probationMonths !== undefined ? Math.min(24, num(b.probationMonths)) : o.probationMonths || 0,
  };
}

router.get(
  '/',
  ah(async (_req, res) => {
    const list = await Onboarding.find().sort({ updatedAt: -1 }).limit(300).lean();
    res.json({ stages: STAGES, list: list.map(view) });
  })
);

// templates (emails + letters), editable
router.get('/templates', ah(async (_req, res) => res.json({ templates: await getTemplates(), defaults: TEMPLATE_DEFAULTS })));
router.put('/templates', ah(async (req, res) => res.json({ templates: await saveTemplates(req.body || {}) })));

router.post(
  '/',
  ah(async (req, res) => {
    const f = fields(req.body || {});
    if (!f.type) throw fail(400, 'Choose Intern or Employee');
    if (!f.name || !f.email) throw fail(400, 'Name and a valid email are required');
    if (!f.joiningDate) throw fail(400, 'Choose the joining date');
    if (await Onboarding.exists({ email: f.email, stage: { $nin: ['left'] } })) throw fail(409, 'This email is already in Joining & Exit');
    const u = await User.findOne({ $or: [{ email: f.email }, { altEmails: f.email }] }).lean();
    if (u && u.role !== 'team') throw fail(409, 'This email belongs to a client login');
    if (u && u.active) throw fail(409, `${u.name} already has an active login`);
    const o = await Onboarding.create({ ...f, log: [{ at: new Date(), text: `Added by ${req.user}` }] });
    res.status(201).json(view(o));
  })
);

// exit for someone already in the team (added before this flow)
router.post(
  '/team-exit',
  ah(async (req, res) => {
    const lastDay = day(req.body?.lastDay);
    if (!lastDay) throw fail(400, 'Choose the last working day');
    const o = await fromTeamMember(checkId(req.body?.user), req.user);
    if (o.stage === 'access_sent') await startExit(o, { lastDay, by: req.user });
    res.status(201).json(await full(o));
  })
);

// a past intern / employee (no login): only for their certificate / experience letter
router.post(
  '/past',
  ah(async (req, res) => {
    const b = req.body || {};
    const f = { type: b.type === 'employee' ? 'employee' : 'intern', name: str(b.name, 80), email: validEmail(b.email), designation: str(b.designation, 100), department: str(b.department, 100), joiningDate: day(b.joiningDate), leftOn: day(b.leftOn) };
    if (!f.name || !f.email) throw fail(400, 'Name and a valid email are required');
    if (!f.joiningDate || !f.leftOn) throw fail(400, 'Choose the joining date and the date of leaving');
    if (f.leftOn < f.joiningDate) throw fail(400, 'The date of leaving is before the joining date');
    res.status(201).json(view(await pastPerson(f, req.user)));
  })
);

router.get('/:id', ah(async (req, res) => res.json(await full(await one(req.params.id)))));

router.put(
  '/:id',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    const f = fields(req.body || {}, o.toObject());
    if (!f.name || !f.email) throw fail(400, 'Name and a valid email are required');
    if (f.email !== o.email && o.user) throw fail(400, 'The login already exists – change the email in People');
    Object.assign(o, f);
    await o.save();
    res.json(await full(o));
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    if (o.user && o.stage !== 'left') throw fail(400, 'This person has a login – start the exit instead');
    await o.deleteOne();
    res.json({ ok: true });
  })
);

// email preview (filled template) → HR edits → send
router.get(
  '/:id/email/:kind',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    // the exit interview's date / link and the leaving date, as HR types them (not saved until sent)
    if (req.query.interviewAt || req.query.interviewLink) o.exit = { ...(o.exit?.toObject?.() || {}), interview: { at: str(req.query.interviewAt, 30), link: str(req.query.interviewLink, 300) } };
    if (req.query.leftOn) o.exit = { ...(o.exit?.toObject?.() || {}), leftOn: day(req.query.leftOn) };
    const d = await draft(o, req.params.kind);
    const slot = d.attach === 'offer_letter' ? o.offerLetter : d.attach ? o.exit?.letter : null;
    res.json({ ...d, attachName: d.attach ? LETTER_NAME[d.attach] : '', attachMode: slot?.file?.id && slot.mode === 'uploaded' ? 'uploaded' : d.attach ? 'made' : '' });
  })
);
router.post(
  '/:id/email/:kind',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    const kind = req.params.kind;
    if (!['onboard', 'exit_interview', 'letter'].includes(kind)) throw fail(400, 'Unknown email');
    if (kind === 'exit_interview') {
      const at = str(req.body?.interviewAt, 30);
      o.exit = { ...(o.exit?.toObject?.() || {}), interview: { at, link: str(req.body?.interviewLink, 300) } };
    }
    if (kind === 'letter' && !['exit_started', 'left'].includes(o.stage)) throw fail(400, 'Start the exit first');
    if (kind === 'letter' && req.body?.leftOn) o.exit = { ...(o.exit?.toObject?.() || {}), leftOn: day(req.body.leftOn) || o.exit?.leftOn };
    try {
      await send(o, kind, { subject: req.body?.subject, text: req.body?.text, by: req.user, extra: kind === 'exit_interview' ? fieldsOf(o) : undefined });
    } catch (e) {
      throw fail(e.status || 502, `Email not sent: ${e.message}`);
    }
    if (kind === 'onboard' && o.stage === 'added') o.stage = 'offer_sent';
    o.log.push({ at: new Date(), text: `${kind === 'onboard' ? 'Onboarding email' : kind === 'letter' ? LETTER_NAME[letterKind(o)] : 'Exit interview email'} sent by ${req.user}` });
    await o.save();
    res.json(await full(o));
  })
);

// letters: preview a made one (PDF), keep the edited text, or upload a ready PDF
const slotKind = (o, which) => (which === 'offer' ? 'offer_letter' : letterKind(o));
router.post(
  '/:id/letter/:which/preview',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    if (req.body?.leftOn) o.exit = { ...(o.exit?.toObject?.() || {}), leftOn: day(req.body.leftOn) };
    const kind = slotKind(o, req.params.which);
    const { buf, name } = await makeLetter(o, kind, req.body?.text);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(name)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(buf);
  })
);
router.get(
  '/:id/letter/:which/text',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    const kind = slotKind(o, req.params.which);
    const slot = req.params.which === 'offer' ? o.offerLetter : o.exit?.letter;
    const t = await getTemplates();
    res.json({ kind, name: LETTER_NAME[kind], template: t[kind].text, text: slot?.text || '', fields: fieldsOf(o), slot: slot || null });
  })
);
router.put(
  '/:id/letter/:which',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    const which = req.params.which;
    const b = req.body || {};
    let slot;
    if (b.data) {
      // a ready letter uploaded by HR (PDF, base64) → kept in storage (Cloudflare R2)
      const buf = Buffer.from(String(b.data).replace(/^data:[^,]*,/, ''), 'base64');
      if (!buf.length || buf.length > 10 * 1024 * 1024) throw fail(400, 'The PDF is empty or bigger than 10 MB');
      if (buf.subarray(0, 5).toString() !== '%PDF-') throw fail(400, 'Upload the letter as a PDF');
      const name = `${str(b.name, 150).replace(/[\\/]/g, '_').replace(/\.pdf$/i, '') || LETTER_NAME[slotKind(o, which)]}.pdf`;
      const kept = await keepFile(buf, name, 'application/pdf', o.user, req.user);
      slot = { mode: 'uploaded', file: { id: kept.id, name: kept.name }, at: new Date(), by: req.user };
    } else if (b.fileId) {
      // a file already in storage
      const f = await HrFile.findById(checkId(b.fileId)).lean();
      if (!f) throw fail(404, 'Uploaded file not found');
      if (!/\.pdf$/i.test(f.name || '') && f.type !== 'application/pdf') throw fail(400, 'Upload the letter as a PDF');
      slot = { mode: 'uploaded', file: { id: String(f._id), name: f.name }, at: new Date(), by: req.user };
    } else if (b.clear) slot = undefined;
    else slot = { mode: 'made', text: str(b.text, 20000), at: new Date(), by: req.user }; // made from this text when sent
    if (which === 'offer') o.offerLetter = slot;
    else o.exit = { ...(o.exit?.toObject?.() || {}), letter: slot, ...(b.leftOn ? { leftOn: day(b.leftOn) } : {}) };
    o.log.push({ at: new Date(), text: `${LETTER_NAME[slotKind(o, which)]} ${b.fileId ? 'uploaded' : b.clear ? 'reset to the template' : 'edited'} by ${req.user}` });
    await o.save();
    res.json(await full(o));
  })
);

// access: approve (form from an email HR did not add) or send again (a fresh set-password link)
router.post(
  '/:id/access',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    if (!o.form?.at) throw fail(400, 'Access is given after the onboarding form is filled');
    if (req.body?.type === 'intern' || req.body?.type === 'employee') o.type = req.body.type;
    o.addedByHr = true;
    if (o.stage === 'access_sent') o.stage = 'form_filled'; // send again
    try {
      await giveAccess(o, req.user);
    } catch (e) {
      throw fail(e.status || 502, e.message);
    }
    res.json(await full(o));
  })
);

router.post(
  '/:id/exit',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    await startExit(o, { lastDay: day(req.body?.lastDay), by: req.user });
    res.json(await full(o));
  })
);
router.post(
  '/:id/access-off',
  ah(async (req, res) => {
    const o = await one(req.params.id);
    if (o.stage !== 'exit_started') throw fail(400, 'Start the exit first');
    await closeAccess(o, req.user); // no login: only marked "Left"
    res.json(await full(o));
  })
);

export default router;

/* ---------------- public: the Google Form's script, and the set-password link ---------------- */
export const publicRouter = Router();
const secretOk = (given) => {
  const want = String(process.env.ONBOARDING_SECRET || '').trim();
  if (want.length < 16) throw fail(503, 'Onboarding form is not set up (ONBOARDING_SECRET missing in .env)');
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const fromForm = (req, _res, next) => (secretOk(req.get('x-onboarding-secret')) ? next() : next(fail(401, 'Wrong secret')));
publicRouter.post(
  '/form',
  fromForm,
  ah(async (req, res) => {
    const answers = req.body?.answers && typeof req.body.answers === 'object' ? Object.fromEntries(Object.entries(req.body.answers).slice(0, 80).map(([k, v]) => [String(k).slice(0, 200).replace(/[.$]/g, '_'), Array.isArray(v) ? v.map((x) => String(x).slice(0, 2000)) : String(v ?? '').slice(0, 3000)])) : {};
    const o = await formAnswered({ email: req.body?.email, responseId: str(req.body?.responseId, 100), answers });
    res.json({ ok: true, stage: o.stage, id: o._id });
  })
);
publicRouter.post(
  '/form/file',
  fromForm,
  ah(async (req, res) => {
    const o = await formFile({ email: req.body?.email, responseId: str(req.body?.responseId, 100), question: req.body?.question, name: req.body?.name, mime: req.body?.mime, data: req.body?.data });
    res.json({ ok: true, files: o.form.files.length });
  })
);
publicRouter.post(
  '/set-password',
  ah(async (req, res) => res.json(await setOwnPassword(req.body?.token, req.body?.password)))
);
