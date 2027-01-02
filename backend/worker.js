// The automation: sends due emails every minute and checks the inbox for replies.
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import cron from 'node-cron';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config, imapReady, smtpReady } from './config.js';
import { Campaign, Company, Contact, EmailLog, Enrollment, Reply, STAGE_RANK, Suppression, bumpStage, companyFromSheet, getSetting, setSetting, remember, notify, upsertCompany } from './models.js';
import { bounceReason, buildEmail, sendMail, isBadAddress, parseCc, unsubscribeUrl } from './mail.js';
import { FOLLOW_UPS, SIGNATURE, SIGNATURE_KEY } from './templates.js';
import { joinNewsletter, runNewsletters } from './newsletter.js';
import { askMeetingOutcomes, backfillReferrals, checkSentFolder, classifyReply, onReply, runScheduled, suggestMeeting, suggestReferral } from './actions.js';
import { syncCalendars, invitesIn } from './calendar.js';

const DAY = 86400000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const status = { lastRun: null, lastResult: null, lastReplyCheck: null, imapError: null };

/* ---------------- time helpers (TIMEZONE from .env) ---------------- */
function tzNow(d = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short' })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  );
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, wd: p.weekday };
}
export function startOfToday() {
  const n = tzNow();
  const guess = Date.UTC(n.y, n.m - 1, n.d);
  const g = tzNow(new Date(guess));
  const offset = Date.UTC(g.y, g.m - 1, g.d, g.h) - guess;
  return new Date(guess - offset);
}
/** when an email due at `at` actually goes: the first moment inside sending hours (weekends skipped) */
export function expectedSendAt(at) {
  let t = Math.max(new Date(at).getTime(), Date.now());
  const Q = 15 * 60000; // check every 15 minutes (works for half-hour time zones like India)
  if (!inSendWindow(new Date(t))) t = Math.ceil(t / Q) * Q;
  for (let i = 0; i < 4 * 24 * 15 && !inSendWindow(new Date(t)); i++) t += Q;
  return new Date(t);
}
/** older emails (follow-ups + first emails left from an earlier day) wait for PENDING_START_HOUR; today's upload does not */
export const olderEmailsOpen = () => pendingOpen();
const pendingOpen = (at = new Date()) => tzNow(at).h >= config.pendingStart || config.pendingStart <= config.windowStart;
export function expectedPendingAt(at) {
  let t = expectedSendAt(at).getTime();
  const Q = 15 * 60000;
  for (let i = 0; i < 4 * 24 * 15 && !(inSendWindow(new Date(t)) && pendingOpen(new Date(t))); i++) t = expectedSendAt(new Date(t + Q)).getTime();
  return new Date(t);
}
/** an email of today's upload: a first email whose person was put in the campaign today */
const isFresh = (e, today = startOfToday()) => e.step === 0 && e.createdAt && new Date(e.createdAt) >= today;

/** start of the next sending day after `t` (skips the rest of today's sending hours, weekends too) */
function nextSendDay(t) {
  const Q = 15 * 60000;
  let x = Math.ceil(new Date(t).getTime() / Q) * Q;
  for (let i = 0; i < 4 * 24 && inSendWindow(new Date(x)); i++) x += Q; // to the end of today's window
  return expectedSendAt(new Date(x)).getTime();
}
const dayKey = (t) => { const n = tzNow(new Date(t)); return `${n.y}-${n.m}-${n.d}`; };

/**
 * The real date each running email goes out, like the queue sends them:
 * oldest due first, at most DAILY_SEND_LIMIT a day and HOURLY_SEND_LIMIT an hour, inside sending hours, no weekends.
 * Returns Map(enrollmentId -> Date). Paused people / campaigns are left out.
 */
let projected = { at: 0, map: null };
export const forgetProjection = () => (projected = { at: 0, map: null });
export async function projectQueue() {
  if (projected.map && Date.now() - projected.at < 60000) return projected.map; // same answer for a minute (fast paging)
  projected = { at: Date.now(), map: await buildProjection() };
  return projected.map;
}
let sentTodayCache = 0;
async function buildProjection() {
  sentTodayCache = await sentToday();
  const campaigns = await Campaign.find({ status: 'active' }).select('_id').lean();
  const list = (await Enrollment.find({ status: 'active', paused: { $ne: true }, campaign: { $in: campaigns.map((c) => c._id) } })
    .select('nextSendAt step createdAt').lean())
    .map((e) => {
      const due = new Date(e.nextSendAt || Date.now());
      // today's upload only counts as new today; if it can't go today it waits with the older emails tomorrow
      const fresh = isFresh(e) && dayKey(expectedSendAt(due)) === dayKey(Date.now()) && sentTodayCache < config.dailyLimit;
      return { id: String(e._id), first: fresh, step0: e.step === 0, due: due.getTime(), ready: (fresh ? expectedSendAt(due) : expectedPendingAt(due)).getTime() };
    });
  const out = new Map();
  if (!list.length) return out;
  // same order as the queue: of the emails that are due, today's upload goes first, then the longest-waiting one
  const before = (a, b) => (a.first !== b.first ? (a.first ? -1 : 1) : a.step0 !== b.step0 ? (a.step0 ? -1 : 1) : a.due - b.due); // today's upload, then first emails left from earlier, then follow-ups
  let cursor = expectedSendAt(new Date()).getTime();
  const today = dayKey(Date.now());
  let dayLeft = config.dailyLimit - (dayKey(cursor) === today ? await sentToday() : 0);
  let hourLeft = config.hourlyLimit - (dayKey(cursor) === today ? await sentLastHour() : 0);
  let hourStart = cursor;
  let left = list;
  for (let guard = 0; left.length && guard < 20000; guard++) {
    if (dayLeft <= 0) { cursor = nextSendDay(cursor); dayLeft = config.dailyLimit; hourLeft = config.hourlyLimit; hourStart = cursor; continue; }
    if (hourLeft <= 0) {
      const t = expectedSendAt(new Date(hourStart + 3600000)).getTime();
      if (dayKey(t) !== dayKey(cursor)) dayLeft = config.dailyLimit;
      cursor = t; hourStart = t; hourLeft = config.hourlyLimit;
      continue;
    }
    let pick = null;
    const olderOk = pendingOpen(new Date(cursor)); // older emails only from PENDING_START_HOUR
    for (const e of left) if (e.ready <= cursor && (e.first || olderOk) && (!pick || before(e, pick) < 0)) pick = e;
    if (!pick) {
      // nothing can go yet: jump to the next moment something can
      const olderAt = olderOk ? cursor : expectedPendingAt(new Date(cursor)).getTime();
      const t = Math.min(...left.map((e) => (e.first ? e.ready : Math.max(e.ready, olderAt))));
      if (dayKey(t) !== dayKey(cursor)) { dayLeft = config.dailyLimit; hourLeft = config.hourlyLimit; hourStart = t; }
      cursor = t;
      continue;
    }
    if (cursor - hourStart >= 3600000) { hourStart = cursor; hourLeft = config.hourlyLimit; }
    out.set(pick.id, new Date(cursor));
    left = left.filter((e) => e !== pick);
    dayLeft--;
    hourLeft--;
  }
  return out;
}
export function inSendWindow(at = new Date()) {
  const n = tzNow(at);
  if (config.skipWeekends && (n.wd === 'Sat' || n.wd === 'Sun')) return false;
  const { windowStart: a, windowEnd: b } = config;
  return a === b || (a < b ? n.h >= a && n.h < b : n.h >= a || n.h < b);
}
const isWeekend = (d) => ['Sat', 'Sun'].includes(tzNow(d).wd);
/** Thursday + 2 working days = Monday (Sat/Sun are not counted). Same time of day. */
export function addWorkingDays(from, n) {
  let t = new Date(from).getTime();
  if (!config.skipWeekends) return new Date(t + n * DAY);
  for (let left = Math.max(1, n); left > 0; ) {
    t += DAY;
    if (!isWeekend(new Date(t))) left--;
  }
  return new Date(t);
}

/* ---------------- CC ---------------- */
// CC from the frontend (Settings) wins over MAIL_CC in .env; a campaign can have its own.
export const globalCc = async () => (await getSetting('cc', null)) ?? config.cc;
const campaignCc = async (campaign) => parseCc(campaign.cc ?? (await globalCc()));
// Our own CC people must never count as "the lead replied"
async function isCcAddress(email) {
  const all = [await globalCc(), config.cc, ...(await Campaign.distinct('cc'))].join(',');
  return parseCc(all).includes(email);
}

