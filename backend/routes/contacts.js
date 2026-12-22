import { Router } from 'express';
import mongoose from 'mongoose';
import { Campaign, Company, Contact, EmailLog, Enrollment, Reply, STAGES, Suppression, remember, statusRank, upsertCompany } from '../models.js';
import { cleanFields, mapColumns } from '../sheets.js';
import { config } from '../config.js';
import { fill, parseCc } from '../mail.js';
import { FOLLOW_UPS } from '../templates.js';
import { addWorkingDays, enroll, expectedSendAt, forgetProjection, gapFor, kickFresh, projectQueue, newText, pickEmail, totalSteps, withSignature, markReplied, markUnsubscribed, runQueue, stopAll } from '../worker.js';
import { ManualEmail } from '../actions.js';
import { ah, checkId, fail, str, validEmail } from '../utils.js';
import { joinByDomain } from '../company-tools.js';

const router = Router();
const STATUSES = ['new', 'contacted', 'replied', 'unsubscribed', 'bounced'];
const INFO = ['name', 'company', 'title', 'phone', 'linkedin', 'website', 'industry', 'location', 'signal', 'notes', 'leadDate', 'referredBy'];
const fields = (b = {}) => {
  const blank = (v) => (/^(none|n\/?a|-|null|nil)$/i.test(v) ? '' : v); // "none" in a sheet = empty
  const out = Object.fromEntries(INFO.map((k) => [k, blank(str(b[k], k === 'notes' ? 5000 : 300))]));
  out.customSubject = str(b.subject ?? b.customSubject, 500);
  out.customBody = str(b.body ?? b.customBody, 20000);
  return out;
};
// only the details that were actually given (so an update never wipes data)
const given = (b = {}) => Object.fromEntries(Object.entries(fields(b)).filter(([k, v]) => v && !['customSubject', 'customBody'].includes(k)));

/** link people to their company (created if new); returns how many companies were touched */
async function linkCompanies(rows, stage) {
  const byName = new Map();
  for (const r of rows) if (r.company) (byName.get(r.company) || byName.set(r.company, []).get(r.company)).push(r);
  for (const [name, list] of byName) {
    const first = list[0];
    // the company takes the furthest stage of its people (upsertCompany never moves a stage back)
    const rank = (s) => (STAGES.includes(s) ? STAGES.indexOf(s) : -1);
    const best = list.map((r) => r.pipeline).filter((s) => STAGES.includes(s)).sort((a, b) => rank(b) - rank(a))[0];
    const c = await upsertCompany(name, { website: first.website, industry: first.industry, location: first.location, source: first.batch || '', stage: best || stage || 'cold', sheetFields: list.flatMap((r) => r.fields || []) });
    if (!c) continue;
    const ids = list.map((r) => r._id).filter(Boolean);
    const emails = list.map((r) => r.email).filter(Boolean);
    await Contact.updateMany({ $or: [{ _id: { $in: ids } }, { email: { $in: emails } }] }, { $set: { companyId: c._id } });
  }
  return byName.size;
}
const rowStage = (r, fallback) => (STAGES.includes(String(r?.pipeline || '').trim().toLowerCase()) ? String(r.pipeline).trim().toLowerCase() : fallback);

