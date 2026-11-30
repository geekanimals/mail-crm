// Phone numbers of a person: from the sheet, typed by hand, or found in their email reply (signature etc.).
import { Contact, notify } from './models.js';
import { SIGNATURE } from './templates.js';

const digits = (s) => String(s || '').replace(/\D/g, '');
/** one way to write a number, so the same number is never saved twice: +91 98765 43210 / +44 20 7946 0958 */
export function normalPhone(raw) {
  const s = String(raw || '').trim();
  let d = digits(s);
  if (!d) return '';
  if (d.length === 11 && d.startsWith('0') && /^[6-9]/.test(d.slice(1))) d = d.slice(1); // 09876543210
  if (d.length === 10 && /^[6-9]/.test(d)) return `+91 ${d.slice(0, 5)} ${d.slice(5)}`; // Indian mobile
  if (d.length === 12 && d.startsWith('91') && /^[6-9]/.test(d.slice(2))) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  if (s.startsWith('+') && d.length >= 8 && d.length <= 15) return s.replace(/[^\d+]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (d.length >= 8 && d.length <= 15) return s.replace(/\s+/g, ' ').slice(0, 30); // a landline as written
  return '';
}
const same = (a, b) => digits(a).slice(-10) === digits(b).slice(-10);

// our own numbers (the email signature) are never taken as theirs
const OURS = (String(SIGNATURE).match(/\+?\d[\d\s-]{8,}\d/g) || []).map(digits);

/** phone numbers written in an email (Indian mobiles, and +country numbers) */
export function phonesIn(text) {
  const t = String(text || '');
  const found = [];
  const re = /(?:\+|\b)(?:91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}\b|\+\d{1,3}[\s-]?\(?\d{1,4}\)?(?:[\s-]?\d{2,5}){2,4}/g;
  let m;
  while ((m = re.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 6), m.index);
    if (/(₹|rs\.?|inr|\$|#|id[:\s])\s*$/i.test(before)) continue; // an amount or an id, not a phone
    const n = normalPhone(m[0]);
    if (!n || OURS.some((o) => o && digits(n).endsWith(o.slice(-10)))) continue;
    if (!found.some((x) => same(x, n))) found.push(n);
  }
  return found.slice(0, 5);
}

/** every number of a person, the main one first (old people only have "phone" and the sheet columns) */
export function phoneList(c) {
  const list = [...(c.phones || [])].filter((p) => p?.number);
  const add = (number, label, source) => {
    const m = String(number || '').match(/\+?\d[\d\s()-]{6,}\d/)?.[0] || ''; // only the number, never the words around it
    const n = digits(m).length >= 8 ? normalPhone(m) || m.trim() : '';
    if (n && !list.some((p) => same(p.number, n))) list.push({ number: n, label, source });
  };
  const main = String(c.phone || '').match(/\+?\d[\d\s()-]{6,}\d/)?.[0] || ''; // a sheet sometimes has words here ("none — no direct line…")
  if (digits(main).length >= 8) {
    if (!list.length) list.push({ number: normalPhone(main) || main, label: '', source: 'sheet' });
    else add(main, '', 'sheet');
  }
  for (const f of c.fields || []) if (/phone|mobile|whats\s*app|contact\s*(no|number)/i.test(f.k) && !/sent|date/i.test(f.k)) for (const part of String(f.v || '').split(/[,;/|]| or /i)) if (digits(part).length >= 8) add(part, String(f.k).replace(/_/g, ' '), 'sheet');
  return list;
}

/** add numbers found in their email to this person (not to the company); returns the new ones */
export async function addPhonesFromEmail(contactId, text, { at = new Date() } = {}) {
  const found = phonesIn(text);
  if (!found.length) return [];
  const c = await Contact.findById(contactId);
  if (!c) return [];
  const have = phoneList(c);
  const fresh = found.filter((n) => !have.some((p) => same(p.number, n)));
  if (!fresh.length) return [];
  c.phones = [...have, ...fresh.map((number) => ({ number, label: 'From their email', source: 'email', at }))];
  if (!c.phone) c.phone = c.phones[0].number;
  await c.save();
  await notify('action', c, { text: `Phone number found in ${c.name || c.email}'s email and added: ${fresh.join(', ')}` });
  return fresh;
}
