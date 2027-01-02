// Vendors: the people and shops Geek works with (printer, courier / parcel, photographer …).
// The admin adds a vendor; a joining email (editable template) sends them a link to a form on the CRM, where they
// fill in their business and payment details and upload documents. What the form asks is set in the templates too.
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { config } from './config.js';
import { getSetting, setSetting } from './models.js';
import { sendPlain } from './mail.js';
import { fill } from './onboarding.js';

const { Schema, model } = mongoose;

export const Vendor = model(
  'Vendor',
  new Schema(
    {
      name: { type: String, required: true }, // the person
      company: String, // the shop / business
      category: String, // what they do for us: Printing, Courier, Photography …
      phone: String,
      email: String,
      notes: String,
      status: { type: String, enum: ['added', 'invited', 'joined'], default: 'added', index: true },
      token: { type: String, index: true }, // the form link
      invitedAt: Date,
      joinedAt: Date,
      details: { type: Schema.Types.Mixed, default: {} }, // the form's answers, by field key
      files: [{ _id: false, id: String, name: String, size: Number, type: { type: String } }],
      mails: [{ _id: false, to: String, subject: String, at: Date, by: String }],
      by: String,
    },
    { timestamps: true }
  )
);

export const CATEGORIES = ['Printing', 'Courier / parcel', 'Photography / video', 'Packaging', 'Gifting / merchandise', 'Transport', 'Events / venue', 'Other'];

export const TEMPLATE_DEFAULTS = {
  subject: 'Join Geek Creative Agency as a vendor',
  body: 'Hi {name},\n\nWe would like to add {company} as a vendor with Geek Creative Agency for {category}.\n\nPlease fill in your business and payment details here (it takes 2 minutes):\n{link}\n\nThank you,\nGeek Creative Agency',
  intro: 'Please share your business and payment details so we can work with you. Everything stays private with Geek.',
  fields: [
    { k: 'gst', label: 'GST number', req: false },
    { k: 'pan', label: 'PAN', req: false },
    { k: 'address', label: 'Business address', req: true, long: true },
    { k: 'bankName', label: 'Bank name', req: false },
    { k: 'account', label: 'Bank account number', req: false },
    { k: 'ifsc', label: 'IFSC code', req: false },
    { k: 'upi', label: 'UPI ID', req: false },
    { k: 'rates', label: 'Rates / price list', req: false, long: true },
  ],
  files: true,
  filesLabel: 'Documents (GST certificate, cancelled cheque, rate card)',
  thanks: 'Thank you! Your details are saved. The Geek team will get in touch with you.',
};

const clean = (s, n) => String(s ?? '').trim().slice(0, n);
const slug = (s) => clean(s, 60).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `q_${crypto.randomBytes(3).toString('hex')}`;

export async function getTemplates() {
  const saved = (await getSetting('vendorTemplates', {})) || {};
  return { ...TEMPLATE_DEFAULTS, ...saved, fields: Array.isArray(saved.fields) && saved.fields.length ? saved.fields : TEMPLATE_DEFAULTS.fields };
}
export async function saveTemplates(b = {}) {
  const seen = new Set();
  const fields = (Array.isArray(b.fields) ? b.fields : [])
    .map((f) => ({ k: f.k ? slug(f.k) : slug(f.label), label: clean(f.label, 120), req: !!f.req, long: !!f.long }))
    .filter((f) => f.label && !seen.has(f.k) && seen.add(f.k))
    .slice(0, 30);
  const t = {
    subject: clean(b.subject, 200) || TEMPLATE_DEFAULTS.subject,
    body: clean(b.body, 5000) || TEMPLATE_DEFAULTS.body,
    intro: b.intro == null ? TEMPLATE_DEFAULTS.intro : clean(b.intro, 1000),
    fields: fields.length ? fields : TEMPLATE_DEFAULTS.fields,
    files: b.files !== false,
    filesLabel: clean(b.filesLabel, 200) || TEMPLATE_DEFAULTS.filesLabel,
    thanks: clean(b.thanks, 1000) || TEMPLATE_DEFAULTS.thanks,
  };
  await setSetting('vendorTemplates', t);
  return t;
}

export const formLink = (v) => `${config.frontendUrls[0]}/vendor-form?t=${v.token}`;
export const fieldsFor = (v) => ({ name: v.name.split(' ')[0], fullName: v.name, company: v.company || v.name, category: (v.category || 'our work').toLowerCase(), link: formLink(v) });
const html = (text) => `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#1e293b">${String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}</div>`;

/** the joining email, as it would go (for the preview in the CRM) */
export async function draft(v) {
  const t = await getTemplates();
  if (!v.token) v.token = crypto.randomBytes(24).toString('hex');
  const f = fieldsFor(v);
  return { subject: fill(t.subject, f), text: fill(t.body, f) };
}

/** send the joining email (the admin may have changed the words for this one) */
export async function invite(v, { subject, text, by } = {}) {
  if (!v.email) throw Object.assign(new Error('Add the vendor’s email first'), { status: 400 });
  const d = await draft(v);
  const sub = clean(subject ?? d.subject, 300);
  const body = clean(text ?? d.text, 20000);
  await sendPlain({ to: v.email, subject: sub, text: body, html: html(body) });
  v.mails.push({ to: v.email, subject: sub, at: new Date(), by: by || 'CRM' });
  if (v.status === 'added') v.status = 'invited';
  v.invitedAt = new Date();
  await v.save();
  return v;
}