// the filter behind the list (also used by "select all" bulk actions)
const SEQ = ['running', 'paused', 'none'];
async function listFilter(q0 = {}) {
  const filter = {};
  const q = str(q0.search, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (q) filter.$or = ['name', 'email', 'company', 'title', 'phone', 'location'].map((k) => ({ [k]: new RegExp(q, 'i') }));
  if (mongoose.isValidObjectId(q0.companyId)) filter.companyId = q0.companyId;
  if (STATUSES.includes(q0.status)) filter.status = q0.status;
  if (str(q0.batch)) filter.batch = str(q0.batch);
  // column filters (Contacts table headings)
  const and = [];
  if (q0.phone === 'has') and.push({ phone: /\d{5,}/ });
  if (q0.phone === 'none') and.push({ $or: [{ phone: { $exists: false } }, { phone: { $not: /\d{5,}/ } }] });
  if (q0.linkedin === 'has') and.push({ linkedin: /linkedin\.com/i });
  if (q0.linkedin === 'none') and.push({ $or: [{ linkedin: { $exists: false } }, { linkedin: { $not: /linkedin\.com/i } }] });
  if (q0.emailed === 'never') and.push({ $or: [{ lastContactedAt: { $exists: false } }, { lastContactedAt: null }] });
  if (q0.emailed === '7d') and.push({ lastContactedAt: { $gte: new Date(Date.now() - 7 * 86400000) } });
  if (q0.emailed === '30d') and.push({ lastContactedAt: { $lt: new Date(Date.now() - 30 * 86400000) } });
  if (q0.stage === 'none') and.push({ $or: [{ companyId: { $exists: false } }, { companyId: null }] });
  else if (STAGES.includes(q0.stage)) and.push({ companyId: { $in: await Company.distinct('_id', { stage: q0.stage }) } });
  const col = str(q0.col, 100);
  const colv = str(q0.colv, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (col && colv) and.push({ fields: { $elemMatch: { k: col, v: new RegExp(colv, 'i') } } });
  if (and.length) filter.$and = and;
  if (SEQ.includes(q0.seq)) {
    // running = follow-ups going on, paused = paused by hand, none = not in any running sequence
    const ids = await Enrollment.distinct('contact', { status: 'active', ...(q0.seq === 'paused' ? { paused: true } : q0.seq === 'running' ? { paused: { $ne: true } } : {}) });
    filter._id = q0.seq === 'none' ? { $nin: ids } : { $in: ids };
  }
  return filter;
}

/** follow-up progress for each contact: sent x of y, next date, gap, paused */
async function followUpInfo(contacts) {
  const ids = contacts.map((c) => c._id);
  if (!ids.length) return {};
  const [enrs, msgs] = await Promise.all([
    Enrollment.find({ contact: { $in: ids } }).sort({ createdAt: -1 }).populate('campaign').lean(),
    Contact.find({ _id: { $in: ids } }).select('messages customBody customSubject').lean(),
  ]);
  const own = new Map(msgs.map((m) => [String(m._id), m]));
  const queue = await projectQueue(); // real send dates (daily / hourly limits)
  const out = {};
  for (const e of enrs) {
    const k = String(e.contact);
    // show the running sequence first, else the latest one
    if (out[k] && !(e.status === 'active' && out[k].status !== 'active')) continue;
    const campaign = e.campaign || { fromFile: true };
    const active = e.status === 'active';
    out[k] = {
      id: e._id,
      campaign: campaign.name || '',
      status: e.status,
      paused: Boolean(e.paused),
      sent: e.step,
      total: totalSteps(campaign, own.get(k) || {}),
      nextSendAt: active ? e.nextSendAt : null,
      dueAt: active && e.nextSendAt ? expectedSendAt(e.nextSendAt) : null, // its turn by days alone
      nextGoesAt: active && e.nextSendAt ? queue.get(String(e._id)) || expectedSendAt(e.nextSendAt) : null, // when it really goes: queue order + daily limit + sending hours
      lastSentAt: e.lastSentAt || null,
      gapDays: e.gapDays || null, // this person's own gap
      gap: gapFor(e, campaign, Math.max(1, e.step)), // the gap in use now
      lastError: e.lastError || null,
    };
  }
  return out;
}

/** one page of the list, sorted by a column ("name", "-name", "company", "status", "emailed", "phone", "linkedin",
 *  or "col:<sheet column>"). Empty values always go last. Default: newest first. */
const SORTS = { name: '$name', company: '$company', status: '$status', emailed: '$lastContactedAt', phone: '$phone', linkedin: '$linkedin' };
async function listPage(filter, sort, page, limit) {
  const select = '-messages -customBody -unsubscribeToken -__v';
  const desc = sort.startsWith('-');
  const key = sort.replace(/^-/, '');
  const col = key.startsWith('col:') ? key.slice(4).slice(0, 100) : null;
  if (!SORTS[key] && !col) {
    return Contact.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).select(select).populate('companyId', 'name stage owner').lean();
  }
  const value = col
    ? { $let: { vars: { f: { $first: { $filter: { input: { $ifNull: ['$fields', []] }, cond: { $eq: ['$$this.k', col] } } } } }, in: '$$f.v' } }
    : SORTS[key];
  const ids = await Contact.aggregate([
    { $match: filter },
    { $addFields: { _sv: value } },
    { $addFields: { _empty: { $cond: [{ $or: [{ $eq: [{ $ifNull: ['$_sv', ''] }, ''] }, { $regexMatch: { input: { $toString: { $ifNull: ['$_sv', ''] } }, regex: /^\s*(none|n\/?a|-)\s*$/i } }] }, 1, 0] }, _svl: { $cond: [{ $eq: [{ $type: '$_sv' }, 'string'] }, { $toLower: '$_sv' }, '$_sv'] } } },
    { $sort: { _empty: 1, _svl: desc ? -1 : 1, _id: 1 } },
    { $skip: (page - 1) * limit },
    { $limit: limit },
    { $project: { _id: 1 } },
  ]);
  const order = ids.map((x) => String(x._id));
  const docs = await Contact.find({ _id: { $in: ids.map((x) => x._id) } }).select(select).populate('companyId', 'name stage owner').lean();
  return docs.sort((a, b) => order.indexOf(String(a._id)) - order.indexOf(String(b._id)));
}

// list + search + filter
router.get(
  '/',
  ah(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = 25;
    const filter = await listFilter(req.query);
    const [items, total, counts, batches, running, paused] = await Promise.all([
      listPage(filter, String(req.query.sort || ''), page, limit),
      Contact.countDocuments(filter),
      Contact.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
      Contact.distinct('batch'),
      Enrollment.countDocuments({ status: 'active', paused: { $ne: true } }),
      Enrollment.countDocuments({ status: 'active', paused: true }),
    ]);
    const info = await followUpInfo(items);
    for (const c of items) c.followUp = info[String(c._id)] || null;
    // who is in LinkedIn follow-ups (and where)
    const { LinkedinLead } = await import('../linkedin.js');
    const lis = await LinkedinLead.find({ contact: { $in: items.map((c) => c._id) } }).select('contact stage followups nextAt').lean();
    const liOf = new Map(lis.map((l) => [String(l.contact), l]));
    for (const c of items) c.li = liOf.get(String(c._id)) || null;
    res.json({ items, total, page, pages: Math.ceil(total / limit) || 1, counts: Object.fromEntries(counts.map((c) => [c._id, c.n])), seqCounts: { running, paused }, batches: batches.filter(Boolean) });
  })
);

