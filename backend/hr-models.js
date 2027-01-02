// Employee portal / HR: attendance, leaves, holidays, tasks, weekly reports, targets, documents, payslips.
// Every record belongs to one employee (a User with role "team"). Days are "YYYY-MM-DD" in the office time zone.
import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const id = Schema.Types.ObjectId;
const file = { _id: false, id: { type: id, ref: 'HrFile' }, name: String, size: Number, type: { type: String } };

// An uploaded file (report, target sheet, document). Stored on the server disk, read through /api/files/:id.
export const HrFile = model(
  'HrFile',
  new Schema(
    {
      owner: { type: id, ref: 'User', index: true }, // the employee it belongs to (they can read it)
      name: String,
      type: String,
      size: Number,
      path: String, // file name inside UPLOAD_DIR
      uploadedBy: String,
      driveId: String, // came from the account's Google Drive folder (sheet sync), so it is not copied back there
    },
    { timestamps: true }
  )
);

// One row per employee per day. A correction request (forgot to check out, wrong time) waits for the admin.
const attendanceSchema = new Schema(
  {
    user: { type: id, ref: 'User', required: true, index: true },
    day: { type: String, required: true }, // YYYY-MM-DD
    checkIn: Date,
    checkOut: Date,
    note: { type: String, default: '' },
    request: {
      kind: { type: String, default: 'time' }, // time = fix the times · late = checked in late by mistake · resume = checked out by mistake, start again
      resume: Boolean, // also asks to start again after a check-out by mistake (with a time fix waiting)
      checkIn: Date,
      checkOut: Date,
      note: String,
      status: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none' },
      at: Date,
    },
    editedBy: String, // set when the admin changed the times
    // work-from-home proof (attendance-proof.js): where / how the check-in and check-out happened
    proof: { in: Schema.Types.Mixed, out: Schema.Types.Mixed },
    // during the day: an activity report every few minutes from the open portal (s: active / idle / locked / unknown;
    // loc every 15 minutes, d = metres from the day's work location), breaks, moves on purpose, "show your face" checks,
    // and what the employee said about time away
    pings: [Schema.Types.Mixed],
    gaps: [Schema.Types.Mixed], // why the portal was silent, told by the portal when it came back: { from, to, why: offline | asleep | background | locked }
    byes: [Schema.Types.Mixed], // the portal said goodbye: { at, why: closed | signed_out }
    client: Schema.Types.Mixed, // the tracking tab's own state at its last report: { tab: portal | crm, sound, visible, v, at }
    ext: Schema.Types.Mixed, // the Geek Tracker extension's last report: { at, state, v }
    sites: Schema.Types.Mixed, // seconds each website was in front during the checked-in day (site name only), from the extension
    breaks: [{ start: Date, end: Date, kind: { type: String, default: 'break' } }],
    moves: [{ at: Date, place: String, reason: String, loc: Schema.Types.Mixed }],
    checks: [{ ask: Date, by: String, why: String, answered: Date, selfie: String, loc: Schema.Types.Mixed, d: Number, missedFlag: Boolean, noFace: Boolean }],
    away: [{ from: Date, to: Date, kind: String, note: String, flagId: String }],
    awayOpen: Boolean, // is "moved away" already flagged for the current time away
    locOffOpen: Boolean, // is "location off" already flagged for the current time it is off
    // the day's result: suggested from active time, decided by HR (payroll follows HR's decision)
    result: { suggested: String, final: String, by: String, at: Date },
    plan: { type: String, default: '' }, // the day's tasks, written at check-in or within 1 hour after it
    planAt: Date, // when the tasks were added after check-in
    planEditedAt: Date, // today's tasks changed after they were first written (the first time stays in planAt)
    planEdits: { type: Number, default: 0 },
    // the day's task list as tick boxes (one per line of plan): done true / false (not done, with a reason) / null (not marked yet)
    planItems: [{ _id: false, text: String, done: { type: Boolean, default: null }, note: { type: String, default: '' }, at: Date, from: String }], // from: the day an unfinished task was first written (carried over)
    report: { type: String, default: '' }, // what got done, written at check-out
    // what HR should look at; the employee can explain each one, HR accepts or rejects it
    flags: [
      {
        code: String,
        text: String,
        at: Date,
        status: { type: String, enum: ['open', 'explained', 'accepted', 'rejected'], default: 'open' },
        why: String, // the employee's explanation
        decidedBy: String,
        decidedAt: Date,
        check: String, // a missed "show your face" check: which one
      },
    ],
  },
  { timestamps: true }
);
attendanceSchema.index({ user: 1, day: 1 }, { unique: true });
export const Attendance = model('Attendance', attendanceSchema);

