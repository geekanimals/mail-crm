// Data imports with undo (old leads sheet, client invoice folders …).
// An import is a list of steps in a JSON file under <project>/_import. Every record a run creates or changes is
// remembered (the old copy is kept before the first change), so the whole run can be undone in one go:
// created records are removed, changed ones are put back exactly as they were.
import { Router } from 'express';
import mongoose from 'mongoose';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Company, Contact, STAGES, STAGE_RANK, Suppression, companyKey, statusRank } from '../models.js';
import { ClientDoc, claimEstimateNumber, estimateTotals } from '../documents.js';
import { HrFile } from '../hr-models.js';
import { UPLOAD_DIR } from './files.js';
import { ah, checkId, fail, str, validEmail } from '../utils.js';
import { deleteFile, getFile, lighterImage, putFile } from '../storage.js';

const { Schema, model } = mongoose;
const here = path.dirname(fileURLToPath(import.meta.url));
export const IMPORT_DIR = path.resolve(here, '..', '..', '_import');

const ImportRun = model(
  'ImportRun',
  new Schema(
    {
      name: String,
      file: String,
      by: String,
      status: { type: String, enum: ['running', 'done', 'failed', 'undoing', 'undone'], default: 'running' },
      total: Number,
      done: Number,
      counts: { type: Schema.Types.Mixed, default: {} },
      report: [String], // what could not be done, in plain words
      newCounters: [String], // estimate number series this run started (removed again on undo)
      error: String,
      undoneAt: Date,
      undoneBy: String,
    },
    { timestamps: true }
  )
);
const ImportChange = model(
  'ImportChange',
  new Schema(
    {
      run: { type: Schema.Types.ObjectId, index: true },
      model: String,
      docId: Schema.Types.Mixed,
      op: { type: String, enum: ['create', 'update'] },
      before: Schema.Types.Mixed, // the record as it was (update)
    },
    { timestamps: true }
  )
);

/** remembers every record a run touches (the first time only) */
class Tracker {
  constructor(run) {
    this.run = run;
    this.seen = new Set();
  }
  key(doc) {
    return `${doc.constructor.modelName}:${doc._id}`;
  }
  async before(doc) {
    if (!doc || doc.isNew) return;
    const k = this.key(doc);
    if (this.seen.has(k)) return;
    this.seen.add(k);
    // the stored record exactly as it is in the database (no filled-in defaults)
    const raw = await doc.constructor.collection.findOne({ _id: doc._id });
    await ImportChange.create({ run: this.run._id, model: doc.constructor.modelName, docId: doc._id, op: 'update', before: raw });
  }
  async created(doc) {
    const k = this.key(doc);
    this.seen.add(k);
    await ImportChange.create({ run: this.run._id, model: doc.constructor.modelName, docId: doc._id, op: 'create' });
  }
}

const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const liKey = (v) => String(v || '').toLowerCase().replace(/^https?:\/\/(www\.|[a-z]{2}\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
const INFO = ['name', 'company', 'title', 'phone', 'linkedin', 'website', 'industry', 'location', 'signal', 'leadDate', 'referredBy'];
const blank = (v) => !String(v ?? '').trim();
const appendNote = (old, add) => {
  const have = String(old || '').toLowerCase();
  if (String(add || '').trim().startsWith('[')) return have.includes(String(add).trim().toLowerCase()) ? old || '' : old ? `${old}\n${String(add).trim()}` : String(add).trim();
  // parts already written in the notes (with or without their "Label:") are left out
  const a = String(add || '')
    .split(' · ')
    .filter((x) => x.trim() && !have.includes(x.replace(/^[^:\]]{1,30}:\s*/, '').trim().toLowerCase()))
    .join(' · ')
    .trim();
  if (!a) return old || '';
  return old ? `${old}\n${a}` : a;
};

/* ---------------- companies ---------------- */
async function findCompany(m = {}) {
  if (m.id && mongoose.isValidObjectId(m.id)) {
    const c = await Company.findById(m.id);
    if (c) return c;
  }
  for (const n of [m.name, ...(m.aliases || [])].filter(Boolean)) {
    const c = await Company.findOne({ key: companyKey(n) });
    if (c) return c;
  }
  return null;
}
const FREE_MAIL = /^(gmail|yahoo|hotmail|outlook|rediffmail|icloud|live|proton|protonmail|ymail|aol)\./i;
/** the company already in the CRM for a work email: a colleague's company, or the one with that website */
async function companyByDomain(email) {
  const dom = String(email || '').split('@')[1]?.toLowerCase();
  if (!dom || FREE_MAIL.test(dom)) return null;
  const mate = await Contact.findOne({ email: new RegExp(`@${esc(dom)}$`, 'i'), companyId: { $ne: null } }).select('companyId').lean();
  if (mate) {
    const c = await Company.findById(mate.companyId);
    if (c) return c;
  }
  return Company.findOne({ website: new RegExp(`(^|[/.])${esc(dom)}(/|$)`, 'i') });
}
function stageChange(c, stage, mode = 'forward') {
  if (!STAGES.includes(stage) || c.stage === stage) return false;
  if (['account', 'old_client'].includes(c.stage) && !['account', 'old_client'].includes(stage)) return false; // an account never goes back
  if (mode === 'forward' && !(STAGE_RANK[stage] > STAGE_RANK[c.stage])) return false;
  c.stage = stage;
  return true;
}
async function latestDeal(companyId) {
  const { Deal } = await import('../lifecycle.js');
  return Deal.findOne({ company: companyId }).sort({ createdAt: -1 });
}
async function ensureDeal(t, c, title) {
  const { Deal } = await import('../lifecycle.js');
  let d = await latestDeal(c._id);
  if (!d) {
    d = await Deal.create({ company: c._id, title: title || c.name, step: 'execution', timeline: [{ by: 'Import', text: 'Brought in from the old sheet / invoice folder' }] });
    await t.created(d);
  }
  return d;
}
async function storeFile(t, ownerId, rel) {
  const full = path.resolve(IMPORT_DIR, rel);
  if (!full.startsWith(IMPORT_DIR + path.sep)) throw new Error(`Bad file path ${rel}`);
  const name = path.basename(full);
  const buf = await lighterImage(await fs.readFile(full), name);
  const stored = `${crypto.randomBytes(16).toString('hex')}${path.extname(name).toLowerCase()}`;
  const ext = path.extname(name).toLowerCase();
  const type = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }[ext] || 'application/octet-stream';
  await putFile(`files/${stored}`, buf, type);
  const f = await HrFile.create({ owner: ownerId, name, type, size: buf.length, path: stored, uploadedBy: 'Import' });
  await t.created(f);
  return { id: String(f._id), name, size: buf.length, type };
}

