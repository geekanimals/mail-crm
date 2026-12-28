// Agreement → estimate → payment, before an Opportunity becomes an account (admin). See documents.js.
// Nothing here sends on its own: an email goes only from POST /:id/send (the Send button).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { config } from '../config.js';
import { Company, Contact, notify } from '../models.js';
import { HrFile } from '../hr-models.js';
import { sendPlain, escapeHtml } from '../mail.js';
import { SIGNATURE, SIGNATURE_KEY } from '../templates.js';
import { Action } from '../actions.js';
import { UPLOAD_DIR } from './files.js';
import {
  ClientDoc,
  DOC_DEFAULTS,
  agreementPdf,
  cleanHtml,
  dmy,
  docSettings,
  estimatePdf,
  estimateTotals,
  fileName,
  financialYear,
  fillTemplate,
  claimEstimateNumber,
  setNextEstimateNumber,
  estimateNumberUsed,
  giveBackEstimateNumber,
  inWords,
  inr,
  newToken,
  peekEstimateNumber,
  saveDocSettings,
  takeEstimateNumber,
  ymdIst,
} from '../documents.js';
import { ah, checkId, fail, str, validEmail } from '../utils.js';
import { deleteFile, getFile, lighterImage, putFile } from '../storage.js';

const router = Router();
const who = (req) => req.user || req.account?.name || 'admin';
const frontend = () => config.frontendUrls[0] || 'http://localhost:3000';
export const reviewUrl = (token) => `${frontend()}/agreement/${token}`;

/* ---------------- the flow of one company ---------------- */
export async function flowFor(companyId) {
  const [company, docs] = await Promise.all([Company.findById(companyId).lean(), ClientDoc.find({ company: companyId }).sort({ createdAt: -1 }).select('-html').lean()]);
  if (!company) return null;
  const st = await docSettings();
  const agreement = docs.find((d) => d.kind === 'agreement' && d.status !== 'replaced') || null;
  // a company can have several bills (campaign 1, campaign 2, a hamper order …): each is its own estimate with its own number
  const estimates = docs.filter((d) => d.kind === 'estimate' && d.status !== 'replaced');
  const estimate = estimates[0] || null; // the newest
  const bills = estimates.filter((d) => ['sent', 'outside'].includes(d.status)).reverse(); // oldest first
  const agreed = Boolean(agreement && ['accepted', 'outside'].includes(agreement.status));
  const estimateSent = bills.length > 0;
  const total = Math.round(bills.reduce((n, d) => n + (d.estimate?.total || 0), 0) * 100) / 100;
  const subtotal = Math.round(bills.reduce((n, d) => n + (d.estimate?.subtotal || 0), 0) * 100) / 100;
  // TDS the client deducts: each line's % (set when their payment came), on the amount without GST
  const tdsTotal = Math.round(bills.reduce((n, d) => n + (d.estimate?.items || []).reduce((m, it) => m + ((it.amount || 0) * (it.tds || 0)) / 100, 0), 0) * 100) / 100;
  const paid = (company.payments || []).reduce((n, p) => n + (p.amount || 0), 0);
  const advanceDue = Math.round((total * (st.advancePercent || 50)) / 100);
  return {
    company: { _id: company._id, name: company.name, stage: company.stage, billing: company.billing || {}, payments: company.payments || [] },
    agreement,
    estimate,
    estimateDraft: estimates.find((d) => d.status === 'draft') || null,
    queued: docs.filter((d) => d.status === 'queued'), // waiting for the next sending window (today's limit was used up)
    bills,
    subtotal,
    tdsTotal,
    tdsAsked: (company.payments || []).some((p) => p.tdsAt),
    history: docs,
    agreed,
    estimateSent,
    total,
    paid,
    advanceDue,
    advancePercent: st.advancePercent || 50,
    paymentReceived: paid > 0,
    nextEstimateNumber: await peekEstimateNumber(),
    account: company.stage === 'account',
    deal: company.stage === 'account' ? await dealSummary(company._id) : null,
  };
}

