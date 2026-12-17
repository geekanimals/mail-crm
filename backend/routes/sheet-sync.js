// Google Sheet <-> CRM sync. A script inside the team's Google Sheet (run by the HR Google account) calls these
// with the shared secret (header x-sheet-secret = SHEET_SYNC_SECRET in .env). No Google login is needed here.
//   GET  /api/public/sheet-sync/rows?since=ISO   - people / companies changed since then (the sheet writes them)
//   POST /api/public/sheet-sync/rows             - rows edited in the sheet (the CRM is updated; latest edit wins)
//   GET  /api/public/sheet-sync/file/:id         - a file of an account (copied into its Drive folder)
//   POST /api/public/sheet-sync/drive            - { id: companyId, url } the account's Drive folder link
//   POST /api/public/sheet-sync/upload           - a file the team put in the account's Drive folder, with its text
//                                                  (Google reads it): estimates become bills, tax invoices / POs /
//                                                  GST certificates / agreements go on the account's deal
// One row = one person (company details on every row of that company). A company with nobody in it gets a row of
// its own. Every stage can be set from the sheet (Account too); the latest edit wins.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import mongoose from 'mongoose';
import { Company, Contact, STAGES, Suppression, companyKey, getSetting, setSetting, stageChanged, upsertCompany } from '../models.js';
import { HrFile } from '../hr-models.js';
import { UPLOAD_DIR } from './files.js';
import { ah, fail, str, validEmail } from '../utils.js';

export const HEADERS = ['Sr. No', 'Lead Date', 'Buying Signal', 'Name', 'Email', 'Mobile', 'Designation', 'Linkedin', 'Company', 'Industry', 'Location', 'Website', 'Email/Linkedin Sent Date', 'Status', 'Remarks', 'Stage', 'Owner', 'GST', 'Drive Folder', 'Last Updated', 'CRM ID', 'Company ID'];
const STAGE_NAME = { cold: 'Cold', hot: 'Hot', opportunity: 'Opportunity', account: 'Account', old_client: 'Old client', later: 'Later', not_interested: 'Not interested' };
const STAGE_FROM = Object.fromEntries(Object.entries(STAGE_NAME).map(([k, v]) => [v.toLowerCase(), k]));
const ACCOUNT = ['account', 'old_client'];

const secretOk = (given) => {
  const want = String(process.env.SHEET_SYNC_SECRET || '').trim();
  if (want.length < 16) throw fail(503, 'Sheet sync is not set up (SHEET_SYNC_SECRET missing in .env)');
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
};
const SHEET_URL = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]+/;
let knownUrl = null;
/** the sheet's script sends its own address (x-sheet-url): kept so the CRM can link to the team sheet */
async function rememberUrl(given) {
  const m = String(given || '').match(SHEET_URL);
  if (!m || m[0] === knownUrl) return;
  knownUrl = m[0];
  await setSetting('sheetUrl', m[0] + '/edit').catch(() => {});
}
const guard = (req, _res, next) => {
  if (!secretOk(req.get('x-sheet-secret'))) return next(fail(401, 'Wrong sheet secret'));
  rememberUrl(req.get('x-sheet-url'));
  next();
};

const field = (p, k) => (p.fields || []).find((f) => String(f.k).toLowerCase() === k.toLowerCase())?.v || '';
const setField = (p, k, v) => {
  const list = p.fields || [];
  const i = list.findIndex((f) => String(f.k).toLowerCase() === k.toLowerCase());
  if (i >= 0) list[i] = { k: list[i].k, v };
  else list.push({ k, v });
  p.fields = list;
};
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');
/** the sheet's Status when the person has none typed: what the CRM knows */
const statusOf = (p) => field(p, 'Status') || (p.outcome === 'not_interested' ? 'NI' : p.outcome === 'later' ? 'FFU' : { replied: 'Replied', contacted: 'Email sent', bounced: 'Bounced', unsubscribed: 'Unsubscribed' }[p.status] || '');