/** stage (set or forward), owner (if empty) and notes of a company, from a person's row */
async function companyBits(t, c, s, run) {
  await t.before(c);
  let changed = false;
  if (s.companyStage && stageChange(c, s.companyStage, s.companyStageMode || 'forward')) {
    changed = true;
    run.counts.stagesChanged = (run.counts.stagesChanged || 0) + 1;
  }
  if (s.companyOwner && blank(c.owner)) (c.owner = s.companyOwner), (changed = true);
  if (s.companyNotes) {
    const n = appendNote(c.notes, s.companyNotes);
    if (n !== c.notes) (c.notes = n), (changed = true);
  }
  if (changed) await c.save();
}

/* ---------------- the steps ---------------- */
const STEPS = {
  /** a company: find (or create), stage, notes, owner, team tasks, Bill To, a deal for an account */
  async company(t, s, run) {
    let c = await findCompany(s.match);
    if (!c) {
      if (!s.create) return run.report.push(`Company not found: ${s.match?.name}`);
      const name = str(s.create.name || s.match.name, 200);
      c = await Company.create({ name, key: companyKey(name), stage: STAGES.includes(s.create.stage) ? s.create.stage : 'cold', source: s.source || 'Import', website: s.create.website || '', industry: s.create.industry || '', location: s.create.location || '' });
      await t.created(c);
      run.counts.companiesCreated = (run.counts.companiesCreated || 0) + 1;
    } else await t.before(c);
    let changed = false;
    if (s.stage && stageChange(c, s.stage, s.stageMode)) {
      changed = true;
      run.counts.stagesChanged = (run.counts.stagesChanged || 0) + 1;
    }
    if (s.notes) {
      const n = appendNote(c.notes, s.notes);
      if (n !== c.notes) (c.notes = n), (changed = true);
    }
    if (s.owner && blank(c.owner)) (c.owner = s.owner), (changed = true);
    for (const k of ['website', 'industry', 'location', 'linkedin']) if (s[k] && blank(c[k])) (c[k] = s[k]), (changed = true);
    for (const task of s.tasks || []) {
      if (!task.task || c.tasks.some((x) => x.member === task.member && x.task === task.task)) continue;
      c.tasks.push({ member: task.member, task: str(task.task, 2000), done: false });
      changed = true;
    }
    if (s.billing) {
      c.billing = c.billing || {};
      for (const k of ['legalName', 'address', 'gst']) if (s.billing[k] && blank(c.billing[k])) (c.billing[k] = s.billing[k]), (changed = true);
    }
    if (changed) await c.save();
    if (['account', 'old_client'].includes(c.stage) && s.deal) await ensureDeal(t, c, s.deal);
  },

  /** a person: find by email / LinkedIn / name at the company; only empty details are filled; else created */
  async contact(t, s, run) {
    const m = s.match || {};
    const email = validEmail(m.email);
    let p = email ? await Contact.findOne({ email }) : null;
    const li = liKey(m.linkedin);
    if (!p && li.includes('/in/')) p = await Contact.findOne({ linkedin: new RegExp(`${esc(li.replace(/^linkedin\.com/, ''))}/?$`, 'i') });
    if (!p && m.name) p = await Contact.findOne({ name: new RegExp(`^${esc(m.name.trim())}$`, 'i'), company: new RegExp(`^${esc(String(m.company || '').trim())}$`, 'i') });
    const set = s.set || {};
    if (!p && !email && s.orCompany && m.name) {
      const c = await findCompany({ name: m.name });
      if (c) return companyBits(t, c, s, run);
    }
    if (p) {
      await t.before(p);
      let changed = false;
      for (const k of INFO) if (set[k] && blank(p[k])) (p[k] = str(set[k], 500)), (changed = true);
      if (email && blank(p.email)) {
        if (!(await Contact.exists({ email }))) (p.email = email), (changed = true);
      }
      const have = new Set((p.fields || []).map((f) => String(f.k).toLowerCase()));
      const add = (s.fields || []).filter((f) => f.v && !have.has(String(f.k).toLowerCase()));
      if (add.length) (p.fields = [...(p.fields || []), ...add]), (changed = true);
      if (s.notes) {
        const n = appendNote(p.notes, s.notes);
        if (n !== p.notes) (p.notes = n), (changed = true);
      }
      if (s.outcome && !p.outcome) (p.outcome = s.outcome), (p.outcomeReason = s.outcomeReason || 'From the old sheet'), (p.outcomeAt = new Date()), (changed = true);
      if (s.status && statusRank(s.status) > statusRank(p.status)) (p.status = s.status), (changed = true);
      if (changed) {
        await p.save();
        run.counts.contactsUpdated = (run.counts.contactsUpdated || 0) + 1;
      } else run.counts.contactsSame = (run.counts.contactsSame || 0) + 1;
    } else {
      if (!set.name && !email && !set.company) return;
      let status = s.status || 'new';
      if (email) {
        const mem = await Suppression.findOne({ email }).lean();
        if (mem && statusRank(mem.reason) > statusRank(status)) status = mem.reason;
      }
      p = new Contact({ ...Object.fromEntries(INFO.filter((k) => set[k]).map((k) => [k, str(set[k], 500)])), ...(email ? { email } : {}), fields: s.fields || [], notes: s.notes || '', status, source: s.source || 'Import', batch: s.batch || 'Import', ...(s.outcome ? { outcome: s.outcome, outcomeReason: s.outcomeReason || 'From the old sheet', outcomeAt: new Date() } : {}) });
      await p.save();
      await t.created(p);
      run.counts.contactsCreated = (run.counts.contactsCreated || 0) + 1;
    }
    // their company: linked (created if new), its stage only moves forward
    const cname = s.company?.name || p.company;
    if (cname) {
      let c = await findCompany({ name: cname, aliases: s.company?.aliases });
      if (!c) c = await companyByDomain(p.email);
      if (!c) {
        c = await Company.create({ name: str(cname, 200), key: companyKey(cname), stage: STAGES.includes(s.company?.stage) ? s.company.stage : 'cold', source: s.source || 'Import', website: set.website || '', industry: set.industry || '', location: set.location || '' });
        await t.created(c);
        run.counts.companiesCreated = (run.counts.companiesCreated || 0) + 1;
      } else {
        const wantStage = s.company?.stage && stageChange({ stage: c.stage }, s.company.stage, 'forward');
        const fill = ['website', 'industry', 'location'].filter((k) => set[k] && blank(c[k]));
        if (wantStage || fill.length) {
          await t.before(c);
          if (wantStage) {
            stageChange(c, s.company.stage, 'forward');
            run.counts.stagesChanged = (run.counts.stagesChanged || 0) + 1;
          }
          for (const k of fill) c[k] = set[k];
          await c.save();
        }
      }
      if (!p.companyId) {
        await t.before(p);
        p.companyId = c._id;
        if (blank(p.company)) p.company = c.name;
        await p.save();
      }
    }
    // Opportunity sheet: the company's stage / owner / notes
    if (s.companyStage || s.companyOwner || s.companyNotes) {
      const c = p.companyId ? await Company.findById(p.companyId) : null;
      if (c) await companyBits(t, c, s, run);
      else run.report.push(`${p.name || p.email}: no company, so its stage (${s.companyStage || '-'}) and notes could not be set`);
    }
  },

  /** a bill (estimate) made outside the CRM, with its file */
  async bill(t, s, run) {
    const c = await findCompany(s.company);
    if (!c) return run.report.push(`Bill ${s.number}: company not found (${s.company?.name})`);
    const number = str(s.number, 40).toUpperCase();
    const same = await ClientDoc.findOne({ kind: 'estimate', number: new RegExp(`^${esc(number)}$`, 'i') });
    if (same) {
      if (String(same.company) !== String(c._id)) return run.report.push(`Bill ${number} is already in the CRM for another company — not added for ${c.name}`);
      // already there: only its file is added (if it has none)
      if (s.file && !same.file?.id) {
        await t.before(same);
        same.file = await storeFile(t, c._id, s.file);
        await same.save();
      }
      run.counts.billsAlreadyThere = (run.counts.billsAlreadyThere || 0) + 1;
      return;
    }
    const tot = s.items?.length ? estimateTotals({ items: s.items, gstRate: s.gstRate ?? 18 }) : { items: [], subtotal: s.subtotal || s.total, gstRate: 0, gst: 0, total: s.total };
    const m = number.match(/^(.*?)(\d{2}-\d{2})-(\d+)$/);
    if (m) {
      const counter = await mongoose.model('DocCounter').findById(`${m[1]}-${m[2]}`);
      if (counter) await t.before(counter);
      else run.newCounters = [...(run.newCounters || []), `${m[1]}-${m[2]}`];
    }
    const d = new ClientDoc({ company: c._id, kind: 'estimate', status: 'outside', number, estimate: { title: str(s.title, 120), date: s.date, billTo: s.billTo || {}, noGst: Boolean(s.noGst), ...tot }, outside: { note: str(s.note, 500), by: 'Import', at: new Date() }, by: 'Import' });
    if (s.file) d.file = await storeFile(t, c._id, s.file);
    await d.save();
    await t.created(d);
    if (m) await claimEstimateNumber(number);
    run.counts.billsAdded = (run.counts.billsAdded || 0) + 1;
    // the deal of an account follows its bills
    const deal = await latestDeal(c._id);
    if (deal) {
      await t.before(deal);
      const { syncDeal } = await import('./documents.js');
      await syncDeal(c._id);
    }
  },

  /** a signed agreement made outside the CRM */
  async agreement(t, s, run) {
    const c = await findCompany(s.company);
    if (!c) return run.report.push(`Agreement: company not found (${s.company?.name})`);
    if (await ClientDoc.exists({ company: c._id, kind: 'agreement', status: { $ne: 'replaced' } })) return run.report.push(`${c.name}: an agreement is already in the CRM — the signed copy is added to its deal instead`);
    const d = new ClientDoc({ company: c._id, kind: 'agreement', status: 'outside', fields: {}, ...(s.signedBy ? { accepted: { name: s.signedBy, at: s.signedOn ? new Date(`${s.signedOn}T12:00:00+05:30`) : new Date() } } : {}), outside: { note: str(s.note, 500), by: 'Import', at: new Date() }, by: 'Import' });
    if (s.file) d.signedFile = await storeFile(t, c._id, s.file);
    await d.save();
    await t.created(d);
    run.counts.agreementsAdded = (run.counts.agreementsAdded || 0) + 1;
  },

  /** a file on the account's deal: tax invoice, PO, GST certificate, PAN … */
  async dealDoc(t, s, run) {
    const c = await findCompany(s.company);
    if (!c) return run.report.push(`${s.name}: company not found (${s.company?.name})`);
    if (!['account', 'old_client'].includes(c.stage)) return run.report.push(`${s.name}: ${c.name} is not an account, so it has no deal`);
    const deal = await ensureDeal(t, c);
    if (deal.documents.some((x) => x.name === s.name && (x.number || '') === (s.number || ''))) {
      run.counts.docsAlreadyThere = (run.counts.docsAlreadyThere || 0) + 1;
      return;
    }
    await t.before(deal);
    const file = s.file ? await storeFile(t, deal._id, s.file) : undefined;
    deal.documents.push({ kind: s.kind || 'other', name: str(s.name, 200), number: str(s.number, 60), amount: Math.round(Number(s.amount) || 0), file, note: str(s.note, 1000), by: 'Import' });
    await deal.save();
    run.counts.dealDocsAdded = (run.counts.dealDocsAdded || 0) + 1;
  },
};