/* ---------------- an account: everything billed and received, kept on its deal too ---------------- */
async function latestDeal(companyId) {
  const { Deal } = await import('../lifecycle.js');
  return Deal.findOne({ company: companyId }).sort({ createdAt: -1 });
}
async function dealSummary(companyId) {
  const d = await latestDeal(companyId);
  if (!d) return null;
  const billed = d.documents.filter((x) => x.kind === 'estimate').reduce((n, x) => n + (x.amount || 0), 0);
  const received = d.payments.reduce((n, p) => n + (p.amount || 0), 0);
  const tds = d.payments.reduce((n, p) => n + (p.tds || 0), 0);
  return {
    _id: d._id,
    step: d.step,
    value: d.value || billed,
    billed,
    received,
    tds,
    balance: Math.max(0, Math.round(((d.value || billed) - received - tds) * 100) / 100),
    documents: d.documents.filter((x) => ['contract', 'estimate', 'po', 'invoice_advance', 'invoice_final'].includes(x.kind)).map((x) => ({ _id: x._id, kind: x.kind, name: x.name, number: x.number, amount: x.amount, doc: x.doc || '', at: x.at, by: x.by })),
    payments: d.payments.map((p) => ({ _id: p._id, kind: p.kind, amount: p.amount, tds: p.tds || 0, tdsRate: p.tdsRate || 0, date: p.date, reference: p.reference, ref: p.ref || '', by: p.by })),
  };
}
/** an account's bills and payments made on its company page go to its deal too (so the deal's value and balance are right) */
export async function syncDeal(companyId) {
  const company = await Company.findById(companyId).lean();
  if (company?.stage !== 'account') return;
  const deal = await latestDeal(companyId);
  if (!deal) return;
  const f = await flowFor(companyId);
  let changed = false;
  for (const b of f.bills) {
    const row = deal.documents.find((x) => x.doc === String(b._id));
    const fields = { kind: 'estimate', doc: String(b._id), name: `Estimate ${b.number || ''}${b.estimate?.title ? ` – ${b.estimate.title}` : ''}`.trim(), number: b.number || '', amount: Math.round(b.estimate?.total || 0) };
    if (!row) deal.documents.push({ ...fields, file: b.file?.id ? b.file : undefined, by: b.by || 'CRM' });
    else if (row.amount !== fields.amount || row.name !== fields.name) Object.assign(row, fields);
    else continue;
    changed = true;
  }
  const convertedAt = company.onboarding?.at ? new Date(company.onboarding.at) : null;
  for (const p of company.payments || []) {
    const before = convertedAt && p.at && new Date(p.at) <= convertedAt; // came before the account: copied to the deal when it was converted
    const row = deal.payments.find((x) => x.ref === String(p._id));
    if (!row && before) continue;
    if (!row) deal.payments.push({ kind: deal.payments.some((x) => x.kind === 'advance') ? 'final' : 'advance', amount: p.amount, tds: p.tds || 0, ref: String(p._id), date: p.date, reference: p.reference, by: p.by });
    else if ((row.tds || 0) !== (p.tds || 0) || row.amount !== p.amount) Object.assign(row, { amount: p.amount, tds: p.tds || 0 });
    else continue;
    changed = true;
  }
  const billed = deal.documents.filter((x) => x.kind === 'estimate').reduce((n, x) => n + (x.amount || 0), 0);
  if (billed && billed !== deal.value) {
    deal.value = billed;
    changed = true;
  }
  if (changed) await deal.save();
}
router.get(
  '/company/:id',
  ah(async (req, res) => {
    const f = await flowFor(checkId(req.params.id));
    if (!f) throw fail(404, 'Company not found');
    const contacts = await Contact.find({ companyId: f.company._id, email: { $type: 'string' }, status: { $nin: ['bounced', 'unsubscribed'] } }).select('name email title status').lean();
    res.json({ ...f, contacts });
  })
);

/** the people a document goes to by default: whoever replied, else the first person with an email */
async function defaultTo(companyId) {
  const people = await Contact.find({ companyId, email: { $type: 'string' }, status: { $nin: ['bounced', 'unsubscribed'] } }).sort({ repliedAt: -1, updatedAt: -1 }).select('name email status').lean();
  const p = people.find((x) => x.status === 'replied') || people[0];
  return p ? { to: p.email, name: (p.name || '').split(' ')[0] } : { to: '', name: '' };
}

/* ---------------- agreement ---------------- */
router.post(
  '/company/:id/agreement',
  ah(async (req, res) => {
    const company = await Company.findById(checkId(req.params.id)).lean();
    if (!company) throw fail(404, 'Company not found');
    const st = await docSettings();
    const last = await ClientDoc.findOne({ company: company._id, kind: 'agreement', status: { $ne: 'replaced' } }).sort({ createdAt: -1 });
    if (last && last.status === 'draft') return res.json(last); // one draft at a time: keep editing it
    if (last && last.status === 'accepted') throw fail(400, 'The agreement is already accepted. Make the estimate next.');
    // a new version (after changes were asked) starts from the last one
    const base = last ? last.toObject() : null;
    const af = st.agreementFields;
    const fields = base?.fields || {
      effectiveDate: ymdIst(),
      clientName: company.billing?.legalName || company.name,
      brand: company.name,
      creators: af.creators,
      maxProfiles: String((Number(af.creators) || 0) * 2 || ''),
      guarantee: af.guarantee,
      fee: '',
      paymentTerms: af.paymentTerms,
      nonBarterPayout: af.nonBarterPayout,
      logisticsFee: af.logisticsFee,
      carryMonths: af.carryMonths,
      nonCircMonths: af.nonCircMonths,
      jurisdiction: af.jurisdiction,
      annexCreators: af.creators,
      annexPayment: af.paymentTerms,
      annexEligibility: '',
      annexConsideration: '',
      annexDeliverables: '',
      annexTimelines: '',
      annexApproval: '',
    };
    const to = await defaultTo(company._id);
    const d = await ClientDoc.create({
      company: company._id,
      kind: 'agreement',
      version: (last?.version || 0) + 1,
      fields: { ...fields, effectiveDate: ymdIst() },
      html: base?.html || fillTemplate(st.agreementTemplate, fields),
      mail: base?.mail || {
        to: to.to,
        cc: '',
        subject: `Agreement – Geek Creative Agency x ${company.name}`,
        body: `Hi ${to.name || 'there'},\n\nPlease find attached the agreement for the ${company.name} campaign.\n\nYou can review it and accept it online with the button below. If anything needs to change, use "Request changes" on the same page or simply reply to this email.\n\n${SIGNATURE.trim()}`,
      },
      by: who(req),
    });
    res.status(201).json(d);
  })
);

