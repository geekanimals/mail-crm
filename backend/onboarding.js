// Joining & exit flow for interns and employees.
// HR adds the joinee → onboarding email (employees: with the offer letter) → the Google Form's script sends the answers and
// documents here → the login is turned on (no password in any email) → joining checklist. Exit: exit interview email →
// checklist → internship certificate / experience letter → access off on the last working day.
// Letters can be made from the template or uploaded as a ready PDF; every file is kept in storage (Cloudflare R2).
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { config } from './config.js';
import { User, getSetting, setSetting, hashPassword, Notification } from './models.js';
import { HrFile, HrDocument } from './hr-models.js';
import { putFile } from './storage.js';
import { sendPlain, escapeHtml } from './mail.js';
import { letterPdf, dmy, inr } from './documents.js';
import { autoTick, startChecklist } from './checklists.js';
import { sendPosition } from './position-sync.js';

const { Schema, model } = mongoose;
const sentMail = { _id: false, kind: String, to: String, subject: String, at: Date, by: String, file: { id: String, name: String } };
const letter = { _id: false, mode: String /* made | uploaded */, file: { id: String, name: String }, text: String, at: Date, by: String };

export const STAGES = [
  ['added', 'Added'],
  ['offer_sent', 'Onboarding email sent'],
  ['form_filled', 'Form filled'],
  ['access_sent', 'Access sent'],
  ['exit_started', 'Exit started'],
  ['left', 'Left'],
];

export const Onboarding = model(
  'Onboarding',
  new Schema(
    {
      type: { type: String, enum: ['intern', 'employee'], required: true },
      name: { type: String, required: true, trim: true },
      email: { type: String, required: true, lowercase: true, trim: true, index: true },
      phone: String,
      designation: String,
      department: String,
      joiningDate: String, // YYYY-MM-DD
      days: { type: String, default: 'Monday to Saturday (6 days a week)' },
      workMode: { type: String, default: 'Work From Office' },
      leavesPerMonth: { type: Number, default: 0.5 }, // employee: paid leaves a month after probation
      hours: { from: { type: String, default: '10:00' }, to: { type: String, default: '18:00' } },
      pay: { paid: { type: Boolean, default: true }, amount: { type: Number, default: 0 }, firstMonth: { type: Number, default: 0 } }, // stipend (intern) / monthly salary (employee)
      durationMonths: { type: Number, default: 0 }, // intern
      probationMonths: { type: Number, default: 0 }, // employee
      stage: { type: String, default: 'added', index: true },
      addedByHr: { type: Boolean, default: true }, // false: came only from the form → access waits for "Approve"
      source: { type: String, default: 'new' }, // new (joined through this flow) | team (already working) | past (left before, letter only)
      user: { type: Schema.Types.ObjectId, ref: 'User' },
      offerLetter: letter,
      form: { at: Date, responseId: String, answers: Schema.Types.Mixed, files: [{ _id: false, question: String, name: String, file: String }] },
      exit: { lastDay: String, leftOn: String, startedAt: Date, by: String, interview: { at: String, link: String }, letter, accessOffAt: Date },
      mails: [sentMail],
      log: [{ _id: false, at: Date, text: String }],
    },
    { timestamps: true }
  )
);