/* ---------------- an account row (old "Accounts" tab: one row per campaign / bill / invoice) ---------------- */
const keyNo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** GOV2627-0017, GOV2627-017 and GOV26-27-017 are the same invoice */
const invKey = (v) => {
  const m = String(v || '').toUpperCase().replace(/\s/g, '').match(/^([A-Z]+)(\d{2})-?(\d{2})-0*(\d+)$/);
  return m ? `${m[1]}${m[2]}${m[3]}-${Number(m[4])}` : keyNo(v);
};
const NOT_A_PO = /^(not provided|no po( raised)?|none|na|n\/a|-)$/i;
const rupee = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

async function accountRow(t, s, run) {
  const c = await findCompany(s.company);
  if (!c) return run.report.push(`Row ${s.row}: company not found (${s.company?.name})`);
  const tag = `Row ${s.row} (${c.name}${s.campaign ? ` · ${s.campaign}` : ''})`;
  const over = new Set(s.override || []); // what the sheet changes even when the CRM already has a value
  const counts = run.counts;
  const bump = (k) => (counts[k] = (counts[k] || 0) + 1);

  // the company: brand, Bill To (legal name, GST), campaign
  {
    let changed = false;
    await t.before(c);
    if (s.brand && (blank(c.brand) || over.has('brand')) && c.brand !== s.brand) (c.brand = s.brand), (changed = true);
    c.billing = c.billing || {};
    if (s.legalName && (blank(c.billing.legalName) || over.has('legalName')) && c.billing.legalName !== s.legalName) (c.billing.legalName = s.legalName), (changed = true);
    if (s.gst && (blank(c.billing.gst) || over.has('gst')) && c.billing.gst !== s.gst) (c.billing.gst = s.gst), (changed = true);
    else if (s.gst && c.billing.gst && c.billing.gst !== s.gst) run.report.push(`${tag}: GST in the CRM (${c.billing.gst}) differs from the sheet (${s.gst}) — kept the CRM's`);
    if (s.companyCampaign && blank(c.campaign)) (c.campaign = s.companyCampaign), (changed = true);
    if (changed) {
      await c.save();
      bump('companiesUpdated');
    }
  }

  // the SPOC: found by email (else created) and linked to this company; only empty details are filled
  if (s.spoc?.email || s.spoc?.name) {
    await STEPS.contact(t, { match: { email: s.spoc.email, name: s.spoc.name, company: c.name }, set: { name: s.spoc.name, phone: s.spoc.phone, company: c.name }, company: { name: c.name }, source: 'Accounts sheet', batch: 'Accounts sheet', status: 'replied' }, run);
    let p = s.spoc.email ? await Contact.findOne({ email: validEmail(s.spoc.email) }) : null;
    if (!p && s.spoc.name) {
      // the same person saved with another email: keep the CRM's email, note the sheet's one on them
      p = await Contact.findOne({ companyId: c._id, name: new RegExp(`^${esc(s.spoc.name.trim())}$`, 'i') });
      if (p && s.spoc.email && !String(p.notes || '').toLowerCase().includes(s.spoc.email.toLowerCase())) {
        await t.before(p);
        p.notes = appendNote(p.notes, `[Email in the Accounts sheet: ${s.spoc.email}]`);
        await p.save();
        run.report.push(`${tag}: ${p.name} has another email in the CRM — kept it, the sheet's email is noted on them`);
      }
    }
    if (p && String(p.companyId || '') !== String(c._id)) {
      await t.before(p);
      p.companyId = c._id;
      p.company = c.name;
      await p.save();
    }
  }

  // the person of this campaign (shown per row in the team sheet's Accounts tab)
  const spocEmail = validEmail(String(s.spoc?.email || '').replace(/\s/g, '')) || '';
  // the estimate (bill): its campaign details; added if the CRM does not have it
  if (s.estimate?.number) {
    const number = str(s.estimate.number, 40).toUpperCase();
    let d = await ClientDoc.findOne({ kind: 'estimate', number: new RegExp(`^${esc(number)}$`, 'i') });
    if (d && String(d.company) !== String(c._id)) {
      run.report.push(`${tag}: estimate ${number} belongs to another company in the CRM — left as it is`);
      d = null;
    } else if (!d) {
      await STEPS.bill(t, { company: { id: String(c._id) }, number, title: s.estimate.title, date: s.estimate.date, subtotal: s.estimate.subtotal, total: s.estimate.total, items: s.estimate.subtotal ? [{ kind: 'campaign', desc: s.estimate.title || s.campaign || 'Campaign', qty: 1, rate: s.estimate.subtotal }] : [], gstRate: s.estimate.gstRate ?? 18, billTo: { name: c.billing?.legalName || c.name, gst: c.billing?.gst || '' }, note: 'From the Accounts sheet' }, run);
      d = await ClientDoc.findOne({ kind: 'estimate', number: new RegExp(`^${esc(number)}$`, 'i') });
    }
    if (d) {
      const f = { ...(d.fields || {}) };
      let changed = false;
      for (const [k, v] of [['spoc', spocEmail], ['campaign', s.campaign], ['campaignType', s.campaignType], ['po', s.po && !NOT_A_PO.test(s.po) ? s.po : ''], ['poLink', s.poLink], ['sheetStatus', s.status]]) {
        if (v && (blank(f[k]) || over.has(k)) && f[k] !== v) (f[k] = v), (changed = true);
      }
      // the date and description of the bill (the date from the sheet when it differs)
      if (s.estimate.date && d.estimate?.date !== s.estimate.date && (blank(d.estimate?.date) || over.has('estimateDate'))) {
        await t.before(d);
        if (!blank(d.estimate?.date)) run.report.push(`${tag}: estimate ${number} date changed from ${d.estimate.date} to ${s.estimate.date} (as in the sheet)`);
        d.estimate.date = s.estimate.date;
        d.markModified('estimate');
        changed = true;
      }
      if (s.estimate.title && blank(d.estimate?.title)) {
        await t.before(d);
        d.estimate.title = str(s.estimate.title, 120);
        d.markModified('estimate');
        changed = true;
      }
      // the amount on the bill, when the sheet is to win (bills made in the CRM keep their lines)
      if (over.has('estimateAmount') && s.estimate.subtotal && d.estimate?.subtotal !== s.estimate.subtotal) {
        await t.before(d);
        const before = d.estimate.subtotal;
        const rate = d.estimate.noGst ? 0 : d.estimate.gstRate ?? 18;
        const items = d.estimate.items?.length === 1 ? [{ ...(d.estimate.items[0].toObject?.() || d.estimate.items[0]), qty: 1, rate: s.estimate.subtotal, amount: s.estimate.subtotal }] : [{ kind: 'campaign', desc: d.estimate.title || s.campaign || 'Campaign', qty: 1, rate: s.estimate.subtotal, amount: s.estimate.subtotal }];
        Object.assign(d.estimate, estimateTotals({ items, gstRate: rate }));
        d.markModified('estimate');
        run.report.push(`${tag}: estimate ${number} amount changed from ${rupee(before)} to ${rupee(s.estimate.subtotal)} (as in the sheet)`);
        changed = true;
      }
      if (changed) {
        await t.before(d);
        d.fields = f;
        d.markModified('fields');
        await d.save();
        bump('estimatesUpdated');
      }
    }
  }

  // the deal of the account: its PO, invoice and payment
  if (!s.po && !s.invoice?.number && !s.received) return;
  if (!['account', 'old_client'].includes(c.stage)) return run.report.push(`${tag}: ${c.name} is not an account, so its PO / invoice / payment were not added`);
  const deal = await ensureDeal(t, c, c.name);
  await t.before(deal);
  let dealChanged = false;

  if (!s.estimate?.number && (s.estimateNoNumber?.basic || s.estimateNoNumber?.date)) {
    const e = s.estimateNoNumber;
    const have = deal.documents.find((x) => x.kind === 'estimate' && !x.number && String(x.campaign || '').toLowerCase() === String(s.campaign || '').toLowerCase());
    if (have && spocEmail && blank(have.spoc)) (have.spoc = spocEmail), (dealChanged = true);
    if (!have) {
      deal.documents.push({ kind: 'estimate', name: `Estimate – ${s.campaign || 'campaign'}`, number: '', amount: Math.round(e.total || 0), basic: e.basic || 0, gst: e.gst || 0, date: e.date || '', campaign: s.campaign || '', campaignType: s.campaignType || '', description: str(s.description, 500), status: s.status || '', spoc: spocEmail, note: 'From the Accounts sheet (no estimate number in the sheet)', by: 'Import' });
      dealChanged = true;
      bump('estimatesNoNumberAdded');
    }
  }

  if (s.po && !NOT_A_PO.test(s.po)) {
    const have = deal.documents.find((x) => x.kind === 'po' && keyNo(x.number) && keyNo(x.number).endsWith(keyNo(s.po).replace(/^PO/, '')));
    if (!have) {
      deal.documents.push({ kind: 'po', name: `PO ${s.po}`, number: str(s.po, 60), link: s.poLink || '', campaign: s.campaign || '', spoc: spocEmail, status: s.invoice?.number ? '' : s.status || '', note: 'From the Accounts sheet', by: 'Import' });
      dealChanged = true;
      bump('posAdded');
    } else {
      if (s.poLink && blank(have.link)) (have.link = s.poLink), (dealChanged = true);
      if (s.campaign && blank(have.campaign)) (have.campaign = s.campaign), (dealChanged = true);
      if (spocEmail && blank(have.spoc)) (have.spoc = spocEmail), (dealChanged = true);
      if (s.campaignType && blank(have.campaignType)) (have.campaignType = s.campaignType), (dealChanged = true);
      // no invoice yet for this campaign: its status (e.g. "Invoice to be raised") stays on the PO
      if (!s.invoice?.number && s.status && blank(have.status)) (have.status = s.status), (dealChanged = true);
    }
  }

  let inv = null;
  if (s.invoice?.number) {
    inv = deal.documents.find((x) => /^invoice/.test(x.kind) && invKey(x.number) === invKey(s.invoice.number));
    const v = s.invoice;
    const total = Math.round((Number(v.basic) || 0) + (Number(v.gst) || 0));
    if (!inv) {
      deal.documents.push({ kind: /advance/i.test(s.status || '') ? 'invoice_advance' : 'invoice_final', name: `Invoice ${v.number}`, number: str(v.number, 60), amount: total, date: v.date || '', client: c.billing?.legalName || c.name, basic: v.basic || 0, gst: v.gst || 0, tdsRate: v.tdsRate || '', status: s.status || '', remarks: s.remarks || '', link: v.link || '', campaign: s.campaign || '', campaignType: s.campaignType || '', description: s.estimate?.number ? '' : str(s.description, 500), spoc: spocEmail, note: 'From the Accounts sheet', by: 'Import' });
      inv = deal.documents[deal.documents.length - 1];
      dealChanged = true;
      bump('invoicesAdded');
    } else {
      let filled = false;
      // TDS kept as a fraction by an older import ("0.02") is the same as "2%"
      const frac = String(inv.tdsRate || '').match(/^0?\.(\d+)$/);
      if (frac) (inv.tdsRate = `${Math.round(Number(`0.${frac[1]}`) * 10000) / 100}%`), (filled = true);
      if (v.date && inv.date && inv.date !== v.date && over.has('invoiceDate')) {
        run.report.push(`${tag}: invoice ${inv.number} date changed from ${inv.date} to ${v.date} (as in the sheet)`);
        inv.date = v.date;
        filled = true;
      }
      for (const [k, val] of [['spoc', spocEmail], ['date', v.date], ['basic', v.basic], ['gst', v.gst], ['tdsRate', v.tdsRate], ['status', s.status], ['link', v.link], ['campaign', s.campaign], ['campaignType', s.campaignType], ['description', s.estimate?.number ? '' : str(s.description, 500)], ['amount', total]]) {
        if (val && (blank(inv[k]) || inv[k] === 0 || over.has(`invoice.${k}`)) && inv[k] !== val) (inv[k] = val), (filled = true);
      }
      // the sheet's remark is added to what the invoice already says
      if (s.remarks && !String(inv.remarks || '').toLowerCase().includes(s.remarks.toLowerCase())) (inv.remarks = inv.remarks ? `${inv.remarks} · ${s.remarks}` : s.remarks), (filled = true);
      if (filled) (dealChanged = true), bump('invoicesFilled');
    }
  }

  if (s.received) {
    const r = s.received;
    // a payment already on the deal counts for one row only (two invoices can have the same amount)
    run._claimed = run._claimed || new Set();
    const free = (p) => !run._claimed.has(String(p._id));
    const same = deal.payments.find((p) => free(p) && s.invoice?.number && invKey(String(p.reference || '').replace(/^Invoice\s+/i, '').split(' ')[0]) === invKey(s.invoice.number)) || deal.payments.find((p) => free(p) && Math.abs((Number(p.amount) || 0) - r.amount) < 1);
    if (same) run._claimed.add(String(same._id));
    if (same || s.paymentAlreadyIn) bump('paymentsAlreadyThere');
    else {
      const tds = r.tdsRate && r.tdsBase ? Math.round((r.tdsBase * r.tdsRate) / 100) : 0;
      deal.payments.push({ kind: r.kind, amount: Math.round(r.amount), ...(tds ? { tds, tdsRate: r.tdsRate, tdsBase: r.tdsBase } : {}), date: r.date, reference: str(`${s.invoice?.number ? `Invoice ${s.invoice.number} · ` : ''}${r.note || 'from the Accounts sheet'}`, 120), by: 'Import' });
      run._claimed.add(String(deal.payments[deal.payments.length - 1]._id)); // this one is used up too
      deal.timeline.push({ by: 'Import', text: `Payment of ${rupee(r.amount)} received${tds ? ` + TDS ${rupee(tds)} (${r.tdsRate}%)` : ''} — from the Accounts sheet` });
      dealChanged = true;
      bump('paymentsAdded');
    }
  }
  if (dealChanged) await deal.save();
}