const FIELD_NAMES = ['effectiveDate', 'clientName', 'brand', 'creators', 'maxProfiles', 'guarantee', 'fee', 'paymentTerms', 'nonBarterPayout', 'logisticsFee', 'carryMonths', 'nonCircMonths', 'jurisdiction', 'annexCreators', 'annexPayment', 'annexEligibility', 'annexConsideration', 'annexDeliverables', 'annexTimelines', 'annexApproval'];
const cleanFields = (f = {}) => Object.fromEntries(FIELD_NAMES.map((k) => [k, str(f[k], k.startsWith('annex') ? 3000 : 300)]));
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** the client's GST number before an estimate: a valid GSTIN, or "no GST" ticked */
function checkGst(gst, noGst) {
  if (noGst) return '';
  const g = String(gst || '').replace(/\s/g, '').toUpperCase();
  if (!g) throw fail(400, 'Enter the client’s GST number (or tick “The client has no GST number”)');
  if (!GSTIN.test(g)) throw fail(400, 'This GST number does not look right (15 characters, like 29ABCDE1234F1Z5)');
  return g;
}
const cleanMail = (m = {}) => ({ to: str(m.to, 1000), cc: str(m.cc, 1000), subject: str(m.subject, 300), body: str(m.body, 10000) });

router.get(
  '/:id',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id)).lean();
    if (!d) throw fail(404, 'Not found');
    res.json({ ...d, reviewUrl: d.token ? reviewUrl(d.token) : '', mailsLeft: await mailsLeftToday(), dailyLimit: config.dailyLimit, signature: SIGNATURE.trim() });
  })
);

// save a draft: fields, the edited document, the email; refill = make the document again from the template and fields
router.put(
  '/:id',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id));
    if (!d) throw fail(404, 'Not found');
    if (d.status !== 'draft') throw fail(400, 'Only a draft can be changed');
    const b = req.body || {};
    if (b.mail) d.mail = cleanMail(b.mail);
    if (d.kind === 'agreement') {
      if (b.fields) {
        d.fields = cleanFields(b.fields);
        d.markModified('fields');
      }
      if (b.refill) d.html = fillTemplate((await docSettings()).agreementTemplate, d.fields);
      else if (typeof b.html === 'string') d.html = cleanHtml(b.html);
    } else {
      const e = b.estimate || {};
      // the number can be typed by hand (for example one already used on a bill made outside the CRM): it must be unique
      if (b.number !== undefined && str(b.number, 40).toUpperCase() !== d.number) {
        const n = str(b.number, 40).toUpperCase();
        if (!n) throw fail(400, 'Enter the estimate number');
        if (await estimateNumberUsed(n, d._id)) throw fail(400, `${n} is already used by another estimate. Choose another number.`);
        await giveBackEstimateNumber(d.number); // the automatic number goes back if it was the last one taken
        await claimEstimateNumber(n);
        d.number = n;
      }
      const t = estimateTotals({ items: Array.isArray(e.items) ? e.items.slice(0, 30) : d.estimate.items, gstRate: e.gstRate ?? d.estimate.gstRate });
      d.estimate = {
        title: str(e.title ?? d.estimate.title, 120),
        date: /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') ? e.date : d.estimate.date,
        billTo: { name: str(e.billTo?.name ?? d.estimate.billTo?.name, 300), address: str(e.billTo?.address ?? d.estimate.billTo?.address, 1000), gst: str(e.billTo?.gst ?? d.estimate.billTo?.gst, 40).toUpperCase() },
        terms: Array.isArray(e.terms) ? e.terms.map((x) => str(x, 500)).filter(Boolean).slice(0, 15) : d.estimate.terms,
        noGst: e.noGst !== undefined ? e.noGst === true : Boolean(d.estimate.noGst),
        ...t,
      };
    }
    await d.save();
    res.json(d);
  })
);

