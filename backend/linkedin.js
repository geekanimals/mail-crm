// LinkedIn follow-ups: the CRM keeps the board, the dates and the ready messages; a person sends on LinkedIn
// (sending from a script is against LinkedIn's rules and gets accounts blocked) and presses the button here.
// A reply on LinkedIn stops that person's email follow-ups, the same as an email reply.
import mongoose from 'mongoose';
import { Company, Contact, bumpStage, getSetting, notify, setSetting } from './models.js';

const { Schema, model } = mongoose;
const id = Schema.Types.ObjectId;
const DAY = 86400000;

export const LI_STAGES = ['todo', 'request_sent', 'connected', 'message_sent', 'followup', 'replied', 'closed'];
export const LI_LABEL = { todo: 'To do', request_sent: 'Connection sent', connected: 'Connected', message_sent: 'Message sent', followup: 'Follow-up', replied: 'Replied', closed: 'Closed' };

export const LinkedinLead = model(
  'LinkedinLead',
  new Schema(
    {
      contact: { type: id, ref: 'Contact', required: true, unique: true },
      company: { type: id, ref: 'Company', index: true },
      stage: { type: String, enum: LI_STAGES, default: 'todo', index: true },
      followups: { type: Number, default: 0 }, // follow-ups sent after the first message
      nextAt: { type: Date, index: true }, // when something is due (empty = nothing to do)
      lastAt: Date, // the last thing that happened
      closedReason: { type: String, default: '' },
      history: [
        {
          _id: false,
          type: { type: String }, // added, request_sent, accepted, message_sent, followup_sent, replied, closed, reopened, note, moved, email_reply
          note: String,
          at: Date,
          by: String,
        },
      ],
      by: String,
    },
    { timestamps: true }
  )
);

export const LI_DEFAULTS = {
  checkAcceptDays: 7, // after a connection request: check whether it was accepted
  messageAfterDays: 1, // after it is accepted: the first message
  followupDays: [4, 7, 10], // after the first message: follow-up 1, 2, 3
  templates: {
    request: 'Hi {first_name}, I came across {company} and liked what you are building. Would be glad to connect.',
    message: 'Hi {first_name}, thanks for connecting! I am Bhargav from Geek Creative Agency. We help brands like {company} with influencer campaigns and content. Would you be open to a quick chat this week?',
    followup1: 'Hi {first_name}, just following up on my last message. Happy to share a few campaigns we have done for brands like {company}.',
    followup2: 'Hi {first_name}, would a 15-minute call this week work for you? I can walk you through how we could help {company}.',
    followup3: 'Hi {first_name}, I will stop following up after this one. If influencer marketing is on your plan this quarter, I would be glad to help. All the best!',
  },
};
export async function linkedinSettings() {
  const s = (await getSetting('linkedinSettings', {})) || {};
  return { ...LI_DEFAULTS, ...s, templates: { ...LI_DEFAULTS.templates, ...(s.templates || {}) }, followupDays: Array.isArray(s.followupDays) && s.followupDays.length ? s.followupDays : LI_DEFAULTS.followupDays };
}
export async function saveLinkedinSettings(b = {}) {
  const cur = await linkedinSettings();
  const n = (v, d) => {
    const x = Math.round(Number(v));
    return x >= 0 && x <= 90 ? x : d;
  };
  const days = Array.isArray(b.followupDays) ? b.followupDays.map((x) => n(x, 0)).filter((x) => x > 0).slice(0, 8) : cur.followupDays;
  const t = { ...cur.templates };
  for (const k of Object.keys(LI_DEFAULTS.templates)) if (typeof b.templates?.[k] === 'string') t[k] = b.templates[k].slice(0, 3000);
  for (let i = 4; i <= days.length; i++) if (typeof b.templates?.[`followup${i}`] === 'string') t[`followup${i}`] = b.templates[`followup${i}`].slice(0, 3000);
  const s = { checkAcceptDays: n(b.checkAcceptDays, cur.checkAcceptDays), messageAfterDays: n(b.messageAfterDays, cur.messageAfterDays), followupDays: days.length ? days : cur.followupDays, templates: t };
  await setSetting('linkedinSettings', s);
  return s;
}