/** everything on one company's deal (invoices, POs, payments, files) moved to another company's deal (the same client twice) */
async function moveDeal(t, s, run) {
  const from = await findCompany(s.from);
  const to = await findCompany(s.to);
  if (!from || !to) return run.report.push(`Move: company not found (${!from ? s.from?.name : s.to?.name})`);
  const src = await latestDeal(from._id);
  if (!src || (!src.documents.length && !src.payments.length)) return run.report.push(`Move: nothing on ${from.name}'s deal to move`);
  const dst = await ensureDeal(t, to, to.name);
  await t.before(src);
  await t.before(dst);
  let moved = 0;
  for (const x of src.documents) {
    if (dst.documents.some((y) => y.kind === x.kind && keyNo(y.number) && keyNo(y.number) === keyNo(x.number))) continue;
    dst.documents.push({ ...(x.toObject ? x.toObject() : x), _id: undefined });
    moved++;
  }
  for (const p of src.payments) dst.payments.push({ ...(p.toObject ? p.toObject() : p), _id: undefined });
  dst.timeline.push({ by: 'Import', text: `${moved} document(s) and ${src.payments.length} payment(s) moved here from ${from.name} (the same client)` });
  src.documents = [];
  src.payments = [];
  src.timeline.push({ by: 'Import', text: `Everything moved to ${to.name} (the same client)` });
  await dst.save();
  await src.save();
  await t.before(from);
  from.notes = appendNote(from.notes, `[Merged into ${to.name}: its invoices and payments are on ${to.name}'s account now]`);
  await from.save();
  run.counts.documentsMoved = (run.counts.documentsMoved || 0) + moved;
}
STEPS.accountRow = accountRow;
STEPS.moveDeal = moveDeal;