// the PDF, at any time (a draft as it is now; a sent one exactly as sent; an accepted agreement with its acceptance)
async function pdfOf(d) {
  const company = await Company.findById(d.company).lean();
  // a bill saved outside the CRM with only its total: one line, so its PDF still shows the amount
  const est = d.kind === 'estimate' && !(d.estimate?.items || []).length && d.estimate?.total ? { ...d, estimate: { ...d.estimate, items: [{ desc: d.estimate.title || 'As per the bill', amount: d.estimate.subtotal || d.estimate.total }] } } : d;
  const buf = d.kind === 'estimate' ? await estimatePdf(est) : await agreementPdf(d, company);
  return { buf, name: fileName(d, company) };
}
export async function sendPdf(res, d, inline) {
  const { buf, name } = await pdfOf(d);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(buf);
}
router.get(
  '/:id/pdf',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id)).lean();
    if (!d) throw fail(404, 'Not found');
    await sendPdf(res, d, req.query.inline === '1');
  })
);

/** keep a PDF as a file (company documents now, the deal's documents after convert) */
export async function keepPdf(d, buf, name, owner) {
  const stored = `${crypto.randomBytes(16).toString('hex')}.pdf`;
  await putFile(`files/${stored}`, buf, 'application/pdf');
  const f = await HrFile.create({ owner, name, type: 'application/pdf', size: buf.length, path: stored, uploadedBy: 'CRM' });
  return { id: String(f._id), name };
}

const emails = (v) => [...new Set(String(v || '').split(/[,;\s]+/).map((x) => validEmail(x)).filter(Boolean))];
const paragraphs = (t) => escapeHtml(t).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, '<br>')}</p>`).join('');

/** the email signature (same as the follow-ups: name, mobile, title). "Best regards, <name>" written at the end is replaced by it. */
export function withDocSignature(body) {
  const b = String(body || '').trimEnd();
  if (b.toLowerCase().includes(SIGNATURE_KEY.toLowerCase())) return b;
  const ending = new RegExp(`\\n*\\s*(best regards|regards|thanks|thank you|warm regards),?\\s*\\n+\\s*${config.fromName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
  return `${b.replace(ending, '')}\n\n${SIGNATURE.trim()}`;
}

/** everything that must be right before a document can go (it is checked again when a queued one goes) */
async function checkReady(d) {
  const to = emails(d.mail?.to);
  if (!to.length) throw fail(400, 'Enter the email it goes to');
  if (!d.mail?.subject) throw fail(400, 'Write the subject');
  if (d.kind === 'estimate') {
    const f = await flowFor(d.company);
    if (!f.agreed) throw fail(400, 'The agreement must be accepted before the estimate goes');
    if (!(d.estimate?.total > 0)) throw fail(400, 'Add the lines of the estimate: the total is ₹0');
    if (!d.estimate?.billTo?.name) throw fail(400, 'Fill in Bill To (the client’s legal name)');
    const gst = checkGst(d.estimate?.billTo?.gst, d.estimate?.noGst);
    if (d.estimate.billTo.gst !== gst) {
      d.estimate.billTo.gst = gst;
      d.markModified('estimate');
    }
  } else if (/__________/.test(d.html)) throw fail(400, 'Some blanks (__________) are still empty in the agreement. Fill them in first.');
}