// Leave request. Days beyond the paid balance are unpaid (salary cut).
export const Leave = model(
  'Leave',
  new Schema(
    {
      user: { type: id, ref: 'User', required: true, index: true },
      from: { type: String, required: true }, // YYYY-MM-DD
      to: { type: String, required: true },
      half: { type: Boolean, default: false }, // half day (from = to)
      days: Number, // working days asked for (Sundays and holidays not counted)
      paidDays: { type: Number, default: 0 }, // set when approved
      unpaidDays: { type: Number, default: 0 },
      reason: { type: String, default: '' },
      status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending', index: true },
      adminNote: { type: String, default: '' },
      decidedAt: Date,
    },
    { timestamps: true }
  )
);

export const Holiday = model('Holiday', new Schema({ day: { type: String, unique: true }, name: String, gcal: { id: String, sig: String } }, { timestamps: true })); // gcal: the all-day event on everyone's Google Calendar

// Work given by the admin to one employee
export const HrTask = model(
  'HrTask',
  new Schema(
    {
      user: { type: id, ref: 'User', required: true, index: true },
      title: { type: String, required: true },
      details: { type: String, default: '' },
      due: { type: String, default: '' }, // YYYY-MM-DD
      priority: { type: String, enum: ['low', 'normal', 'high'], default: 'normal' },
      status: { type: String, enum: ['todo', 'doing', 'done'], default: 'todo', index: true },
      comments: [{ author: String, text: String, at: { type: Date, default: () => new Date() } }],
      doneAt: Date,
      // lifecycle tasks (made by the CRM): which step, of which company / deal
      step: { type: String, default: null, index: true },
      company: { type: id, ref: 'Company', index: true },
      deal: { type: id, ref: 'Deal', index: true },
      websiteLead: { type: id, ref: 'WebsiteLead', index: true }, // a website form the employee handles
      givenBy: String, // who gave it (HR, the admin, or their head)
      calKey: { type: String, index: true }, // a posting task made from the company calendar (e.g. "un:2027-01-04:World Braille Day")
      passedFrom: String, // a head passed it on to someone in their team
      meeting: { type: id, ref: 'CalMeeting', index: true }, // "Meeting: … · 4:00 pm" — made, moved, removed and ticked done with the meeting
    },
    { timestamps: true }
  )
);

// Weekly report: written text and/or files. One per employee per week (week = its Monday).
const reportSchema = new Schema(
  {
    user: { type: id, ref: 'User', required: true, index: true },
    week: { type: String, required: true }, // Monday of the week, YYYY-MM-DD
    text: { type: String, default: '' },
    files: [file],
    adminNote: { type: String, default: '' },
  },
  { timestamps: true }
);
reportSchema.index({ user: 1, week: 1 }, { unique: true });
export const WeeklyReport = model('WeeklyReport', reportSchema);

// Monthly target set by the admin: a checklist (employee ticks what is done) + optional files.
export const Target = model(
  'Target',
  new Schema(
    {
      user: { type: id, ref: 'User', required: true, index: true },
      month: { type: String, required: true }, // YYYY-MM
      title: { type: String, default: '' },
      items: [{ text: String, done: { type: Boolean, default: false }, doneAt: Date }],
      files: [file],
      note: { type: String, default: '' },
    },
    { timestamps: true }
  )
);