/* ---------------- a row as the team would type it in the Team Sheet ---------------- */
// { type: 'sheetRow', tab, id, values, company: { name } } — only the cells that should change, in the sheet's column
// names. It goes through the same code as a person editing the sheet (same checks, same status moves), and everything it
// touches is remembered for undo: the person, their company, meetings, scheduled emails, LinkedIn board card, Needs you
// items, lifecycle tasks, the account's deal and bills, the suppression list.
const WATCH = {
  contact: ['Contact:_id', 'Meeting:contact', 'ScheduledEmail:contact', 'LinkedinLead:contact', 'Action:contact', 'Enrollment:contact'],
  company: ['Company:_id', 'Contact:companyId', 'Meeting:company', 'HrTask:company', 'Deal:company', 'ClientDoc:company', 'Action:company'],
};
const modelOf = (n) => {
  try {
    return mongoose.model(n);
  } catch {
    return null;
  }
};
async function snapshot(scope) {
  const out = new Map();
  const add = async (spec, val) => {
    const [m, f] = spec.split(':');
    const M = modelOf(m);
    if (!M || !val) return;
    for (const d of await M.collection.find({ [f]: val }).toArray()) out.set(`${m}:${d._id}`, d);
  };
  for (const id of scope.contacts) for (const s of WATCH.contact) await add(s, id);
  for (const id of scope.companies) for (const s of WATCH.company) await add(s, id);
  for (const e of scope.emails) {
    await add('Suppression:email', e);
    await add('Contact:email', e);
  }
  return out;
}
const oid = (v) => (mongoose.isValidObjectId(v) ? new mongoose.Types.ObjectId(String(v)) : null);
async function sheetRow(t, s, run) {
  const { applySheetRow } = await import('./sheet-sync.js');
  const tab = String(s.tab || '');
  const values = s.values || {};
  // what this row can touch, before and after
  const scope = { contacts: new Set(), companies: new Set(), emails: new Set() };
  const addContact = async (id) => {
    const p = id ? await Contact.findById(id).select('companyId email').lean() : null;
    if (!p) return;
    scope.contacts.add(String(p._id));
    if (p.companyId) scope.companies.add(String(p.companyId));
    if (p.email) scope.emails.add(p.email);
  };
  const [kind, idv] = String(s.id || '').split(':');
  if (kind === 'p') await addContact(idv);
  if (kind === 'a') scope.companies.add(String(s.id).split(':')[1]);
  for (const k of ['Email', 'Email ID']) {
    const e = validEmail(String(values[k] || '').split(/[,\s;]+/)[0]);
    if (e) {
      scope.emails.add(e);
      const p = await Contact.findOne({ email: e }).select('_id').lean();
      if (p) await addContact(p._id);
    }
  }
  const cname = values.Company || values['Brand name'] || values['Brand Name'] || s.company?.name;
  if (cname) {
    const c = await findCompany({ name: cname });
    if (c) scope.companies.add(String(c._id));
  }
  const ids = (set) => [...set].map(oid).filter(Boolean);
  const before = await snapshot({ contacts: ids(scope.contacts), companies: ids(scope.companies), emails: [...scope.emails] });
  const startedAt = new Date(Date.now() - 1000);

  // parentId: a new X.1 row is a referral of that person (same as typing 5.1 under row 5)
  const done = await applySheetRow(tab, { id: s.id || '', cells: !!s.id, values, editedAt: new Date().toISOString(), ...(s.parentId ? { parentId: s.parentId } : {}) });

  // after: the same scope, plus whoever / whatever the row made or moved to
  const pid = String(done.id || '').startsWith('p:') ? String(done.id).slice(2) : '';
  if (pid) await addContact(pid);
  for (const e of [...scope.emails]) {
    const p = await Contact.findOne({ email: e }).select('_id').lean();
    if (p) await addContact(p._id);
  }
  const after = await snapshot({ contacts: ids(scope.contacts), companies: ids(scope.companies), emails: [...scope.emails] });
  let touched = 0;
  for (const [k, doc] of after) {
    const [m] = k.split(':');
    const old = before.get(k);
    if (t.seen.has(k)) {
      // already remembered by an earlier step of this run (its first copy is the one to go back to)
      if (old && JSON.stringify(old) !== JSON.stringify(doc)) touched++;
      continue;
    }
    if (!old) {
      // new now (made by this row), or part of a company / person that only came into view now
      const made = doc.createdAt ? new Date(doc.createdAt) >= startedAt : false;
      if (!made) continue;
      t.seen.add(k);
      await ImportChange.create({ run: run._id, model: m, docId: doc._id, op: 'create' });
      touched++;
    } else if (JSON.stringify(old) !== JSON.stringify(doc)) {
      t.seen.add(k);
      await ImportChange.create({ run: run._id, model: m, docId: doc._id, op: 'update', before: old });
      touched++;
    }
  }
  const label = s.label || `${tab} ${s.id || 'new row'}`;
  run.counts.rows = (run.counts.rows || 0) + 1;
  if (done.skip) return run.report.push(`${label}: not done — ${done.skip}`);
  if (done.made) run.counts.contactsCreated = (run.counts.contactsCreated || 0) + 1;
  if (done.changed) run.counts.rowsChanged = (run.counts.rowsChanged || 0) + 1;
  else run.counts.rowsSame = (run.counts.rowsSame || 0) + 1;
  if (done.note) run.report.push(`${label}: ${String(done.note).replace(/\n/g, ' · ')}${done.bad?.length ? ` [${done.bad.join(', ')}]` : ''}`);
  if (!touched && done.changed) run.report.push(`${label}: changed, but nothing was recorded for undo`);
}
STEPS.sheetRow = sheetRow;