/** the message to send now for this lead (name and company filled in) */
export function messageFor(lead, contact, st) {
  if (lead.stage === 'followup' && (lead.followups || 0) >= st.followupDays.length) return ''; // all follow-ups sent: nothing more to send
  const key = { todo: 'request', request_sent: 'request', connected: 'message', message_sent: 'followup1', followup: `followup${(lead.followups || 0) + 1}`, replied: '', closed: '' }[lead.stage];
  const tpl = (key && (st.templates[key] || (key.startsWith('followup') ? st.templates[`followup${st.followupDays.length}`] : ''))) || '';
  const first = String(contact?.name || '').trim().split(/\s+/)[0] || 'there';
  const company = contact?.companyId?.name || contact?.company || 'your company';
  return tpl.replace(/\{first_name\}/g, first).replace(/\{name\}/g, contact?.name || first).replace(/\{company\}/g, company);
}

/** what is due next, in words (shown on the card) */
export function nextStep(lead, st) {
  if (lead.stage === 'todo') return 'Send the request';
  if (lead.stage === 'request_sent') return 'Check if accepted';
  if (lead.stage === 'connected') return 'Send 1st message';
  if (lead.stage === 'message_sent') return 'Send follow-up 1';
  if (lead.stage === 'followup') return lead.followups < st.followupDays.length ? `Send follow-up ${lead.followups + 1}` : 'Close it (no reply)';
  return '';
}

const plus = (from, days) => new Date(new Date(from).getTime() + Math.max(0, Number(days) || 0) * DAY);

/** stop the person's email follow-ups (a conversation is going on LinkedIn) */
async function stopEmails(contactId, why) {
  const { Enrollment } = await import('./models.js');
  const { cancelScheduled } = await import('./actions.js');
  await Enrollment.updateMany({ contact: contactId, status: 'active' }, { $set: { status: 'replied' } });
  await cancelScheduled(contactId, why);
}

/**
 * one step on a lead. type: request_sent | accepted | message_sent | followup_sent | replied | closed | reopened | note | moved
 * moved = put it on a stage by hand (an old LinkedIn conversation): { stage, followups, at }
 */
export async function step(lead, type, { note = '', by = 'admin', at, stage, followups, reason, quiet = false } = {}) {
  const st = await linkedinSettings();
  const when = at && !Number.isNaN(new Date(at).getTime()) ? new Date(at) : new Date();
  const contact = await Contact.findById(lead.contact).populate('companyId', 'name stage');
  const add = (t, n) => lead.history.push({ type: t, note: String(n || '').slice(0, 3000), at: when, by });
  if (type === 'note') {
    if (!String(note).trim()) throw Object.assign(new Error('Write the note'), { status: 400 });
    add('note', note);
    await lead.save();
    return lead;
  }
  if (type === 'request_sent') {
    lead.stage = 'request_sent';
    lead.nextAt = plus(when, st.checkAcceptDays);
  } else if (type === 'accepted') {
    lead.stage = 'connected';
    lead.nextAt = plus(when, st.messageAfterDays);
  } else if (type === 'message_sent') {
    lead.stage = 'message_sent';
    lead.followups = 0;
    lead.nextAt = plus(when, st.followupDays[0]);
  } else if (type === 'followup_sent') {
    if (!['message_sent', 'followup'].includes(lead.stage)) throw Object.assign(new Error('Send the first message before a follow-up'), { status: 400 });
    lead.stage = 'followup';
    lead.followups = (lead.followups || 0) + 1;
    // after the last follow-up: one more gap, then "close it"
    lead.nextAt = plus(when, st.followupDays[Math.min(lead.followups, st.followupDays.length - 1)]);
  } else if (type === 'replied') {
    lead.stage = 'replied';
    lead.nextAt = undefined;
  } else if (type === 'closed') {
    lead.stage = 'closed';
    lead.nextAt = undefined;
    lead.closedReason = String(reason || note || '').slice(0, 200);
  } else if (type === 'reopened') {
    lead.stage = lead.followups > 0 ? 'followup' : 'todo';
    lead.nextAt = new Date();
    lead.closedReason = '';
  } else if (type === 'moved') {
    if (!LI_STAGES.includes(stage)) throw Object.assign(new Error('Choose the stage'), { status: 400 });
    lead.stage = stage;
    lead.followups = stage === 'followup' ? Math.max(1, Math.round(Number(followups) || 1)) : stage === 'message_sent' ? 0 : lead.followups || 0;
    lead.nextAt =
      stage === 'todo' ? new Date()
      : stage === 'request_sent' ? plus(when, st.checkAcceptDays)
      : stage === 'connected' ? plus(when, st.messageAfterDays)
      : stage === 'message_sent' ? plus(when, st.followupDays[0])
      : stage === 'followup' ? plus(when, st.followupDays[Math.min(lead.followups, st.followupDays.length - 1)])
      : undefined;
    if (stage === 'closed') lead.closedReason = String(reason || note || '').slice(0, 200);
  } else throw Object.assign(new Error('Unknown step'), { status: 400 });
  add(type === 'moved' ? `moved:${stage}` : type === 'followup_sent' ? `followup_sent:${lead.followups}` : type, note);
  lead.lastAt = when;
  await lead.save();

  if (type === 'replied' || (type === 'moved' && stage === 'replied')) {
    // a conversation on LinkedIn: no more emails to this person, and the company is at least a Hot lead
    await stopEmails(lead.contact, 'Talking on LinkedIn');
    await Contact.updateOne({ _id: lead.contact, status: { $nin: ['unsubscribed', 'bounced'] } }, { $set: { status: 'replied', repliedAt: when } });
    if (quiet) return lead; // an old talk brought in from a sheet: the company and the bell stay as they are
    if (contact?.companyId?._id && ['cold'].includes(contact.companyId.stage)) await bumpStage(contact.companyId._id, 'hot');
    await notify('action', contact, { text: `Replied on LinkedIn${note ? `: ${String(note).slice(0, 140)}` : ''}. Email follow-ups stopped.` });
  }
  return lead;
}

