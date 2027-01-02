// All MongoDB models in one place.
import crypto from 'node:crypto';
import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const id = Schema.Types.ObjectId;
mongoose.set('strictQuery', true);

// A person (a contact point). Email is optional - old leads may only have a phone / LinkedIn.
const contactSchema = new Schema(
  {
    email: { type: String, lowercase: true, trim: true },
    name: { type: String, default: '' },
    company: { type: String, default: '' }, // company name as written in the sheet
    companyId: { type: id, ref: 'Company', index: true }, // the company / account this person belongs to
    title: { type: String, default: '' }, // designation
    phone: { type: String, default: '' }, // the main number (= phones[0])
    // every number of this person: from the sheet, typed by hand, or read from their email
    phones: [{ _id: false, number: String, label: String, source: String, at: Date }],
    linkedin: { type: String, default: '' },
    website: { type: String, default: '' },
    industry: { type: String, default: '' },
    location: { type: String, default: '' },
    signal: { type: String, default: '' }, // buying signal
    notes: { type: String, default: '' }, // remarks
    leadDate: { type: String, default: '' },
    referredBy: { type: String, default: '' }, // came as a referral from this person (same company)
    fromReply: { type: Boolean, default: false }, // added because someone named / CC'd them in a reply: never put in automatic emails
    outcome: { type: String, enum: [null, 'later', 'not_interested', 'no_reply'], default: null }, // decided in Needs you
    outcomeReason: { type: String, default: null },
    outcomeAt: Date,
    laterAt: Date, // future follow-up date (FFU date)
    // lead status chosen by hand in the CRM or the team sheet (lead-status.js); the newest of this and what the CRM saw wins
    leadStatus: { type: String, default: '' },
    leadStatusAt: Date,
    leadStatusBy: { type: String, default: '' },
    ffuSubject: { type: String, default: '' }, // the future follow-up email (sent on laterAt)
    ffuBody: { type: String, default: '' },
    source: { type: String, default: '' }, // which file / sheet it came from
    // every column from the uploaded sheet, exactly as it was (A to Z)
    fields: [{ _id: false, k: String, v: String }],
    customSubject: { type: String, default: '' }, // ready-written first email from CSV (e.g. ClientMagnet)
    customBody: { type: String, default: '' },
    // Your own written emails for this person, from the CSV / Excel file.
    // messages[0] = first email, messages[1] = follow-up 1 ... day = days after the first email
    messages: [{ _id: false, subject: String, body: String, day: Number }],
    batch: { type: String, default: '', index: true },
    status: { type: String, enum: ['new', 'contacted', 'replied', 'unsubscribed', 'bounced'], default: 'new', index: true },
    unsubscribeToken: { type: String, unique: true, default: () => crypto.randomBytes(24).toString('hex') },
    lastContactedAt: Date,
    repliedAt: Date,
    // why the last email bounced, read from the receiving server's answer or the bounce email in the inbox
    bounce: new Schema({ reason: String, code: String, detail: String, at: Date, via: String, soft: Boolean }, { _id: false }),
    softBounces: { type: Number, default: 0 }, // temporary (4xx) delivery problems in a row; bounced only after 3
    newsletter: { type: Boolean, default: false, index: true }, // finished the sequence with no reply -> newsletter list
    newsletterAt: Date,
    newsletterCount: { type: Number, default: 0 }, // issues this person has been sent
    newsletterLastAt: Date,
  },
  {
    timestamps: true,
    toJSON: { transform: (_d, r) => (delete r.unsubscribeToken, delete r.__v, r) },
  }
);
// unique email, but many people may have no email
contactSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
export const Contact = model('Contact', contactSchema);