// { type: 'moveMeeting', from: 'p:<id>', toName, label } — the meeting was with a colleague of the same company
// (two people on one shared email were one person in the CRM): it moves to that colleague. Undo puts it back.
STEPS.moveMeeting = async (t, s, run) => {
  const { Meeting } = await import('../actions.js');
  const fromId = String(s.from || '').replace(/^p:/, '');
  const from = mongoose.isValidObjectId(fromId) ? await Contact.findById(fromId) : null;
  const to = from?.companyId ? await Contact.findOne({ companyId: from.companyId, name: String(s.toName || '') }) : null;
  const label = s.label || `Meeting to ${s.toName}`;
  if (!from || !to) return run.report.push(`${label}: not done — ${!from ? 'first person' : `${s.toName} at ${from.company}`} not found`);
  const ms = await Meeting.find({ contact: from._id });
  for (const m of ms) {
    const k = `Meeting:${m._id}`;
    if (!t.seen.has(k)) {
      t.seen.add(k);
      await ImportChange.create({ run: run._id, model: 'Meeting', docId: m._id, op: 'update', before: await Meeting.collection.findOne({ _id: m._id }) });
    }
    m.contact = to._id;
    await m.save();
  }
  run.counts.meetingsMoved = (run.counts.meetingsMoved || 0) + ms.length;
  if (!ms.length) run.report.push(`${label}: ${from.name} had no meeting`);
};