// follow-ups for one or many people: pause, play, or set their own gap (working days between emails).
// body: { ids: [...] } or { all: true, search, status, batch, seq } (= everyone in the current list) + { action, gapDays }
router.post(
  '/followups',
  ah(async (req, res) => {
    const { action } = req.body || {};
    if (!['pause', 'play', 'gap'].includes(action)) throw fail(400, 'Unknown action');
    forgetProjection(); // dates change - work them out again
    let ids;
    if (req.body.all) ids = await Contact.distinct('_id', await listFilter(req.body));
    else ids = (Array.isArray(req.body.ids) ? req.body.ids : []).filter((x) => mongoose.isValidObjectId(x)).slice(0, 5000);
    if (!ids.length) throw fail(400, 'Select at least one person');
    const enrs = await Enrollment.find({ contact: { $in: ids }, status: 'active' }).populate('campaign').lean();
    const out = { selected: ids.length, changed: 0, notRunning: ids.length - new Set(enrs.map((e) => String(e.contact))).size };
    if (action === 'pause' || action === 'play') {
      const r = await Enrollment.updateMany({ _id: { $in: enrs.map((e) => e._id) } }, { $set: { paused: action === 'pause' } });
      out.changed = r.modifiedCount;
      return res.json(out);
    }
    // gap: 0 / empty = back to the campaign default
    const g = parseInt(req.body.gapDays, 10);
    if (req.body.gapDays !== '' && req.body.gapDays != null && (!Number.isFinite(g) || g < 0 || g > 60)) throw fail(400, 'Days must be between 1 and 60');
    const gapDays = g > 0 ? g : null;
    for (const e of enrs) {
      const set = { gapDays };
      // already emailed: next follow-up = last email + the new gap. Not emailed yet: the first email keeps its date.
      if (e.step > 0) set.nextSendAt = addWorkingDays(e.lastSentAt || new Date(), gapFor({ gapDays }, e.campaign || { fromFile: true }, e.step));
      await Enrollment.updateOne({ _id: e._id, status: 'active' }, gapDays ? { $set: set } : { $set: { nextSendAt: set.nextSendAt ?? e.nextSendAt }, $unset: { gapDays: 1 } });
      out.changed++;
    }
    res.json(out);
  })
);

// one contact with its email history
router.get(
  '/:id',
  ah(async (req, res) => {
    const id = checkId(req.params.id);
    const contact = await Contact.findById(id).populate('companyId', 'name stage owner website industry location');
    if (!contact) throw fail(404, 'Contact not found');
    const [emails, replies, manual] = await Promise.all([
      EmailLog.find({ contact: id }).sort({ sentAt: -1 }).limit(50).populate('campaign', 'name').lean(),
      Reply.find({ contact: id }).sort({ receivedAt: -1 }).limit(20).lean(),
      ManualEmail.find({ contact: id }).sort({ sentAt: -1 }).limit(20).lean(),
    ]);
    // every email this person gets: first email + follow-ups (name / company filled in)
    const enr = await Enrollment.findOne({ contact: id }).sort({ createdAt: -1 }).populate('campaign').lean();
    const campaign = enr?.campaign || { fromFile: true };
    const planned = [];
    for (let i = 0; i < 20; i++) {
      const m = pickEmail(campaign, contact, i);
      if (!m) break;
      const first = planned[0]?.subject || '';
      planned.push({ subject: fill(m.subject?.trim() || (i === 0 ? '' : `Re: ${first.replace(/^re:\s*/i, '')}`), contact), body: fill(withSignature(m.body), contact) });
    }
    const followUp = (await followUpInfo([contact]))[String(contact._id)] || null;
    const { phoneList } = await import('../phones.js');
    const { LEAD_STATUSES, FFU_STATUSES, statusOfOne } = await import('../lead-status.js');
    const leadStatus = { now: await statusOfOne(contact), list: LEAD_STATUSES, ffu: FFU_STATUSES, date: contact.laterAt || null, subject: contact.ffuSubject || '', message: contact.ffuBody || '', by: contact.leadStatusBy || '', at: contact.leadStatusAt || null };
    res.json({ contact, phones: phoneList(contact), emails, manual, replies: replies.map((r) => ({ ...r, snippet: newText(r.snippet) || r.snippet })), planned, followUp, leadStatus });
  })
);