/* ---------------- templates (HR can edit them in Joining & Exit → Templates) ---------------- */
export const TEMPLATE_DEFAULTS = {
  formLink: 'https://forms.gle/GNaMrVz5EZxjVXyz6',
  onboard_intern: {
    subject: 'Internship Offer – {designation} | Geek Creative Agency',
    text: `Dear {firstName},
We are pleased to offer you the position of {designation} at Geek Creative Agency.
This is a {duration} internship designed to provide you with hands-on experience in {area} and exposure to real-world projects.
Please find the internship details below:

* Date of Joining: {joiningDateLong}
* Duration: {durationTitle}
* Stipend: {pay}
* Work Mode: {workMode}
* Working Days: {days}
* Working Hours: {hours}

Upon successful completion of the internship, if your performance is found to be satisfactory, you will be considered for a full-time permanent position with Geek Creative Agency.
We look forward to welcoming you to our team and wish you a rewarding learning experience with us.
To complete your onboarding formalities, we request you to kindly fill the form given below.
{formLink}
If you are happy to accept this offer, please reply to this email with your confirmation.
Feel Free to reach out to me if you have any queries.

Best regards,
Aanchal Ara
Mobile: +91-7251924877
Executive Assistant to Director`,
  },
  onboard_employee: {
    subject: 'Joining Confirmation – {designation} | Geek Creative Agency',
    text: `Dear {name},
We are pleased to confirm your joining as {designation}, effective {joiningDateOrdinal}.
To complete your onboarding formalities, please fill out the employee onboarding form: {formLink}
Kindly ensure you submit all required documents before your joining date to avoid any delay in the onboarding process.
Terms of employment:
• Salary: {salaryLine}
• Working Schedule: {days}, from {hours}.
• Probation & Leaves: {probationLine}
Please let us know if you have any questions.
Awaiting your response.

Best regards,
Aanchal Ara
Mobile: +91-7251924877
Executive Assistant to Director`,
  },
  offer_letter: {
    text: `# Offer Letter

Date: {today}

{name}

Dear {name},

We are pleased to offer you the position of {designation} at Geek Online Ventures Pvt. Ltd. (Geek Creative Agency), on the following terms:

Date of joining: {joiningDate}
Monthly salary (CTC): {pay}
Probation: {probation}
Working days: {days}
Working hours: {hours}

During probation, either side may end the employment with 15 days' notice. After probation, the notice period is 30 days. You will be bound by the company's policies as amended from time to time.

Please confirm your acceptance by replying to the email with this letter.

We look forward to having you with us.`,
  },
  access: {
    subject: 'Your access to Geek Employee Portal',
    text: `Dear {name},

This is to inform you that your access to the Geek Employee Portal is ready.

Log in here: {portalLink}
Use this email: {email}

• Click "Continue with Google" with this email, or
• Set your own password here (link valid for 7 days): {setPasswordLink}

From the portal you can check in and out every day, add your daily tasks and see your documents.

Best regards,
Aanchal Ara
Mobile: +91-7251924877
Executive Assistant to Director`,
  },
  exit_interview: {
    subject: 'Exit Interview – Geek Creative Agency',
    text: `Dear {name},

As your last working day ({lastDay}) comes closer, we would like to have a short exit interview with you.

Date & time: {interviewAt}
Link: {interviewLink}

Thank you for your time with Geek Creative Agency.

Best regards,
Aanchal Ara
Mobile: +91-7251924877
Executive Assistant to Director`,
  },
  internship_certificate: {
    text: `# Internship Certificate

Date: {today}

## To Whom It May Concern

This is to certify that {name} has completed an internship with Geek Online Ventures Pvt. Ltd. (Geek Creative Agency) as {designation} from {joiningDate} to {leftOn}.

During the internship, {name} was sincere, hardworking and a good team member. We wish {name} all the best for the future.`,
  },
  experience_letter: {
    text: `# Experience Letter

Date: {today}

## To Whom It May Concern

This is to certify that {name} worked with Geek Online Ventures Pvt. Ltd. (Geek Creative Agency) as {designation} from {joiningDate} to {leftOn}.

During this period we found {name} sincere and committed to the work. We wish {name} success in all future endeavours.`,
  },
  letter_mail: {
    subject: '{letterName} – Geek Creative Agency',
    text: `Dear {name},

Please find your {letterName} attached.

Thank you for your time with Geek Creative Agency, and all the best for the future.

Best regards,
Aanchal Ara
Mobile: +91-7251924877
Executive Assistant to Director`,
  },
};
export async function getTemplates() {
  const saved = (await getSetting('onboardingTemplates', null)) || {};
  const out = {};
  for (const [k, v] of Object.entries(TEMPLATE_DEFAULTS)) out[k] = typeof v === 'string' ? (typeof saved[k] === 'string' && saved[k] ? saved[k] : v) : { ...v, ...(saved[k] || {}) };
  return out;
}
export async function saveTemplates(body = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(TEMPLATE_DEFAULTS)) {
    const b = body[k];
    if (b == null) continue;
    if (typeof v === 'string') clean[k] = String(b).trim().slice(0, 500);
    else clean[k] = Object.fromEntries(Object.keys(v).map((f) => [f, String(b[f] ?? v[f]).slice(0, 20000)]));
  }
  await setSetting('onboardingTemplates', clean);
  return getTemplates();
}

