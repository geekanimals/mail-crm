// LinkedIn follow-ups (admin): the board, adding people, one step at a time, settings.
import { Router } from 'express';
import { Contact } from '../models.js';
import { LI_LABEL, LI_STAGES, LinkedinLead, addLeads, forgetSheetImport, importFromSheets, linkedinSettings, messageFor, nextStep, saveLinkedinSettings, step, stepText } from '../linkedin.js';
import { phoneList } from '../phones.js';
import { ah, checkId, fail, str } from '../utils.js';

const router = Router();
const who = (req) => req.user || req.account?.name || 'admin';
const startOfTomorrow = () => {
  const ist = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  return new Date(new Date(`${ist}T00:00:00+05:30`).getTime() + 86400000);
};
const profileUrl = (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  return /^https?:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`;
};

// the last thing that happened, in words (a step the CRM made from a sheet reads "From the sheet")
const lastStep = (h) => ({ ...h, text: h.by === 'CRM' && String(h.type).startsWith('moved:') ? 'From the sheet' : stepText(h.type), note: String(h.note || '').replace(/^(Sheet Status|Remarks|Status|Notes?):\s*/gim, '').replace(/\n+/g, ' · ') });
/** one card: the person, the company, what is due and the ready message */
function card(lead, st) {
  const c = lead.contact || {};
  const co = c.companyId || {};
  const due = lead.nextAt && new Date(lead.nextAt) < startOfTomorrow();
  return {
    _id: lead._id,
    stage: lead.stage,
    followups: lead.followups || 0,
    nextAt: lead.nextAt || null,
    lastAt: lead.lastAt || lead.createdAt,
    due: Boolean(due),
    overdue: Boolean(lead.nextAt && new Date(lead.nextAt) < new Date(Date.now() - 86400000)),
    next: nextStep(lead, st),
    message: messageFor(lead, c, st),
    closedReason: lead.closedReason || '',
    last: lead.history?.length ? lastStep(lead.history[lead.history.length - 1]) : null,
    contact: { _id: c._id, name: c.name || c.email || '', title: c.title || '', email: c.email || '', linkedin: profileUrl(c.linkedin), phone: phoneList(c)[0]?.number || '', status: c.status },
    company: co._id ? { _id: co._id, name: co.name, stage: co.stage, linkedin: profileUrl(co.linkedin) } : c.company ? { name: c.company } : null,
  };
}

router.get(
  '/board',
  ah(async (req, res) => {
    await importFromSheets().catch((e) => console.error('[linkedin] sheet import:', e.message)); // new uploads with LinkedIn remarks
    const st = await linkedinSettings();
    const leads = await LinkedinLead.find({}).populate({ path: 'contact', select: 'name email title linkedin phone phones fields status company companyId', populate: { path: 'companyId', select: 'name stage linkedin' } }).sort({ nextAt: 1, updatedAt: -1 }).lean();
    const q = str(req.query.q, 100).toLowerCase();
    let cards = leads.filter((l) => l.contact).map((l) => card(l, st));
    if (q) cards = cards.filter((x) => `${x.contact.name} ${x.contact.title} ${x.contact.email} ${x.company?.name || ''}`.toLowerCase().includes(q));
    const counts = Object.fromEntries(LI_STAGES.map((s) => [s, cards.filter((x) => x.stage === s).length]));
    res.json({ stages: LI_STAGES.map((s) => [s, LI_LABEL[s]]), counts, today: cards.filter((x) => x.due).length, overdue: cards.filter((x) => x.overdue).length, cards });
  })
);

// add people (from Contacts); an old LinkedIn conversation can be put on its stage straight away
router.post(
  '/add',
  ah(async (req, res) => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, 2000).map(checkId);
    if (!ids.length) throw fail(400, 'Choose the people first');
    const b = req.body || {};
    const stage = LI_STAGES.includes(b.stage) ? b.stage : 'todo';
    const r = await addLeads(ids, { by: who(req), stage, followups: b.followups, at: b.at, note: str(b.note, 3000) });
    res.json({ added: r.added, already: r.already });
  })
);

// the LinkedIn part of one person (the person page)
router.get(
  '/contact/:id',
  ah(async (req, res) => {
    const st = await linkedinSettings();
    const lead = await LinkedinLead.findOne({ contact: checkId(req.params.id) }).populate({ path: 'contact', select: 'name email title linkedin phone phones fields status company companyId', populate: { path: 'companyId', select: 'name stage linkedin' } }).lean();
    if (!lead) return res.json({ lead: null, stages: LI_STAGES.map((s) => [s, LI_LABEL[s]]) });
    res.json({ lead: { ...card(lead, st), history: (lead.history || []).map((h) => ({ ...h, text: stepText(h.type) })).reverse() }, stages: LI_STAGES.map((s) => [s, LI_LABEL[s]]) });
  })
);

router.post(
  '/:id/step',
  ah(async (req, res) => {
    const lead = await LinkedinLead.findById(checkId(req.params.id));
    if (!lead) throw fail(404, 'Not found');
    const b = req.body || {};
    const type = str(b.type, 30);
    if (!['request_sent', 'accepted', 'message_sent', 'followup_sent', 'replied', 'closed', 'reopened', 'note', 'moved'].includes(type)) throw fail(400, 'Unknown step');
    if (b.at && Number.isNaN(new Date(b.at).getTime())) throw fail(400, 'That date does not look right');
    if (b.at && new Date(b.at) > new Date(Date.now() + 60000)) throw fail(400, 'The date cannot be in the future');
    await step(lead, type, { note: str(b.note, 3000), by: who(req), at: b.at, stage: b.stage, followups: b.followups, reason: str(b.reason, 200) });
    const st = await linkedinSettings();
    const fresh = await LinkedinLead.findById(lead._id).populate({ path: 'contact', select: 'name email title linkedin phone phones fields status company companyId', populate: { path: 'companyId', select: 'name stage linkedin' } }).lean();
    res.json(card(fresh, st));
  })
);

// take a person off the LinkedIn board (their history goes too)
router.delete(
  '/:id',
  ah(async (req, res) => {
    const lead = await LinkedinLead.findById(checkId(req.params.id)).select('contact').lean();
    if (!lead) throw fail(404, 'Not found');
    await LinkedinLead.deleteOne({ _id: lead._id });
    await forgetSheetImport(lead.contact);
    res.json({ ok: true });
  })
);

// people with a LinkedIn profile who are not on the board yet (to add, or to mark where an old talk is)
router.get(
  '/not-added',
  ah(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = 50;
    const onBoard = await LinkedinLead.distinct('contact');
    // show: all (everyone with a LinkedIn profile) | not_added (has a profile, not on the board yet)
    const show = req.query.show === 'all' ? 'all' : 'not_added';
    const hasProfile = { linkedin: { $regex: /linkedin\.com\/in\//i } };
    const filter = show === 'all' ? { ...hasProfile } : { _id: { $nin: onBoard }, ...hasProfile };
    const q = str(req.query.q, 100);
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: re }, { email: re }, { company: re }, { title: re }];
    }
    const [total, people, contacts, withProfile, notAdded] = await Promise.all([
      Contact.countDocuments(filter),
      Contact.find(filter).select('name email title company companyId linkedin status phone').populate('companyId', 'name stage').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Contact.countDocuments({}),
      Contact.countDocuments({ linkedin: { $regex: /linkedin\.com\/in\//i } }),
      Contact.countDocuments({ _id: { $nin: onBoard }, linkedin: { $regex: /linkedin\.com\/in\//i } }),
    ]);
    // their LinkedIn stage, for the people already on the board
    const leads = await LinkedinLead.find({ contact: { $in: people.map((c) => c._id) } }).select('contact stage followups lastAt history closedReason').lean();
    const leadOf = new Map(leads.map((l) => [String(l.contact), l]));
    const leadInfo = (id) => {
      const l = leadOf.get(String(id));
      if (!l) return null;
      const h = l.history?.[l.history.length - 1];
      return { _id: l._id, stage: l.stage, followups: l.followups || 0, lastAt: l.lastAt || null, last: h ? lastStep(h) : null };
    };
    res.json({
      show,
      total,
      summary: { contacts, withProfile, noProfile: contacts - withProfile, onBoard: onBoard.length, notAdded },
      page,
      pages: Math.ceil(total / limit) || 1,
      people: people.map((c) => ({ _id: c._id, name: c.name || c.email || '', title: c.title || '', email: c.email || '', phone: c.phone || '', status: c.status, linkedin: profileUrl(c.linkedin), company: c.companyId ? { _id: c.companyId._id, name: c.companyId.name, stage: c.companyId.stage } : c.company ? { name: c.company } : null, lead: leadInfo(c._id) })),
    });
  })
);

// many cards at once: put them on one stage (an old talk), from that day
router.post(
  '/bulk-move',
  ah(async (req, res) => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, 1000).map(checkId);
    const stage = str(req.body?.stage, 20);
    if (!ids.length) throw fail(400, 'Choose the people first');
    if (!LI_STAGES.includes(stage)) throw fail(400, 'Choose the stage');
    if (req.body?.at && (Number.isNaN(new Date(req.body.at).getTime()) || new Date(req.body.at) > new Date(Date.now() + 60000))) throw fail(400, 'The date cannot be in the future');
    let moved = 0;
    for (const lead of await LinkedinLead.find({ _id: { $in: ids } })) {
      await step(lead, 'moved', { stage, at: req.body?.at, followups: req.body?.followups, note: str(req.body?.note, 500), by: who(req) });
      moved++;
    }
    res.json({ moved });
  })
);

router.get('/settings', ah(async (_req, res) => res.json(await linkedinSettings())));
router.put('/settings', ah(async (req, res) => res.json(await saveLinkedinSettings(req.body || {}))));

// the profile link of a person (typed on the board when the sheet had none)
router.put(
  '/contact/:id/profile',
  ah(async (req, res) => {
    const url = str(req.body?.linkedin, 300);
    if (url && !/linkedin\.com\//i.test(url)) throw fail(400, 'Paste the LinkedIn profile link (linkedin.com/in/…)');
    const c = await Contact.findByIdAndUpdate(checkId(req.params.id), { $set: { linkedin: url ? profileUrl(url) : '' } }, { new: true });
    if (!c) throw fail(404, 'Contact not found');
    res.json({ linkedin: c.linkedin });
  })
);

export default router;
