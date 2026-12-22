// One company, many people: find the company of an email domain, list companies that look like the same one,
// and merge two companies into one. Brands of one group can share a domain (Mamaearth / The Derma Co on honasa),
// so companies are never joined on their own: the CRM suggests, a person presses Merge.
import { Company, Contact, User, STAGE_RANK } from './models.js';
import { Action, ManualEmail, Meeting, ScheduledEmail } from './actions.js';
import { ClientDoc } from './documents.js';
import { Deal } from './lifecycle.js';
import { HrTask } from './hr-models.js';
import { config } from './config.js';

const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|aol|rediffmail|proton|protonmail|pm|zoho|zohomail|gmx|mail|yandex|hey|fastmail)\.[a-z.]+$/i;
/** the company part of an email ("brand.com"), or '' for Gmail etc. and our own domain */
export function domainOf(email) {
  const d = String(email || '').trim().toLowerCase().split('@')[1] || '';
  const own = [config.fromEmail, config.imap?.user].map((e) => String(e || '').toLowerCase().split('@')[1]).filter(Boolean);
  return !d || !/\./.test(d) || FREE_MAIL.test(d) || own.includes(d) ? '' : d;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const onDomain = (d) => ({ email: new RegExp(`@${esc(d)}$`, 'i') });

/** the one company whose people use this domain (null when none, or when several companies use it) */
export async function companyByDomain(email) {
  const d = domainOf(email);
  if (!d) return null;
  const ids = (await Contact.distinct('companyId', { ...onDomain(d), companyId: { $ne: null } })).map(String);
  return ids.length === 1 ? Company.findById(ids[0]) : null;
}

/** people saved without a company name: they join the company of their email domain (only when exactly one fits) */
export async function joinByDomain(contacts) {
  let joined = 0;
  for (const c of contacts) {
    if (!c?._id || c.companyId || !c.email) continue;
    const co = await companyByDomain(c.email);
    if (!co) continue;
    await Contact.updateOne({ _id: c._id, $or: [{ companyId: null }, { companyId: { $exists: false } }] }, { $set: { companyId: co._id, company: c.company || co.name } });
    joined++;
  }
  return joined;
}

/** other companies whose people use the same email domain as this one's people ("maybe the same company") */
export async function sameDomainCompanies(companyId) {
  const people = await Contact.find({ companyId }).select('email').lean();
  const domains = [...new Set(people.map((p) => domainOf(p.email)).filter(Boolean))];
  if (!domains.length) return [];
  const others = await Contact.find({ $or: domains.map(onDomain), companyId: { $nin: [null, companyId] } }).select('companyId email').lean();
  const by = new Map();
  for (const o of others) {
    const k = String(o.companyId);
    if (!by.has(k)) by.set(k, { people: 0, domains: new Set() });
    by.get(k).people++;
    by.get(k).domains.add(domainOf(o.email));
  }
  if (!by.size) return [];
  const cos = await Company.find({ _id: { $in: [...by.keys()] } }).select('name stage').lean();
  return Promise.all(
    cos.map(async (c) => ({ _id: c._id, name: c.name, stage: c.stage, people: by.get(String(c._id)).people, domains: [...by.get(String(c._id)).domains], ...(await mergeBlock(c)) }))
  );
}

/** a company that already has an account, a deal, bills or a client login is never merged away (it can be the one kept) */
async function mergeBlock(c) {
  if (['account', 'old_client'].includes(c.stage)) return { blocked: 'it is an account' };
  if (await Deal.exists({ company: c._id })) return { blocked: 'it has a deal' };
  if (await ClientDoc.exists({ company: c._id })) return { blocked: 'it has an estimate / agreement / invoice' };
  if (await User.exists({ role: 'client', companyId: c._id })) return { blocked: 'it has a client login' };
  return {};
}

/** move everything of company `fromId` into `intoId`, then delete `fromId` */
export async function mergeCompanies(intoId, fromId) {
  if (String(intoId) === String(fromId)) throw Object.assign(new Error('Choose another company'), { status: 400 });
  const [into, from] = await Promise.all([Company.findById(intoId), Company.findById(fromId)]);
  if (!into || !from) throw Object.assign(new Error('Company not found'), { status: 404 });
  const block = await mergeBlock(from);
  if (block.blocked) throw Object.assign(new Error(`${from.name} can't be merged away: ${block.blocked}. Open ${from.name} and merge ${into.name} into it instead.`), { status: 409 });

  const people = await Contact.updateMany({ companyId: from._id }, { $set: { companyId: into._id, company: into.name } });
  const moved = { people: people.modifiedCount };
  for (const [name, M] of Object.entries({ needsYou: Action, meetings: Meeting, plannedEmails: ScheduledEmail, handWritten: ManualEmail, tasks: HrTask })) {
    moved[name] = (await M.updateMany({ company: from._id }, { $set: { company: into._id } })).modifiedCount;
  }
  const { LinkedinLead } = await import('./linkedin.js');
  moved.linkedin = (await LinkedinLead.updateMany({ company: from._id }, { $set: { company: into._id } })).modifiedCount;
  const { WebsiteLead } = await import('./routes/website-leads.js');
  moved.websiteForms = (await WebsiteLead.updateMany({ companyId: from._id }, { $set: { companyId: into._id } })).modifiedCount;

  // empty details are filled from the merged one; the stage furthest along wins (an account stays an account)
  for (const k of ['website', 'industry', 'location', 'linkedin', 'owner']) if (!into[k] && from[k]) into[k] = from[k];
  const main = (s) => ['cold', 'hot', 'opportunity'].includes(s);
  if (main(into.stage) && main(from.stage) && (STAGE_RANK[from.stage] || 0) > (STAGE_RANK[into.stage] || 0)) into.stage = from.stage;
  into.notes = [into.notes, from.notes].filter(Boolean).join('\n\n').slice(0, 20000) || into.notes;
  into.updatedAt = new Date();
  await into.save();
  await from.deleteOne();
  return { kept: { _id: into._id, name: into.name, stage: into.stage }, removed: from.name, moved };
}
