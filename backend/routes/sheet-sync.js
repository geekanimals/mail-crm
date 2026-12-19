// Google Sheet <-> CRM sync. A script inside the team's Google Sheet ("Geek CRM Leads") calls these with the shared
// secret (header x-sheet-secret = SHEET_SYNC_SECRET in .env). No Google login is needed here.
// The tabs and their columns are decided here (the script only follows them), so a column change never needs the
// script pasted again:
//   All Leads   one row per person (Sr. No 5, the second person of the same company 5.1, 5.2 ...)
//   Opportunity people after a meeting / at an Opportunity company
//   Accounts    one row per account (its main person)
//   Estimates   one row per estimate (bill)
//   Invoice     one row per tax invoice
// Email is column B in every tab: it links one person across the tabs. Dates are real dates (edited by hand too).
//   GET  /api/public/sheet-sync/tabs              - the tabs, their columns, dropdowns and date columns
//   GET  /api/public/sheet-sync/team              - the emails that may open / edit the sheet (active team logins)
//   GET  /api/public/sheet-sync/rows?tab=…        - every row of that tab, in order (the sheet writes them)
//   POST /api/public/sheet-sync/rows {tab, rows}  - rows edited in the sheet (the CRM is updated; latest edit wins)
//   GET  /api/public/sheet-sync/rows?company=ID   - an account's files (for its Drive folder)
//   GET  /api/public/sheet-sync/file/:id          - a file of an account (copied into its Drive folder)
//   POST /api/public/sheet-sync/drive             - { id: companyId, url } the account's Drive folder link
//   POST /api/public/sheet-sync/upload            - a file the team put in the account's Drive folder, with its text
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import mongoose from 'mongoose';
import { Company, Contact, STAGES, Suppression, User, companyKey, getSetting, setSetting, stageChanged, upsertCompany } from '../models.js';
import { HrFile } from '../hr-models.js';
import { UPLOAD_DIR } from './files.js';
import { ah, fail, str, validEmail } from '../utils.js';
import { FFU_STATUSES, LEAD_STATUSES, OPPORTUNITY_STATUSES, setLeadStatus, statusContext, statusOf } from '../lead-status.js';

const ACCOUNT = ['account', 'old_client'];
const ACCOUNT_STATUS = { account: 'Live', old_client: 'Wrapped' };
const FFU = ['FFU Date', 'FFU Subject', 'FFU Message'];
const END = ['Last Updated', 'CRM ID', 'Order'];
export const TABS = [
  {
    name: 'All Leads',
    headers: ['Sr. No', 'Email', 'Lead Date', 'Buying Signal', 'Name', 'Mobile', 'Designation', 'Linkedin', 'Company', 'Industry', 'Location', 'Website', 'Email/Linkedin Sent Date', 'Status', ...FFU, 'Remarks', ...END],
    dates: ['Lead Date', 'FFU Date'],
    dropdowns: { Status: LEAD_STATUSES },
  },
  {
    name: 'Opportunity',
    headers: ['Sr. No', 'Email', 'Name', 'Company', 'Contact', 'Meeting Date', 'Meeting Notes', 'Remarks', 'Status', ...FFU, ...END],
    dates: ['Meeting Date', 'FFU Date'],
    dropdowns: { Status: LEAD_STATUSES },
  },
  {
    name: 'Accounts',
    headers: ['Sr. No', 'Email', 'Brand name + campaign', 'Name', 'Mobile No', 'Brand name', 'GST Company Name', 'GST', 'Status', 'Remarks', 'Owner', 'Drive Folder', ...END],
    dates: [],
    dropdowns: { Status: ['Live', 'Wrapped'] },
    readOnly: ['Drive Folder'],
  },
  {
    name: 'Estimates',
    headers: ['Sr. No', 'Email', 'Brand name', 'Client', 'Campaign Type', 'Estimate No', 'Estimate Date', 'PO No', 'Description', 'Amount', 'Status', ...END],
    dates: ['Estimate Date'],
    dropdowns: { 'Campaign Type': ['One Time', 'Monthly', 'Barter', 'Paid', 'Other'] },
  },
  {
    name: 'Invoice',
    headers: ['Sr. No', 'Email', 'Invoice Date', 'Client', 'Invoice Number', 'Particulars', 'Basic Amount', 'GST', 'TDS %', 'Total', 'Status', 'Remarks', ...END],
    dates: ['Invoice Date'],
    dropdowns: {},
  },
];
// what the script needs to know about the columns: links are kept with their text, numbers stay numbers, and a change in
// one column of a group sends the whole group (a status is nothing without its FFU date, subject and message)
const LINKS = ['Meeting Notes', 'Remarks'];
const NUMBERS = ['Amount', 'Basic Amount', 'GST', 'Total'];
const GROUPS = [['Status', ...FFU], ['Meeting Date', 'Meeting Notes']];
for (const t of TABS) Object.assign(t, { links: t.headers.filter((h) => LINKS.includes(h)), numbers: ['Estimates', 'Invoice'].includes(t.name) ? t.headers.filter((h) => NUMBERS.includes(h)) : [], groups: GROUPS.map((g) => g.filter((h) => t.headers.includes(h))).filter((g) => g.length > 1 && t.headers.includes('Email') && !['Accounts', 'Estimates', 'Invoice'].includes(t.name)) });
const tabOf = (name) => TABS.find((x) => x.name === name);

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