export const sentLastHour = () => EmailLog.countDocuments({ status: 'sent', sentAt: { $gte: new Date(Date.now() - 3600000) } });
// the daily limit counts everything this mailbox sends: campaign emails + agreements / estimates sent to clients
export const sentToday = async () => {
  const { ClientDoc } = await import('./documents.js');
  const [mails, docs] = await Promise.all([EmailLog.countDocuments({ status: 'sent', sentAt: { $gte: startOfToday() } }), ClientDoc.countDocuments({ sentAt: { $gte: startOfToday() } })]);
  return mails + docs;
};

/* ---------------- contact state changes ---------------- */
export const stopAll = (contactId, status) => Enrollment.updateMany({ contact: contactId, status: 'active' }, { $set: { status } });

// pipeline: false = the reply is "not interested" / "later" / "out of office": the company does not move until a person decides
export async function markReplied(contact, { enrollment, from, subject, snippet, messageId, at = new Date(), pipeline = true } = {}) {
  const enr = enrollment || (await Enrollment.findOne({ contact: contact._id, step: { $gt: 0 } }).sort({ lastSentAt: -1 }));
  if (enr && enr.status !== 'replied') {
    enr.status = 'replied';
    enr.repliedAfterStep = enr.step;
    await enr.save();
  }
  await stopAll(contact._id, 'replied');
  await Contact.updateOne({ _id: contact._id, status: { $nin: ['unsubscribed', 'bounced'] } }, { $set: { status: 'replied', repliedAt: at } });
  let reply;
  try {
    reply = await Reply.create({ contact: contact._id, campaign: enr?.campaign, afterStep: enr?.step, from: from || contact.email, subject, snippet, messageId, receivedAt: at });
  } catch (e) {
    if (e?.code === 11000) return null; // the same email was already saved (e.g. by another server) - no second copy, no second alert
    throw e;
  }
  await notify('replied', contact, { campaign: enr?.campaign, step: enr?.step, text: snippet || subject || '' });
  if (pipeline) await movePipeline(contact).catch((e) => console.error('[pipeline]', e.message));
  return reply;
}

/** A reply moves the company forward: first reply -> Hot lead, replies again (conversation going) -> Opportunity */
export async function movePipeline(contact) {
  let companyId = contact.companyId;
  if (!companyId && contact.company) {
    const c = await upsertCompany(contact.company, {});
    companyId = c?._id;
    if (companyId) await Contact.updateOne({ _id: contact._id }, { $set: { companyId } });
  }
  if (!companyId) return;
  await bumpStage(companyId, await stageFromReplies(companyId));
}

// real replies (not out-of-office, not "unsubscribe") from people of this company
export async function stageFromReplies(companyId) {
  const people = await Contact.find({ companyId, status: 'replied' }).select('_id').lean();
  if (!people.length) return null;
  const replies = await Reply.countDocuments({ contact: { $in: people.map((p) => p._id) }, isAutoReply: false });
  return Math.max(replies, 1) >= 2 ? 'opportunity' : 'hot';
}

/**
 * Run at start: companies whose people already replied before this feature existed get their stage too.
 * Same rule as stageFromReplies (1 real reply -> Hot lead, 2 or more -> Opportunity; only ever forward),
 * but in 4 queries for all companies together instead of 5 per company.
 */
export async function syncPipeline() {
  const people = await Contact.find({ status: 'replied', companyId: { $exists: true, $ne: null } }).select('_id companyId').lean();
  if (!people.length) return 0;
  const ids = [...new Set(people.map((p) => String(p.companyId)))];
  const [counts, companies] = await Promise.all([
    Reply.aggregate([{ $match: { contact: { $in: people.map((p) => p._id) }, isAutoReply: false } }, { $group: { _id: '$contact', n: { $sum: 1 } } }]),
    mongoose.connection.collection('companies').find({ _id: { $in: ids.map((i) => new mongoose.Types.ObjectId(i)) } }, { projection: { stage: 1 } }).toArray(),
  ]);
  const repliesOf = Object.fromEntries(counts.map((c) => [String(c._id), c.n]));
  const replies = {}; // company -> real replies from its people
  for (const p of people) replies[String(p.companyId)] = (replies[String(p.companyId)] || 0) + (repliesOf[String(p._id)] || 0);
  let moved = 0;
  for (const c of companies) {
    const target = Math.max(replies[String(c._id)] || 0, 1) >= 2 ? 'opportunity' : 'hot';
    if (STAGE_RANK[target] > (STAGE_RANK[c.stage] ?? 0)) {
      await bumpStage(c._id, target); // only the few that really move are touched (and get their lifecycle tasks)
      moved++;
    }
  }
  return moved;
}

export async function markUnsubscribed(contact) {
  await Contact.updateOne({ _id: contact._id }, { $set: { status: 'unsubscribed' } });
  await stopAll(contact._id, 'unsubscribed');
  await remember(contact.email, 'unsubscribed');
  await notify('unsubscribed', contact);
}

// a 4xx answer is temporary ("try again later"): the contact is only marked bounced on the 3rd one.
// Some 4xx answers are really permanent (their domain has no mailboxes, the address does not exist): those bounce at once.
const PERMANENT_REASONS = ['Email address does not exist', 'Email domain does not exist', 'Their domain has no working mailboxes', 'Their mailbox is disabled'];
const SOFT_LIMIT = 3;
async function markBounced(contact, why = null) {
  const temporary = why && /^4/.test(String(why.code || '').trim()) && !PERMANENT_REASONS.includes(why.reason);
  if (temporary) {
    const c = await Contact.findOneAndUpdate(
      { _id: contact._id, status: { $nin: ['unsubscribed', 'bounced'] } },
      { $inc: { softBounces: 1 }, $set: { bounce: { ...why, soft: true, at: new Date() } } },
      { new: true }
    ).lean();
    if (!c) return;
    if (c.softBounces < SOFT_LIMIT) {
      await notify('failed', contact, { text: `Temporary delivery problem (${why.code}) – try ${c.softBounces} of ${SOFT_LIMIT}; the next email goes as planned` });
      return;
    }
  }
  const bounce = why ? { ...why, at: new Date() } : undefined;
  await Contact.updateOne({ _id: contact._id, status: { $ne: 'unsubscribed' } }, { $set: { status: 'bounced', ...(bounce ? { bounce } : {}) } });
  await stopAll(contact._id, 'bounced');
  await remember(contact.email, 'bounced');
  await notify('bounced', contact, bounce ? { text: bounce.reason } : {});
}

/* ---------------- add contacts to a campaign ---------------- */
export async function enroll(campaign, { contactIds, batch, onlyNew = true } = {}) {
  const filter = { status: onlyNew ? 'new' : { $in: ['new', 'contacted'] }, email: { $type: 'string' }, fromReply: { $ne: true } }; // people named in a reply are a warm handover, never auto-emailed
  if (contactIds?.length) filter._id = { $in: contactIds };
  if (batch) filter.batch = batch;
  // a campaign without its own first email (made from a file) can only start people whose file row had one
  let noFirstEmail = 0;
  if (!campaign.body) {
    // $gt '' = "has some text". (Not $nin [null, '']: MongoDB also reads "messages.0.body" as a field named "0"
    // inside each message, finds nothing there, and then wrongly says the person has no first email.)
    const hasOwn = { $or: [{ 'messages.0.body': { $gt: '' } }, { customBody: { $gt: '' } }] };
    noFirstEmail = await Contact.countDocuments({ ...filter, $nor: [hasOwn] });
    Object.assign(filter, hasOwn);
  }
  const ids = (await Contact.find(filter).select('_id').lean()).map((c) => c._id);
  // skip people already in this campaign or in another running sequence
  const busy = new Set(
    (await Enrollment.find({ contact: { $in: ids }, $or: [{ campaign: campaign._id }, { status: 'active' }] }).select('contact').lean()).map((e) => String(e.contact))
  );
  const docs = ids.filter((i) => !busy.has(String(i))).map((contact) => ({ campaign: campaign._id, contact }));
  let added = 0;
  let error = null;
  try {
    added = (await Enrollment.insertMany(docs, { ordered: false })).length;
  } catch (e) {
    added = e.insertedDocs?.length ?? e.result?.insertedCount ?? 0;
    error = e.message;
    console.error('[enroll] could not add people to the campaign:', e.message);
  }
  if (added && campaign.status !== 'paused') await Campaign.updateOne({ _id: campaign._id }, { $set: { status: 'active' } });
  return { added, skipped: ids.length - added, noFirstEmail, error: added < docs.length ? error : null };
}