// A company / brand / account. stage = where it is in the pipeline.
export const STAGES = ['cold', 'hot', 'opportunity', 'account', 'old_client', 'later', 'not_interested'];
// later / not_interested sit beside the main flow: replies never pull them back to Hot on their own (a person decides)
export const STAGE_RANK = { cold: 0, hot: 1, opportunity: 2, later: 2.5, not_interested: 2.5, account: 3, old_client: 3 };
export const companyKey = (name) =>
  String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/\b(pvt|private|ltd|limited|llp|inc|co)\b\.?/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const companySchema = new Schema(
    {
      name: { type: String, required: true, trim: true },
      key: { type: String, unique: true }, // name in lowercase, used to avoid duplicates
      website: { type: String, default: '' },
      industry: { type: String, default: '' },
      location: { type: String, default: '' },
      linkedin: { type: String, default: '' },
      stage: { type: String, enum: STAGES, default: 'cold', index: true },
      stageAt: Date, // when the stage last changed
      owner: { type: String, default: '' }, // team member responsible
      driveFolder: { type: String, default: '' }, // Google Drive folder with all its files (made by the sheet sync)
      source: { type: String, default: '' },
      brand: { type: String, default: '' }, // brand name when it differs from the company (e.g. Beardo for Marico)
      campaign: { type: String, default: '' }, // campaign name typed by hand (Bounty's own campaigns are read in automatically)
      notes: { type: String, default: '' },
      // accounts: who works on it, what each one has to do, and the conversation about it
      team: [String], // team member names
      tasks: [{ member: String, task: String, done: { type: Boolean, default: false }, updatedAt: { type: Date, default: () => new Date() } }],
      messages: [{ author: String, role: { type: String, enum: ['admin', 'team', 'client'] }, text: String, createdAt: { type: Date, default: () => new Date() } }],
      fields: [{ _id: false, k: String, v: String }], // original sheet row
      // the checklist ticked when it was converted to an account (GST certificate, campaign brief, estimate, WhatsApp group...)
      onboarding: {
        items: [{ _id: false, label: String, done: Boolean, amount: Number, file: { _id: false, id: String, name: String } }],
        at: Date,
        by: String,
      },
      // billing details for the agreement and the estimate (Bill To)
      billing: { legalName: { type: String, default: '' }, address: { type: String, default: '' }, gst: { type: String, default: '' } },
      // payments received before it became an account (the advance after the estimate)
      payments: [
        {
          kind: { type: String, default: 'advance' },
          amount: Number,
          date: String,
          reference: String,
          estimate: String,
          by: String,
          at: { type: Date, default: () => new Date() },
          // TDS the client deducted (asked when the payment comes): the % of each bill line (without GST)
          share: Number, // % of the bills this payment is for (50 = the advance)
          tds: Number, // TDS deducted on this payment (₹)
          tdsTotal: Number, // TDS on the whole bills (₹)
          tdsLines: [{ _id: false, doc: String, number: String, desc: String, amount: Number, rate: Number, tds: Number }],
          tdsAt: Date,
        },
      ],
    },
    { timestamps: true }
  );
companySchema.pre('save', function () {
  if (this.isModified('stage')) this.stageAt = new Date();
});
export const Company = model('Company', companySchema);