const field = (p, k) => (p?.fields || []).find((f) => String(f.k).toLowerCase() === k.toLowerCase())?.v || '';
/** the Remarks column: what the sheet says (also when it was emptied there), else the CRM's own notes */
const remarksOf = (p) => {
  const f = (p?.fields || []).find((x) => String(x.k).toLowerCase() === 'remarks');
  return f ? f.v || '' : p?.notes || '';
};
const setField = (p, k, v) => {
  const list = p.fields || [];
  const i = list.findIndex((f) => String(f.k).toLowerCase() === k.toLowerCase());
  if (i >= 0) list[i] = { k: list[i].k, v };
  else list.push({ k, v });
  p.fields = list;
};
// a person the team typed in the Opportunity tab stays there (field TYPED = when), also without a Status, until a status
// that belongs to All Leads is picked later
const TYPED = 'Typed in Opportunity';
const STAY = [...OPPORTUNITY_STATUSES, 'Meeting to be done'];
const typedHere = (p) => {
  const at = field(p, TYPED);
  return !!at && (!p.leadStatus || STAY.includes(p.leadStatus) || !(new Date(p.leadStatusAt) > new Date(at)));
};
/** the Email cell: one address, or the first one when several were typed (the rest are named in the note) */
function emailCell(v) {
  const one = validEmail(v);
  if (one || !str(v)) return { email: one, note: '' };
  const all = [...new Set(str(v).split(/[\s,;/|]+/).map(validEmail).filter(Boolean))];
  if (!all.length) return { email: null, note: `"${str(v, 100)}" is not an email address` };
  return { email: all[0], note: all.length > 1 ? `One person has one email here: ${all[0]} is used. Add ${all.slice(1).join(', ')} in a row of its own.` : '' };
}
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ---------------- dates: everything is kept as YYYY-MM-DD (the sheet shows it as a real date) ---------------- */
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
/** "17 Aug 26", "04-June 24", "11-Apr-26", "2026-08-17", "17/08/2026", a Date → "2026-08-17" ('' if it is not one date) */
export function parseDay(v) {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  const s = String(v || '').trim();
  if (!s) return '';
  const year = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const ok = (y, m, d) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y > 1990 && y < 2100 ? dt.toISOString().slice(0, 10) : '';
  };
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return ok(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{2}|\d{4})$/);
  if (m && MON[m[2].slice(0, 4).toLowerCase()] !== undefined) return ok(year(m[3]), MON[m[2].slice(0, 4).toLowerCase()], +m[1]);
  if (m && MON[m[2].slice(0, 3).toLowerCase()]) return ok(year(m[3]), MON[m[2].slice(0, 3).toLowerCase()], +m[1]);
  m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2}|\d{4})$/);
  if (m && MON[m[1].slice(0, 3).toLowerCase()]) return ok(year(m[3]), MON[m[1].slice(0, 3).toLowerCase()], +m[2]);
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2}|\d{4})$/);
  if (m) return ok(year(m[3]), +m[2], +m[1]); // India: day / month / year
  return '';
}
const dayOf = (d) => (d ? parseDay(new Date(new Date(d).getTime() + 5.5 * 3600000)) : ''); // a moment → its day in India
const money = (v) => {
  const n = Number(String(v ?? '').replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/* ---------------- who may open the sheet ---------------- */
const teamEmails = async () => (await User.find({ role: 'team', active: true }).select('email').lean()).map((u) => u.email).filter(Boolean);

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

/* ---------------- CRM -> sheet: every row of a tab ---------------- */
const leadDay = (p) => parseDay(p.leadDate) || dayOf(p.createdAt);
const inSheet = (p) => !p.fromReply || p.referredBy; // people only CC'd in a reply stay out; referrals come in

/** All Leads numbering: companies in lead-date order get 1, 2, 3 …; the 2nd, 3rd person of a company gets 5.1, 5.2 */
function numbering(people) {
  const groups = new Map();
  for (const p of people) {
    const k = p.companyId ? `c:${p.companyId}` : `p:${p._id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const list = [...groups.values()].map((g) => g.sort((a, b) => (leadDay(a) || '9').localeCompare(leadDay(b) || '9') || new Date(a.createdAt) - new Date(b.createdAt)));
  list.sort((a, b) => (leadDay(a[0]) || '9').localeCompare(leadDay(b[0]) || '9') || new Date(a[0].createdAt) - new Date(b[0].createdAt));
  const sr = new Map();
  list.forEach((g, i) => g.forEach((p, j) => sr.set(String(p._id), { sr: j ? `${i + 1}.${j}` : String(i + 1), order: (i + 1) * 1000 + j })));
  return sr;
}
const ffuCols = (p) => ({ 'FFU Date': p.laterAt && FFU_STATUSES.includes(p._status) ? dayOf(p.laterAt) : '', 'FFU Subject': FFU_STATUSES.includes(p._status) ? p.ffuSubject || '' : '', 'FFU Message': FFU_STATUSES.includes(p._status) ? p.ffuBody || '' : '' });
const stamp = (...ds) => new Date(Math.max(0, ...ds.filter(Boolean).map((d) => new Date(d).getTime()))).toISOString();

/** the main person of each company (the first one with an email who was not only CC'd) */
async function mainPeople(coIds) {
  const people = await Contact.find({ companyId: { $in: coIds } }).select('name email phone companyId fromReply createdAt updatedAt').sort({ createdAt: 1 }).lean();
  const main = new Map();
  for (const p of people) {
    const k = String(p.companyId);
    const cur = main.get(k);
    if (!cur || (!cur.email && p.email) || (cur.fromReply && !p.fromReply && p.email)) main.set(k, p);
  }
  return main;
}

async function tabRows(name) {
  if (name === 'All Leads' || name === 'Opportunity') {
    const people = (await Contact.find({}).select('-messages -customBody -customSubject -phones').lean()).filter(inSheet);
    const ctx = await statusContext(people);
    for (const p of people) p._status = statusOf(p, ctx);
    // each person is in one tab only: a lead leaves All Leads once it is an Opportunity, and leaves Opportunity once
    // its company is an Account (the Accounts tab shows it then)
    const coStage = (p) => ctx.companies.get(String(p.companyId || ''))?.stage || '';
    const isAccount = (p) => ACCOUNT.includes(coStage(p));
    const isOpp = (p) => !isAccount(p) && (OPPORTUNITY_STATUSES.includes(p._status) || p._status === 'Accounts' || coStage(p) === 'opportunity' || typedHere(p));
    if (name === 'All Leads') {
      const leads = people.filter((p) => !isAccount(p) && !isOpp(p));
      const sr = numbering(leads);
      return leads
        .map((p) => {
          const c = ctx.companies.get(String(p.companyId || ''));
          const n = sr.get(String(p._id));
          return {
            id: `p:${p._id}`,
            order: n.order,
            values: {
              'Sr. No': n.sr,
              Email: p.email || '',
              'Lead Date': leadDay(p),
              'Buying Signal': p.signal || '',
              Name: p.name || '',
              Mobile: p.phone || '',
              Designation: p.title || '',
              Linkedin: p.linkedin || '',
              Company: c?.name || p.company || '',
              Industry: p.industry || '',
              Location: p.location || '',
              Website: p.website || '',
              'Email/Linkedin Sent Date': field(p, 'Email/Linkedin Sent Date') || dayOf(p.lastContactedAt),
              Status: p._status,
              ...ffuCols(p),
              Remarks: remarksOf(p),
            },
            updatedAt: stamp(p.updatedAt, p.leadStatusAt, c?.stageAt),
          };
        })
        .sort((a, b) => a.order - b.order);
    }
    // Opportunity: people after a meeting, or at a company that is an Opportunity
    const rows = people
      .filter(isOpp)
      .map((p) => {
        const c = ctx.companies.get(String(p.companyId || ''));
        const m = ctx.meet.get(`p:${p._id}`) || ctx.meet.get(`c:${p.companyId}`) || null;
        return {
          id: `p:${p._id}`,
          sortKey: (m?.at && dayOf(m.at)) || leadDay(p) || '9',
          values: { Email: p.email || '', Name: p.name || '', Company: c?.name || p.company || '', Contact: p.phone || '', 'Meeting Date': m?.at ? dayOf(m.at) : '', 'Meeting Notes': m?.notes || field(p, 'Meeting Notes'), Remarks: remarksOf(p), Status: p._status, ...ffuCols(p) },
          updatedAt: stamp(p.updatedAt, p.leadStatusAt, m?.updatedAt, c?.stageAt),
        };
      });
    return steadyRows(rows, new Map(people.map((p) => [`p:${p._id}`, field(p, TYPED)])));
  }
  if (name === 'Accounts') {
    const cos = await Company.find({ stage: { $in: ACCOUNT } }).lean();
    const main = await mainPeople(cos.map((c) => c._id));
    return numberRows(
      cos.map((c) => {
        const p = main.get(String(c._id));
        return {
          id: `c:${c._id}`,
          sortKey: dayOf(c.stageAt || c.createdAt),
          values: { Email: p?.email || '', 'Brand name + campaign': field(c, 'Campaign'), Name: p?.name || '', 'Mobile No': p?.phone || '', 'Brand name': c.name, 'GST Company Name': c.billing?.legalName || '', GST: c.billing?.gst || '', Status: ACCOUNT_STATUS[c.stage], Remarks: remarksOf(c), Owner: c.owner || '', 'Drive Folder': c.driveFolder || '' },
          updatedAt: stamp(c.updatedAt, p?.updatedAt),
          company: String(c._id),
        };
      })
    );
  }
  if (name === 'Estimates') {
    const { ClientDoc } = await import('../documents.js');
    const docs = await ClientDoc.find({ kind: 'estimate', status: { $ne: 'replaced' } }).select('company number status estimate fields outside updatedAt createdAt').lean();
    const cos = new Map((await Company.find({ _id: { $in: docs.map((d) => d.company) } }).select('name').lean()).map((c) => [String(c._id), c]));
    const main = await mainPeople([...cos.keys()]);
    const LABEL = { draft: 'Draft', queued: 'Waiting to send', sent: 'Sent', accepted: 'Accepted', changes: 'Changes asked', outside: 'Done outside the CRM' };
    return numberRows(
      docs.map((d) => ({
        id: `e:${d._id}`,
        sortKey: parseDay(d.estimate?.date) || dayOf(d.createdAt),
        values: { Email: main.get(String(d.company))?.email || '', 'Brand name': cos.get(String(d.company))?.name || '', Client: d.estimate?.billTo?.name || '', 'Campaign Type': d.fields?.campaignType || '', 'Estimate No': d.number || '', 'Estimate Date': parseDay(d.estimate?.date) || dayOf(d.createdAt), 'PO No': d.fields?.po || '', Description: d.estimate?.title || '', Amount: d.estimate?.total || '', Status: d.fields?.sheetStatus || LABEL[d.status] || d.status },
        updatedAt: stamp(d.updatedAt),
      }))
    );
  }
  if (name === 'Invoice') {
    const { Deal } = await import('../lifecycle.js');
    const deals = await Deal.find({ 'documents.kind': { $in: ['invoice_advance', 'invoice_final'] } }).select('company documents updatedAt').lean();
    const cos = new Map((await Company.find({ _id: { $in: deals.map((d) => d.company) } }).select('name billing').lean()).map((c) => [String(c._id), c]));
    const main = await mainPeople([...cos.keys()]);
    const rows = [];
    for (const d of deals) {
      for (const x of d.documents || []) {
        if (!['invoice_advance', 'invoice_final'].includes(x.kind)) continue;
        const c = cos.get(String(d.company));
        const total = x.amount || 0;
        const when = x.date || parseDay(String(x.note || x.remarks || '').split('·')[0]) || dayOf(x.at); // older invoices: the date written first in their note
        rows.push({
          id: `i:${d._id}:${x._id}`,
          sortKey: when,
          values: { Email: main.get(String(d.company))?.email || '', 'Invoice Date': when, Client: x.client || c?.billing?.legalName || c?.name || '', 'Invoice Number': x.number || '', Particulars: x.name || '', 'Basic Amount': x.basic || (total ? Math.round((total / 1.18) * 100) / 100 : ''), GST: x.gst || (total ? Math.round((total - total / 1.18) * 100) / 100 : ''), 'TDS %': x.tdsRate || '', Total: total || '', Status: x.status || '', Remarks: x.remarks || x.note || '' },
          updatedAt: stamp(x.at, d.updatedAt),
        });
      }
    }
    return numberRows(rows);
  }
  throw fail(400, `Unknown tab "${name}"`);
}
/**
 * Opportunity: the numbers stay as the team knows them. A row keeps its place, and whoever comes in is added at the end
 * (the order is remembered in the settings). Only when someone leaves the tab do the numbers after them move up.
 */
async function steadyRows(rows, typed) {
  const key = 'sheetOrder:Opportunity';
  const saved = await getSetting(key, null);
  const at = new Map((saved || []).map((id, i) => [id, i]));
  const old = rows.filter((r) => at.has(r.id)).sort((a, b) => at.get(a.id) - at.get(b.id));
  // new ones: by date, then the ones typed in the sheet in the order they were typed
  const rank = (r) => (typed.get(r.id) ? `1${typed.get(r.id)}` : `0${r.sortKey || '9'}`);
  const fresh = rows.filter((r) => !at.has(r.id)).sort((a, b) => rank(a).localeCompare(rank(b)) || a.id.localeCompare(b.id));
  const all = [...old, ...fresh];
  const ids = all.map((r) => r.id);
  if (!saved || ids.join() !== saved.join()) await setSetting(key, ids);
  return all.map((r, i) => ({ id: r.id, order: (i + 1) * 1000, values: { 'Sr. No': String(i + 1), ...r.values }, updatedAt: r.updatedAt }));
}
/** the other tabs: numbered 1, 2, 3 … in date order */
function numberRows(rows) {
  rows.sort((a, b) => String(a.sortKey || '9').localeCompare(String(b.sortKey || '9')) || a.id.localeCompare(b.id));
  return rows.map((r, i) => ({ id: r.id, order: (i + 1) * 1000, values: { 'Sr. No': String(i + 1), ...r.values }, updatedAt: r.updatedAt, ...(r.company ? { company: r.company } : {}) }));
}

/* ---------------- sheet -> CRM ---------------- */
const INFO = { 'Buying Signal': 'signal', Name: 'name', Mobile: 'phone', Designation: 'title', Linkedin: 'linkedin', Industry: 'industry', Location: 'location', Website: 'website' };

/** a person from a row: by CRM ID, else by email, else name + company; a new one is made when nothing matches */
async function personFor(r, v, { make = true } = {}) {
  const [kind, idv] = String(r.id || '').split(':');
  if (r.id) {
    if (kind !== 'p' || !mongoose.isValidObjectId(idv)) return { skip: 'This row belongs to another tab' };
    const p = await Contact.findById(idv);
    return p ? { p } : { skip: 'Not in the CRM any more (deleted there)' };
  }
  const email = emailCell(v.Email).email;
  let p = email ? await Contact.findOne({ email }) : null;
  const name = str(v.Name, 120);
  const company = str(v.Company || v['Brand name'], 200);
  if (!p && name && company) p = await Contact.findOne({ name: new RegExp(`^${esc(name)}$`, 'i'), company: new RegExp(`^${esc(company)}$`, 'i') });
  if (p || !make) return { p, made: false };
  if (!name && !email) return { skip: v.Email ? `"${v.Email}" is not an email address` : 'Type the Email (or the Name) first' };
  const sup = email ? await Suppression.findOne({ email }).lean() : null;
  p = await Contact.create({ ...(email ? { email } : {}), name, company, source: 'Google Sheet', batch: 'Google Sheet', status: sup?.reason === 'unsubscribed' ? 'unsubscribed' : 'new' });
  return { p, made: true };
}

/** Status + FFU columns of a person row: a change sets the status in the CRM (with what it means there) */
async function applyStatus(p, v, ctx, by) {
  if (!('Status' in v)) return { changed: 0 };
  const want = str(v.Status, 60);
  const now = statusOf(p, ctx);
  const ffu = { date: parseDay(v['FFU Date']), subject: str(v['FFU Subject'], 300), message: str(v['FFU Message'], 20000) };
  const ffuChanged = FFU_STATUSES.includes(want) && (ffu.date !== dayOf(p.laterAt) || ffu.subject !== (p.ffuSubject || '') || ffu.message !== (p.ffuBody || ''));
  // the same word already, but its move in the CRM did not happen yet (e.g. the meeting date typed in the same row)
  const stage = p.companyId ? (await Company.findById(p.companyId).select('stage').lean())?.stage : null;
  const pending = stage && ((['Meeting done', 'Opportunity', 'Group created'].includes(want) && !['opportunity', ...ACCOUNT].includes(stage)) || (want === 'Accounts' && !ACCOUNT.includes(stage)));
  if (want === now && !ffuChanged && !pending) return { changed: 0 };
  if (!want) {
    if (!p.leadStatus) return { changed: 0 };
    p.leadStatus = '';
    p.leadStatusAt = new Date();
    await p.save();
    return { changed: 1 };
  }
  if (!LEAD_STATUSES.includes(want)) return { changed: 0, note: `"${want}" is not a status: pick one from the dropdown` };
  try {
    await setLeadStatus(p, want, { ffu, by, from: 'Google Sheet' });
    return { changed: 1 };
  } catch (e) {
    return { changed: 0, note: e.message };
  }
}

/** someone typed 5.1 (same company as row 5): the new person is a referral of row 5's person */
async function linkReferral(p, v, r) {
  const m = String(v['Sr. No'] || '').match(/^\s*(\d+)\.\d+\s*$/);
  if (!m || !r.parentId) return;
  const [, pid] = String(r.parentId).split(':');
  const ref = mongoose.isValidObjectId(pid) ? await Contact.findById(pid) : null;
  if (!ref || String(ref._id) === String(p._id)) return;
  if (ref.companyId && !p.companyId) (p.companyId = ref.companyId), (p.company = ref.company);
  if (!p.referredBy) p.referredBy = ref.name || ref.email || '';
  p.fromReply = true; // a referral is never put in the automatic emails: Needs you asks first
  await p.save();
  const { suggestReferral } = await import('../actions.js');
  await suggestReferral(p, ref, { how: 'added in the team sheet' }).catch(() => {});
  await setLeadStatus(ref, ref.linkedin && !ref.email ? 'LinkedIn referred someone' : 'Email referred someone', { by: 'Team sheet', from: 'Google Sheet' }).catch(() => {});
}

async function applyPersonRow(tab, r) {
  let v = r.values || {};
  // a new row: its empty cells say nothing (they must not empty a person who is in the CRM already)
  if (!r.id) v = Object.fromEntries(Object.entries(v).filter(([, x]) => str(x) !== ''));
  const val = (k, max = 500) => str(v[k], max);
  const edited = new Date(r.editedAt || Date.now());
  const found = await personFor(r, v);
  if (found.skip) return { skip: found.skip };
  const p = found.p;
  // (r.cells: the script sends only the cells a person changed, so nothing newer in the CRM is overwritten by them)
  if (r.id && !r.cells && p.updatedAt && edited < new Date(p.updatedAt) && !found.made) {
    // the CRM changed after this edit: only cells that still differ from the CRM's old value are not known here, so the CRM wins
    return { id: `p:${p._id}`, older: true };
  }
  let changes = 0;
  const infoCols = tab === 'All Leads' ? INFO : { Name: 'name', Contact: 'phone' };
  for (const [col, k] of Object.entries(infoCols)) {
    if (!(col in v)) continue;
    const nv = val(col);
    if (nv !== (p[k] || '') && (nv || col !== 'Name')) (p[k] = nv), changes++;
  }
  if ('Lead Date' in v) {
    const d = parseDay(v['Lead Date']) || val('Lead Date', 60);
    if (d !== (parseDay(p.leadDate) || p.leadDate || '')) (p.leadDate = d), changes++;
  }
  const { email, note: emailNote } = emailCell(v.Email);
  if (email && email !== p.email && !(await Contact.exists({ email, _id: { $ne: p._id } }))) (p.email = email), changes++;
  for (const k of ['Remarks', 'Email/Linkedin Sent Date']) {
    if (!(k in v)) continue;
    const nv = val(k, 4000);
    const cur = k === 'Remarks' ? remarksOf(p) : field(p, k);
    if (nv !== cur) setField(p, k, nv), changes++;
  }
  const cname = val('Company', 200);
  if (cname && (!p.companyId || companyKey(cname) !== companyKey(p.company))) {
    const co = await upsertCompany(cname, { source: 'Google Sheet' });
    if (co && String(co._id) !== String(p.companyId)) (p.companyId = co._id), (p.company = co.name), changes++;
  }
  if (changes) await p.save();
  if (found.made) await linkReferral(p, v, r);

  // Opportunity tab: the meeting's date and notes
  if (tab === 'Opportunity' && ('Meeting Date' in v || 'Meeting Notes' in v)) {
    const { Meeting } = await import('../actions.js');
    // their own meeting, else one of the company with no person on it (the same one the tab shows)
    const m = (await Meeting.findOne({ contact: p._id }).sort({ at: -1 })) || (p.companyId ? await Meeting.findOne({ company: p.companyId, contact: null }).sort({ at: -1 }) : null);
    const day = parseDay(v['Meeting Date']);
    const notes = val('Meeting Notes', 4000);
    if (m) {
      let mc = 0;
      if (day && day !== dayOf(m.at)) {
        const keep = new Date(m.at.getTime() + 5.5 * 3600000).toISOString().slice(11, 19); // same time of day
        m.at = new Date(`${day}T${keep}+05:30`);
        mc++;
      }
      if ('Meeting Notes' in v && notes !== (m.notes || '')) (m.notes = notes), mc++;
      if (mc) await m.save(), (changes += mc);
      // the notes are on the meeting now: the copy kept on the person goes (emptied notes must not come back)
      if ('Meeting Notes' in v && field(p, 'Meeting Notes')) setField(p, 'Meeting Notes', ''), await p.save();
    } else if (day) {
      await Meeting.create({ company: p.companyId, contact: p._id, at: new Date(`${day}T11:00:00+05:30`), status: day <= dayOf(new Date()) ? 'done' : 'set', sources: ['sheet'], notes: notes || field(p, 'Meeting Notes'), by: 'Team sheet' });
      changes++;
    } else if ('Meeting Notes' in v && notes !== field(p, 'Meeting Notes')) {
      // no meeting in the CRM and no date typed yet: the notes stay on the person (and go on the meeting once it has a date)
      setField(p, 'Meeting Notes', notes);
      await p.save();
      changes++;
    }
  }

  const fresh = await Contact.findById(p._id);
  const st = await applyStatus(fresh, v, await statusContext([fresh]), 'Team sheet');
  // typed here, or its company changed here: it stays in Opportunity (a status of All Leads moves it)
  const moved = r.id && r.cells && 'Company' in v && !field(p, TYPED) && !(val('Status') && !STAY.includes(val('Status')));
  if (tab === 'Opportunity' && (!r.id || moved)) {
    const last = await Contact.findById(p._id);
    setField(last, TYPED, new Date(Date.now() + 1000).toISOString());
    await last.save();
  }
  const note = [emailNote, st.note].filter(Boolean).join('\n');
  return { id: `p:${p._id}`, changed: changes + st.changed, made: !!found.made, ...(note ? { note } : {}) };
}

async function applyAccountRow(r) {
  const v = r.values || {};
  const val = (k, max = 500) => str(v[k], max);
  let c = null;
  const [kind, idv] = String(r.id || '').split(':');
  if (r.id) {
    if (kind !== 'c' || !mongoose.isValidObjectId(idv)) return { skip: 'This row belongs to another tab' };
    c = await Company.findById(idv);
    if (!c) return { skip: 'Not in the CRM any more (deleted there)' };
  } else {
    // a new account typed in the sheet: its person (by email) and company, then it becomes an account
    const found = await personFor({}, { ...v, Company: v['Brand name'] });
    if (found.skip) return { skip: found.skip };
    const p = found.p;
    if (!p.companyId && val('Brand name')) {
      const co = await upsertCompany(val('Brand name', 200), { source: 'Google Sheet' });
      p.companyId = co._id;
      p.company = co.name;
      await p.save();
    }
    if (!p.companyId) return { skip: 'Type the Brand name' };
    c = await Company.findById(p.companyId);
  }
  let changes = 0;
  if ('Brand name + campaign' in v && val('Brand name + campaign', 300) !== field(c, 'Campaign')) setField(c, 'Campaign', val('Brand name + campaign', 300)), changes++;
  if ('GST Company Name' in v && val('GST Company Name', 200) !== (c.billing?.legalName || '')) (c.billing = { ...(c.billing?.toObject?.() || c.billing || {}), legalName: val('GST Company Name', 200) }), changes++;
  let note = '';
  const gst = val('GST', 20).toUpperCase().replace(/\s/g, '');
  if ('GST' in v && gst !== (c.billing?.gst || '')) {
    if (!gst || /^\d{2}[A-Z0-9]{13}$/.test(gst)) (c.billing = { ...(c.billing?.toObject?.() || c.billing || {}), gst }), changes++;
    else note = `"${gst}" is not a GST number (15 characters)`;
  }
  if ('Remarks' in v && val('Remarks', 4000) !== remarksOf(c)) setField(c, 'Remarks', val('Remarks', 4000)), changes++;
  if ('Owner' in v && val('Owner', 60) !== (c.owner || '')) (c.owner = val('Owner', 60)), changes++;
  if (val('Brand name', 200) && val('Brand name', 200) !== c.name && !(await Company.exists({ key: companyKey(val('Brand name', 200)), _id: { $ne: c._id } }))) (c.name = val('Brand name', 200)), (c.key = companyKey(c.name)), changes++;
  const want = { live: 'account', wrapped: 'old_client' }[val('Status').toLowerCase()] || (!r.id ? 'account' : null);
  const from = c.stage;
  if (want && want !== c.stage) (c.stage = want), changes++;
  if (changes) await c.save();
  if (from !== c.stage) await stageChanged(c, from, c.stage); // an account gets its deal and tasks, as when converted in the CRM
  // the main person's name / email / mobile
  const main = (await mainPeople([c._id])).get(String(c._id));
  if (main) {
    const p = await Contact.findById(main._id);
    let pc = 0;
    if ('Name' in v && val('Name', 120) && val('Name', 120) !== p.name) (p.name = val('Name', 120)), pc++;
    if ('Mobile No' in v && val('Mobile No', 60) !== (p.phone || '')) (p.phone = val('Mobile No', 60)), pc++;
    const email = validEmail(v.Email);
    if (email && email !== p.email && !(await Contact.exists({ email, _id: { $ne: p._id } }))) (p.email = email), pc++;
    if (pc) await p.save(), (changes += pc);
  }
  return { id: `c:${c._id}`, changed: changes, ...(note ? { note } : {}) };
}

/** the company of a row in the Estimates / Invoice tab: by the email in column B */
async function companyByEmail(v) {
  const email = validEmail(v.Email);
  if (!email) return { skip: 'Type the client\'s Email in column B (the person must be in the CRM)' };
  const p = await Contact.findOne({ email }).select('companyId').lean();
  if (!p?.companyId) return { skip: `${email} is not in the CRM (or has no company)` };
  return { company: await Company.findById(p.companyId) };
}

async function applyEstimateRow(r) {
  const { ClientDoc, claimEstimateNumber } = await import('../documents.js');
  const v = r.values || {};
  const val = (k, max = 500) => str(v[k], max);
  let d;
  const [kind, idv] = String(r.id || '').split(':');
  if (r.id) {
    if (kind !== 'e' || !mongoose.isValidObjectId(idv)) return { skip: 'This row belongs to another tab' };
    d = await ClientDoc.findById(idv);
    if (!d) return { skip: 'Not in the CRM any more (deleted there)' };
  } else {
    const number = val('Estimate No', 40).toUpperCase();
    if (!number) return { skip: 'Type the Estimate No' };
    if (await ClientDoc.exists({ kind: 'estimate', number })) return { skip: `${number} is already used` };
    const co = await companyByEmail(v);
    if (co.skip) return co;
    const total = money(v.Amount);
    const sub = Math.round((total / 1.18) * 100) / 100;
    d = await ClientDoc.create({ company: co.company._id, kind: 'estimate', status: 'outside', number, estimate: { title: val('Description', 300), date: parseDay(v['Estimate Date']) || dayOf(new Date()), billTo: { name: val('Client', 200) || co.company.billing?.legalName || co.company.name, address: co.company.billing?.address || '', gst: co.company.billing?.gst || '' }, items: [], subtotal: sub, gstRate: total ? 18 : 0, gst: Math.round((total - sub) * 100) / 100, total }, fields: { campaignType: val('Campaign Type', 60), po: val('PO No', 60), sheetStatus: val('Status', 60) }, outside: { note: 'Added in the team sheet', by: 'Team sheet', at: new Date() }, by: 'Team sheet' });
    await claimEstimateNumber(number).catch(() => {});
    return { id: `e:${d._id}`, changed: 1 };
  }
  let changes = 0;
  const f = { ...(d.fields || {}) };
  const est = d.estimate?.toObject?.() || d.estimate || {};
  const set = (cond, fn) => cond && (fn(), changes++);
  set('Campaign Type' in v && val('Campaign Type', 60) !== (f.campaignType || ''), () => (f.campaignType = val('Campaign Type', 60)));
  set('PO No' in v && val('PO No', 60) !== (f.po || ''), () => (f.po = val('PO No', 60)));
  set('Status' in v && val('Status', 60) && val('Status', 60) !== (f.sheetStatus || ''), () => (f.sheetStatus = val('Status', 60)));
  set('Description' in v && val('Description', 300) !== (est.title || ''), () => (est.title = val('Description', 300)));
  set('Client' in v && val('Client', 200) && val('Client', 200) !== (est.billTo?.name || ''), () => (est.billTo = { ...(est.billTo || {}), name: val('Client', 200) }));
  const day = parseDay(v['Estimate Date']);
  set(day && day !== parseDay(est.date), () => (est.date = day));
  const total = money(v.Amount);
  set('Amount' in v && total && total !== (est.total || 0), () => {
    const rate = est.gstRate ?? 18;
    est.subtotal = Math.round((total / (1 + rate / 100)) * 100) / 100;
    est.gst = Math.round((total - est.subtotal) * 100) / 100;
    est.total = total;
  });
  const number = val('Estimate No', 40).toUpperCase();
  let note = '';
  if (number && number !== d.number) {
    if (await ClientDoc.exists({ kind: 'estimate', number, _id: { $ne: d._id } })) note = `${number} is already used by another estimate`;
    else (d.number = number), changes++;
  }
  if (changes) {
    d.fields = f;
    d.estimate = est;
    d.markModified('fields');
    await d.save();
  }
  return { id: `e:${d._id}`, changed: changes, ...(note ? { note } : {}) };
}

async function applyInvoiceRow(r) {
  const { Deal } = await import('../lifecycle.js');
  const v = r.values || {};
  const val = (k, max = 500) => str(v[k], max);
  let deal;
  let x;
  const [kind, did, xid] = String(r.id || '').split(':');
  if (r.id) {
    if (kind !== 'i' || !mongoose.isValidObjectId(did)) return { skip: 'This row belongs to another tab' };
    deal = await Deal.findById(did);
    x = deal?.documents.id(xid);
    if (!x) return { skip: 'Not in the CRM any more (deleted there)' };
  } else {
    if (!val('Invoice Number') && !money(v.Total)) return { skip: 'Type the Invoice Number and Total' };
    const co = await companyByEmail(v);
    if (co.skip) return co;
    deal = await Deal.findOne({ company: co.company._id }).sort({ createdAt: -1 });
    if (!deal) return { skip: `${co.company.name} is not an Account yet: convert it first (Accounts tab Status = Live)` };
    deal.documents.push({ kind: 'invoice_final', name: val('Particulars', 300) || 'Tax invoice', by: 'Team sheet', note: 'Added in the team sheet' });
    x = deal.documents.at(-1);
  }
  let changes = 0;
  const set = (k, nv) => {
    if (nv !== (x[k] ?? '') && !(typeof nv === 'number' && nv === Number(x[k] || 0))) (x[k] = nv), changes++;
  };
  if ('Invoice Date' in v && parseDay(v['Invoice Date'])) set('date', parseDay(v['Invoice Date']));
  if ('Client' in v) set('client', val('Client', 200));
  if ('Invoice Number' in v) set('number', val('Invoice Number', 60).toUpperCase());
  if ('Particulars' in v && val('Particulars', 300)) set('name', val('Particulars', 300));
  if ('Basic Amount' in v) set('basic', money(v['Basic Amount']));
  if ('GST' in v) set('gst', money(v.GST));
  if ('TDS %' in v) set('tdsRate', val('TDS %', 20));
  if ('Total' in v) set('amount', money(v.Total));
  if ('Status' in v) set('status', val('Status', 60));
  if ('Remarks' in v) set('remarks', val('Remarks', 2000));
  if (changes || !r.id) await deal.save();
  return { id: `i:${deal._id}:${x._id}`, changed: changes };
}

/** Google reads "+91 99..." as a sum: the cell then says #ERROR! or a minus number. Such a cell is never saved over the real one */
const PHONE_COLS = ['Mobile', 'Contact', 'Mobile No'];
function withoutBroken(r) {
  const values = {};
  const bad = [];
  for (const [k, x] of Object.entries(r?.values || {})) {
    const t = str(x, 60);
    if (/^#(ERROR!|REF!|VALUE!|NAME\?|N\/A|DIV\/0!|NUM!|NULL!)/.test(t) || /^Loading\.\.\.$/.test(t)) bad.push(k);
    else if (PHONE_COLS.includes(k) && /^-\d{5,}$/.test(t)) bad.push(k);
    else values[k] = x;
  }
  const phone = bad.some((k) => PHONE_COLS.includes(k));
  return { r: { ...r, values }, broken: bad.length ? `${bad.join(', ')} not saved: the sheet could not read it.${phone ? " Type the number without +, or with a ' in front: '+91 98765 43210" : ''}` : '' };
}

/* ---------------- routes ---------------- */
const router = Router();
router.use(guard);

router.get('/tabs', (_req, res) => res.json({ tabs: TABS, ffu: FFU_STATUSES }));
router.get('/team', ah(async (_req, res) => res.json({ emails: await teamEmails() })));

router.get(
  '/rows',
  ah(async (req, res) => {
    // one account's files (for its Drive folder)
    if (mongoose.isValidObjectId(req.query.company)) {
      const c = await Company.findById(String(req.query.company)).select('stage').lean();
      const files = c && ACCOUNT.includes(c.stage) ? (await accountFiles([c._id])).get(String(c._id)) || [] : [];
      return res.json({ rows: [{ company: String(req.query.company), files }] });
    }
    const name = String(req.query.tab || '');
    if (!tabOf(name)) throw fail(400, `Unknown tab "${name}"`);
    res.json({ tab: name, headers: tabOf(name).headers, rows: await tabRows(name), now: new Date().toISOString() });
  })
);

router.post(
  '/rows',
  ah(async (req, res) => {
    const name = String(req.body?.tab || '');
    if (!tabOf(name)) throw fail(400, `Unknown tab "${name}"`);
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 500) : [];
    const out = [];
    for (const row of rows) {
      const { r, broken } = withoutBroken(row);
      try {
        if (broken && r.id && !Object.keys(r.values).length) {
          out.push({ key: r.key, id: r.id, changed: 0, note: broken });
          continue;
        }
        const done = name === 'Accounts' ? await applyAccountRow(r) : name === 'Estimates' ? await applyEstimateRow(r) : name === 'Invoice' ? await applyInvoiceRow(r) : await applyPersonRow(name, r);
        if (broken) done.note = [done.note, broken].filter(Boolean).join('\n');
        out.push({ key: r.key, ...done });
      } catch (e) {
        out.push({ key: r.key, skip: e.message });
      }
    }
    const last = (await getSetting('sheetSync', null)) || {};
    await setSetting('sheetSync', { ...last, at: new Date(), [name]: { rows: rows.length, changed: out.filter((x) => x.changed).length } });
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