/* ---------------- sending ---------------- */
// signature at the end of every email (not twice if the text already has it)
export const hasSignature = (body) => !SIGNATURE.trim() || String(body || '').toLowerCase().includes(SIGNATURE_KEY.toLowerCase());
// text version (for previews in the app)
export const withSignature = (body) => (hasSignature(body) ? body : `${String(body || '').trimEnd()}\n\n${SIGNATURE.trim()}`);

/**
 * The email for a step: { subject?, body } or null when the sequence is over.
 *  step 0  = first email -> from your file (subject_1/body_1 or subject/body)
 *  step 1+ = follow-ups  -> your own from the file if written, else the fixed ones in templates.js
 */
/** working days to wait after email number `stepNo` (this person's own gap wins, then the campaign's) */
export function gapFor(enr, campaign, stepNo) {
  if (enr?.gapDays) return enr.gapDays;
  const custom = !campaign?.fromFile && campaign?.followUps?.[stepNo - 1];
  return custom ? custom.delayDays : campaign?.gapDays || config.intervalDays;
}

/** how many emails this person gets in total (first email + follow-ups) */
export function totalSteps(campaign, contact) {
  let n = 1;
  while (n < 30 && pickEmail(campaign, contact, n)) n++;
  return n;
}

/** "followup_1", "Follow up 2", "follow-up 3 body", "FU 2"… -> the follow-up number (1, 2, …); null for other columns */
export function followUpNo(col) {
  const m = String(col || '').trim().match(/^(?:follow[\s_-]*up|fu)[\s_-]*(\d{1,2})(?:[\s_-]*(?:body|message|msg|text|mail|email))?$/i);
  return m ? Number(m[1]) : null;
}

/**
 * Uploads before 22 Dec 2026 read only the first email of a sheet: the "followup_1 / followup_2" columns were kept as
 * plain columns. Put each one in its place as that person's own follow-up, so it goes instead of the CRM's text.
 * Only empty places are filled (nothing already written is changed); a follow-up already sent is simply not used again.
 */
export async function followUpsFromColumns() {
  const list = await Contact.find({ 'fields.k': { $regex: '^\\s*(follow[\\s_-]*up|fu)[\\s_-]*\\d', $options: 'i' } }).select('messages fields');
  let people = 0;
  let filled = 0;
  for (const c of list) {
    const own = (c.messages || []).map((m) => ({ subject: m.subject || '', body: m.body || '', day: m.day }));
    let changed = false;
    for (const f of c.fields || []) {
      const n = followUpNo(f.k);
      const body = String(f.v || '').trim();
      if (!n || n > 14 || !body || own[n]?.body) continue;
      while (own.length < n) own.push({ subject: '', body: '', day: own.length * config.intervalDays });
      own[n] = { subject: '', body, day: n * config.intervalDays };
      changed = true;
      filled++;
    }
    if (changed) {
      for (let i = 0; i < own.length; i++) if (!Number.isFinite(own[i].day)) own[i].day = i * config.intervalDays;
      c.messages = own;
      await c.save();
      people++;
    }
  }
  return { people, filled };
}

export function pickEmail(campaign, contact, step) {
  const own = contact.messages || [];
  if (own[step]?.body) return { subject: own[step].subject, body: own[step].body };
  if (step === 0) {
    if (contact.customBody) return { subject: contact.customSubject || campaign.subject, body: contact.customBody };
    return campaign.body ? { subject: campaign.subject, body: campaign.body } : null;
  }
  const list = !campaign.fromFile && campaign.followUps?.length ? campaign.followUps.map((f) => f.body) : FOLLOW_UPS;
  return list[step - 1] ? { body: list[step - 1] } : null;
}

async function sendStep(enr, campaign) {
  const contact = await Contact.findById(enr.contact);
  // someone at a company that is already our client (account / old client) gets no cold outreach
  const client = contact?.companyId && (await Company.exists({ _id: contact.companyId, stage: { $in: ['account', 'old_client'] } }));
  const blocked = !contact || client || ['replied', 'unsubscribed', 'bounced'].includes(contact.status) ||
    (await Suppression.exists({ email: contact.email, reason: { $in: ['unsubscribed', 'bounced'] } }));
  if (blocked) {
    await Enrollment.updateOne({ _id: enr._id }, { $set: { status: contact?.status === 'replied' ? 'replied' : 'stopped' } });
    return 'skipped';
  }

  // Which email? step 0 = first email (from your file), then follow-ups in the same thread.
  const m = pickEmail(campaign, contact, enr.step);
  if (!m && enr.step === 0) {
    await Enrollment.updateOne({ _id: enr._id }, { $set: { status: 'failed', lastError: 'No first email (subject/body) in the file for this person' } });
    return 'skipped';
  }
  if (!m) return Enrollment.updateOne({ _id: enr._id }, { $set: { status: 'completed' } }).then(() => 'skipped');
  const first = pickEmail(campaign, contact, 0);
  const root = enr.rootSubject || first?.subject || '';
  let subject = m.subject?.trim() || (enr.step === 0 ? root : /^re:/i.test(root) ? root : `Re: ${root}`);
  const body = m.body;
  if (!String(m.body || '').trim()) {
    await Enrollment.updateOne({ _id: enr._id }, { $set: { status: 'failed', lastError: 'No message written for this email' } });
    return 'skipped';
  }
  subject = subject || '(no subject)';

  // claim the job so it can never be sent twice
  const claimed = await Enrollment.findOneAndUpdate(
    { _id: enr._id, status: 'active', paused: { $ne: true }, step: enr.step, nextSendAt: { $lte: new Date() } },
    { $set: { nextSendAt: new Date(Date.now() + DAY) } }
  );
  if (!claimed) return 'skipped';

  const trackingId = crypto.randomBytes(16).toString('hex');
  // the last email in this thread is quoted below the new one (like Gmail)
  const prev = enr.step > 0 ? await EmailLog.findOne({ enrollment: enr._id, status: 'sent' }).sort({ step: -1 }).lean() : null;
  const email = buildEmail(contact, subject, body, trackingId, prev, { signature: !hasSignature(body) });
  const stepNo = enr.step + 1;

  let messageId;
  try {
    const cc = (await campaignCc(campaign)).filter((x) => x !== contact.email);
    messageId = await sendMail({ to: contact.email, name: contact.name, email, cc, threadIds: enr.messageIds, unsub: unsubscribeUrl(contact) });
  } catch (e) {
    const msg = String(e.response || e.message).slice(0, 300);
    await EmailLog.create({ campaign: campaign._id, contact: contact._id, enrollment: enr._id, step: stepNo, subject: email.subject, status: 'failed', error: msg }).catch(() => {});
    await notify('failed', contact, { campaign: campaign._id, step: stepNo, text: msg });
    if (isBadAddress(e)) {
      await markBounced(contact, { ...bounceReason(msg), via: 'send' });
    } else {
      const attempts = enr.attempts + 1;
      await Enrollment.updateOne(
        { _id: enr._id, status: 'active' },
        { $set: { attempts, lastError: msg, status: attempts >= 3 ? 'failed' : 'active', nextSendAt: new Date(Date.now() + 30 * 60000) } }
      );
    }
    if (e.transient) throw e;
    return 'failed';
  }

  // sent - save progress (errors here never cause a re-send)
  const now = new Date();
  // next follow-up: after N working days (Sat/Sun not counted). null = this was the last email.
  const next = Boolean(pickEmail(campaign, contact, stepNo)?.body);
  const gap = gapFor(enr, campaign, stepNo);
  const progress = { step: stepNo, lastSentAt: now, attempts: 0, lastError: null, ...(stepNo === 1 ? { rootSubject: email.subject } : {}) };
  try {
    const r = await Enrollment.updateOne(
      { _id: enr._id, status: 'active' }, // a reply may have arrived meanwhile - don't overwrite it
      { $set: { ...progress, status: next ? 'active' : 'completed', nextSendAt: next ? addWorkingDays(now, gap) : null }, $push: { messageIds: messageId } }
    );
    if (!r.matchedCount) await Enrollment.updateOne({ _id: enr._id }, { $set: progress, $push: { messageIds: messageId } });
    else if (!next) await joinNewsletter(contact._id); // whole sequence sent, no reply: the newsletter takes over
    await EmailLog.create({ campaign: campaign._id, contact: contact._id, enrollment: enr._id, step: stepNo, subject: email.subject, html: email.core.html, text: email.core.text, messageId, trackingId, sentAt: now });
    await notify('sent', contact, { campaign: campaign._id, step: stepNo, text: email.subject });
    await Contact.updateOne({ _id: contact._id, status: 'new' }, { $set: { status: 'contacted' } });
    await Contact.updateOne({ _id: contact._id }, { $set: { lastContactedAt: now } });
  } catch (e) {
    console.error('[worker] sent but could not save:', e.message);
  }
  return 'sent';
}