// Employee documents (contract, ID proof, offer letter ...): a file or a link (e.g. Google Drive)
export const HrDocument = model(
  'HrDocument',
  new Schema(
    {
      user: { type: id, ref: 'User', required: true, index: true },
      name: { type: String, required: true },
      category: { type: String, default: 'Other' },
      file,
      link: { type: String, default: '' },
      uploadedBy: String,
    },
    { timestamps: true }
  )
);

// Salary slip for one month (a snapshot: later salary changes don't change old slips)
const payslipSchema = new Schema(
  {
    user: { type: id, ref: 'User', required: true, index: true },
    month: { type: String, required: true }, // YYYY-MM
    name: String,
    code: String,
    designation: String,
    department: String,
    bank: String,
    pan: String,
    daysInMonth: Number,
    workingDays: Number, // days in month minus Sundays and holidays
    paidDays: Number,
    unpaidDays: Number, // absent + unpaid leave
    present: Number,
    paidLeave: Number,
    basic: Number,
    hra: Number,
    allowances: Number,
    gross: Number,
    lossOfPay: Number,
    pt: Number,
    tds: Number,
    otherDeductions: Number,
    totalDeductions: Number,
    net: Number,
    status: { type: String, enum: ['draft', 'final', 'paid'], default: 'draft' },
    paidOn: String,
  },
  { timestamps: true }
);
payslipSchema.index({ user: 1, month: 1 }, { unique: true });
export const Payslip = model('Payslip', payslipSchema);

// Joining / exit checklist of one person (checklists.js). Items are copied from the list in the settings when it starts.
const checkItem = new Schema({
  title: { type: String, required: true },
  who: { type: String, enum: ['hr', 'employee'], default: 'hr' }, // the employee ticks their own items in the portal
  from: { type: String, enum: ['start', 'end'], default: 'start' }, // due date counts from the start (joining / resignation) or the last day
  days: { type: Number, default: 0 },
  auto: { type: Boolean, default: true }, // the due date follows the dates; false once HR typed a date by hand
  due: { type: String, default: '' }, // YYYY-MM-DD
  file: { type: Boolean, default: false }, // asks for a document
  done: { type: Boolean, default: false },
  doneBy: String,
  doneAt: Date,
  note: { type: String, default: '' },
  link: { type: String, default: '' },
  files: [file],
  docs: [String], // files already copied to the person's Documents
});
export const Checklist = model(
  'Checklist',
  new Schema(
    {
      user: { type: id, ref: 'User', required: true, index: true },
      kind: { type: String, enum: ['join', 'exit'], required: true },
      type: { type: String, enum: ['employee', 'intern'], default: 'employee' },
      start: { type: String, required: true }, // joining date, or the resignation date
      end: { type: String, default: '' }, // exit: last working day
      status: { type: String, enum: ['open', 'done', 'cancelled'], default: 'open', index: true },
      items: [checkItem],
      startedBy: String,
      closedAt: Date,
    },
    { timestamps: true }
  )
);

// Work done by an employee: every change they save in the CRM or the portal (not reading, not attendance itself).
// Counted per person per day for the work-from-home dashboard. Kept 120 days.
export const WorkEvent = model(
  'WorkEvent',
  new Schema(
    {
      email: { type: String, index: true }, // the login's email (an employee may also have a CRM login with the same email)
      name: String,
      day: { type: String, index: true }, // YYYY-MM-DD (office time)
      at: { type: Date, default: Date.now, expires: 120 * 24 * 3600 },
      what: String, // e.g. "PUT /api/contacts/:id"
    },
    { versionKey: false }
  )
);

// A notice on the employee portal's bell: added to a meeting, a meeting moved / cancelled …
export const EmpNotice = model(
  'EmpNotice',
  new Schema(
    {
      user: { type: id, ref: 'User', required: true, index: true },
      kind: { type: String, default: 'meeting' },
      text: String,
      link: String, // a Meet link to open, if any
      tab: String, // the portal tab it opens
      ref: { type: String, index: true }, // what it is about (so a daily job never sends it twice), e.g. "bday:2027-01-13:<user>"
      read: { type: Boolean, default: false, index: true },
    },
    { timestamps: true }
  )
);
