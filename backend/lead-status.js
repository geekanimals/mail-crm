// Lead status: one word for where a person is, the same in the CRM and in the team sheet.
//   Email:      Email leads (replied) · Email leads - NI · Email referred someone · Email future follow ups
//   Meeting:    Meeting to be done · Meeting done · Opportunity · Group created (stays in Opportunity) · Accounts
//   After it:   After meeting NI · After meeting NR · After meeting FFU
//   LinkedIn:   LinkedIn connect · LinkedIn leads · LinkedIn NI · LinkedIn referred someone · LinkedIn FFU
//   Others (email bounce)
// The CRM works most of it out by itself (a reply, a meeting, a bounce, a stage change, a Needs you decision ...).
// A status chosen by hand (on the person's page or in the sheet) wins while it is the newest thing that happened.
// FFU statuses need the date, subject and message: the email goes by itself on that date (LinkedIn FFU: a reminder
// on the LinkedIn board instead, since LinkedIn messages are sent by a person).
import { Company, Contact, Enrollment, Suppression, bumpStage, stageChanged } from './models.js';

export const LEAD_STATUSES = [
  'Email leads',
  'Email leads - NI',
  'Email referred someone',
  'Email future follow ups',
  'Meeting to be done',
  'Meeting done',
  'Opportunity',
  'Group created',
  'Accounts',
  'After meeting NI',
  'After meeting NR',
  'After meeting FFU',
  'LinkedIn connect',
  'LinkedIn leads',
  'LinkedIn NI',
  'LinkedIn referred someone',
  'LinkedIn FFU',
  'Others (email bounce)',
];
export const FFU_STATUSES = ['Email future follow ups', 'After meeting FFU', 'LinkedIn FFU'];
/** people with these statuses show in the sheet's Opportunity tab (with everyone whose company is an Opportunity) */
export const OPPORTUNITY_STATUSES = ['Meeting done', 'Opportunity', 'Group created', 'After meeting NI', 'After meeting NR', 'After meeting FFU'];
const ACCOUNT = ['account', 'old_client'];
const t = (d) => (d ? new Date(d).getTime() || 0 : 0);
const actions = () => import('./actions.js');
const linkedin = () => import('./linkedin.js');

/** what is needed to work out many people's status at once: their companies, meetings, LinkedIn cards, referrals */
export async function statusContext(people) {
  const { Meeting } = await actions();
  const { LinkedinLead } = await linkedin();
  const ids = people.map((p) => p._id);
  const coIds = [...new Set(people.map((p) => String(p.companyId?._id || p.companyId || '')).filter(Boolean))];
  const [companies, meetings, li, referred] = await Promise.all([
    Company.find({ _id: { $in: coIds } }).select('name stage stageAt updatedAt').lean(),
    Meeting.find({ $or: [{ contact: { $in: ids } }, { company: { $in: coIds } }] }).select('contact company at status updatedAt createdAt notes').sort({ at: -1 }).lean(),
    LinkedinLead.find({ contact: { $in: ids } }).select('contact stage lastAt updatedAt closedReason nextAt').lean(),
    Contact.find({ companyId: { $in: coIds }, referredBy: { $nin: ['', null] } }).select('companyId referredBy createdAt').lean(),
  ]);
  const meet = new Map();
  for (const m of meetings) {
    const k = m.contact ? `p:${m.contact}` : `c:${m.company}`;
    if (!meet.has(k)) meet.set(k, m); // newest first
    if (m.company && m.status !== 'cancelled' && !meet.has(`any:${m.company}`)) meet.set(`any:${m.company}`, m); // the company's newest meeting, whoever it is with
  }
  return {
    companies: new Map(companies.map((c) => [String(c._id), c])),
    meet,
    li: new Map(li.map((l) => [String(l.contact), l])),
    referred, // people who came as a referral (referredBy = the referrer's name)
  };
}