let sending = false;
/** a file was just uploaded: send its first emails now (an older batch that is sending stops after its current email) */
let freshKick = false;
export function kickFresh(tries = 0) {
  freshKick = true;
  forgetProjection();
  runQueue().then((r) => {
    if (r?.reason === 'already running' && tries < 60) setTimeout(() => kickFresh(tries + 1), 5000);
  });
}

export async function runQueue({ force = false } = {}) {
  if (sending) return { reason: 'already running' };
  sending = true;
  freshKick = false;
  const result = { sent: 0, failed: 0 };
  try {
    if (!smtpReady()) return Object.assign(result, { reason: 'SMTP not configured' });
    if (await getSetting('paused', false)) return Object.assign(result, { reason: 'paused' });
    if (!force && !inSendWindow()) return Object.assign(result, { reason: 'outside sending hours' });
    let dayLeft = config.dailyLimit - (await sentToday());
    if (dayLeft <= 0) return Object.assign(result, { reason: 'daily limit reached' });
    // agreements / estimates that waited for the limit go first, before any campaign email
    const { sendQueuedDocs } = await import('./routes/documents.js');
    const docs = await sendQueuedDocs(dayLeft).catch((e) => (console.error('[documents]', e.message), 0));
    dayLeft -= docs;
    result.documents = docs;
    if (dayLeft <= 0) return Object.assign(result, { reason: 'daily limit reached' });
    const hourLeft = config.hourlyLimit - (await sentLastHour());
    let left = dayLeft;

    const campaigns = new Map((await Campaign.find({ status: 'active' })).map((c) => [String(c._id), c]));
    // Order: 1) today's upload - first emails of people put in a campaign today; they go at once (from SEND_WINDOW_START),
    //           not held by the hourly limit, only the daily one.
    //        2) older emails - first emails left from an earlier day, then follow-ups, the longest-waiting first;
    //           only from PENDING_START_HOUR and inside the hourly limit.
    const today = startOfToday();
    const dueQ = { status: 'active', paused: { $ne: true }, campaign: { $in: [...campaigns.keys()] }, nextSendAt: { $lte: new Date() } };
    const fresh = await Enrollment.find({ ...dueQ, step: 0, createdAt: { $gte: today } }).sort({ nextSendAt: 1 }).limit(Math.min(left, 200));
    let older = [];
    const olderMax = Math.min(left - fresh.length, hourLeft, 200);
    if (olderMax > 0 && (force || pendingOpen())) {
      const oldFirsts = await Enrollment.find({ ...dueQ, step: 0, createdAt: { $lt: today } }).sort({ nextSendAt: 1 }).limit(olderMax);
      const followUps = oldFirsts.length < olderMax ? await Enrollment.find({ ...dueQ, step: { $gt: 0 } }).sort({ nextSendAt: 1 }).limit(olderMax - oldFirsts.length) : [];
      older = [...oldFirsts, ...followUps];
    }
    const due = [...fresh, ...older];
    if (!due.length) {
      const reason = hourLeft <= 0 && !fresh.length ? 'hourly limit reached - continues next hour' : !force && !pendingOpen() ? `older emails wait until ${config.pendingStart}:00; nothing new from today` : 'nothing due';
      return Object.assign(result, { reason });
    }
    let olderLeft = olderMax;

    // Check the inbox before any follow-up. If the check fails, hold follow-ups (never risk mailing someone who replied).
    let holdFollowUps = false;
    if (imapReady() && due.some((e) => e.step > 0)) {
      if (!status.lastReplyCheck || Date.now() - status.lastReplyCheck > 2 * 60000) {
        try {
          await checkReplies();
        } catch {
          holdFollowUps = true;
        }
      }
    }

    for (const e of due) {
      if (left <= 0 || (await getSetting('paused', false))) break;
      if (holdFollowUps && e.step > 0) continue;
      const isOld = !isFresh(e, today);
      if (isOld && (freshKick || olderLeft <= 0)) break; // a new file was uploaded: its emails go first (next run)
      const fresh = await Enrollment.findById(e._id);
      const campaign = campaigns.get(String(e.campaign));
      if (fresh?.status !== 'active' || fresh.paused || (await Campaign.findById(campaign._id).select('status').lean())?.status !== 'active') continue;
      const r = await sendStep(fresh, campaign);
      if (r === 'sent') {
        result.sent++;
        left--;
        if (isOld) olderLeft--;
        await sleep(config.sendDelaySec * 1000 * (1 + Math.random() * 0.25)); // at least SEND_DELAY_SECONDS, plus a little random extra (looks human)
      }
      if (r === 'failed') result.failed++;
    }
    // finish campaigns with nobody left in progress
    for (const c of campaigns.values()) {
      if (!(await Enrollment.exists({ campaign: c._id, status: 'active' }))) await Campaign.updateOne({ _id: c._id, status: 'active' }, { $set: { status: 'completed' } });
    }
    return result;
  } catch (e) {
    console.error('[worker]', e.message);
    return Object.assign(result, { reason: e.message });
  } finally {
    sending = false;
    status.lastRun = new Date();
    status.lastResult = result;
  }
}

/* ---------------- reply detection (IMAP) ---------------- */
const header = (buf, name) => {
  const raw = buf ? buf.toString().replace(/\r?\n[ \t]+/g, ' ') : '';
  return (raw.match(new RegExp(`^${name}:\\s*(.*)$`, 'im')) || [])[1]?.trim() || '';
};
const ids = (s) => s.match(/<[^<>\s]+@[^<>\s]+>/g) || [];
const cleanSubject = (s) => String(s || '').replace(/^\s*((re|fwd?|aw|sv)\s*:\s*)+/i, '').trim().toLowerCase();
const AUTO_RE = /(out of (the )?office|automatic reply|auto[- ]?reply|away from|on leave|vacation)/i;
const UNSUB_RE = /^\W*(please\s+)?(unsubscribe|remove me|take me off|stop (emailing|sending)|not interested|no thanks|no thank you|do not (email|contact) me|don't (email|contact) me)\b/i;
const BOUNCE_RE = /(mailer-daemon|postmaster|undeliverable|delivery status notification|failure notice|returned mail|delivery failed)/i;

/** Only the new part of a reply - the quoted earlier emails (Gmail, Outlook, Apple Mail) are cut off. */
export function newText(text = '') {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (
      /^\s*>/.test(line) || // > quoted
      (/^\s*On\b/i.test(line) && /\bwrote:\s*$/i.test(lines.slice(i, i + 3).join(' '))) || // Gmail "On ... wrote:" (may wrap over 2-3 lines)
      /^\s*-{2,}\s*(Original|Forwarded) Message/i.test(line) ||
      /^\s*_{8,}\s*$/.test(line) || // Outlook ________
      (/^\s*From:\s/i.test(line) && /\b(Sent|Date):\s/i.test(`${lines[i + 1] || ''} ${lines[i + 2] || ''}`)) || // Outlook header block
      /^\s*Sent from my (iPhone|iPad|Android|Samsung|mobile)/i.test(line)
    ) break;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000);
}

let inflight = null;
export function checkReplies() {
  if (!imapReady()) return Promise.resolve({ skipped: 'IMAP not configured' });
  inflight ||= readInbox().finally(() => (inflight = null)); // concurrent callers wait for the same check
  return inflight;
}