/** email one document now (the PDF attached) and do what follows: replace the older agreement, ask for the payment … */
async function deliverDoc(d, by) {
  const company = await Company.findById(d.company);
  if (d.kind === 'agreement') d.token = d.token || newToken();
  const to = emails(d.mail?.to);
  const cc = emails(d.mail?.cc);
  const { buf, name } = await pdfOf(d);
  const link = d.kind === 'agreement' ? reviewUrl(d.token) : '';
  // the agreement also asks for the client's GST details (certificate upload or typed in) on the same page
  const gstLink = link ? `${link}#gst` : '';
  const button = link
    ? `<p style="margin:22px 0 10px"><a href="${link}" style="background:#13aee6;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold;display:inline-block">Review &amp; accept the agreement</a></p><p style="font-size:12px;color:#6b7280;margin:0 0 18px">Or open: ${escapeHtml(link)}</p>` +
      `<p style="margin:0 0 6px">For the estimate, please share your GST details: upload the GST certificate or type the GST number, legal name and billing address.</p><p style="margin:0 0 22px"><a href="${gstLink}" style="color:#0b87a5;font-weight:bold;border:1px solid #13aee6;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block">Share GST details</a></p>`
    : '';
  const body = withDocSignature(d.mail.body);
  // the review button goes above the signature
  const sig = SIGNATURE.trim();
  const main = body.endsWith(sig) ? body.slice(0, -sig.length).trimEnd() : body;
  const text = `${main}${link ? `\n\nReview & accept: ${link}\n\nFor the estimate, please share your GST details (upload the GST certificate or type them in): ${gstLink}` : ''}\n\n${sig}`;
  try {
    await sendPlain({ to, cc, subject: d.mail.subject, text, html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#1f2328">${paragraphs(main)}${button}${paragraphs(sig)}</div>`, attachments: [{ filename: name, content: buf, contentType: 'application/pdf' }] });
  } catch (e) {
    throw fail(502, `The email could not be sent: ${e.message}`);
  }
  d.mail.body = body;
  d.status = 'sent';
  d.sentAt = new Date();
  d.sentBy = by;
  d.sentTo = [...to, ...cc].join(', ');
  d.sendError = undefined;
  d.file = await keepPdf(d, buf, name, company._id);
  await d.save();
  // the older version of the agreement is replaced by this one
  if (d.kind === 'agreement') await ClientDoc.updateMany({ company: d.company, kind: 'agreement', _id: { $ne: d._id }, status: { $in: ['sent', 'changes'] } }, { $set: { status: 'replaced' } });
  await Action.updateMany({ kind: 'agreement', company: d.company, status: 'open' }, { $set: { status: 'done', decidedBy: 'CRM', decidedAt: new Date(), decision: { note: `${d.kind === 'agreement' ? 'A new version of the agreement' : `Estimate ${d.number}`} was sent` } } });
  if (d.kind === 'estimate') {
    // the bill-to details are kept on the company for next time
    company.billing = { legalName: d.estimate.billTo.name, address: d.estimate.billTo.address, gst: d.estimate.billTo.gst };
    await company.save();
    // Needs you: "Has the advance come?" (stays until answered)
    const st = await docSettings();
    const due = Math.round((d.estimate.total * (st.advancePercent || 50)) / 100);
    await Action.create({ kind: 'payment', company: d.company, emailAt: d.sentAt, quote: `Estimate ${d.number} sent to ${d.sentTo} on ${dmy(ymdIst(d.sentAt))}.\nTotal ₹${inr(d.estimate.total)} (${inWords(d.estimate.total)}).`, suggestion: { type: 'payment', note: `${st.advancePercent || 50}% advance = ₹${inr(due)}` }, decision: { estimate: d.number, docId: String(d._id), due, total: d.estimate.total } });
  }
  return { ...d.toObject(), reviewUrl: link };
}

/** how many more emails this mailbox may send today (campaign emails and documents share the daily limit) */
async function mailsLeftToday() {
  const { sentToday } = await import('../worker.js');
  return config.dailyLimit - (await sentToday());
}

/** queued documents (Send pressed when the limit was used up) go first, oldest first; called by the sending queue */
export async function sendQueuedDocs(left) {
  let sent = 0;
  for (const d of await ClientDoc.find({ status: 'queued' }).sort({ queuedAt: 1 }).limit(Math.max(0, left))) {
    try {
      await checkReady(d);
      await deliverDoc(d, d.queuedBy || 'CRM');
      sent++;
      const company = await Company.findById(d.company).select('name').lean();
      await notify('action', null, { text: `${d.kind === 'agreement' ? 'Agreement' : `Estimate ${d.number}`} for ${company?.name || 'the client'} was sent to ${d.sentTo} (it was waiting for today’s sending limit).` }).catch(() => {});
    } catch (e) {
      // it stays queued and shows the reason on the company page; the next documents still go
      await ClientDoc.updateOne({ _id: d._id }, { $set: { sendError: e.message } });
    }
  }
  return sent;
}

// Send (the only way anything is emailed). Today's limit used up: it waits and goes first in the next sending window.
router.post(
  '/:id/send',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id));
    if (!d) throw fail(404, 'Not found');
    if (d.status === 'queued') throw fail(400, 'This is already waiting to go');
    if (d.status !== 'draft') throw fail(400, 'This was already sent');
    if (req.body?.mail) d.mail = cleanMail(req.body.mail);
    await checkReady(d);
    if ((await mailsLeftToday()) <= 0) {
      d.status = 'queued';
      d.queuedAt = new Date();
      d.queuedBy = who(req);
      d.sendError = undefined;
      await d.save();
      return res.json({ ...d.toObject(), queued: true });
    }
    res.json(await deliverDoc(d, who(req)));
  })
);

// a queued document back to a draft (to change it, or not send it)
router.post(
  '/:id/unqueue',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id));
    if (!d || d.status !== 'queued') throw fail(400, 'This is not waiting to go');
    d.status = 'draft';
    d.queuedAt = undefined;
    d.sendError = undefined;
    await d.save();
    res.json(d);
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id));
    if (!d) throw fail(404, 'Not found');
    if (d.status !== 'draft') throw fail(400, 'Only a draft can be deleted');
    if (d.kind === 'estimate') await giveBackEstimateNumber(d.number);
    await d.deleteOne();
    res.json({ ok: true });
  })
);