// lead status chosen by hand (the same list as the team sheet); FFU statuses need date + subject + message
router.put(
  '/:id/lead-status',
  ah(async (req, res) => {
    const { setLeadStatus, statusOfOne } = await import('../lead-status.js');
    const by = req.role === 'admin' && !req.full ? 'Admin' : req.user || 'Team';
    const p = await setLeadStatus(checkId(req.params.id), req.body?.status, { ffu: { date: req.body?.date, subject: req.body?.subject, message: req.body?.message }, by });
    res.json({ ok: true, now: await statusOfOne(p) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    const email = validEmail(req.body?.email);
    if (!email) throw fail(400, 'Valid email is required');
    if (await Contact.exists({ email })) throw fail(409, 'This email already exists');
    const memory = await Suppression.findOne({ email }).lean();
    const c = await Contact.create({ ...fields(req.body), email, status: memory?.reason || 'new', source: 'Added manually' });
    if (c.company) await linkCompanies([c], STAGES.includes(req.body?.stage) ? req.body.stage : 'cold');
    else await joinByDomain([c]); // no company typed: the company of their email domain, when exactly one fits
    res.status(201).json(c);
  })
);

// CSV import: { rows:[{email,name,company,phone,location,subject,body,status}], batch, campaignId }
// File import (CSV / Excel converted in the browser):
// { rows:[{ email, name, company, phone, location, status, messages:[{subject, body, day}] }], batch, campaignId?, startNow? }
// messages = your own written emails for that person: [0] = first email, [1] = follow-up 1 ... day = days after the first email
function cleanMessages(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  let lastDay = -1;
  // positions are kept: [1] is always follow-up 1. A follow-up left empty in the file stays empty here,
  // so the CRM's own follow-up goes for that one (and the file's later ones still go in their own place).
  list.slice(0, 15).forEach((m, i) => {
    const body = str(m?.body, 20000);
    let day = Number(m?.day);
    if (!Number.isFinite(day) || day < 0) day = i * config.intervalDays; // default: every few days
    day = Math.min(365, Math.max(day, lastDay)); // never go backwards in time
    lastDay = day;
    out.push({ subject: str(m?.subject, 500), body, day });
  });
  while (out.length && !out[out.length - 1].body) out.pop(); // nothing written after the last one
  return out;
}

/**
 * A person already in the CRM uploaded again: every detail that is still empty on them is filled from the new row
 * (designation, phone, LinkedIn, website, signal, notes …, sheet columns they don't have yet, their first message).
 * Nothing that is already filled is changed. Returns true when something was added.
 */
function fillBlanks(doc, row) {
  let changed = false;
  for (const k of INFO) {
    if (row[k] && !String(doc[k] || '').trim()) {
      doc[k] = row[k];
      changed = true;
    }
  }
  if (row.customSubject && !doc.customSubject) (doc.customSubject = row.customSubject), (changed = true);
  if (row.customBody && !doc.customBody) (doc.customBody = row.customBody), (changed = true);
  if ((row.messages || []).length && !(doc.messages || []).length) (doc.messages = row.messages), (changed = true);
  const have = new Set((doc.fields || []).map((f) => String(f.k).toLowerCase()));
  const add = (row.fields || []).filter((f) => f.v && !have.has(String(f.k).toLowerCase()));
  if (add.length) (doc.fields = [...(doc.fields || []), ...add]), (changed = true);
  return changed;
}
const escapeRe = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const liKey = (v) => String(v || '').replace(/^https?:\/\/(www\.|[a-z]{2}\.)?/i, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
/** the same person saved earlier WITHOUT an email: same LinkedIn profile, or same name at the same company */
async function noEmailTwin(info) {
  const li = liKey(info.linkedin);
  const or = [];
  if (li && /\/in\//.test(li)) or.push({ linkedin: new RegExp(`${escapeRe(li.replace(/^linkedin\.com/, ''))}/?$`, 'i') });
  if (info.name) or.push({ name: new RegExp(`^${escapeRe(info.name)}$`, 'i'), company: info.company || '' });
  if (!or.length) return null;
  return Contact.findOne({ $or: or, $and: [{ $or: [{ email: { $exists: false } }, { email: null }, { email: '' }] }] });
}

// an HR Intern's upload: fresh cold leads. The emails written in the file (first email + its follow-ups) are used,
// and the CRM's own follow-ups go after them. The choices only the admin makes (stage, another campaign, gap, CC)
// are never taken from their request, whatever it says.
function internUpload(b) {
  const rows = (Array.isArray(b?.rows) ? b.rows : []).filter((r) => r && typeof r === 'object').map((r) => ({ ...r, pipeline: '' }));
  return { rows, batch: b?.batch, startNow: true, stage: 'cold' };
}

router.post(
  '/import',
  ah(async (req, res) => {
    if (req.intern) req.body = internUpload(req.body);
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 5000) : [];
    const batch = str(req.body.batch, 200) || `Import ${new Date().toISOString().slice(0, 10)}`;
    const seen = new Set();
    const valid = [];
    let invalid = 0;
    const dupInFile = []; // same email twice in the file: only the first row is used
    const noEmail = []; // no email address: saved anyway (LinkedIn / phone), never emailed
    for (const r of rows) {
      const email = validEmail(r?.email);
      if (!email) {
        // anything in the row (name, company, LinkedIn, phone, any column) is kept; only a fully empty row is skipped
        const any = INFO.some((k) => str(r?.[k], 300)) || (Array.isArray(r?.fields) && r.fields.some((f) => str(f?.v, 300))) || (r?.messages || []).some((m) => str(m?.body, 50));
        if (any) noEmail.push(r);
        else invalid++;
        continue;
      }
      if (seen.has(email)) { dupInFile.push(`${str(r.name, 80) || email} (${email})`); continue; }
      seen.add(email);
      const s = str(r.status, 40).toLowerCase();
      const status = EMAIL_CHECK.test(s) ? 'new' : /unsub/.test(s) ? 'unsubscribed' : /repl/.test(s) ? 'replied' : /bounce/.test(s) ? 'bounced' : /sent|contacted|emailed/.test(s) ? 'contacted' : 'new';
      valid.push({ ...fields(r), email, status, batch, source: `File: ${batch}`, messages: cleanMessages(r.messages), fields: cleanFields(r.fields), pipeline: rowStage(r) });
    }

    // People already in the CRM are skipped completely: only new, unique people are added
    // (nobody is duplicated, changed or emailed again by a re-upload).
    const existingDocs = await Contact.find({ email: { $in: valid.map((v) => v.email) } }).select('email status').lean();
    const existing = new Map(existingDocs.map((c) => [c.email, c]));
    // ...but whatever they are missing (phone, designation, LinkedIn, sheet columns …) is added from this file
    let updated = 0;
    for (const v of valid) {
      if (!existing.has(v.email)) continue;
      const doc = await Contact.findOne({ email: v.email });
      if (doc && fillBlanks(doc, v)) {
        await doc.save();
        updated++;
      }
    }
    // people saved earlier WITHOUT an email who now have one in this file: the email (and anything else missing)
    // goes on that same person - no second contact - and they can be emailed now
    let emailAdded = 0;
    const gotEmail = [];
    for (const v of valid) {
      if (existing.has(v.email)) continue;
      const twin = await noEmailTwin(v);
      if (!twin) continue;
      twin.email = v.email;
      fillBlanks(twin, v);
      if (v.status !== 'new' && twin.status === 'new') twin.status = v.status;
      try {
        await twin.save();
      } catch {
        continue; // (the email belongs to someone else after all)
      }
      existing.set(v.email, twin.toObject());
      existingDocs.push(twin.toObject());
      gotEmail.push(twin._id);
      emailAdded++;
    }
    // ...except people saved earlier who never got any email (e.g. an upload that stopped half-way):
    // they are started now instead of being stuck as "already in CRM" for ever.
    const neverStarted = existingDocs.filter((c) => c.status === 'new');
    // (a sequence that was stopped before its first email - e.g. its campaign was deleted - does not count: nothing went)
    const inSequence = new Set((await Enrollment.distinct('contact', { contact: { $in: neverStarted.map((c) => c._id) }, $nor: [{ status: 'stopped', step: 0, lastSentAt: null }] })).map(String));
    const updatedIds = neverStarted.filter((c) => !inSequence.has(String(c._id))).map((c) => c._id);
    for (const id of gotEmail) if (!updatedIds.some((x) => String(x) === String(id)) && !inSequence.has(String(id))) updatedIds.push(id);

    const fresh = valid.filter((v) => !existing.has(v.email));
    const memory = new Map((await Suppression.find({ email: { $in: fresh.map((v) => v.email) } }).lean()).map((s) => [s.email, s.reason]));
    for (const v of fresh) {
      const old = memory.get(v.email);
      if (old && statusRank(old) > statusRank(v.status)) v.status = old;
      if (v.status !== 'new') await remember(v.email, v.status);
    }
    let inserted = [];
    try {
      inserted = await Contact.insertMany(fresh, { ordered: false });
    } catch (e) {
      inserted = e.insertedDocs || [];
    }

    // every person is linked to their company (pipeline stage chosen on the upload page)
    const companies = await linkCompanies(inserted.length ? inserted.map((c) => ({ ...c.toObject(), pipeline: fresh.find((v) => v.email === c.email)?.pipeline })) : [], STAGES.includes(req.body.stage) ? req.body.stage : 'cold');
    await joinByDomain(inserted.filter((c) => !c.company)); // rows without a company name: the company of their email domain

    // Start sending: into a chosen campaign, or a new one named after the file
    let added = 0;
    let noFirstEmail = 0;
    let enrollError = null;
    let campaignId = null;
    const ids = [...inserted.filter((c) => c.status === 'new').map((c) => c._id), ...updatedIds]; // only people who can get emails
    let campaign = mongoose.isValidObjectId(req.body.campaignId) ? await Campaign.findById(req.body.campaignId) : null;
    // same file uploaded again: use its campaign instead of making a second one
    if (!campaign && req.body.startNow === true && ids.length) campaign = await Campaign.findOne({ name: batch, fromFile: true, status: { $in: ['draft', 'active', 'paused'] } });
    if (!campaign && req.body.startNow === true && ids.length) {
      const gap = parseInt(req.body.gapDays, 10);
      campaign = await Campaign.create({
        name: batch,
        fromFile: true,
        useContactContent: true,
        status: 'draft',
        gapDays: gap >= 1 && gap <= 30 ? gap : config.intervalDays, // working days between follow-ups
        cc: typeof req.body.cc === 'string' ? parseCc(req.body.cc).join(', ') : null,
      });
    }
    if (campaign && ids.length) {
      ({ added, noFirstEmail, error: enrollError } = await enroll(campaign, { contactIds: ids }));
      campaignId = campaign._id;
      setImmediate(() => kickFresh()); // today's upload goes at once, before older emails
    }
    // people without an email: saved for LinkedIn / phone follow-up (the same LinkedIn profile, or the same name at the
    // same company, is never added twice). Their first message stays with them; they get no email.
    let savedNoEmail = 0;
    let noEmailInCrm = 0;
    let noEmailFilled = 0;
    const escape = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const seenNoEmail = new Set();
    const stage = STAGES.includes(req.body.stage) ? req.body.stage : 'cold';
    for (const r of noEmail) {
      const info = { ...fields(r), batch, source: `File: ${batch}`, messages: cleanMessages(r.messages), fields: cleanFields(r.fields) };
      delete info.email;
      const li = String(info.linkedin || '').replace(/^https?:\/\/(www\.|[a-z]{2}\.)?/i, '').replace(/\/+$/, '').toLowerCase();
      const phone = String(info.phone || '').replace(/\D/g, '').slice(-10);
      const key = li || (info.name ? `${String(info.name).toLowerCase()}|${String(info.company || '').toLowerCase()}` : '') || (phone.length === 10 ? `p:${phone}` : '') || JSON.stringify(info.fields || []);
      if (seenNoEmail.has(key)) continue;
      seenNoEmail.add(key);
      // the same person already in the CRM: same LinkedIn profile, or same name at the same company, or (no name) same phone
      const or = [];
      if (li) or.push({ linkedin: new RegExp(`${escape(li.replace(/^linkedin\.com/, ''))}/?$`, 'i') });
      if (info.name) or.push({ name: new RegExp(`^${escape(info.name)}$`, 'i'), company: info.company || '' });
      else if (phone.length === 10) or.push({ company: info.company || '', phone: new RegExp(`${phone.split('').join('\\D*')}\\D*$`) }); // "+91 90000 11111" = "9000011111"
      else if (info.company) or.push({ name: { $in: ['', null] }, company: info.company, email: { $exists: false } });
      const twin = or.length ? await Contact.findOne({ $or: or }) : null;
      if (twin) {
        // already saved: only what is missing on them is added
        if (fillBlanks(twin, info)) {
          await twin.save();
          noEmailFilled++;
        }
        noEmailInCrm++;
        continue;
      }
      const c = await new Contact({ ...info, status: 'new' }).save();
      if (c.company) await linkCompanies([{ ...c.toObject(), pipeline: rowStage(r) }], stage);
      savedNoEmail++;
    }

    const resumed = campaign ? updatedIds.length : 0;
    res.json({ savedNoEmail, noEmailInCrm, noEmailFilled, emailAdded, inserted: inserted.length, updated, resumed, alreadyInCrm: existing.size - resumed, dupInFile, invalid, addedToCampaign: added, noFirstEmail, enrollError, campaignId, batch, companies });
  })
);

/* ---------- Already-contacted leads: continue from the right follow-up ----------
 * { rows:[{ email, name, company, subject, body, status, lastSent }], batch, gapDays, cc }
 * status = what was ALREADY sent:  new | first sent | followup 1 sent ... followup 6 sent | replied | unsubscribed | bounced
 * lastSent = date of that last email (2026-10-15 / 15-10-2026 / 15/10/2026). Empty = next email goes today.
 * The next email goes N working days after lastSent, as "Re: <subject>" with the fixed follow-up text.
 */
const EMAIL_CHECK = /^(verified|valid|risky|unknown|accept.?all|deliverable)$|catch.?all|may bounce/;
export function parseStage(v) {
  const s = String(v || '').toLowerCase().replace(/[_]+/g, ' ').trim();
  if (!s || /^(new|fresh|not sent|pending|0)$/.test(s)) return { sent: 0 };
  // an email check result ("verified", "catch-all domain, may bounce") is not a status: such leads are new, never "bounced"
  if (EMAIL_CHECK.test(s)) return { sent: 0 };
  if (/unsub/.test(s)) return { status: 'unsubscribed' };
  if (/bounce/.test(s)) return { status: 'bounced' };
  if (/repl/.test(s)) return { status: 'replied' };
  if (/done|complete|finished|all sent/.test(s)) return { sent: 1 + FOLLOW_UPS.length };
  const fu = s.match(/(?:follow\s*-?\s*up|f\/?u)\s*-?\s*(\d+)/) || s.match(/(\d+)\s*(?:st|nd|rd|th)?\s*follow/);
  if (fu) return { sent: 1 + Math.min(Number(fu[1]), FOLLOW_UPS.length) };
  if (/first|initial|intro|start|1st|^sent$|contacted/.test(s)) return { sent: 1 };
  return { error: `Unknown status "${v}"` };
}

export function parseDate(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  let d = null;
  if (/^\d{5}(\.\d+)?$/.test(s)) d = new Date(Math.round((Number(s) - 25569) * 86400000)); // Excel date number
  else if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) d = new Date(s.slice(0, 10) + 'T10:30:00+05:30');
  else {
    const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/); // Indian style: day/month/year
    if (m) d = new Date(`${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T10:30:00+05:30`);
    else d = new Date(s);
  }
  return d && !isNaN(d) && d < new Date(Date.now() + 86400000) ? d : null;
}

router.post(
  '/import-continue',
  ah(async (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 5000) : [];
    const batch = str(req.body.batch, 200) || `Continue ${new Date().toISOString().slice(0, 10)}`;
    const gapNum = parseInt(req.body.gapDays, 10);
    const gap = gapNum >= 1 && gapNum <= 30 ? gapNum : config.intervalDays;
    const out = { started: 0, fresh: 0, finished: 0, stopped: 0, skipped: 0, invalid: 0, alreadyInCrm: 0, savedNoEmail: 0, errors: [] };
    const seen = new Set();
    // later chunks of the same file go into the same campaign
    let campaign = mongoose.isValidObjectId(req.body.campaignId) ? await Campaign.findById(req.body.campaignId) : null;
    const now = new Date();
    const fallbackStage = STAGES.includes(req.body.stage) ? req.body.stage : 'cold';
    const escape = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    for (const r of rows) {
      const email = validEmail(r?.email);
      const info = { ...given(r), batch, source: `File: ${batch}` };
      const sheetCols = cleanFields(r.fields);
      if (sheetCols.length) info.fields = sheetCols;
      const pipeline = rowStage(r, fallbackStage);

      // a referral with no company of its own joins the company of the person who referred them
      if (!info.company && info.referredBy) {
        const who = info.referredBy.replace(/\s*\(.*\)\s*$/, '').trim();
        const ref = who && (await Contact.findOne({ name: new RegExp(`^${escape(who)}$`, 'i'), company: { $ne: '' } }).select('company').lean());
        if (ref) info.company = ref.company;
      }

      // no email: saved for LinkedIn / phone (never emailed); the same name at the same company is not added twice
      if (!email) {
        if (!info.name) { out.invalid++; continue; }
        const key = `${info.name.toLowerCase()}|${(info.company || '').toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const twin = await Contact.findOne({ name: new RegExp(`^${escape(info.name)}$`, 'i'), company: info.company || '' }).select('_id').lean();
        if (twin) { out.alreadyInCrm++; continue; }
        const said = parseStage(r.status);
        const c = await new Contact({ ...info, ...(said.status ? { status: said.status } : {}) }).save(); // replied / not interested stay visible
        if (c.company) await linkCompanies([{ ...c.toObject(), pipeline }], pipeline);
        out.savedNoEmail++;
        continue;
      }
      if (seen.has(email)) continue;
      seen.add(email);

      // already in the CRM: skipped completely - only new, unique people are added
      if (await Contact.exists({ email })) { out.alreadyInCrm++; continue; }

      const stage = parseStage(r.status);
      if (stage.error) { out.errors.push(`${email}: ${stage.error}`); out.skipped++; continue; }
      const subject = str(r.subject, 500);
      const body = str(r.body, 20000);
      const memory = await Suppression.findOne({ email }).lean();
      const blocked = ['unsubscribed', 'bounced'].includes(memory?.reason);

      // replied / unsubscribed / bounced (or blocked before) -> just remember, never email
      if (stage.status || blocked) {
        const status = blocked && !stage.status ? memory.reason : stage.status;
        const c = await new Contact({ ...info, email, status, ...(subject || body ? { messages: [{ subject, body, day: 0 }] } : {}) }).save();
        await remember(email, status);
        if (c.company) await linkCompanies([{ ...c.toObject(), pipeline: status === 'replied' && pipeline === 'cold' ? 'hot' : pipeline }], pipeline);
        else await joinByDomain([c]);
        out.stopped++;
        continue;
      }
      const finished = stage.sent >= 1 + FOLLOW_UPS.length;
      if (stage.sent === 0 && !body) { out.errors.push(`${email}: status is new but no first email (subject/body)`); out.skipped++; continue; }
      if (stage.sent > 0 && !finished && !subject) { out.errors.push(`${email}: subject of the first email is needed for "Re: subject"`); out.skipped++; continue; }

      const contact = new Contact({ ...info, email, ...(subject || body ? { messages: [{ subject, body, day: 0 }] } : {}) });
      if (stage.sent > 0) contact.status = 'contacted';
      await contact.save();
      if (stage.sent > 0) await remember(email, 'contacted');
      if (contact.company) await linkCompanies([{ ...contact.toObject(), pipeline }], pipeline);
      else await joinByDomain([contact]);

      if (finished) { out.finished++; continue; } // everything already sent - saved only

      campaign ||= await Campaign.create({
        name: batch,
        fromFile: true,
        status: 'draft',
        gapDays: gap,
        cc: typeof req.body.cc === 'string' ? parseCc(req.body.cc).join(', ') : null,
      });
      const last = parseDate(r.lastSent);
      const due = stage.sent === 0 || !last ? now : addWorkingDays(last, gap);
      await Enrollment.updateOne(
        { campaign: campaign._id, contact: contact._id },
        {
          $setOnInsert: {
            status: 'active',
            step: stage.sent, // emails already sent -> the next one is step+1
            rootSubject: subject || undefined,
            messageIds: [],
            lastSentAt: last || undefined,
            nextSendAt: due < now ? now : due,
          },
        },
        { upsert: true }
      );
      if (stage.sent === 0) out.fresh++;
      else out.started++;
    }
    if (campaign) {
      await Campaign.updateOne({ _id: campaign._id }, { $set: { status: 'active' } });
      setImmediate(() => kickFresh());
    }
    res.json({ ...out, errors: out.errors.slice(0, 50), campaignId: campaign?._id || null, batch });
  })
);

// Edit a person. Saves the main details AND the "all details from the sheet" list, and keeps both in step:
// change Designation in the main details -> the sheet's "Designation" column changes too, and the other way round.
router.put(
  '/:id',
  ah(async (req, res) => {
    const c = await Contact.findById(checkId(req.params.id));
    if (!c) throw fail(404, 'Contact not found');
    const body = req.body || {};
    const clean = fields(body);
    const changed = {}; // core detail -> new value
    for (const k of INFO) if (body[k] !== undefined && clean[k] !== (c[k] || '')) changed[k] = clean[k];
    if (body.email !== undefined) {
      const raw = str(body.email, 254);
      const e = raw ? validEmail(raw) : '';
      if (e === null) throw fail(400, 'That email address does not look right');
      if (e !== (c.email || '')) changed.email = e;
    }

    // sheet details: the edited list if sent, else the saved one
    const before = (c.fields || []).map((f) => ({ k: f.k, v: f.v }));
    let list = Array.isArray(body.fields) ? cleanFields(body.fields) : before.map((f) => ({ ...f }));
    const map = mapColumns(list.map((f) => f.k));
    for (const [k, i] of Object.entries(map)) {
      if (![...INFO, 'email'].includes(k) || !list[i]) continue;
      if (k in changed) list[i].v = changed[k]; // main detail edited -> sheet follows
      else {
        const old = before.find((f) => f.k === list[i].k)?.v || '';
        if (list[i].v !== old) changed[k] = k === 'email' ? validEmail(list[i].v) || c.email || '' : list[i].v; // sheet edited -> main detail follows
      }
    }
    list = list.filter((f) => f.v);

    if (changed.email) {
      const taken = await Contact.exists({ email: changed.email, _id: { $ne: c._id } });
      if (taken) throw fail(409, `${changed.email} is already saved on another contact`);
    }
    for (const [k, v] of Object.entries(changed)) c[k] = k === 'email' && !v ? undefined : v;
    c.fields = list;
    // all the numbers (edited list): the first one is the main number
    if (Array.isArray(body.phones)) {
      const { normalPhone } = await import('../phones.js');
      const seen = new Set();
      c.phones = body.phones
        .map((p) => ({ number: normalPhone(p?.number) || str(p?.number, 30), label: str(p?.label, 40), source: ['sheet', 'email', 'manual'].includes(p?.source) ? p.source : 'manual', at: p?.at ? new Date(p.at) : new Date() }))
        .filter((p) => p.number && /\d{6,}/.test(p.number.replace(/\D/g, '')) && !seen.has(p.number.replace(/\D/g, '').slice(-10)) && seen.add(p.number.replace(/\D/g, '').slice(-10)))
        .slice(0, 10);
      c.phone = c.phones[0]?.number || '';
    }
    if (body.subject !== undefined) c.customSubject = clean.customSubject;
    if (body.body !== undefined) c.customBody = clean.customBody;

    if ('company' in changed) {
      const co = changed.company ? await upsertCompany(changed.company, { website: c.website, industry: c.industry, location: c.location, source: c.batch || '' }) : null;
      c.companyId = co?._id || undefined;
    }
    try {
      await c.save();
    } catch (e) {
      if (e?.code === 11000) throw fail(409, 'That email is already saved on another contact');
      throw e;
    }
    res.json(c);
  })
);

router.post(
  '/:id/replied',
  ah(async (req, res) => {
    const c = await Contact.findById(checkId(req.params.id));
    if (!c) throw fail(404, 'Contact not found');
    await markReplied(c, { snippet: 'Marked as replied manually' });
    res.json({ ok: true });
  })
);

router.post(
  '/:id/unsubscribe',
  ah(async (req, res) => {
    const c = await Contact.findById(checkId(req.params.id));
    if (!c) throw fail(404, 'Contact not found');
    await markUnsubscribed(c);
    res.json({ ok: true });
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    const c = await Contact.findById(checkId(req.params.id));
    if (!c) throw fail(404, 'Contact not found');
    if (c.status !== 'new') await remember(c.email, c.status); // so a re-import won't email them again
    await stopAll(c._id, 'stopped');
    await (await import('../linkedin.js')).LinkedinLead.deleteMany({ contact: c._id }); // their LinkedIn card goes too
    await c.deleteOne();
    res.json({ ok: true });
  })
);

export default router;