async function readInbox() {
  const { host, port, secure, user, pass } = config.imap;
  const client = new ImapFlow({ host, port, secure, auth: { user, pass }, logger: false });
  // a dropped / timed-out mail connection must never crash the server - just log it, the next check retries
  client.on('error', (e) => {
    status.imapError = e?.message || String(e);
    console.warn('[imap] connection error:', e?.code || e?.message);
  });
  let found = 0;
  try {
    await client.connect();
    const lock = await client.getMailboxLock(config.imap.mailbox);
    try {
      const state = (await getSetting('imap', null)) || {};
      const validity = String(client.mailbox.uidValidity);
      const known = state.validity === validity && state.lastUid;
      const query = known ? { uid: `${state.lastUid + 1}:*` } : { since: new Date(Date.now() - 14 * DAY) };
      const uids = ((await client.search(query, { uid: true })) || []).filter((u) => !known || u > state.lastUid);
      let lastUid = known ? state.lastUid : 0;

      const msgs = [];
      if (uids.length) {
        for await (const m of client.fetch(uids, { uid: true, envelope: true, headers: ['in-reply-to', 'references', 'auto-submitted', 'precedence', 'x-autoreply'] }, { uid: true })) msgs.push(m);
      }
      const failed = [];
      for (const m of msgs.sort((a, b) => a.uid - b.uid)) {
        try {
          if (await handleMessage(client, m)) found++;
        } catch (e) {
          failed.push(m.uid);
          console.error('[replies] message', m.uid, e.message);
        }
        lastUid = Math.max(lastUid, m.uid);
      }
      if (failed.length) lastUid = Math.min(...failed) - 1; // retry those next time
      await setSetting('imap', { validity, lastUid });
    } finally {
      lock.release();
    }
    // emails written by hand from this mailbox: never let the CRM send a second one on top (asks in Needs you)
    try {
      status.sentCheck = { at: new Date(), ...(await checkSentFolder(client)) };
    } catch (e) {
      status.sentCheck = { at: new Date(), error: e.message };
      console.error('[sent]', e.message);
    }
    await client.logout();
    status.lastReplyCheck = Date.now();
    status.imapError = null;
    return { found };
  } catch (e) {
    status.imapError = e.message;
    client.close();
    throw e;
  }
}

export async function handleMessage(client, m) {
  const env = m.envelope || {};
  const from = (env.from?.[0]?.address || '').toLowerCase();
  const subject = env.subject || '';
  if (!from || from === config.fromEmail.toLowerCase() || from === config.imap.user.toLowerCase()) return false;
  if (await isCcAddress(from)) return false; // your CC person replying is not the lead replying
  if (env.messageId && (await Reply.exists({ messageId: env.messageId }))) return false;

  const source = async () => (await client.fetchOne(String(m.uid), { source: true }, { uid: true }))?.source;

  // Bounce -> block that address
  if (BOUNCE_RE.test(from) || BOUNCE_RE.test(subject)) {
    const raw = (await source())?.toString() || '';
    const log = await EmailLog.findOne({ messageId: { $in: raw.match(/<geekcrm\.[^<>\s]+>/g) || [] } });
    const contact = log && (await Contact.findById(log.contact));
    if (contact) await markBounced(contact, { ...bounceReason(raw), via: 'inbox' });
    return false;
  }

  // Reply -> match by thread headers first, then by sender address
  let log = null;
  const refs = [...ids(header(m.headers, 'in-reply-to')), ...ids(header(m.headers, 'references'))];
  if (refs.length) log = await EmailLog.findOne({ messageId: { $in: refs } }).sort({ sentAt: -1 });
  let contact = log ? await Contact.findById(log.contact) : await Contact.findOne({ email: from });
  if (!contact) return newPersonOfALead(m, { from, subject, source }); // a new email from someone of a company we emailed
  // someone else answered on this thread (a colleague they brought in): the reply, its phone number and any meeting in it
  // are that person's, not the lead's who started the thread
  let threadOwner = null;
  if (log && from !== String(contact.email || '').toLowerCase()) {
    let sender = await Contact.findOne({ email: from });
    if (!sender) {
      await saveReferrals(contact, referralCandidates(contact, { from, fromName: env.from?.[0]?.name }), { ccCheck: isCcAddress, quote: subject }).catch((e) => console.error('[referrals]', e.message));
      sender = await Contact.findOne({ email: from });
    }
    if (sender) {
      threadOwner = contact;
      contact = sender;
    }
  }
  if (!log) {
    log = await EmailLog.findOne({ contact: contact._id, status: 'sent' }).sort({ sentAt: -1 });
    if (!log && contact.status !== 'contacted') return newPersonOfALead(m, { from, subject, source }); // we never emailed them: maybe a colleague of a lead
  }

  const parsed = await simpleParser(await source()).catch(() => ({}));
  const auto = header(m.headers, 'auto-submitted').toLowerCase();
  const isAuto =
    (auto && auto !== 'no') ||
    header(m.headers, 'x-autoreply') ||
    /^(auto_reply|bulk|junk)$/i.test(header(m.headers, 'precedence')) ||
    (cleanSubject(subject) !== cleanSubject(log?.subject) && AUTO_RE.test(subject));
  const at = env.date ? new Date(env.date) : new Date();

  if (isAuto) {
    // out-of-office: keep the sequence going
    await Reply.create({ contact: contact._id, campaign: log?.campaign, from, subject, snippet: newText(parsed.text), messageId: env.messageId, isAutoReply: true, handled: true, receivedAt: at }).catch((e) => { if (e?.code !== 11000) throw e; });
    return false;
  }
  // "unsubscribe" / "not interested" / Gmail's Unsubscribe button -> never email again
  const said = newText(parsed.text);
  if (/^\s*unsubscribe\b/i.test(cleanSubject(subject)) || UNSUB_RE.test(said)) {
    await Reply.create({ contact: contact._id, campaign: log?.campaign, from, subject, snippet: said || 'Unsubscribe', messageId: env.messageId, handled: true, receivedAt: at }).catch((e) => { if (e?.code !== 11000) throw e; });
    await markUnsubscribed(contact);
    return true;
  }
  const enrollment = log?.enrollment && !threadOwner ? await Enrollment.findById(log.enrollment) : null;
  if (threadOwner) {
    // the lead's own follow-ups stop too: their colleague is answering now
    if (log?.enrollment) await Enrollment.updateOne({ _id: log.enrollment, status: 'active' }, { $set: { status: 'replied', repliedAfterStep: log.step } });
    await stopAll(threadOwner._id, 'replied');
  }
  // their real name, when the CRM only had one made from the address ("Community" -> "Khadeeja Zuhaira")
  if (madeUpName(contact)) {
    const real = [env.from?.[0]?.name, nameInSignature(parsed.text || '', contact.company)].find((x) => personLike(x, contact.company));
    if (real) await Contact.updateOne({ _id: contact._id }, { $set: { name: String(real).trim() } });
  }
  // read what they wrote: "not interested" / "after March" / "on leave" wait for a person in Needs you; the rest is a normal reply
  const verdict = classifyReply(said, at);
  // follow-ups stop at once (safety); the company only moves after a person decides in Needs you
  const reply = await markReplied(contact, { enrollment, from, subject, snippet: newText(parsed.text), messageId: env.messageId, at, pipeline: false });
  if (reply) {
    await onReply(contact, verdict, { reply, quote: said, at }).catch((e) => console.error('[needs-you]', e.message));
    // a phone number in their reply (signature etc.) is saved on this person; LinkedIn follow-ups wait (the talk is on email)
    await (await import('./phones.js')).addPhonesFromEmail(contact._id, newText(parsed.text), { at }).catch((e) => console.error('[phones]', e.message));
    await (await import('./linkedin.js')).onEmailReply(contact._id, said).catch((e) => console.error('[linkedin]', e.message));
    // a calendar invite in the email (Google Meet / Zoom / Teams): a meeting suggestion
    for (const ev of invitesIn(parsed)) {
      await suggestMeeting({ contact: await Contact.findById(contact._id).lean(), at: ev.start, source: 'invite', quote: ev.title || said, reply, calendarUid: ev.uid, cancelled: ev.cancelled }).catch((e) => console.error('[invite]', e.message));
    }
  }
  // someone else named, CC'd or replying for them -> that person joins the same company
  await saveReferrals(contact, referralCandidates(contact, { from, fromName: env.from?.[0]?.name, cc: env.cc || [], text: said }), { ccCheck: isCcAddress, quote: said })
    .catch((e) => console.error('[referrals]', e.message));
  return true;
}

