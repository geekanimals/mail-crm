// Vendors (admin) + the vendor's own form (public, by its link token).
import crypto from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { Vendor, CATEGORIES, TEMPLATE_DEFAULTS, draft, formLink, getTemplates, invite, saveTemplates } from '../vendors.js';
import { keepFile } from '../onboarding.js';
import { Notification } from '../models.js';
import { ah, checkId, fail, str } from '../utils.js';

const OK_EXT = /\.(pdf|png|jpe?g|webp|heic|docx?|xlsx?|csv|txt|zip)$/i;
const MAX = 10 * 1024 * 1024;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const out = (v) => ({ ...v, token: undefined, link: v.token ? formLink(v) : '' });
const fromBody = (b = {}) => {
  const v = {
    name: str(b.name, 120),
    company: str(b.company, 160),
    category: str(b.category, 80),
    phone: str(b.phone, 30),
    email: str(b.email, 160).toLowerCase(),
    notes: str(b.notes, 3000),
  };
  if (!v.name) throw fail(400, 'Write the vendor’s name');
  if (v.email && !EMAIL.test(v.email)) throw fail(400, 'That email does not look right');
  return v;
};

/* ---------------- admin ---------------- */
export const router = Router();

router.get(
  '/',
  ah(async (_req, res) => {
    const list = await Vendor.find().sort({ createdAt: -1 }).lean();
    res.json({ vendors: list.map(out), categories: CATEGORIES, fields: (await getTemplates()).fields });
  })
);

router.get('/templates', ah(async (_req, res) => res.json({ templates: await getTemplates(), defaults: TEMPLATE_DEFAULTS })));
router.put('/templates', ah(async (req, res) => res.json({ templates: await saveTemplates(req.body || {}) })));

router.post(
  '/',
  ah(async (req, res) => {
    const v = new Vendor({ ...fromBody(req.body), token: crypto.randomBytes(24).toString('hex'), by: req.user });
    await v.save();
    if (req.body?.invite) await invite(v, { by: req.user });
    res.status(201).json(out(v.toObject()));
  })
);

router.put(
  '/:id',
  ah(async (req, res) => {
    const v = await Vendor.findById(checkId(req.params.id));
    if (!v) throw fail(404, 'Vendor not found');
    Object.assign(v, fromBody(req.body));
    await v.save();
    res.json(out(v.toObject()));
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    const r = await Vendor.deleteOne({ _id: checkId(req.params.id) });
    if (!r.deletedCount) throw fail(404, 'Vendor not found');
    res.json({ ok: true });
  })
);

// the joining email as it would go (the admin can change the words before sending)
router.get(
  '/:id/invite',
  ah(async (req, res) => {
    const v = await Vendor.findById(checkId(req.params.id));
    if (!v) throw fail(404, 'Vendor not found');
    const d = await draft(v);
    if (v.isModified('token')) await v.save();
    res.json({ to: v.email, ...d });
  })
);

router.post(
  '/:id/invite',
  ah(async (req, res) => {
    const v = await Vendor.findById(checkId(req.params.id));
    if (!v) throw fail(404, 'Vendor not found');
    await invite(v, { subject: req.body?.subject, text: req.body?.text, by: req.user });
    res.json(out(v.toObject()));
  })
);

/* ---------------- the vendor's form (no login: the link's token) ---------------- */
export const publicRouter = Router();
const byToken = async (t) => {
  const token = str(t, 100);
  const v = token.length >= 20 ? await Vendor.findOne({ token }) : null;
  if (!v) throw fail(404, 'This link is not valid any more. Please ask Geek for a new one.');
  return v;
};

publicRouter.get(
  '/:token',
  ah(async (req, res) => {
    const v = await byToken(req.params.token);
    const t = await getTemplates();
    res.json({
      name: v.name, company: v.company || '', category: v.category || '', phone: v.phone || '', email: v.email || '',
      intro: t.intro, fields: t.fields, files: t.files, filesLabel: t.filesLabel, thanks: t.thanks,
      details: v.details || {}, uploaded: v.files || [], done: v.status === 'joined',
    });
  })
);

publicRouter.post(
  '/:token/file',
  ah(async (req, res) => {
    const v = await byToken(req.params.token);
    if (!(await getTemplates()).files) throw fail(400, 'Files are not asked for');
    if ((v.files || []).length >= 10) throw fail(400, 'Up to 10 files');
    const name = str(req.body?.name, 200).replace(/[\\/]/g, '_') || 'file';
    if (!OK_EXT.test(path.extname(name))) throw fail(400, 'Use PDF, image, Word, Excel, CSV, TXT or ZIP');
    const buf = Buffer.from(str(req.body?.data, 15 * 1024 * 1024).replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length) throw fail(400, 'The file is empty');
    if (buf.length > MAX) throw fail(400, 'The file is bigger than 10 MB');
    const f = await keepFile(buf, name, str(req.body?.type, 100), v._id, `Vendor: ${v.name}`);
    v.files.push(f);
    await v.save();
    res.status(201).json({ uploaded: v.files });
  })
);

publicRouter.post(
  '/:token',
  ah(async (req, res) => {
    const v = await byToken(req.params.token);
    const t = await getTemplates();
    const b = req.body || {};
    const details = {};
    for (const f of t.fields) {
      const val = str(b.details?.[f.k], f.long ? 3000 : 300);
      if (f.req && !val) throw fail(400, `Please fill in: ${f.label}`);
      if (val) details[f.k] = val;
    }
    // the vendor can correct their own name, phone and email
    if (str(b.phone, 30)) v.phone = str(b.phone, 30);
    if (str(b.company, 160)) v.company = str(b.company, 160);
    const email = str(b.email, 160).toLowerCase();
    if (email && EMAIL.test(email)) v.email = email;
    v.details = { ...(v.details || {}), ...details };
    v.markModified('details');
    const first = v.status !== 'joined';
    v.status = 'joined';
    v.joinedAt = v.joinedAt || new Date();
    await v.save();
    if (first) await Notification.create({ type: 'vendor', name: v.company || v.name, text: 'Filled in their vendor details' }).catch(() => {});
    res.json({ ok: true, thanks: t.thanks });
  })
);