/** add people to the LinkedIn board (already there: left as they are) */
export async function addLeads(ids, { by = 'admin', stage, followups, at, note } = {}) {
  const people = await Contact.find({ _id: { $in: ids } }).select('_id companyId linkedin name').lean();
  const out = { added: 0, already: 0, leads: [] };
  for (const p of people) {
    let lead = await LinkedinLead.findOne({ contact: p._id });
    if (lead) {
      out.already++;
      out.leads.push(lead);
      continue;
    }
    lead = new LinkedinLead({ contact: p._id, company: p.companyId, stage: 'todo', nextAt: new Date(), by, history: [{ type: 'added', note: '', at: new Date(), by }] });
    await lead.save();
    if (stage && stage !== 'todo') await step(lead, 'moved', { stage, followups, at, note, by });
    out.added++;
    out.leads.push(lead);
  }
  return out;
}

/* ---------- old LinkedIn talks written in the uploaded sheets (Sheet Status / Remarks …) ---------- */
const LI_TALK = /linked\s*in|\bli\b\s*(msg|message)|conn?ection request|accepted conn?ection|conn?ection accepted/i;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function lastDate(text) {
  let best = null;
  const now = new Date();
  for (const m of String(text).matchAll(/\b(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b(?:\s*(\d{2,4}))?/gi)) {
    let y = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : now.getFullYear();
    let d = new Date(Date.UTC(y, MONTHS[m[2].toLowerCase()], Number(m[1]), 6, 30));
    if (!m[3] && d > now) d = new Date(Date.UTC(--y, MONTHS[m[2].toLowerCase()], Number(m[1]), 6, 30)); // "16 Sep" in January = last year
    if (!Number.isNaN(d.getTime()) && d <= now && (!best || d > best)) best = d;
  }
  return best;
}
/** what a person's sheet says about LinkedIn: the stage, the last date and the words (null = nothing about LinkedIn) */
export function fromSheet(c) {
  // only the columns a person writes while following up (not research notes about the brand)
  const f = (c.fields || []).filter((x) => x.v && /sheet status|remark|^status$|^notes?$|comment|outreach|follow/i.test(x.k) && !/evidence|research|signal/i.test(x.k) && !/^https?:\/\//i.test(String(x.v).trim()));
  const talk = f.filter((x) => LI_TALK.test(x.v));
  // a "LinkedIn sent date" column (e.g. "Email/Linkedin Sent Date: 19 Oct 26"): the LinkedIn request went that day
  const sent = (c.fields || []).filter((x) => /linked\s*in.*(sent|date)|(sent|date).*linked\s*in/i.test(x.k) && String(x.v || '').trim() && !/^https?:\/\//i.test(String(x.v).trim()));
  if (!talk.length && !sent.length) return null;
  if (!talk.length) {
    const words = sent.map((x) => `${x.k}: ${x.v}`).join('\n');
    return { stage: 'request_sent', at: lastDate(sent.map((x) => x.v).join(' ')) || null, note: words.slice(0, 2000) };
  }
  const text = talk.map((x) => x.v).join(' .. ');
  const stage = /repl(ied|y)\s*(on|in|via)\s*linked|linked\s*in[^.]{0,30}repl|on linked\s*in,?\s*(he|she|they)\s*(repl|asked)|asked for (more )?details/i.test(text) ? 'replied'
    : /\b(msg|message)\b/i.test(text) ? 'message_sent'
    : 'connected';
  return { stage, at: lastDate(`${text} ${sent.map((x) => x.v).join(' ')}`) || null, note: [...talk, ...sent].map((x) => `${x.k}: ${x.v}`).join('\n').slice(0, 2000) };
}
/**
 * People whose sheet shows a LinkedIn talk come onto the board by themselves, at the stage the sheet says, with the
 * sheet's words as the first note. Nothing else changes for them (no email is stopped that is not already stopped,
 * the company keeps its stage, no bell). Someone taken off the board is not brought back.
 */
export async function importFromSheets() {
  const seen = new Set(((await getSetting('linkedinSheetSeen', [])) || []).map(String));
  const onBoard = new Set((await LinkedinLead.distinct('contact')).map(String));
  const people = await Contact.find({ 'fields.0': { $exists: true } }).select('fields status repliedAt').lean();
  const fresh = [];
  for (const c of people) {
    const id = String(c._id);
    if (onBoard.has(id) || seen.has(id)) continue;
    const s = fromSheet(c);
    if (s) fresh.push([c, s]);
  }
  if (!fresh.length) return 0;
  for (const [c, s] of fresh) {
    const lead = new LinkedinLead({ contact: c._id, company: (await Contact.findById(c._id).select('companyId').lean())?.companyId, stage: 'todo', nextAt: new Date(), by: 'CRM', history: [{ type: 'added', note: 'From the uploaded sheet', at: s.at || new Date(), by: 'CRM' }] });
    await lead.save();
    await step(lead, 'moved', { stage: s.stage, at: s.at || undefined, note: s.note, by: 'CRM', quiet: true });
    // they already replied by email: the talk goes on there, so LinkedIn does not ask for follow-ups
    if (c.status === 'replied' && !['replied', 'closed'].includes(lead.stage)) {
      lead.stage = 'replied';
      lead.nextAt = undefined;
      lead.history.push({ type: 'email_reply', note: '', at: c.repliedAt || new Date(), by: 'CRM' });
      await lead.save();
    }
    seen.add(String(c._id));
  }
  await setSetting('linkedinSheetSeen', [...seen]);
  return fresh.length;
}

/** an email reply came in: the LinkedIn follow-ups for that person wait too (the talk goes on by email) */
export async function onEmailReply(contactId, snippet = '') {
  const lead = await LinkedinLead.findOne({ contact: contactId, stage: { $in: ['todo', 'request_sent', 'connected', 'message_sent', 'followup'] } });
  if (!lead) return;
  lead.stage = 'replied';
  lead.nextAt = undefined;
  lead.lastAt = new Date();
  lead.history.push({ type: 'email_reply', note: String(snippet || '').slice(0, 300), at: new Date(), by: 'CRM' });
  await lead.save();
}

/** a short line for each step (the timeline) */
export const STEP_TEXT = {
  added: 'Added to LinkedIn follow-ups',
  request_sent: 'Connection request sent',
  accepted: 'Connection accepted',
  message_sent: 'First message sent',
  followup_sent: 'Follow-up sent',
  replied: 'Replied on LinkedIn',
  closed: 'Closed',
  reopened: 'Opened again',
  note: 'Note',
  email_reply: 'Replied by email: LinkedIn follow-ups stopped',
};
export const stepText = (t) => {
  const s = String(t);
  if (s.startsWith('moved:')) return `Put on “${LI_LABEL[s.slice(6)] || s.slice(6)}”`;
  if (s.startsWith('followup_sent:')) return `Follow-up ${s.slice(14)} sent`;
  return STEP_TEXT[s] || s;
};

/** once a day (morning): "N LinkedIn follow-ups today" in the bell */
export async function linkedinDigest() {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  if ((await getSetting('linkedinDigestDay', '')) === day) return null;
  await setSetting('linkedinDigestDay', day);
  const end = new Date(new Date(`${day}T00:00:00+05:30`).getTime() + DAY);
  const due = await LinkedinLead.countDocuments({ nextAt: { $lt: end } });
  if (!due) return 0;
  const late = await LinkedinLead.countDocuments({ nextAt: { $lt: new Date(Date.now() - DAY) } });
  await notify('action', null, { text: `LinkedIn: ${due} follow-up${due === 1 ? '' : 's'} today${late ? ` (${late} waiting for more than a day)` : ''}. Open the LinkedIn page.` });
  return due;
}

/** taken off the board by hand: a sheet never brings them back */
export async function forgetSheetImport(contactId) {
  const seen = new Set(((await getSetting('linkedinSheetSeen', [])) || []).map(String));
  seen.add(String(contactId));
  await setSetting('linkedinSheetSeen', [...seen]);
}

export { Company };