/* ---------------- start the timers ---------------- */
/**
 * Bounces from before the reason was kept: find each one's reason once.
 * First from the failed send (the server's answer is saved with it), then from the bounce emails still in the inbox
 * (read only - nothing in the mailbox is changed). Safe to run again; only contacts with no reason yet are touched.
 */
export async function fillBounceReasons({ redo = false } = {}) {
  const todo = await Contact.find({ status: 'bounced', ...(redo ? {} : { 'bounce.reason': { $exists: false } }) }).select('_id email').lean();
  if (!todo.length) return { filled: 0, left: 0 };
  let filled = 0;
  const left = new Set(todo.map((c) => String(c._id)));
  const save = async (id, why, at) => {
    await Contact.updateOne({ _id: id, ...(redo ? {} : { 'bounce.reason': { $exists: false } }) }, { $set: { bounce: { ...why, at } } });
    left.delete(String(id));
    filled++;
  };
  // 1. bounced while sending: the server's answer is on the failed email
  for (const log of await EmailLog.find({ contact: { $in: todo.map((c) => c._id) }, status: 'failed', error: { $exists: true } }).sort({ sentAt: -1 }).lean()) {
    if (left.has(String(log.contact))) await save(log.contact, { ...bounceReason(log.error), via: 'send' }, log.sentAt);
  }
  // 2. bounced later: the bounce email in the inbox names the email it is about (<geekcrm....> message id)
  if (left.size && imapReady()) {
    const { host, port, secure, user, pass } = config.imap;
    const client = new ImapFlow({ host, port, secure, auth: { user, pass }, logger: false });
    client.on('error', (e) => console.warn('[bounces] imap:', e?.code || e?.message));
    try {
      await client.connect();
      const lock = await client.getMailboxLock(config.imap.mailbox);
      try {
        const since = new Date(Date.now() - 120 * DAY);
        const queries = ['mailer-daemon', 'postmaster'].map((f) => ({ from: f, since }))
          .concat(['Undeliverable', 'Delivery Status Notification', 'failure notice', 'Returned mail', 'Delivery failed', 'Mail delivery failed'].map((sub) => ({ subject: sub, since })));
        const uids = new Set();
        for (const q of queries) for (const u of (await client.search(q, { uid: true })) || []) uids.add(u);
        for (const uid of [...uids].sort((a, b) => b - a)) {
          if (!left.size) break;
          const msg = await client.fetchOne(String(uid), { source: true, envelope: true }, { uid: true });
          const raw = msg?.source?.toString() || '';
          const log = await EmailLog.findOne({ messageId: { $in: raw.match(/<geekcrm\.[^<>\s]+>/g) || [] } }).select('contact').lean();
          // no message id in it: the bounce email names the address it is about (Final-Recipient / Original-Recipient)
          const named = (raw.match(/(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)/gi) || []).map((x) => x.replace(/.*rfc822;\s*<?/i, '').replace(/>$/, '').toLowerCase());
          const who = log ? String(log.contact) : String(todo.find((c) => c.email && named.includes(c.email.toLowerCase()))?._id || '');
          if (who && left.has(who)) await save(who, { ...bounceReason(raw), via: 'inbox' }, msg.envelope?.date || new Date());
        }
      } finally {
        lock.release();
      }
      await client.logout();
    } catch (e) {
      console.warn('[bounces] could not read the inbox:', e.message);
      client.close();
    }
  }
  console.log(`[bounces] reasons found for ${filled} bounced contact(s)${left.size ? `, ${left.size} without a bounce email` : ''}`);
  return { filled, left: left.size };
}

/* ---------------- referrals: people named in a reply join the same company ---------------- */
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|aol|rediffmail|proton|protonmail|pm|zoho|zohomail|gmx|mail|yandex|hey|fastmail)\.[a-z.]+$/i;
/** the lead we emailed most lately whose email is on this company domain (not Gmail etc.), or null */
export async function leadOnDomain(email) {
  const domain = String(email || '').toLowerCase().split('@')[1] || '';
  const own = [config.fromEmail, config.imap.user].map((e) => String(e || '').toLowerCase().split('@')[1]).filter(Boolean);
  if (!domain || FREE_MAIL.test(domain) || own.includes(domain)) return null;
  const esc = domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const people = await Contact.find({ email: new RegExp(`@${esc}$`, 'i'), companyId: { $ne: null } }).select('_id').lean();
  if (!people.length) return null;
  const log = await EmailLog.findOne({ contact: { $in: people.map((p) => p._id) }, status: 'sent' }).sort({ sentAt: -1 }).select('contact').lean();
  return log ? Contact.findById(log.contact) : null;
}
/** a new email (not a reply) from someone the CRM does not know yet, from the company of a lead we emailed: a referral there */
async function newPersonOfALead(m, { from, subject, source }) {
  const lead = await leadOnDomain(from);
  if (!lead) return false;
  if (BOUNCE_RE.test(from) || AUTO_RE.test(subject || '')) return false;
  const auto = header(m.headers, 'auto-submitted').toLowerCase();
  if ((auto && auto !== 'no') || header(m.headers, 'x-autoreply') || /^(auto_reply|bulk|junk|list)$/i.test(header(m.headers, 'precedence'))) return false;
  const parsed = await simpleParser(await source()).catch(() => ({}));
  const said = newText(parsed.text);
  const env = m.envelope || {};
  const people = referralCandidates(lead, { from, fromName: env.from?.[0]?.name, text: '' }).map((p) => ({ ...p, how: 'emailed us from the same company' }));
  if (!people.length) return false;
  await saveReferrals(lead, people, { ccCheck: isCcAddress, quote: [subject, said].filter(Boolean).join(' · ').slice(0, 1500) }).catch((e) => console.error('[referrals]', e.message));
  return false;
}
/** once: a reply whose sender is another person of the same company in the CRM was saved on the lead who started the
 *  thread. It moves to the sender (with the phone number found in it, and their real name if the CRM only had one made from
 *  the address). Stages and Needs you are not touched. */