/** the person's status now: the newest of what the CRM saw and what was chosen by hand */
export function statusOf(p, ctx) {
  const cid = String(p.companyId?._id || p.companyId || '');
  const c = ctx.companies.get(cid) || (p.companyId?.stage ? p.companyId : null);
  const m = ctx.meet.get(`p:${p._id}`) || ctx.meet.get(`c:${cid}`) || null;
  const li = ctx.li.get(String(p._id)) || null;
  const met = m?.status === 'done' || c?.stage === 'opportunity' || OPPORTUNITY_STATUSES.includes(p.leadStatus);
  const facts = [];
  if (p.repliedAt) facts.push(['Email leads', t(p.repliedAt)]);
  if (li) {
    const at = t(li.lastAt) || t(li.updatedAt);
    const s = { connected: 'LinkedIn connect', message_sent: 'LinkedIn connect', followup: 'LinkedIn FFU', replied: 'LinkedIn leads' }[li.stage];
    if (s) facts.push([s, at]);
    if (li.stage === 'closed' && /not interested|\bni\b/i.test(li.closedReason || '')) facts.push(['LinkedIn NI', at]);
  }
  const name = String(p.name || '').trim().toLowerCase();
  const ref = name && ctx.referred.filter((x) => String(x.companyId) === cid && String(x._id) !== String(p._id) && String(x.referredBy || '').toLowerCase().startsWith(name));
  if (ref?.length) facts.push([li?.stage === 'replied' ? 'LinkedIn referred someone' : 'Email referred someone', Math.max(...ref.map((x) => t(x.createdAt)))]);
  if (m && m.status !== 'cancelled') facts.push([m.status === 'done' ? 'Meeting done' : 'Meeting to be done', t(m.updatedAt)]);
  if (c?.stage === 'opportunity') facts.push(['Opportunity', t(c.stageAt) || Math.max(0, ...facts.filter(([s]) => s !== 'Meeting done').map(([, at]) => at)) + 1]);
  if (p.outcome === 'not_interested') facts.push([met ? 'After meeting NI' : li?.stage === 'closed' ? 'LinkedIn NI' : 'Email leads - NI', t(p.outcomeAt)]);
  if (p.outcome === 'later') facts.push([met ? 'After meeting FFU' : 'Email future follow ups', t(p.outcomeAt)]);
  if (p.status === 'bounced') facts.push(['Others (email bounce)', t(p.bounce?.at) || t(p.updatedAt)]);
  // an account beats everything the CRM saw before it became one
  if (c && ACCOUNT.includes(c.stage)) facts.push(['Accounts', Math.max(t(c.stageAt), ...facts.map(([, at]) => at), 0) + 1]);
  if (p.leadStatus && LEAD_STATUSES.includes(p.leadStatus)) facts.push([p.leadStatus, t(p.leadStatusAt) + 10000]); // what the CRM does because of it (a few seconds later) never hides the hand-picked word
  if (!facts.length) return '';
  return facts.reduce((a, b) => (b[1] >= a[1] ? b : a))[0];
}

/** one person's status (loads what it needs) */
export async function statusOfOne(p) {
  return statusOf(p, await statusContext([p]));
}