/* ---------------- filling ---------------- */
const portal = () => `${config.frontendUrls[0]}/login`;
const nice = (d) => (d ? dmy(d) : '—');
const t12 = (hm = '') => {
  const [h, m] = String(hm).split(':').map(Number);
  if (!Number.isFinite(h)) return hm;
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
export const payText = (o) => (o.type === 'intern' ? (o.pay?.paid && o.pay.amount ? `₹${inr(o.pay.amount)} per month` : 'Unpaid') : o.pay?.amount ? `₹${inr(o.pay.amount)} per month${o.pay.firstMonth && o.pay.firstMonth !== o.pay.amount ? ` (first month ₹${inr(o.pay.firstMonth)})` : ''}` : '—');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDay = (d, ord) => {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '—';
  const n = Number(m[3]);
  const th = ord ? (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th') : '';
  return `${n}${th} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
};
const money = (n) => inr(n);
const months = (n) => `${n} month${n > 1 ? 's' : ''}`;
const cap = (t) => t.replace(/(^|\s)\S/g, (c) => c.toUpperCase());
export const salaryLine = (o) => {
  const a = o.pay?.amount || 0;
  const f = o.pay?.firstMonth || 0;
  if (!a) return '—';
  return f && f !== a ? `Your first month's salary will be ${money(f)}, and from the next month, it will be ${money(a)}.` : `Your monthly salary will be ${money(a)}.`;
};
export const probationLine = (o) => {
  const p = o.probationMonths || 0;
  const l = o.leavesPerMonth ?? 0.5;
  const leaves = l ? `you will be eligible for ${l} paid leave${l === 1 ? '' : 's'} per month` : 'paid leaves will be as per company policy';
  return p ? `The first ${p} months will be a probation period. After that, ${leaves}.` : `There is no probation period; ${leaves}.`;
};
export const fieldsOf = (o, extra = {}) => ({
  name: o.name,
  firstName: String(o.name || '').split(' ')[0],
  joiningDateLong: longDay(o.joiningDate),
  joiningDateOrdinal: longDay(o.joiningDate, true),
  workMode: o.workMode || 'Work From Office',
  area: (o.department || String(o.designation || '').replace(/\s*intern(ship)?\s*/i, ' ').trim() || 'your field').toLowerCase(),
  durationTitle: o.durationMonths ? cap(months(o.durationMonths)) : '—',
  salaryLine: salaryLine(o),
  probationLine: probationLine(o),
  email: o.email,
  designation: o.designation || (o.type === 'intern' ? 'Intern' : 'Team member'),
  department: o.department || '',
  joiningDate: nice(o.joiningDate),
  days: o.days || 'Monday to Saturday (6 days a week)',
  hours: `${t12(o.hours?.from)} to ${t12(o.hours?.to)}`,
  pay: payText(o),
  duration: o.durationMonths ? `${o.durationMonths}-month` : '—',
  probation: o.probationMonths ? `${o.probationMonths} month${o.probationMonths > 1 ? 's' : ''}` : 'None',
  lastDay: nice(o.exit?.lastDay),
  leftOn: nice(o.exit?.leftOn || o.exit?.lastDay),
  interviewAt: o.exit?.interview?.at ? new Date(o.exit.interview.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—',
  interviewLink: o.exit?.interview?.link || '—',
  today: dmy(new Date().toISOString().slice(0, 10)),
  portalLink: portal(),
  ...extra,
});
export const fill = (text, f) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (f[k] != null ? String(f[k]) : m));

/* ---------------- rules ---------------- */
// Bounty (Executive) only for employees in marketing / management. Interns never; nobody else either.
export const bountyAllowed = (o) => o.type === 'employee' && /market|manage/i.test(`${o.designation || ''} ${o.department || ''}`);
export const positionFor = (o) => (bountyAllowed(o) ? 'executive' : o.type === 'intern' ? 'intern' : 'employee');
export const letterKind = (o) => (o.type === 'intern' ? 'internship_certificate' : 'experience_letter');
export const LETTER_NAME = { offer_letter: 'Offer Letter', internship_certificate: 'Internship Certificate', experience_letter: 'Experience Letter' };
const say = (o, text) => o.log.push({ at: new Date(), text });

/* ---------------- files (kept in storage, i.e. Cloudflare R2) ---------------- */
export async function keepFile(buf, name, type, owner, by) {
  const ext = (String(name).match(/\.[a-z0-9]{1,5}$/i) || [''])[0].toLowerCase();
  const stored = `${crypto.randomBytes(16).toString('hex')}${ext}`;
  await putFile(`files/${stored}`, buf, type || 'application/octet-stream');
  const f = await HrFile.create({ owner, name: String(name).slice(0, 200), type, size: buf.length, path: stored, uploadedBy: by });
  return { id: String(f._id), name: f.name, size: f.size, type };
}
export async function makeLetter(o, kind, text) {
  const t = await getTemplates();
  const body = fill(text ?? t[kind].text, fieldsOf(o));
  const buf = await letterPdf({ title: `${LETTER_NAME[kind]} – ${o.name}`, text: body, footer: `Geek Online Ventures Pvt. Ltd. · ${LETTER_NAME[kind]} · ${o.name}` });
  return { buf, body, name: `${LETTER_NAME[kind]} - ${o.name}.pdf` };
}
async function fileBuffer(id) {
  const f = await HrFile.findById(id).lean();
  if (!f) throw Object.assign(new Error('Letter file not found'), { status: 404 });
  const { getFile } = await import('./storage.js');
  const buf = await getFile(`files/${f.path}`);
  return { buf, name: f.name, type: f.type || 'application/pdf' };
}
// the letter of this kind as it will be sent: the uploaded one, or a made one (saved once)
export async function letterFile(o, kind, slot) {
  const l = slot;
  if (l?.file?.id) return fileBuffer(l.file.id);
  const { buf, name } = await makeLetter(o, kind, l?.text);
  return { buf, name, type: 'application/pdf' };
}

/* ---------------- emails ---------------- */
const html = (text) =>
  `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#1f2328">${escapeHtml(text)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`)
    .join('')}</div>`;
export async function draft(o, kind, extra = {}) {
  const t = await getTemplates();
  const f = fieldsOf(o, { formLink: t.formLink, ...extra });
  if (kind === 'onboard') {
    const k = o.type === 'intern' ? 'onboard_intern' : 'onboard_employee';
    return { to: o.email, subject: fill(t[k].subject, f), text: fill(t[k].text, f), attach: o.type === 'employee' ? 'offer_letter' : null };
  }
  if (kind === 'exit_interview') return { to: o.email, subject: fill(t.exit_interview.subject, f), text: fill(t.exit_interview.text, f), attach: null };
  if (kind === 'letter') {
    const lk = letterKind(o);
    const lf = { ...f, letterName: LETTER_NAME[lk] };
    return { to: o.email, subject: fill(t.letter_mail.subject, lf), text: fill(t.letter_mail.text, lf), attach: lk };
  }
  if (kind === 'access') return { to: o.email, subject: fill(t.access.subject, f), text: fill(t.access.text, f), attach: null };
  throw Object.assign(new Error('Unknown email'), { status: 400 });
}
/** a calendar invite (.ics) for the exit interview: Gmail / Outlook show it as a meeting with Yes / No */
export function inviteIcs(o) {
  const at = String(o.exit?.interview?.at || '');
  const m = at.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const start = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 330 * 60000); // typed in IST
  const end = new Date(start.getTime() + 30 * 60000);
  const z = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (t) => String(t || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const link = o.exit?.interview?.link || '';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Geek CRM//Joining and Exit//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT',
    `UID:exit-${o._id}@geekcrm`, `DTSTAMP:${z(new Date())}`, `DTSTART:${z(start)}`, `DTEND:${z(end)}`,
    `SUMMARY:${esc(`${o.name.split(' ')[0]} Exit Interview`)}`,
    link ? `LOCATION:${esc(link)}` : '', `DESCRIPTION:${esc(link ? `Join: ${link}` : 'Exit interview')}`,
    `ORGANIZER;CN=Geek Creative Agency:mailto:${config.fromEmail}`,
    `ATTENDEE;CN=${esc(o.name)};RSVP=TRUE:mailto:${o.email}`,
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean).join('\r\n');
}

export async function send(o, kind, { subject, text, by, extra } = {}) {
  const d = await draft(o, kind, extra);
  const attachments = [];
  if (kind === 'exit_interview') {
    const ics = inviteIcs(o);
    if (ics) attachments.push({ filename: 'invite.ics', content: ics, contentType: 'text/calendar; charset=utf-8; method=REQUEST' });
  }
  let file;
  if (d.attach) {
    const slot = d.attach === 'offer_letter' ? o.offerLetter : o.exit?.letter;
    const lf = await letterFile(o, d.attach, slot);
    attachments.push({ filename: lf.name, content: lf.buf, contentType: lf.type });
    // a made letter is kept (once) so HR can open exactly what was sent
    if (!slot?.file?.id) {
      const kept = await keepFile(lf.buf, lf.name, 'application/pdf', o.user, by || 'CRM');
      const s = { mode: 'made', file: { id: kept.id, name: kept.name }, text: slot?.text, at: new Date(), by };
      if (d.attach === 'offer_letter') o.offerLetter = s;
      else o.exit = { ...(o.exit?.toObject?.() || o.exit || {}), letter: s };
      file = s.file;
    } else file = slot.file;
  }
  const sub = String(subject ?? d.subject).slice(0, 300);
  const body = String(text ?? d.text).slice(0, 20000);
  await sendPlain({ to: o.email, subject: sub, text: body, html: html(body), attachments });
  o.mails.push({ kind, to: o.email, subject: sub, at: new Date(), by: by || 'CRM', file });
  if (kind === 'exit_interview') await autoTick(o.user, 'exit', /exit interview/i, { by, note: `Invite sent for ${fieldsOf(o).interviewAt}` });
  if (kind === 'letter') {
    // the letter also goes to their Documents (they can download it from the portal until access is turned off)
    if (o.user && file?.id && !(await HrDocument.exists({ user: o.user, 'file.id': file.id }))) {
      await HrFile.updateOne({ _id: file.id }, { owner: o.user });
      await HrDocument.create({ user: o.user, name: file.name, category: 'Exit', file: { id: file.id, name: file.name, type: 'application/pdf' }, uploadedBy: by || 'CRM' });
    }
    await autoTick(o.user, 'exit', /experience letter|certificate/i, { by, note: `${LETTER_NAME[letterKind(o)]} emailed`, file });
  }
  return o;
}

/* ---------------- the Google Form ---------------- */
const pick = (answers, rx) => {
  for (const [q, a] of Object.entries(answers || {})) if (rx.test(q)) return Array.isArray(a) ? a.join(', ') : String(a ?? '').trim();
  return '';
};
const ymd = (v) => {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};
export const formFields = (answers) => ({
  name: pick(answers, /full\s*name|^name/i),
  designation: pick(answers, /designation|position|role/i),
  joiningDate: ymd(pick(answers, /date of joining|joining date/i)),
  dob: ymd(pick(answers, /date of birth|dob/i)),
  phone: pick(answers, /contact|phone|mobile/i).replace(/[^\d+]/g, '').slice(0, 15),
  address: pick(answers, /present address|current address/i),
  permanentAddress: pick(answers, /permanent address/i),
  marital: pick(answers, /marital/i),
});

/** a form answer arrived (only new submissions: the form's script runs on submit) */
export async function formAnswered({ email, responseId, answers }) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error('The form answer has no valid email'), { status: 400 });
  const f = formFields(answers);
  let o = await Onboarding.findOne({ email, stage: { $in: ['added', 'offer_sent', 'form_filled'] } }).sort({ createdAt: -1 });
  if (o?.form?.responseId && o.form.responseId === responseId) return o; // the same answer again
  if (!o) {
    // nobody added this email: keep it, but access waits for HR
    o = new Onboarding({ type: /intern/i.test(f.designation) ? 'intern' : 'employee', name: f.name || email, email, designation: f.designation, joiningDate: f.joiningDate, addedByHr: false });
    say(o, 'Form filled by an email HR did not add – waiting for Approve');
  }
  o.form = { at: new Date(), responseId: String(responseId || '').slice(0, 100), answers, files: o.form?.files || [] };
  if (f.phone && !o.phone) o.phone = f.phone;
  if (!o.joiningDate && f.joiningDate) o.joiningDate = f.joiningDate;
  o.stage = 'form_filled';
  say(o, 'Onboarding form filled');
  await o.save();
  await Notification.create({ type: 'onboarding', name: o.name, text: o.addedByHr ? `${o.name} filled the onboarding form` : `${o.name} (${email}) filled the onboarding form – not added by HR, approve to give access` }).catch(() => {});
  if (o.addedByHr) await giveAccess(o, 'CRM (automatic)').catch((e) => (say(o, `Access not given: ${e.message}`), o.save()));
  return o;
}

/** a file from the form (sent one by one after the answers) */
export async function formFile({ email, responseId, question, name, mime, data }) {
  email = String(email || '').trim().toLowerCase();
  const o = await Onboarding.findOne({ email, 'form.responseId': String(responseId || '') }).sort({ createdAt: -1 });
  if (!o) throw Object.assign(new Error('Send the answers first'), { status: 404 });
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length || buf.length > 12 * 1024 * 1024) throw Object.assign(new Error('File missing or bigger than 12 MB'), { status: 400 });
  const label = `${String(question || 'Document').slice(0, 80)} - ${String(name || 'file').slice(0, 100)}`;
  if ((o.form.files || []).some((x) => x.name === label)) return o; // already have it
  const kept = await keepFile(buf, label, String(mime || 'application/octet-stream').slice(0, 100), o.user, 'Onboarding form');
  o.form.files.push({ question: String(question || '').slice(0, 200), name: label, file: kept.id });
  o.markModified('form');
  if (o.user) await HrDocument.create({ user: o.user, name: label, category: 'Joining', file: { id: kept.id, name: kept.name, size: kept.size, type: kept.type }, uploadedBy: 'Onboarding form' });
  await o.save();
  return o;
}

/** turn on the portal login and email it (no password in the email) */
export async function giveAccess(o, by) {
  if (o.user && (await User.exists({ _id: o.user, active: true })) && o.stage === 'access_sent') return o;
  const f = formFields(o.form?.answers);
  let u = await User.findOne({ $or: [{ email: o.email }, { altEmails: o.email }] });
  if (u && u.role !== 'team') throw Object.assign(new Error('This email already belongs to a client login'), { status: 409 });
  const employee = {
    phone: f.phone || o.phone || '',
    dob: f.dob || '',
    address: [f.address, f.permanentAddress && f.permanentAddress !== f.address ? `Permanent: ${f.permanentAddress}` : ''].filter(Boolean).join('\n'),
    joiningDate: o.joiningDate || f.joiningDate || '',
    department: o.department || '',
  };
  const terms = { type: o.type, days: o.days, workMode: o.workMode, leavesPerMonth: o.type === 'intern' ? 0 : o.leavesPerMonth, hours: o.hours, pay: o.pay, durationMonths: o.durationMonths, probationMonths: o.probationMonths };
  const token = crypto.randomBytes(24).toString('hex');
  const position = positionFor(o);
  if (!u) {
    // unique name (the CRM keys some things by name)
    let name = o.name;
    for (let i = 2; await User.exists({ role: 'team', name }); i++) name = `${o.name} ${i}`;
    u = new User({ name, email: o.email, role: 'team', title: o.designation || (o.type === 'intern' ? 'Intern' : ''), position, positionSetAt: new Date(), passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')), mustChangePassword: false, employee, history: [{ date: employee.joiningDate || new Date().toISOString().slice(0, 10), text: `Joined as ${o.designation || o.type}` }] });
  } else {
    u.active = true;
    u.position = position;
    u.positionSetAt = new Date();
    const old = u.toObject().employee || {};
    u.employee = { ...old, ...Object.fromEntries(Object.entries(employee).filter(([, v]) => v)) };
  }
  // payroll: the monthly salary, or a paid intern's stipend (an unpaid intern gets no payslip)
  const monthly = o.type === 'employee' ? o.pay?.amount : o.pay?.paid ? o.pay?.amount : 0;
  if (monthly && !(u.salary?.basic > 0)) u.salary = { ...(u.toObject().salary || {}), basic: monthly };
  u.terms = terms;
  u.setPassToken = crypto.createHash('sha256').update(token).digest('hex');
  u.setPassUntil = new Date(Date.now() + 7 * 86400000);
  await u.save();
  o.user = u._id;
  // the form's documents go to their Documents
  for (const x of o.form?.files || []) {
    if (await HrDocument.exists({ user: u._id, 'file.id': x.file })) continue;
    const hf = await HrFile.findByIdAndUpdate(x.file, { owner: u._id }, { new: true }).lean();
    if (hf) await HrDocument.create({ user: u._id, name: x.name, category: 'Joining', file: { id: String(hf._id), name: hf.name, size: hf.size, type: hf.type }, uploadedBy: 'Onboarding form' });
  }
  // the offer letter too
  if (o.offerLetter?.file?.id && !(await HrDocument.exists({ user: u._id, 'file.id': o.offerLetter.file.id }))) {
    await HrFile.updateOne({ _id: o.offerLetter.file.id }, { owner: u._id });
    await HrDocument.create({ user: u._id, name: o.offerLetter.file.name, category: 'Joining', file: { id: o.offerLetter.file.id, name: o.offerLetter.file.name }, uploadedBy: by });
  }
  await send(o, 'access', { by, extra: { setPasswordLink: `${config.frontendUrls[0]}/set-password?t=${token}` } });
  o.stage = 'access_sent';
  say(o, `Access sent (${position === 'executive' ? 'portal + Bounty Executive' : 'portal only'})`);
  await o.save();
  const start = o.joiningDate || employee.joiningDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  await startChecklist({ user: u._id, kind: 'join', type: o.type, start, by }).catch((e) => { if (e.status !== 409) say(o, `Joining checklist not started: ${e.message}`); }); // already open → fine
  if (o.form?.at) await autoTick(u._id, 'join', /joining form/i, { note: 'Filled the onboarding Google Form' });
  if (position === 'executive') sendPosition(u); // Bounty only for marketing / management
  return o;
}

/** someone already in the team (added before this flow): their record here, made from their login */
export async function fromTeamMember(userId, by) {
  const u = await User.findOne({ _id: userId, role: 'team' }).lean();
  if (!u) throw Object.assign(new Error('Team member not found'), { status: 404 });
  const have = await Onboarding.findOne({ user: u._id, stage: { $ne: 'left' } });
  if (have) return have;
  const intern = ['intern', 'hr_intern'].includes(u.position) || /intern/i.test(u.title || '') || u.terms?.type === 'intern';
  const t = u.terms || {};
  return Onboarding.create({
    type: intern ? 'intern' : 'employee',
    name: u.name,
    email: u.email,
    phone: u.employee?.phone || '',
    designation: u.title || '',
    department: u.employee?.department || '',
    joiningDate: u.employee?.joiningDate || '',
    ...(t.hours ? { hours: t.hours } : {}),
    ...(t.days ? { days: t.days } : {}),
    ...(t.workMode ? { workMode: t.workMode } : {}),
    pay: t.pay || { paid: true, amount: u.salary?.basic || 0, firstMonth: 0 },
    durationMonths: t.durationMonths || 0,
    probationMonths: t.probationMonths || 0,
    stage: 'access_sent',
    addedByHr: true,
    source: 'team',
    user: u._id,
    log: [{ at: new Date(), text: `Brought into Joining & Exit from the team by ${by}` }],
  });
}

/** someone who left before the CRM had them (e.g. a past intern): no login, only for their letter */
export async function pastPerson(b, by) {
  const o = await Onboarding.create({
    type: b.type === 'employee' ? 'employee' : 'intern',
    name: b.name,
    email: b.email,
    designation: b.designation,
    department: b.department,
    joiningDate: b.joiningDate,
    stage: 'exit_started',
    addedByHr: true,
    source: 'past',
    exit: { lastDay: b.leftOn, leftOn: b.leftOn, startedAt: new Date(), by },
    log: [{ at: new Date(), text: `Added as a past ${b.type === 'employee' ? 'employee' : 'intern'} (letter only, no login) by ${by}` }],
  });
  return o;
}

/** HR starts the exit */
export async function startExit(o, { lastDay, by }) {
  if (!o.user) throw Object.assign(new Error('This person has no login yet'), { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay || '')) throw Object.assign(new Error('Choose the last working day'), { status: 400 });
  const today = new Date().toISOString().slice(0, 10);
  await startChecklist({ user: o.user, kind: 'exit', type: o.type, start: today < lastDay ? today : lastDay, end: lastDay, by }).catch((e) => {
    if (e.status !== 409) throw e;
  });
  o.exit = { ...(o.exit?.toObject?.() || {}), lastDay, startedAt: new Date(), by };
  o.stage = 'exit_started';
  await autoTick(o.user, 'exit', /resignation accepted/i, { by });
  say(o, `Exit started · last working day ${lastDay}`);
  return o.save();
}

/** on the last working day (after it ends): access off here and on Bounty */
export async function closeAccess(o, by = 'CRM (automatic)') {
  const u = o.user && (await User.findById(o.user));
  if (u && u.active) {
    u.active = false;
    u.history.push({ date: o.exit?.lastDay || new Date().toISOString().slice(0, 10), text: 'Left · access turned off' });
    await u.save();
    sendPosition(u); // Bounty: none
  }
  o.exit = { ...(o.exit?.toObject?.() || {}), accessOffAt: new Date(), leftOn: o.exit?.leftOn || o.exit?.lastDay };
  o.stage = 'left';
  say(o, `Access turned off (${by})`);
  return o.save();
}
export async function closeDueAccess() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  for (const o of await Onboarding.find({ stage: 'exit_started', 'exit.lastDay': { $lt: today }, user: { $exists: true, $ne: null } })) await closeAccess(o).catch((e) => console.error('[onboarding] access off failed:', e.message));
}
export function startOnboardingTimer() {
  const run = () => closeDueAccess().catch(() => {});
  setTimeout(run, 60_000);
  setInterval(run, 60 * 60_000);
}

/** the "set your own password" link from the access email */
export async function setOwnPassword(token, password) {
  const h = crypto.createHash('sha256').update(String(token || '')).digest('hex');
  const u = await User.findOne({ setPassToken: h, setPassUntil: { $gt: new Date() }, active: true });
  if (!u) throw Object.assign(new Error('This link has expired or was already used. Use "Continue with Google", or ask HR for a new link.'), { status: 400 });
  if (String(password || '').length < 8) throw Object.assign(new Error('Password must be at least 8 characters'), { status: 400 });
  u.passwordHash = hashPassword(String(password));
  u.mustChangePassword = false;
  u.setPassToken = undefined;
  u.setPassUntil = undefined;
  await u.save();
  return { email: u.email };
}