export async function refileReplies() {
  let moved = 0;
  const phonesMod = await import('./phones.js');
  for (const r of await Reply.find({ isAutoReply: { $ne: true }, from: { $exists: true, $ne: '' } }).lean()) {
    const owner = await Contact.findById(r.contact);
    const from = String(r.from || '').toLowerCase();
    if (!owner || !from || from === String(owner.email || '').toLowerCase()) continue;
    const sender = await Contact.findOne({ email: from });
    if (!sender || !owner.companyId || String(sender.companyId) !== String(owner.companyId)) continue;
    await Reply.updateOne({ _id: r._id }, { $set: { contact: sender._id } });
    const at = r.receivedAt || r.createdAt || new Date();
    const set = {};
    if (!['unsubscribed', 'bounced'].includes(sender.status)) set.status = 'replied';
    if (!sender.repliedAt || new Date(sender.repliedAt) < new Date(at)) set.repliedAt = at;
    if (madeUpName(sender)) {
      const real = nameInSignature(r.snippet || '', sender.company);
      if (personLike(real, sender.company)) set.name = real;
    }
    if (Object.keys(set).length) await Contact.updateOne({ _id: sender._id }, { $set: set });
    // the phone numbers of this reply: on the sender; off the lead when the lead got them from this email only
    const nums = phonesMod.phonesIn ? phonesMod.phonesIn(r.snippet || '') : [];
    if (nums.length) {
      await phonesMod.addPhonesFromEmail(sender._id, r.snippet || '', { at });
      const digits = (x) => String(x).replace(/\D/g, '').slice(-10);
      const keep = (owner.phones || []).filter((p) => !(p.source === 'email' && nums.some((n) => digits(n) === digits(p.number))));
      if (keep.length !== (owner.phones || []).length) {
        const upd = { phones: keep };
        if (owner.phone && nums.some((n) => digits(n) === digits(owner.phone))) upd.phone = keep[0]?.number || '';
        await Contact.updateOne({ _id: owner._id }, { $set: upd });
      }
    }
    // the lead keeps "replied" only if they have a reply of their own
    if (owner.status === 'replied' && !(await Reply.exists({ contact: owner._id, isAutoReply: { $ne: true } }))) await Contact.updateOne({ _id: owner._id }, { $set: { status: 'contacted' } });
    moved++;
  }
  return { moved };
}
/** once: replies saved before the signature fix may name people that were missed; they join their company now (Needs you asks) */
export async function rescanReferrals() {
  let found = 0;
  const list = await Reply.find({ isAutoReply: { $ne: true }, snippet: /@/ }).select('contact snippet').lean();
  for (const r of list) {
    const contact = await Contact.findById(r.contact);
    if (!contact) continue;
    const people = referralCandidates(contact, { text: newText(r.snippet) || r.snippet });
    if (people.length) found += await saveReferrals(contact, people, { ccCheck: isCcAddress, quote: newText(r.snippet) || r.snippet });
  }
  return { replies: list.length, added: found };
}
const GENERIC = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|bounce|calendar|reply)$/i;
// a shared inbox or a ticket / help-desk system is not a person to work with
const SHARED = /^(support|care|customer\.?care|help|helpdesk|team|info|hello|contact|sales|seo|admin|office|hr|marketing\d*|design\d*|enquir(y|ies)|connect|feedback)/i;
const HELPDESK = /(freshdesk|zendesk|limechat|intercom|hubspot|helpscout|freshworks|zohodesk|kayako|gorgias)\.|(^|\.)mg\./i;
const nameFromEmail = (e) => {
  const local = e.split('@')[0];
  if (/^(support|info|hello|contact|sales|marketing|team|admin|office|hr|care)$/i.test(local)) return '';
  return local.split(/[._-]+/).map((w) => w.replace(/\d+$/, '')).filter((w) => /^[a-z]+$/i.test(w)).map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
};
// words that are a team / inbox, never a person's name ("Community", "Partnerships", "Marketing Team")
const NOT_A_NAME = /^(community|partnerships?|partner|collab(?:oration)?s?|brand|brands|marketing|media|social|pr|press|team|support|info|hello|contact|sales|admin|office|hr|care|growth|business|influencers?|creators?|digital|content|accounts?|finance|ops|operations|careers|jobs|enquiry|enquiries|help|founders?|ceo|management|trainee|executive|manager|head|lead|intern|director|associate|image|email|phone|website|mobile|tel|www|https?)$/i;
/** "Khadeeja Zuhaira" yes; "Community", "Salad Days Team", "Marketing" no */
export function personLike(name, company = '') {
  const n = String(name || '').replace(/["'()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n || n.length > 60 || /[@\d/:]/.test(n)) return false;
  const words = n.split(' ');
  if (words.length < 1 || words.length > 4) return false;
  if (!words.every((w) => /^[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F.'-]*$/.test(w))) return false;
  if (words.some((w) => NOT_A_NAME.test(w.replace(/\.$/, '')))) return false;
  const co = String(company || '').toLowerCase().replace(/[^a-z ]/g, '').trim();
  if (co && n.toLowerCase() === co) return false;
  return words.length >= 2 || words[0].length >= 3;
}
/** a name was made from the email address (or there is none): a better one may replace it */
export const madeUpName = (c) => !c?.name || c.name.trim().toLowerCase() === nameFromEmail(String(c.email || '')).toLowerCase() || !personLike(c.name, c.company);
const esc2 = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** the name written right before / after an address: "Khadeeja Zuhaira <k@x.com>", "@Khadeeja Zuhaira (k@x.com)", "k@x.com (Khadeeja)" */
export function nameNear(text, email) {
  const t = String(text || '').replace(/\r/g, '');
  const at = t.toLowerCase().indexOf(String(email).toLowerCase());
  if (at < 0) return '';
  const before = t.slice(Math.max(0, at - 80), at).match(/(?:^|[\s,;:(@])@?([A-Z][A-Za-z.'-]*(?:[ \t]+[A-Z][A-Za-z.'-]*){0,3})[ \t]*[<(\[][ \t]*(?:mailto:)?$/);
  const lead = /^(?:(?:adding|add|added|looping|loop|including|include|cc|cc'ing|ccing|copying|meet|contact|connect|please|pls|kindly|reach|write|email|mail|ask|dear|hi|hello|with|and|to|my|our|colleague|colleagues)\s+)+/i;
  const nm = before ? before[1].replace(lead, '').trim() : '';
  if (nm && personLike(nm)) return nm;
  const after = t.slice(at + email.length, at + email.length + 60).match(/^[ \t]*[>)\]]?[ \t]*\(([A-Z][A-Za-z.'-]*(?:[ \t]+[A-Z][A-Za-z.'-]*){0,3})\)/);
  if (after && personLike(after[1])) return after[1].trim();
  return '';
}
/** the sender's name in their signature: after the sign-off ("Warmly,"), a name line or a Gmail picture's name ([image: Khadeeja Zuhaira]) */
export function nameInSignature(text, company = '') {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const i = lines.findIndex((l, n) => n > 0 && SIGN_OFF.test(l));
  if (i < 0) return '';
  for (const l of lines.slice(i + 1, i + 5)) {
    for (const m of l.matchAll(/\[image:\s*([^\]]+)\]/gi)) if (personLike(m[1], company)) return m[1].trim();
    const plain = l.replace(/\[image:[^\]]*\]/gi, '').replace(/<[^>]*>/g, '').trim();
    if (plain && personLike(plain, company)) return plain;
  }
  return '';
}
/** the reply without the sender's signature (their own other addresses live there, e.g. "E. marketing2@brand.com") */
// only a sign-off line on its own starts the signature ("Thanks,", "Best regards", "Thanks & Regards"),
// never a sentence like "Thanks for reaching out, please write to amit@brand.com"
export const SIGN_OFF = /^\s*(?:-{2,}\s*$|(?:many\s+|warm(?:est)?\s+|kind\s+|best\s+)?(?:thanks|thank\s+you|thanking\s+you|regards|regds|rgds|best|cheers|sincerely|yours\s+(?:truly|sincerely|faithfully)|warm\s+wishes|warmly|best\s+wishes|with\s+regards)(?:\s*(?:&|and)\s*(?:best\s+|warm\s+|kind\s+)?regards)?\s*[,.!]*\s*$)/i;
const withoutSignature = (text = '') => {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const i = lines.findIndex((l, n) => n > 0 && SIGN_OFF.test(l));
  return (i > 0 ? lines.slice(0, i) : lines).join('\n');
};
/** who else this reply brings in: whoever replied for them, people CC'd, and addresses written in the reply */
export function referralCandidates(contact, { from = '', fromName = '', cc = [], text = '' } = {}) {
  const own = [config.fromEmail, config.imap.user].map((e) => String(e || '').toLowerCase().split('@')[1]).filter(Boolean);
  const me = String(contact.email || '').toLowerCase();
  const out = new Map();
  const add = (email, name, how) => {
    const e = String(email || '').trim().toLowerCase().replace(/^mailto:/, '');
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e) || e === me || out.has(e)) return;
    const [local, domain] = e.split('@');
    if (own.includes(domain) || GENERIC.test(local) || SHARED.test(local) || HELPDESK.test(domain)) return;
    // the same person on another address (their first name is in it, e.g. garima -> imgarimasingh41@gmail.com)
    const first = String(contact.name || '').trim().split(/\s+/)[0].toLowerCase();
    if (first.length >= 3 && local.toLowerCase().includes(first)) return;
    const given = String(name || '').replace(/["']/g, '').trim();
    out.set(e, { email: e, name: personLike(given, contact.company) ? given : nameFromEmail(e), how });
  };
  if (from) add(from, fromName, 'replied for them');
  for (const c of cc) add(c?.address || c, c?.name, 'copied into their reply');
  const body = withoutSignature(text);
  for (const e of body.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []) add(e, nameNear(body, e), 'named in their reply');
  return [...out.values()];
}
/** add them to the referrer's company (or link an existing contact to it); never put in automatic emails */
export async function saveReferrals(contact, people, { ccCheck, quote = '' } = {}) {
  let added = 0;
  for (const p of people) {
    if (ccCheck && (await ccCheck(p.email))) continue; // our own CC people
    const by = `${contact.name || contact.email} (${p.how})`;
    const existing = await Contact.findOne({ email: p.email });
    if (existing) {
      const set = {};
      if (!existing.fromReply && existing.status === 'new') set.fromReply = true; // a referral is never auto-emailed (the admin decides in Needs you)
      if (!existing.companyId && contact.companyId) Object.assign(set, { companyId: contact.companyId, company: contact.company || existing.company });
      if (!existing.referredBy) set.referredBy = by;
      if (madeUpName(existing) && personLike(p.name, existing.company) && p.name !== nameFromEmail(p.email)) set.name = p.name;
      if (Object.keys(set).length) await Contact.updateOne({ _id: existing._id }, { $set: set });
      // already in the CRM but never emailed: the admin decides in Needs you too
      if (existing.status === 'new' && !(await EmailLog.exists({ contact: existing._id }))) {
        await suggestReferral({ ...existing.toObject(), ...set }, contact, { how: p.how, quote }).catch((e) => console.error('[referral]', e.message));
      }
      continue;
    }
    const c = await Contact.create({
      email: p.email, name: p.name, company: contact.company || '', companyId: contact.companyId || undefined,
      referredBy: by, source: 'Referral (from a reply)', fromReply: true, status: 'new',
    });
    await notify('referral', c, { text: `${contact.name || contact.email} brought in ${p.name || p.email}${contact.company ? ` · ${contact.company}` : ''}` }).catch(() => {});
    // Needs you: email them? (first email + follow-ups chosen and previewed by the admin)
    await suggestReferral(c, contact, { how: p.how, quote }).catch((e) => console.error('[referral]', e.message));
    added++;
  }
  return added;
}

/* ---------------- follow-up gap from Settings ---------------- */
/** change the working days between follow-ups everywhere: the default, every running campaign, and the next follow-up
 *  already scheduled for each person (people with their own gap keep it; first emails still waiting are not moved) */
export async function applyFollowUpGap(days, { preview = false } = {}) {
  const running = { status: { $in: ['draft', 'active', 'paused'] } };
  const campaigns = await Campaign.find(running).select('_id followUps').lean();
  if (!preview) {
    config.intervalDays = days;
    await setSetting('intervalDays', days);
    await Campaign.updateMany(running, { $set: { gapDays: days } });
    for (const c of campaigns.filter((x) => x.followUps?.length)) {
      await Campaign.updateOne({ _id: c._id }, { $set: { followUps: c.followUps.map((f) => ({ ...f, delayDays: days })) } });
    }
  }
  const now = new Date();
  let moved = 0;
  const enrs = await Enrollment.find({ campaign: { $in: campaigns.map((c) => c._id) }, status: 'active', step: { $gte: 1 }, lastSentAt: { $exists: true }, $or: [{ gapDays: null }, { gapDays: { $exists: false } }] }).select('lastSentAt nextSendAt').lean();
  for (const e of enrs) {
    let next = addWorkingDays(e.lastSentAt, days);
    const cur = e.nextSendAt ? new Date(e.nextSendAt) : null;
    if (next <= now) {
      if (cur && cur <= now) continue; // already due and waiting in the queue: keep its place
      next = now; // a shorter gap makes it due now
    }
    if (!cur || Math.abs(cur - next) > 60000) {
      if (!preview) await Enrollment.updateOne({ _id: e._id, status: 'active' }, { $set: { nextSendAt: next } });
      moved++;
    }
  }
  return { campaigns: campaigns.length, rescheduled: moved, ownGap: await Enrollment.countDocuments({ status: 'active', gapDays: { $gte: 1 } }) };
}

/** once: companies get their empty industry / location / LinkedIn / website from their people's uploaded sheet rows */
export async function fillCompaniesFromSheets() {
  const KEYS = ['website', 'industry', 'location', 'linkedin'];
  const companies = await Company.find({ $or: KEYS.map((k) => ({ $or: [{ [k]: { $exists: false } }, { [k]: '' }, { [k]: null }] })) }).select(KEYS.join(' ')).lean();
  const people = await Contact.find({ companyId: { $in: companies.map((c) => c._id) }, 'fields.0': { $exists: true } }).select('companyId fields').sort({ createdAt: 1 }).lean();
  const byCo = new Map();
  for (const p of people) (byCo.get(String(p.companyId)) || byCo.set(String(p.companyId), []).get(String(p.companyId))).push(...p.fields);
  const ops = [];
  const count = Object.fromEntries(KEYS.map((k) => [k, 0]));
  for (const c of companies) {
    const sheet = companyFromSheet(byCo.get(String(c._id)) || []);
    const set = {};
    for (const k of KEYS) if (!c[k] && sheet[k]) (set[k] = sheet[k]), count[k]++;
    if (Object.keys(set).length) ops.push({ updateOne: { filter: { _id: c._id }, update: { $set: set } } });
  }
  if (ops.length) await Company.bulkWrite(ops, { ordered: false });
  console.log(`[companies] filled from sheets: ${ops.length} companies`, count);
  return { companies: ops.length, ...count };
}

export function startWorker() {
  cron.schedule('*/5 * * * *', () => runScheduled().catch((e) => console.error('[scheduled]', e.message))); // planned follow-ups from Needs you
  cron.schedule('*/15 * * * *', () => askMeetingOutcomes().catch((e) => console.error('[meetings]', e.message))); // "How was the meeting?"
  // LinkedIn: one morning note in the bell with today's follow-ups (9:30 IST, or the first run after it)
  cron.schedule('*/30 * * * *', async () => {
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(new Date()));
    if (h >= 9 && h < 20) await (await import('./linkedin.js')).linkedinDigest().catch((e) => console.error('[linkedin]', e.message));
  });
  cron.schedule('*/10 * * * *', () => syncCalendars().catch((e) => console.error('[calendar]', e.message))); // meetings from the calendars (CALENDAR_ICS_URLS)
  setTimeout(() => syncCalendars().catch((e) => console.error('[calendar]', e.message)), 30000);
  cron.schedule('0 9 * * *', () => import('./company-calendar.js').then((x) => x.morning()).catch((e) => console.error('[calendar]', e.message)), { timezone: config.timezone || 'Asia/Kolkata' }); // posting tasks + birthday wishes
  setTimeout(() => import('./company-calendar.js').then((x) => x.morning()).catch((e) => console.error('[calendar]', e.message)), 60000); // a missed morning (server restarted) is made up: nothing is sent twice
  cron.schedule('3,13,23,33,43,53 * * * *', () => import('./meetings.js').then((x) => x.tickEndedMeetings()).catch((e) => console.error('[meetings]', e.message))); // ended meetings: their tasks ticked done
  setTimeout(async () => {
    try {
      if (!(await getSetting('referral_rescan_2026_12_22', false))) {
        console.log('[referrals] replies read again (signature fix):', await rescanReferrals());
        await setSetting('referral_rescan_2026_12_22', true);
      }
      // the sheet's own follow-ups (followup_1, followup_2 …) that older uploads kept only as columns
      if (!(await getSetting('followup_columns_2026_12_22', false))) {
        console.log('[follow-ups] own follow-ups taken from the sheet columns:', await followUpsFromColumns());
        await setSetting('followup_columns_2026_12_22', true);
      }
      // replies a colleague sent on a lead's thread were saved on the lead: they (and the phone number in them) go to the sender
      if (!(await getSetting('reply_owner_fix_2026_12_29', false))) {
        console.log('[replies] filed under the person who sent them:', await refileReplies());
        await setSetting('reply_owner_fix_2026_12_29', true);
      }
      if ((await getSetting('referral_actions_v', 0)) < 2) {
        console.log('[referrals] questions made for earlier referrals:', await backfillReferrals());
        await setSetting('referral_actions_v', 2);
      }
      // v2: the company LinkedIn page is found in any column (only empty boxes are filled)
      if ((await getSetting('company_sheet_fill_v', 0)) < 2) {
        await fillCompaniesFromSheets();
        await setSetting('company_sheet_fill_v', 2);
      }
    } catch (e) {
      console.error('[companies]', e.message);
    }
  }, 20000);
  cron.schedule('* * * * *', () => runQueue());
  cron.schedule('* * * * *', () => runNewsletters());
  if (imapReady()) {
    cron.schedule(`*/${config.replyCheckMinutes} * * * *`, () => checkReplies().catch((e) => console.error('[replies]', e.message)));
    setTimeout(() => checkReplies().catch((e) => console.error('[replies]', e.message)), 5000);
    // older bounces: find their reason once (version 2 = read every bounce again with the better reason reader)
    setTimeout(async () => {
      try {
        const v = await getSetting('bounce_reasons_v', 0);
        await fillBounceReasons({ redo: v < 2 });
        if (v < 2) await setSetting('bounce_reasons_v', 2);
      } catch (e) {
        console.error('[bounces]', e.message);
      }
    }, 60000);
  }
}