/* ---------------- files of an account (for its Drive folder) ---------------- */
async function accountFiles(companyIds) {
  if (!companyIds.length) return new Map();
  const { ClientDoc } = await import('../documents.js');
  const { Deal } = await import('../lifecycle.js');
  const byCo = new Map(companyIds.map((id) => [String(id), new Map()]));
  const add = (co, f, label) => f?.id && byCo.get(String(co))?.set(String(f.id), { id: String(f.id), name: f.name || label });
  const drop = async (map) => {
    const fromDrive = new Set((await HrFile.find({ _id: { $in: [...map.keys()].filter((x) => mongoose.isValidObjectId(x)) }, driveId: { $nin: [null, ''] } }).select('_id').lean()).map((x) => String(x._id)));
    for (const k of fromDrive) map.delete(k);
  };
  for (const d of await ClientDoc.find({ company: { $in: companyIds }, status: { $ne: 'replaced' } }).select('company file signedFile clientGst.file').lean()) {
    add(d.company, d.file, 'Document.pdf');
    add(d.company, d.signedFile, 'Signed agreement.pdf');
    add(d.company, d.clientGst?.file, 'GST certificate');
  }
  for (const d of await Deal.find({ company: { $in: companyIds } }).select('company documents.file documents.name').lean()) for (const x of d.documents || []) add(d.company, x.file, x.name);
  for (const c of await Company.find({ _id: { $in: companyIds } }).select('onboarding.items').lean()) for (const it of c.onboarding?.items || []) add(c._id, it.file, it.label);
  for (const m of byCo.values()) await drop(m);
  return new Map([...byCo].map(([k, m]) => [k, [...m.values()]]));
}

/* ---------------- CRM -> sheet ---------------- */
function rowOf(p, c, files) {
  const v = {
    'Lead Date': p?.leadDate || '',
    'Buying Signal': p?.signal || '',
    Name: p?.name || '',
    Email: p?.email || '',
    Mobile: p?.phone || '',
    Designation: p?.title || '',
    Linkedin: p?.linkedin || '',
    Company: c?.name || p?.company || '',
    Industry: p?.industry || c?.industry || '',
    Location: p?.location || c?.location || '',
    Website: p?.website || c?.website || '',
    'Email/Linkedin Sent Date': (p && (field(p, 'Email/Linkedin Sent Date') || day(p.lastContactedAt))) || '',
    Status: p ? statusOf(p) : '',
    Remarks: p ? field(p, 'Remarks') : field(c || {}, 'Remarks'),
    Stage: STAGE_NAME[c?.stage] || 'Cold',
    Owner: c?.owner || '',
    GST: c?.billing?.gst || '',
    'Drive Folder': c?.driveFolder || '',
    'Company ID': c ? String(c._id) : '',
  };
  const at = [p?.updatedAt, c?.updatedAt].filter(Boolean).map((d) => new Date(d).getTime());
  return { id: p ? `p:${p._id}` : `c:${c._id}`, company: c ? String(c._id) : '', stage: c?.stage || 'cold', values: v, updatedAt: new Date(Math.max(...at, 0)).toISOString(), files: c && ACCOUNT.includes(c.stage) ? (files.get(String(c._id)) || []) : [] };
}