async function runSteps(run, steps) {
  const t = new Tracker(run);
  run.total = steps.length;
  run.done = 0;
  // steps about the same company (or person) stay in one lane, in order; lanes run side by side, so a big sheet is quick
  const lanes = new Map();
  for (const s of steps) {
    const k = companyKey(s.company?.name || s.set?.company || s.match?.company || s.match?.name || '') || String(s.match?.email || s.number || Math.random());
    if (!lanes.has(k)) lanes.set(k, []);
    lanes.get(k).push(s);
  }
  const queue = [...lanes.values()];
  let saving = Promise.resolve();
  const work = async () => {
    for (let lane = queue.shift(); lane; lane = queue.shift()) {
      for (const s of lane) {
        try {
          if (!STEPS[s.type]) throw new Error(`Unknown step ${s.type}`);
          await STEPS[s.type](t, s, run);
        } catch (e) {
          run.report.push(`${s.type} ${JSON.stringify(s.match || s.company || s.number || '').slice(0, 120)}: ${e.message}`);
        }
        run.done++;
        if (run.done % 25 === 0) {
          run.markModified('counts');
          saving = saving.then(() => run.save()).catch(() => {});
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 12 }, work));
  await saving;
  run.status = 'done';
  run.markModified('counts');
  await run.save();
}

/** put everything a run touched back as it was */
async function undoRun(run, by) {
  run.status = 'undoing';
  await run.save();
  const changes = await ImportChange.find({ run: run._id }).sort({ createdAt: -1, _id: -1 }).lean();
  const createdContacts = changes.filter((c) => c.op === 'create' && c.model === 'Contact').map((c) => c.docId);
  let n = 0;
  for (const ch of changes) {
    if (++n % 50 === 0) await ImportRun.updateOne({ _id: run._id }, { $set: { updatedAt: new Date() } });
    const M = mongoose.model(ch.model);
    if (ch.op === 'create') {
      if (ch.model === 'HrFile') {
        const f = await M.findById(ch.docId).lean();
        if (f?.path) await deleteFile(`files/${path.basename(f.path)}`);
      }
      await M.deleteOne({ _id: ch.docId });
    } else await M.collection.replaceOne({ _id: ch.docId }, ch.before, { upsert: true });
  }
  // people this run added may have been put on the LinkedIn board by the sheet reader meanwhile
  if (createdContacts.length) await mongoose.model('LinkedinLead').deleteMany({ contact: { $in: createdContacts } }).catch(() => {});
  for (const key of run.newCounters || []) await mongoose.model('DocCounter').deleteOne({ _id: key });
  run.status = 'undone';
  run.undoneAt = new Date();
  run.undoneBy = by;
  await run.save();
}

/** is another import busy? a run that has not moved for 3 minutes was stopped by a server restart */
async function busy() {
  const stale = new Date(Date.now() - 3 * 60 * 1000);
  await ImportRun.updateMany({ status: { $in: ['running', 'undoing'] }, updatedAt: { $lt: stale } }, { status: 'failed', error: 'Stopped because the server restarted. Run the same file again to finish — what is already done is not repeated.' });
  return ImportRun.exists({ status: { $in: ['running', 'undoing'] } });
}

const router = Router();
router.get(
  '/',
  ah(async (_req, res) => res.json(await ImportRun.find().sort({ createdAt: -1 }).limit(30).lean()))
);
// { file: "steps.json", name } — the file is read from the _import folder of the project
router.post(
  '/',
  ah(async (req, res) => {
    const rel = str(req.body?.file, 200);
    const full = path.resolve(IMPORT_DIR, rel);
    if (!rel || !full.startsWith(IMPORT_DIR + path.sep)) throw fail(400, 'Give a file inside the _import folder');
    let steps;
    try {
      steps = JSON.parse(await fs.readFile(full, 'utf8'));
    } catch (e) {
      throw fail(400, `Could not read ${rel}: ${e.message}`);
    }
    if (!Array.isArray(steps)) throw fail(400, 'The file must hold a list of steps');
    if (await busy()) throw fail(409, 'Another import is still running');
    const run = await ImportRun.create({ name: str(req.body?.name, 200) || rel, file: rel, by: req.user || 'admin', total: steps.length, done: 0 });
    runSteps(run, steps).catch(async (e) => {
      run.status = 'failed';
      run.error = e.message;
      await run.save().catch(() => {});
    });
    res.status(201).json(run);
  })
);
router.post(
  '/:id/undo',
  ah(async (req, res) => {
    const run = await ImportRun.findById(checkId(req.params.id));
    if (!run) throw fail(404, 'Import not found');
    if (!['done', 'failed'].includes(run.status)) throw fail(400, run.status === 'undone' ? 'Already undone' : 'Wait until it has finished');
    if (await busy()) throw fail(409, 'Another import is still running');
    undoRun(run, req.user || 'admin').catch(async (e) => {
      run.status = 'failed';
      run.error = `Undo stopped: ${e.message}`;
      await run.save().catch(() => {});
    });
    res.json({ ok: true });
  })
);

export default router;