/* ---------------- estimate ---------------- */
router.post(
  '/company/:id/estimate',
  ah(async (req, res) => {
    const company = await Company.findById(checkId(req.params.id)).lean();
    if (!company) throw fail(404, 'Company not found');
    const f = await flowFor(company._id);
    if (!f.agreed) throw fail(400, 'The agreement must be accepted first');
    const draft = await ClientDoc.findOne({ company: company._id, kind: 'estimate', status: 'draft' });
    if (draft) return res.json(draft);
    const st = await docSettings();
    const af = f.agreement?.fields || {};
    const creators = Number(af.creators) || 0;
    const first = !f.bills.length; // the first bill is filled from the agreement; another bill (campaign 2, a hamper …) starts empty
    const items = first && creators ? [{ desc: `${creators} Barter Influencer`, qty: creators, rate: 1000 }, { desc: 'Platform Fees', rate: 10000 }] : [{ desc: '', qty: 1, rate: 0 }];
    const to = await defaultTo(company._id);
    const number = await takeEstimateNumber();
    const t = estimateTotals({ items, gstRate: 18 });
    const d = await ClientDoc.create({
      company: company._id,
      kind: 'estimate',
      number,
      estimate: { title: first ? 'Campaign' : `Bill ${f.bills.length + 1}`, date: ymdIst(), billTo: { name: company.billing?.legalName || af.clientName || company.name, address: company.billing?.address || '', gst: company.billing?.gst || '' }, terms: st.estimateTerms, ...t },
      mail: {
        to: f.agreement?.mail?.to || to.to,
        cc: f.agreement?.mail?.cc || '',
        subject: `Estimate ${number} – Geek Creative Agency x ${company.name}`,
        body: `Hi ${to.name || 'there'},\n\nThank you for accepting the agreement. Please find attached our estimate ${number} for the ${company.name} campaign.\n\nAs agreed, a ${st.advancePercent || 50}% advance starts the campaign. The bank details are in the estimate.\n\n${SIGNATURE.trim()}`,
      },
      by: who(req),
    });
    res.status(201).json(d);
  })
);

/* ---------------- done outside the CRM (deals already in progress) ---------------- */
/** a bill made outside the CRM, from the form: number, date, what it was for, lines, Bill To (name, address, GST) */
async function outsideBill(b, company, exceptId) {
  const number = str(b.number, 40).toUpperCase();
  if (!number) throw fail(400, 'Enter the estimate number written on that bill');
  if (await estimateNumberUsed(number, exceptId)) throw fail(400, `${number} is already used by another estimate. Check the number.`);
  let t;
  if (Array.isArray(b.items) && b.items.some((x) => String(x?.desc || '').trim() || Number(String(x?.amount ?? x?.rate ?? '').replace(/[,₹\s]/g, '')))) {
    t = estimateTotals({ items: b.items.slice(0, 30), gstRate: b.gstRate ?? 18 });
  } else {
    const total = Math.round(Number(String(b.total || '').replace(/[,₹\s]/g, '')) || 0); // only the total (older way)
    t = { items: [], subtotal: total, gstRate: 0, gst: 0, total };
  }
  if (!(t.total > 0)) throw fail(400, 'Add the lines of the bill (the total is zero)');
  const noGst = b.noGst === true;
  const gst = checkGst(b.gst, noGst);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : ymdIst();
  const billTo = { name: str(b.billName, 300) || company.billing?.legalName || company.name, address: str(b.billAddress ?? company.billing?.address, 1000), gst };
  return { number, estimate: { title: str(b.title, 120), date, billTo, noGst, ...t } };
}
/** the Bill To details are kept on the company too (the next agreement / estimate starts from them) */
async function keepBilling(companyId, billTo) {
  const set = {};
  if (billTo.name) set['billing.legalName'] = billTo.name;
  if (billTo.address) set['billing.address'] = billTo.address;
  if (billTo.gst) set['billing.gst'] = billTo.gst;
  if (Object.keys(set).length) await Company.updateOne({ _id: companyId }, { $set: set });
}
/** who signed an agreement made outside the CRM, and when (written on the signed copy) */
function outsideSigned(b) {
  const signedAt = /^\d{4}-\d{2}-\d{2}$/.test(b?.signedOn || '') ? new Date(`${b.signedOn}T12:00:00+05:30`) : undefined;
  return str(b?.signedBy, 120) ? { name: str(b.signedBy, 120), designation: str(b?.designation, 120), at: signedAt || new Date() } : undefined;
}
router.post(
  '/company/:id/outside',
  ah(async (req, res) => {
    const company = await Company.findById(checkId(req.params.id)).lean();
    if (!company) throw fail(404, 'Company not found');
    const kind = req.body?.kind === 'estimate' ? 'estimate' : 'agreement';
    const note = str(req.body?.note, 500);
    if (kind === 'estimate') {
      // a bill made outside the CRM: its number, what it was for and its lines, like a bill made here (no PDF is made)
      const bill = await outsideBill(req.body || {}, company);
      await claimEstimateNumber(bill.number);
      const d = await ClientDoc.create({ company: company._id, kind, status: 'outside', ...bill, outside: { note, by: who(req), at: new Date() }, by: who(req) });
      await keepBilling(company._id, bill.estimate.billTo);
      await syncDeal(company._id);
      return res.status(201).json(d);
    }
    const accepted = outsideSigned(req.body);
    const d = await ClientDoc.create({ company: company._id, kind, status: 'outside', fields: {}, ...(accepted ? { accepted } : {}), outside: { note, by: who(req), at: new Date() }, by: who(req) });
    res.status(201).json(d);
  })
);
// change an agreement or a bill that was added as done outside the CRM (a wrong number, line, address, date …)
router.put(
  '/:id/outside',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id));
    if (!d) throw fail(404, 'Not found');
    if (d.status !== 'outside') throw fail(400, 'Only an agreement or a bill added from outside the CRM can be changed here');
    const company = await Company.findById(d.company).lean();
    const b = req.body || {};
    d.outside = { ...(d.outside?.toObject?.() || d.outside || {}), note: str(b.note, 500), editedBy: who(req), editedAt: new Date() };
    if (d.kind === 'estimate') {
      const bill = await outsideBill(b, company || {}, d._id);
      if (bill.number !== d.number) await claimEstimateNumber(bill.number);
      d.number = bill.number;
      // TDS % already set on a line stays with that line
      bill.estimate.items = bill.estimate.items.map((it, i) => (d.estimate?.items?.[i]?.tds ? { ...it, tds: d.estimate.items[i].tds } : it));
      d.estimate = bill.estimate;
      d.markModified('estimate');
      await d.save();
      if (company) await keepBilling(company._id, bill.estimate.billTo);
      await syncDeal(d.company);
    } else {
      const accepted = outsideSigned(b);
      d.accepted = accepted || undefined;
      await d.save();
    }
    res.json(d);
  })
);