/* ---------------- sheet -> CRM ---------------- */
const INFO = { 'Lead Date': 'leadDate', 'Buying Signal': 'signal', Name: 'name', Mobile: 'phone', Designation: 'title', Linkedin: 'linkedin', Industry: 'industry', Location: 'location', Website: 'website' };
async function applyRow(r) {
  const v = r.values || {};
  const edited = new Date(r.editedAt || Date.now());
  const val = (k, max = 500) => str(v[k], max);
  const [kind, idv] = String(r.id || '').split(':');
  let p = kind === 'p' && mongoose.isValidObjectId(idv) ? await Contact.findById(idv) : null;
  let c = kind === 'c' && mongoose.isValidObjectId(idv) ? await Company.findById(idv) : null;
  if (r.id && !p && !c) return { skip: 'Not in the CRM any more (deleted there)' };

  // a new row typed in the sheet: find the person (email, LinkedIn) or make them
  if (!r.id) {
    const email = validEmail(v.Email);
    if (email) p = await Contact.findOne({ email });
    if (!p && val('Name') && val('Company')) p = await Contact.findOne({ name: new RegExp(`^${val('Name').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), company: new RegExp(`^${val('Company').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
    if (!p && !val('Name') && !email) {
      if (!val('Company')) return { skip: 'Empty row' };
      c = await upsertCompany(val('Company', 200), { source: 'Google Sheet' });
    } else if (!p) {
      const sup = email ? await Suppression.findOne({ email }).lean() : null;
      p = await Contact.create({ ...(email ? { email } : {}), name: val('Name', 120), company: val('Company', 200), source: 'Google Sheet', batch: 'Google Sheet', status: sup?.reason === 'unsubscribed' ? 'unsubscribed' : 'new' });
    }
  }

  const latest = (doc) => !doc.updatedAt || edited >= new Date(doc.updatedAt) || !r.id; // latest edit wins
  let changes = 0;
  if (p && latest(p)) {
    for (const [col, k] of Object.entries(INFO)) if (k in v || col in v) {
      const nv = val(col);
      if (nv !== (p[k] || '') && (nv || col !== 'Name')) (p[k] = nv), changes++;
    }
    const email = validEmail(v.Email);
    if (email && email !== p.email && !(await Contact.exists({ email, _id: { $ne: p._id } }))) (p.email = email), changes++;
    for (const k of ['Status', 'Remarks', 'Email/Linkedin Sent Date']) {
      const nv = val(k, 4000);
      if (k === 'Status' && nv === statusOf(p)) continue;
      if (nv !== field(p, k)) setField(p, k, nv), changes++;
    }
    const st = val('Status').toLowerCase();
    const outcome = /^ni\b|not interested/.test(st) ? 'not_interested' : /^ffu\b|follow ?up later|later/.test(st) ? 'later' : null;
    if (outcome && p.outcome !== outcome) (p.outcome = outcome), (p.outcomeReason = 'From the Google Sheet'), (p.outcomeAt = new Date()), changes++;
    // company: by the Company cell
    const cname = val('Company', 200);
    if (cname && (!p.companyId || companyKey(cname) !== companyKey(p.company))) {
      const co = await upsertCompany(cname, { source: 'Google Sheet' });
      if (co && String(co._id) !== String(p.companyId)) (p.companyId = co._id), (p.company = co.name), changes++;
    }
    if (changes) await p.save();
  }
  if (!c && p?.companyId) c = await Company.findById(p.companyId);
  let cChanges = 0;
  let stageNote = '';
  if (c && latest(c)) {
    const want = STAGE_FROM[val('Stage').toLowerCase()];
    if (want && want !== c.stage) {
      const from = c.stage;
      c.stage = want;
      await c.save();
      await stageChanged(c, from, want); // an account gets its deal and tasks, as when converted in the CRM
      cChanges++;
    }
    const gst = val('GST', 20).toUpperCase().replace(/\s/g, '');
    if ('GST' in v && gst !== (c.billing?.gst || '') && (!gst || /^\d{2}[A-Z0-9]{13}$/.test(gst))) {
      c.billing = { ...(c.billing?.toObject?.() || c.billing || {}), gst };
      cChanges++;
    } else if (gst && !/^\d{2}[A-Z0-9]{13}$/.test(gst)) stageNote = `${c.name}: "${gst}" is not a GST number (15 characters)`;
    if ('Owner' in v && val('Owner', 60) !== (c.owner || '')) (c.owner = val('Owner', 60)), cChanges++;
    if (!p) {
      for (const k of ['Industry', 'Location', 'Website']) if (val(k) && val(k) !== (c[k.toLowerCase()] || '')) (c[k.toLowerCase()] = val(k)), cChanges++;
      if ('Remarks' in v && val('Remarks', 4000) !== field(c, 'Remarks')) setField(c, 'Remarks', val('Remarks', 4000)), cChanges++;
    }
    if (cChanges) await c.save();
  }
  return { id: p ? `p:${p._id}` : c ? `c:${c._id}` : '', changed: changes + cChanges, ...(stageNote ? { note: stageNote } : {}), ...(!latest(p || c || {}) ? { older: true } : {}) };
}

/* ---------------- routes ---------------- */
const router = Router();
router.use(guard);

router.get(
  '/rows',
  ah(async (req, res) => {
    const since = req.query.since ? new Date(String(req.query.since)) : new Date(0);
    if (Number.isNaN(since.getTime())) throw fail(400, 'Bad since');
    const page = Math.max(0, parseInt(req.query.page) || 0);
    const size = 400;
    const one = mongoose.isValidObjectId(req.query.company) ? new mongoose.Types.ObjectId(String(req.query.company)) : null; // one company (its Drive files)
    const coChanged = one ? [{ _id: one }] : await Company.find({ updatedAt: { $gt: since } }).select('_id').lean();
    const filter = one ? { companyId: one, fromReply: { $ne: true } } : { $or: [{ updatedAt: { $gt: since } }, { companyId: { $in: coChanged.map((c) => c._id) } }], fromReply: { $ne: true } };
    const [people, total] = await Promise.all([Contact.find(filter).sort({ _id: 1 }).skip(page * size).limit(size).select('-messages -customBody -customSubject').lean(), Contact.countDocuments(filter)]);
    const coIds = [...new Set(people.map((p) => String(p.companyId || '')).filter(Boolean))];
    // companies with nobody in them come on the last page
    const last = (page + 1) * size >= total;
    const lonely = last ? await Company.find({ _id: { $in: coChanged.map((c) => c._id) } }).lean().then(async (cs) => {
      const withPeople = new Set((await Contact.distinct('companyId', { companyId: { $in: cs.map((c) => c._id) } })).map(String));
      return cs.filter((c) => !withPeople.has(String(c._id)));
    }) : [];
    const cos = await Company.find({ _id: { $in: coIds } }).lean();
    const coMap = new Map(cos.map((c) => [String(c._id), c]));
    const files = await accountFiles([...cos, ...lonely].filter((c) => ACCOUNT.includes(c.stage)).map((c) => c._id));
    const rows = [...people.map((p) => rowOf(p, coMap.get(String(p.companyId || '')), files)), ...lonely.map((c) => rowOf(null, c, files))];
    res.json({ headers: HEADERS, rows, page, more: !last, now: new Date().toISOString() });
  })
);

router.post(
  '/rows',
  ah(async (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 500) : [];
    const out = [];
    for (const r of rows) {
      try {
        out.push({ key: r.key, ...(await applyRow(r)) });
      } catch (e) {
        out.push({ key: r.key, skip: e.message });
      }
    }
    await setSetting('sheetSync', { at: new Date(), rows: rows.length, changed: out.filter((x) => x.changed).length });
    res.json({ results: out });
  })
);

router.get(
  '/file/:id',
  ah(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw fail(404, 'File not found');
    const f = await HrFile.findById(req.params.id).lean();
    if (!f) throw fail(404, 'File not found');
    // only files that belong to an account (its bills, agreement, deal documents, onboarding)
    const owner = await Company.findById(f.owner).select('stage').lean() || (await mongoose.model('Deal').findById(f.owner).select('company').lean().then((d) => d && Company.findById(d.company).select('stage').lean()));
    if (!owner || !ACCOUNT.includes(owner.stage)) throw fail(404, 'File not found');
    const full = path.join(UPLOAD_DIR, path.basename(f.path));
    await fs.access(full).catch(() => {
      throw fail(404, 'File is missing on the server');
    });
    res.setHeader('Content-Type', f.type || 'application/octet-stream');
    res.setHeader('X-File-Name', encodeURIComponent(f.name));
    res.sendFile(full);
  })
);

router.post(
  '/drive',
  ah(async (req, res) => {
    const url = str(req.body?.url, 300);
    if (!/^https:\/\/drive\.google\.com\//.test(url)) throw fail(400, 'Give the Drive folder link');
    if (!mongoose.isValidObjectId(req.body?.id)) throw fail(400, 'Bad company');
    await Company.updateOne({ _id: req.body.id }, { $set: { driveFolder: url } }, { timestamps: false });
    res.json({ ok: true });
  })
);

/* ---------------- a file from the account's Drive folder ---------------- */
const OUR_GST = '29AADCG3170D1ZU';
const amountsIn = (t) => [...t.matchAll(/(?:total|amount)[^\d₹\n]{0,40}(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)/gi)].map((m) => Number(m[1].replace(/,/g, ''))).filter((n) => n >= 100);
/** what kind of file it is and what it says (number, total, client GST, date) */
export function readDoc(name, text) {
  const t = String(text || '');
  const all = `${name}\n${t}`;
  const gsts = [...new Set((t.toUpperCase().match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/g) || []).filter((g) => g !== OUR_GST))];
  const est = all.match(/\bEST\s?(\d{2})\s?-?\s?(\d{2})\s?-\s?(\d{3})\b/i);
  const gov = all.match(/\bGOV\s?(\d{2})\s?-?\s?(\d{2})\s?-\s?(\d{2,4})\b/i);
  const totals = amountsIn(t);
  const total = totals.length ? Math.max(...totals) : 0;
  const date = (t.match(/(?:estimate date|invoice date|dated?)\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}-[A-Za-z]{3}-\d{2,4})/i) || [])[1] || '';
  let kind = 'other';
  let number = '';
  if (/tax invoice/i.test(t) || (gov && !/revised estimate/i.test(all))) (kind = /advance|50\s?%/i.test(t) ? 'invoice_advance' : 'invoice_final'), (number = gov ? `GOV${gov[1]}${gov[2]}-${gov[3]}` : '');
  else if (est && /estimate/i.test(all)) (kind = 'estimate'), (number = `EST${est[1]}-${est[2]}-${est[3]}`);
  else if (/purchase order|\bP\.?O\.?\s*(no|number|#)/i.test(all)) (kind = 'po'), (number = ((t.match(/P\.?O\.?\s*(?:no\.?|number|#)\s*:?\s*([A-Z0-9/_-]{4,})/i) || [])[1] || ''));
  else if (/gst\s*reg-?06|registration certificate|gst certificate/i.test(all)) kind = 'gst';
  else if (/agreement|contract/i.test(all)) kind = 'contract';
  return { kind, number, total, gst: gsts[0] || '', date };
}

router.post(
  '/upload',
  ah(async (req, res) => {
    const b = req.body || {};
    if (!mongoose.isValidObjectId(b.company)) throw fail(400, 'Bad company');
    const c = await Company.findById(b.company);
    if (!c) throw fail(404, 'Company not found');
    const name = str(b.name, 200).replace(/[/\\]/g, '_') || 'file';
    const driveId = str(b.driveId, 100);
    if (driveId && (await HrFile.exists({ driveId }))) return res.json({ ok: true, already: true });
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length || buf.length > 10 * 1024 * 1024) throw fail(400, 'The file is empty or bigger than 10 MB');
    const info = readDoc(name, b.text);
    if (!ACCOUNT.includes(c.stage)) {
      const from = c.stage;
      c.stage = 'account';
      await c.save();
      await stageChanged(c, from, 'account');
    }
    const { Deal } = await import('../lifecycle.js');
    const deal = (await Deal.findOne({ company: c._id }).sort({ createdAt: -1 })) || null;
    const owner = deal ? deal._id : c._id;
    const ext = path.extname(name).toLowerCase() || (b.mime === 'application/pdf' ? '.pdf' : '');
    const stored = `${crypto.randomBytes(16).toString('hex')}${ext}`;
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(path.join(UPLOAD_DIR, stored), buf);
    const f = await HrFile.create({ owner, name, type: str(b.mime, 100) || 'application/octet-stream', size: buf.length, path: stored, uploadedBy: 'Google Drive', driveId });
    const file = { id: String(f._id), name, size: buf.length, type: f.type };
    let done = '';
    if (info.gst && !c.billing?.gst && info.kind !== 'po') {
      c.billing = { ...(c.billing?.toObject?.() || c.billing || {}), gst: info.gst };
      await c.save();
    }
    if (info.kind === 'estimate' && info.number) {
      const { ClientDoc, claimEstimateNumber } = await import('../documents.js');
      const same = await ClientDoc.findOne({ kind: 'estimate', number: info.number });
      if (same && String(same.company) !== String(c._id)) done = `${info.number} is already used by another company — kept as a file only`;
      else if (same) {
        if (!same.file?.id) (same.file = file), await same.save();
        done = `${info.number} was already in the CRM — file attached`;
      } else {
        const sub = info.total ? Math.round(info.total / 1.18) : 0;
        await ClientDoc.create({ company: c._id, kind: 'estimate', status: 'outside', number: info.number, file, estimate: { title: name.replace(/\.[a-z]+$/i, ''), date: info.date, billTo: { name: c.billing?.legalName || c.name, address: c.billing?.address || '', gst: info.gst || c.billing?.gst || '' }, items: [], subtotal: sub, gstRate: info.total ? 18 : 0, gst: info.total - sub, total: info.total }, outside: { note: 'Read from the Google Drive folder — check the amount', by: 'Google Drive', at: new Date() }, by: 'Google Drive' });
        await claimEstimateNumber(info.number).catch(() => {});
        if (deal) await (await import('./documents.js')).syncDeal(c._id).catch(() => {});
        return res.json({ ok: true, kind: 'estimate', number: info.number, total: info.total });
      }
    }
    if (deal) {
      const kind = { invoice_advance: 'invoice_advance', invoice_final: 'invoice_final', po: 'po', contract: 'contract', estimate: 'estimate' }[info.kind] || 'other';
      const label = { invoice_advance: 'Tax invoice', invoice_final: 'Tax invoice', po: 'Purchase order', contract: 'Agreement', estimate: 'Estimate', gst: 'GST certificate' }[info.kind] || name.replace(/\.[a-z]+$/i, '');
      deal.documents.push({ kind, name: info.number ? `${label} ${info.number}` : label, number: info.number, amount: Math.round(info.total || 0), file, note: `From the Google Drive folder${done ? ` · ${done}` : ''}`, by: 'Google Drive' });
      await deal.save();
    }
    res.json({ ok: true, kind: info.kind, number: info.number, total: info.total, note: done });
  })
);

/** the admin's view: when the sheet last synced, and the team sheet's link (set by the sheet itself, or by hand) */
export const status = Router()
  .get(
    '/',
    ah(async (_req, res) => res.json({ ready: String(process.env.SHEET_SYNC_SECRET || '').trim().length >= 16, last: await getSetting('sheetSync', null), url: await getSetting('sheetUrl', ''), stages: STAGES }))
  )
  .put(
    '/',
    ah(async (req, res) => {
      const url = str(req.body?.url, 300);
      const m = url.match(SHEET_URL);
      if (url && !m) throw fail(400, 'Paste the Google Sheet link (https://docs.google.com/spreadsheets/d/…)');
      await setSetting('sheetUrl', m ? m[0] + '/edit' : '');
      res.json({ url: m ? m[0] + '/edit' : '' });
    })
  );

export default router;