/* ---------- logins for team members and clients (the admin login stays in .env) ---------- */
// A team member's position decides what they can open. Super Admin, Software Developer and HR get the whole CRM
// (like the admin) and still have their own employee portal; the others get the employee portal.
// HR Intern: the employee portal + uploading fresh leads + looking at Contacts + the Team Sheet, nothing else of the CRM.
export const POSITIONS = [
  ['super_admin', 'Super Admin'],
  ['software_developer', 'Software Developer'],
  ['hr', 'HR'],
  ['manager', 'Manager'],
  ['executive', 'Executive'],
  ['hr_intern', 'HR Intern'],
  ['intern', 'Intern'],
  ['employee', 'Employee'],
];
export const FULL_ACCESS = ['super_admin', 'software_developer', 'hr'];
export const hasFullAccess = (u) => Boolean(u && u.role === 'team' && FULL_ACCESS.includes(u.position));
/** every login email of a person: the main one first, then the other emails */
export const emailsOf = (u) => [...new Set([u?.email, ...(u?.altEmails || [])].filter(Boolean).map((e) => String(e).toLowerCase()))];
/** the login that owns this email (main or other email) */
export const userByEmail = (email, extra = {}) => {
  const e = String(email || '').trim().toLowerCase();
  return e ? User.findOne({ $or: [{ email: e }, { altEmails: e }], ...extra }) : Promise.resolve(null);
};
export const isIntern = (u) => Boolean(u && u.role === 'team' && u.position === 'hr_intern');
export const User = model(
  'User',
  new Schema(
    {
      name: { type: String, required: true, trim: true },
      email: { type: String, required: true, unique: true, lowercase: true, trim: true }, // login ID
      // the same person's other emails (e.g. a personal Gmail): each one logs in to this same account, here and on Bounty
      altEmails: { type: [String], default: [], index: true },
      role: { type: String, enum: ['team', 'client'], required: true, index: true },
      title: { type: String, default: '' }, // e.g. "Account manager" (team) or the client's designation
      position: { type: String, enum: POSITIONS.map(([k]) => k), default: 'employee' }, // team: what they can open (see POSITIONS)
      positionSetAt: Date, // when the position was last chosen in the CRM (position-sync.js)
      bountyPosition: String, // the Bounty position at the last sync: super | manager | executive | none (unset = never synced)
      companyId: { type: id, ref: 'Company', index: true }, // clients: their account
      bountyBrandId: { type: String, default: '' }, // clients: the same login on Bounty (Geek OS)
      bountyMemberId: { type: String, default: '' },
      passwordHash: { type: String, required: true },
      active: { type: Boolean, default: true },
      lastLoginAt: Date,
      mustChangePassword: { type: Boolean, default: false },
      passwordSkipped: { type: Boolean, default: false }, // signs in with Google and skipped setting a password: not asked again there
      photo: { type: String, default: '' }, // profile photo: id of an HrFile (image)
      // ---- employee (HR) details - team members only, filled by the admin ----
      // joining terms (Joining & Exit): intern / employee, working days and hours, stipend or salary, probation
      terms: { type: Schema.Types.Mixed, default: undefined },
      // a one-time link to set their own password (sent in the access email; Google sign-in works too)
      setPassToken: { type: String, default: undefined, index: true },
      setPassUntil: { type: Date, default: undefined },
      employee: {
        code: { type: String, default: '' }, // employee ID, e.g. GEEK-001
        reportsTo: { type: String, default: '', index: true },
        birthday: { type: String, default: '' }, // MM-DD (from the company calendar, or their date of birth) // their head's user id: the head gives them tasks and sees their day
        department: { type: String, default: '' },
        phone: { type: String, default: '' },
        personalEmail: { type: String, default: '' },
        dob: { type: String, default: '' }, // YYYY-MM-DD
        gender: { type: String, default: '' },
        address: { type: String, default: '' },
        joiningDate: { type: String, default: '' }, // YYYY-MM-DD - paid leave counts from here
        emergencyName: { type: String, default: '' },
        emergencyPhone: { type: String, default: '' },
        pan: { type: String, default: '' },
        bankName: { type: String, default: '' },
        bankAccount: { type: String, default: '' },
        ifsc: { type: String, default: '' },
        notes: { type: String, default: '' },
      },
      // monthly salary (in rupees) - deductions PT and TDS are entered by the admin
      salary: {
        basic: { type: Number, default: 0 },
        hra: { type: Number, default: 0 },
        allowances: { type: Number, default: 0 },
        pt: { type: Number, default: 0 },
        tds: { type: Number, default: 0 },
        otherDeductions: { type: Number, default: 0 },
      },
      // job history: joined, promoted, salary changed ...
      history: [{ date: String, text: String }],
      // work-from-home attendance: the usual work location (HR approves it) and the registered laptops
      // { place: { lat, lng, acc, label, status: 'pending' | 'approved', at, by }, devices: [{ id, label, at }] }
      workProof: { type: Schema.Types.Mixed, default: {} },
    },
    { timestamps: true, toJSON: { transform: (_d, r) => (delete r.passwordHash, delete r.__v, r) } }
  )
);
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt:${salt}:${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [, salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(String(pw), salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Code that runs when a company changes stage (the lifecycle hands out tasks from here). fn(company, from, to) */
export const onStageChange = [];
export async function stageChanged(company, from, to) {
  if (from === to) return;
  for (const fn of onStageChange) await fn(company, from, to);
}

/** Move a company forward in the pipeline (never backwards). */
export async function bumpStage(companyId, stage) {
  if (!companyId || !STAGES.includes(stage)) return;
  const c = await Company.findById(companyId);
  if (c && STAGE_RANK[stage] > STAGE_RANK[c.stage]) {
    const from = c.stage;
    c.stage = stage;
    await c.save();
    await stageChanged(c, from, stage);
  }
}

/** Find a company by name or create it. Fills empty details; moves the stage forward, never back. */
/** company details that an uploaded sheet row already has (industry, HQ city, company LinkedIn, website) */
const EMPTY_VAL = /^(none|n\/a|-|not verified|unknown|null)$/i;
export function companyFromSheet(fields = []) {
  const get = (names) => {
    for (const f of fields) {
      const k = String(f?.k || '').replace(/_/g, ' ').trim().toLowerCase();
      const v = String(f?.v ?? '').trim();
      if (names.includes(k) && v && !EMPTY_VAL.test(v)) return v.slice(0, 300);
    }
    return '';
  };
  const hq = get(['headcount evidence', 'headcount']).match(/\bHQ\s+([^()]+?)\s*(?:\(|$)/i)?.[1]?.replace(/[,\s]+$/, '') || '';
  // the company page link, from whichever column has it (a "LinkedIn URL" column often holds the person's profile)
  const li = fields.map((f) => String(f?.v ?? '').trim()).find((v) => /^(https?:\/\/)?([a-z]{2,3}\.)?linkedin\.com\/(company|school|showcase)\//i.test(v)) || '';
  return {
    industry: get(['service category', 'industry', 'category', 'sector']),
    location: get(['location', 'city', 'hq', 'headquarters']) || hq,
    linkedin: li ? (/^https?:/i.test(li) ? li : `https://${li}`).slice(0, 300) : '',
    website: get(['website', 'company website']),
  };
}

export async function upsertCompany(name, data = {}) {
  // empty details are filled from the people's sheet rows (never over a value that is already there)
  if (data.sheetFields?.length) {
    const fromSheet = companyFromSheet(data.sheetFields);
    data = { ...data };
    for (const k of ['website', 'industry', 'location', 'linkedin']) if (!data[k] && fromSheet[k]) data[k] = fromSheet[k];
    delete data.sheetFields;
  }
  const key = companyKey(name);
  if (!key) return null;
  let c = await Company.findOne({ key });
  if (!c) {
    try {
      return await Company.create({ ...data, name: String(name).trim().slice(0, 200), key, stage: STAGES.includes(data.stage) ? data.stage : 'cold' });
    } catch (e) {
      if (e?.code !== 11000) throw e;
      c = await Company.findOne({ key });
    }
  }
  for (const k of ['website', 'industry', 'location', 'linkedin', 'source']) if (!c[k] && data[k]) c[k] = data[k];
  if (data.owner && !c.owner) c.owner = data.owner;
  if (data.notes) c.notes = c.notes ? (c.notes.includes(data.notes) ? c.notes : `${c.notes}\n${data.notes}`) : data.notes;
  if (STAGES.includes(data.stage) && STAGE_RANK[data.stage] > STAGE_RANK[c.stage]) c.stage = data.stage;
  if (data.tasks?.length) c.tasks.push(...data.tasks.filter((t) => !c.tasks.some((x) => x.member === t.member && x.task === t.task)));
  if (data.fields?.length && !c.fields?.length) c.fields = data.fields;
  await c.save();
  return c;
}

// First email + follow-ups
export const Campaign = model(
  'Campaign',
  new Schema(
    {
      name: { type: String, required: true },
      subject: { type: String, default: '' },
      body: { type: String, default: '' },
      fromFile: { type: Boolean, default: false }, // every email comes from the uploaded file
      useContactContent: { type: Boolean, default: true },
      followUps: [{ _id: false, delayDays: { type: Number, min: 1, max: 60 }, body: String }],
      gapDays: { type: Number, min: 1, max: 30 }, // working days between follow-ups (empty = .env default)
      cc: { type: String, default: null }, // null = use the CC from Settings / .env
      status: { type: String, enum: ['draft', 'active', 'paused', 'completed'], default: 'draft' },
    },
    { timestamps: true }
  )
);

// One contact going through one campaign. step = emails already sent.
const enrollmentSchema = new Schema(
  {
    campaign: { type: id, ref: 'Campaign', required: true },
    contact: { type: id, ref: 'Contact', required: true },
    status: { type: String, enum: ['active', 'replied', 'completed', 'unsubscribed', 'bounced', 'failed', 'stopped'], default: 'active' },
    step: { type: Number, default: 0 },
    nextSendAt: { type: Date, default: () => new Date() },
    paused: { type: Boolean, default: false }, // paused by hand: no emails until played again
    gapDays: { type: Number, min: 1, max: 60 }, // this person's own working days between follow-ups (empty = campaign default)
    rootSubject: String,
    messageIds: [String],
    lastSentAt: Date,
    repliedAfterStep: Number,
    attempts: { type: Number, default: 0 },
    lastError: String,
  },
  { timestamps: true }
);
enrollmentSchema.index({ campaign: 1, contact: 1 }, { unique: true });
enrollmentSchema.index({ status: 1, nextSendAt: 1 });
export const Enrollment = model('Enrollment', enrollmentSchema);

// Every email sent
export const EmailLog = model(
  'EmailLog',
  new Schema({
    campaign: { type: id, ref: 'Campaign', index: true },
    contact: { type: id, ref: 'Contact', index: true },
    enrollment: { type: id, ref: 'Enrollment' },
    step: Number,
    subject: String,
    html: String, // what was written (incl. quoted earlier emails) - quoted again in the next follow-up
    text: String,
    messageId: { type: String, index: true },
    trackingId: { type: String, index: true },
    status: { type: String, enum: ['sent', 'failed'], default: 'sent' },
    kind: { type: String, default: null }, // a planned follow-up from Needs you: later | winback | after_meeting
    error: String,
    sentAt: { type: Date, default: () => new Date(), index: true },
    openedAt: Date,
    clickedAt: Date,
  })
);

// Replies found in the inbox
const replySchema = new Schema({
    contact: { type: id, ref: 'Contact' },
    campaign: { type: id, ref: 'Campaign' },
    afterStep: Number,
    from: String,
    subject: String,
    snippet: String,
    messageId: { type: String },
    isAutoReply: { type: Boolean, default: false },
    handled: { type: Boolean, default: false },
    receivedAt: { type: Date, default: () => new Date(), index: true },
});
// one email = one reply, even when two servers check the same inbox at the same time
replySchema.index({ messageId: 1 }, { unique: true, partialFilterExpression: { messageId: { $type: 'string' } } });
export const Reply = model('Reply', replySchema);

// Small key/value store (pause switch, IMAP position)
const Setting = model('Setting', new Schema({ key: { type: String, unique: true }, value: Schema.Types.Mixed }));
export const getSetting = async (key, def = null) => (await Setting.findOne({ key }).lean())?.value ?? def;
export const setSetting = (key, value) => Setting.updateOne({ key }, { $set: { value } }, { upsert: true });

// Activity feed for the bell: every email sent, reply, unsubscribe, bounce, failure (kept 60 days)
const notificationSchema = new Schema({
  type: { type: String, enum: ['sent', 'replied', 'unsubscribed', 'bounced', 'failed', 'website', 'referral', 'action', 'onboarding', 'vendor', 'meeting'], required: true },
  contact: { type: id, ref: 'Contact' },
  campaign: { type: id, ref: 'Campaign' },
  name: String, // person's name or email at the time
  step: Number, // 1 = first email, 2 = follow-up 1 ...
  text: String, // subject / reply snippet / error
  read: { type: Boolean, default: false },
  createdAt: { type: Date, default: () => new Date() },
});
notificationSchema.index({ createdAt: -1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 86400 });
export const Notification = model('Notification', notificationSchema);
export const notify = (type, contact, extra = {}) =>
  Notification.create({ type, contact: contact?._id, name: contact?.name || contact?.email || '', ...extra }).catch(() => {});

// Permanent memory of emails - survives contact delete / re-import
export const Suppression = model(
  'Suppression',
  new Schema({ email: { type: String, unique: true, lowercase: true }, reason: String }, { timestamps: true })
);
const RANK = { new: 0, contacted: 1, replied: 2, bounced: 3, unsubscribed: 4 };
export const statusRank = (s) => RANK[s] ?? 0;
export async function remember(email, reason) {
  if (!email || !RANK[reason]) return;
  const old = await Suppression.findOne({ email }).lean();
  if (!old) await Suppression.create({ email, reason }).catch(() => {});
  else if (RANK[reason] > statusRank(old.reason)) await Suppression.updateOne({ email }, { $set: { reason } });
}