/* ---------------- campaign details of a bill (any bill, made in the CRM or outside it) ---------------- */
// { campaign, campaignType, po, poLink, status } - kept with the bill, shown in the bills table and the team sheet
export const CAMPAIGN_TYPES = ['One Time', 'Monthly', 'Yearly', 'Barter', 'Paid', 'Other'];
router.put(
  '/:id/campaign',
  ah(async (req, res) => {
    const d = await ClientDoc.findById(checkId(req.params.id));
    if (!d || d.kind !== 'estimate') throw fail(404, 'Bill not found');
    const b = req.body || {};
    const f = { ...(d.fields || {}) };
    const link = str(b.poLink, 500);
    if (link && !/^https?:\/\/\S+$/i.test(link)) throw fail(400, 'The PO link must start with https://');
    if (b.campaign !== undefined) f.campaign = str(b.campaign, 120);
    if (b.campaignType !== undefined) f.campaignType = str(b.campaignType, 60);
    if (b.po !== undefined) f.po = str(b.po, 80);
    if (b.poLink !== undefined) f.poLink = link;
    if (b.status !== undefined) f.sheetStatus = str(b.status, 60);
    d.fields = f;
    d.markModified('fields');
    await d.save();
    res.json(d);
  })
);

/* ---------------- the payment ---------------- */
/**
 * TDS the client deducted, read from their payment / invoice: a % for each bill line (on the amount without GST).
 * rates: { "<docId>:<line index>": 2, … }; share: the % of the bills this payment is for (the advance = 50).
 * The %s are kept on the bill lines (asked again next time with them filled in) and the ₹ worked out for this payment.
 */
async function tdsFor(f, rates = {}, share = 100) {
  const lines = [];
  for (const d of f.bills) {
    const doc = await ClientDoc.findById(d._id);
    let changed = false;
    (doc.estimate.items || []).forEach((it, i) => {
      const key = `${doc._id}:${i}`;
      if (rates[key] !== undefined) {
        const r = Math.max(0, Math.min(30, Number(rates[key]) || 0));
        if ((it.tds || 0) !== r) {
          it.tds = r || undefined;
          changed = true;
        }
      }
      const rate = it.tds || 0;
      lines.push({ doc: String(doc._id), number: doc.number, desc: it.desc || '', amount: it.amount || 0, rate, tds: Math.round(((it.amount || 0) * rate) / 100 * 100) / 100 });
    });
    if (changed) {
      doc.markModified('estimate');
      await doc.save();
    }
  }
  const tdsTotal = Math.round(lines.reduce((n, l) => n + l.tds, 0) * 100) / 100;
  const sh = Math.max(1, Math.min(100, Number(share) || 100));
  return { tdsLines: lines.filter((l) => l.rate > 0), tdsTotal, share: sh, tds: Math.round((tdsTotal * sh) / 100), tdsAt: new Date() };
}