const stopSequence = (contactId) => Enrollment.updateMany({ contact: contactId, status: 'active' }, { $set: { status: 'stopped', paused: false } });
/** 10 AM (India) on that day: when an FFU email goes */
export function ffuSendTime(day) {
  const d = String(day || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const at = new Date(`${d}T10:00:00+05:30`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * set a person's status by hand (person page or team sheet) and do what it means in the CRM.
 * ffu: { date: 'YYYY-MM-DD', subject, message } - needed for FFU statuses
 */
export async function setLeadStatus(contact, status, { ffu = {}, by = 'admin', from = 'CRM' } = {}) {
  status = String(status || '').trim();
  if (status && !LEAD_STATUSES.includes(status)) throw Object.assign(new Error(`Unknown status "${status}"`), { status: 400 });
  const A = await actions();
  const p = contact instanceof Contact ? contact : await Contact.findById(contact);
  if (!p) throw Object.assign(new Error('Person not found'), { status: 404 });
  const now = new Date();
  const isFfu = FFU_STATUSES.includes(status);
  let sendAt = null;
  if (isFfu) {
    sendAt = ffuSendTime(ffu.date);
    const subject = String(ffu.subject || '').trim();
    const message = String(ffu.message || '').trim();
    if (!sendAt) throw Object.assign(new Error('FFU date is needed (the day the follow-up goes)'), { status: 400 });
    if (status !== 'LinkedIn FFU' && (!subject || !message)) throw Object.assign(new Error('FFU subject and FFU message are needed for a future follow-up email'), { status: 400 });
    if (status === 'LinkedIn FFU' && !message) throw Object.assign(new Error('FFU message is needed (what to send on LinkedIn)'), { status: 400 });
    if (status !== 'LinkedIn FFU' && !p.email) throw Object.assign(new Error('This person has no email, so an email follow-up cannot go. Use LinkedIn FFU.'), { status: 400 });
    p.laterAt = sendAt;
    p.ffuSubject = subject.slice(0, 300);
    p.ffuBody = message.slice(0, 20000);
  }
  p.leadStatus = status;
  p.leadStatusAt = now;
  p.leadStatusBy = `${by}${from !== 'CRM' ? ` (${from})` : ''}`;
  const setOutcome = (o, reason) => {
    p.outcome = o;
    p.outcomeAt = now;
    p.outcomeReason = reason || `${status} (${from})`;
  };
  // an earlier FFU set by hand is replaced by this one
  await A.ScheduledEmail.updateMany({ contact: p._id, status: { $in: ['scheduled', 'held'] }, by: /^Status: / }, { $set: { status: 'cancelled', error: `Status changed to ${status || 'none'}` } });

  if (['Email leads - NI', 'After meeting NI', 'LinkedIn NI'].includes(status)) {
    setOutcome('not_interested', 'other');
    await A.cancelScheduled(p._id, `Status: ${status}`);
    await stopSequence(p._id);
  } else if (['Email future follow ups', 'After meeting FFU'].includes(status)) {
    setOutcome('later');
    await A.cancelScheduled(p._id, `Status: ${status}`);
    await stopSequence(p._id);
  } else if (status === 'After meeting NR') {
    await stopSequence(p._id);
  } else if (status === 'Others (email bounce)') {
    p.status = 'bounced';
    p.bounce = { reason: 'Marked as bounced', detail: '', at: now, via: 'status' };
    if (p.email) await Suppression.updateOne({ email: p.email }, { $set: { reason: 'bounced' } }, { upsert: true });
    await A.cancelScheduled(p._id, 'Bounced');
    await stopSequence(p._id);
  } else if (status && p.outcome && !['LinkedIn connect'].includes(status)) {
    // a positive status takes them out of "later" / "not interested"
    p.outcome = null;
    p.outcomeReason = null;
  }
  if (['Email referred someone', 'LinkedIn referred someone'].includes(status)) await stopSequence(p._id);
  await p.save();

  // the email for an FFU (goes by itself on the day, from the follow-up mailbox)
  if (isFfu && status !== 'LinkedIn FFU') {
    await A.ScheduledEmail.create({ contact: p._id, company: p.companyId, kind: status === 'After meeting FFU' ? 'after_meeting' : 'later', sendAt, subject: p.ffuSubject, body: p.ffuBody, ownSubject: true, by: `Status: ${by}` });
  }

  // the company
  const c = p.companyId ? await Company.findById(p.companyId) : null;
  const moveTo = async (stage) => {
    if (!c || c.stage === stage) return;
    const fromStage = c.stage;
    c.stage = stage;
    await c.save();
    await stageChanged(c, fromStage, stage);
  };
  if (c) {
    if (['Email leads', 'Email referred someone', 'Meeting to be done', 'LinkedIn leads', 'LinkedIn referred someone'].includes(status)) {
      if (['later', 'not_interested'].includes(c.stage)) await moveTo('hot');
      else await bumpStage(c._id, 'hot');
    } else if (['Meeting done', 'Opportunity', 'Group created'].includes(status)) {
      if (!ACCOUNT.includes(c.stage)) await moveTo('opportunity');
    } else if (status === 'Accounts') {
      if (!ACCOUNT.includes(c.stage)) await moveTo('account');
    } else if (['Email leads - NI', 'After meeting NI', 'LinkedIn NI', 'Email future follow ups', 'After meeting FFU'].includes(status)) {
      await A.settleCompany(c._id);
    }
  }

  // meetings: "Meeting done" closes the planned one
  if (status === 'Meeting done') {
    await A.Meeting.findOneAndUpdate({ $or: [{ contact: p._id }, ...(c ? [{ company: c._id }] : [])], status: 'set' }, { $set: { status: 'done', by: p.leadStatusBy } }, { sort: { at: -1 } });
  }

  // LinkedIn board
  if (status.startsWith('LinkedIn')) {
    const L = await linkedin();
    let lead = await L.LinkedinLead.findOne({ contact: p._id });
    if (!lead) lead = await L.LinkedinLead.create({ contact: p._id, company: p.companyId, by: p.leadStatusBy, history: [{ type: 'added', at: now, by: p.leadStatusBy }] });
    const note = `Status: ${status} (${from})`;
    if (status === 'LinkedIn connect' && !['connected', 'message_sent', 'followup', 'replied'].includes(lead.stage)) await L.step(lead, 'moved', { stage: 'connected', by: p.leadStatusBy, note });
    else if (['LinkedIn leads', 'LinkedIn referred someone'].includes(status) && lead.stage !== 'replied') await L.step(lead, 'replied', { by: p.leadStatusBy, note });
    else if (status === 'LinkedIn NI' && lead.stage !== 'closed') await L.step(lead, 'closed', { by: p.leadStatusBy, reason: 'Not interested', note });
    else if (status === 'LinkedIn FFU') {
      if (lead.stage !== 'followup') await L.step(lead, 'moved', { stage: 'followup', followups: Math.max(1, lead.followups || 0), by: p.leadStatusBy, note });
      await L.LinkedinLead.updateOne({ _id: lead._id }, { $set: { nextAt: sendAt }, $push: { history: { type: 'note', note: `Follow up on ${ffu.date}: ${p.ffuBody}`.slice(0, 3000), at: now, by: p.leadStatusBy } } });
    }
  }

  // Needs you: a question this status answers goes away
  const answers = ['reply', 'manual'];
  if (['Meeting done', 'Opportunity', 'Group created', 'Accounts', 'After meeting NI', 'After meeting NR', 'After meeting FFU'].includes(status)) answers.push('meeting_outcome');
  if (status) {
    await A.Action.updateMany(
      { contact: p._id, kind: { $in: answers }, status: 'open' },
      { $set: { status: 'done', decidedBy: p.leadStatusBy, decidedAt: now, decision: { note: `Status set to ${status}` } } }
    );
  }
  return p;
}