export async function recordPayment(companyId, { amount, date, reference, by, tds, share }) {
  const a = Math.round(Number(String(amount ?? '').replace(/[,₹\s]/g, '')) || 0);
  if (!(a > 0)) throw fail(400, 'Enter the amount received');
  const f = await flowFor(companyId);
  if (!f) throw fail(404, 'Company not found');
  if (!f.estimateSent && !(f.account && f.deal?.billed)) throw fail(400, f.account ? 'Add the bill first' : 'The estimate must be sent first');
  const p = { kind: 'advance', amount: a, date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : ymdIst(), reference: str(reference, 120), estimate: f.bills.map((b) => b.number).filter(Boolean).join(', '), by, at: new Date() };
  if (tds && typeof tds === 'object') Object.assign(p, await tdsFor(f, tds, share));
  await Company.updateOne({ _id: companyId }, { $push: { payments: p } });
  await Action.updateMany({ kind: 'payment', company: companyId, status: 'open' }, { $set: { status: 'done', decidedBy: by, decidedAt: new Date(), decision: { choice: 'received', ...p } } });
  await notify('action', null, { text: `Payment ₹${inr(a)} received from ${f.company.name}.${p.tdsAt ? '' : ' Fill in the TDS they deducted on the company page.'}${f.account ? '' : ' Finish the checklist and create the account.'}` }).catch(() => {});
  return p;
}
// the TDS of a payment already saved (for example one marked received in Needs you): asked on the company page
router.put(
  '/company/:id/payment/:index/tds',
  ah(async (req, res) => {
    const company = await Company.findById(checkId(req.params.id));
    if (!company) throw fail(404, 'Company not found');
    const i = Number(req.params.index);
    const p = company.payments?.[i];
    if (!p) throw fail(404, 'Payment not found');
    const f = await flowFor(company._id);
    Object.assign(p, await tdsFor(f, req.body?.tds || {}, req.body?.share));
    company.markModified('payments');
    await company.save();
    await syncDeal(company._id);
    res.json(await flowFor(company._id));
  })
);
router.post(
  '/company/:id/payment',
  ah(async (req, res) => {
    const p = await recordPayment(checkId(req.params.id), { ...(req.body || {}), by: who(req) });
    await syncDeal(req.params.id);
    res.json({ payment: p, flow: await flowFor(req.params.id) });
  })
);

/* ---------------- settings ---------------- */
router.get(
  '/settings/all',
  ah(async (_req, res) => res.json({ ...(await docSettings()), defaults: { agreementTemplate: DOC_DEFAULTS.agreementTemplate }, nextEstimateNumber: await peekEstimateNumber() }))
);
router.put(
  '/settings/all',
  ah(async (req, res) => {
    const b = req.body || {};
    const st = await docSettings();
    if (typeof b.agreementTemplate === 'string') {
      const t = cleanHtml(b.agreementTemplate);
      if (!t) throw fail(400, 'The template is empty');
      st.agreementTemplate = t;
    }
    if (b.agreementFields) st.agreementFields = Object.fromEntries(Object.keys(DOC_DEFAULTS.agreementFields).map((k) => [k, str(b.agreementFields[k] ?? st.agreementFields[k], 300)]));
    if (b.signatory) st.signatory = { name: str(b.signatory.name, 120), designation: str(b.signatory.designation, 120) };
    if (b.geek) st.geek = Object.fromEntries(Object.keys(DOC_DEFAULTS.geek).map((k) => [k, str(b.geek[k] ?? st.geek[k], 600)]));
    if (typeof b.bank === 'string') st.bank = str(b.bank, 1000);
    if (Array.isArray(b.estimateTerms)) st.estimateTerms = b.estimateTerms.map((x) => str(x, 500)).filter(Boolean).slice(0, 15);
    if (b.advancePercent !== undefined) {
      const n = Math.round(Number(b.advancePercent));
      if (!(n >= 1 && n <= 100)) throw fail(400, 'The advance must be 1 to 100%');
      st.advancePercent = n;
    }
    await saveDocSettings(st);
    if (b.nextSeq !== undefined && String(b.nextSeq).trim() !== '' && `${st.estimatePrefix}${financialYear()}-${String(Number(b.nextSeq)).padStart(3, '0')}` !== (await peekEstimateNumber())) await setNextEstimateNumber(b.nextSeq);
    res.json({ ...st, nextEstimateNumber: await peekEstimateNumber() });
  })
);

export default router;
