// Team sheet "Accounts" tab: one row per campaign line of an account, in the same columns as the old "CRM Lead Data" sheet.
// A line is made of what the CRM keeps in different places, put back together:
//   the estimate (bill on the company page, or an estimate with no number on the deal), its PO, its tax invoice and the
//   money received for that invoice. They are joined by the bill the invoice came from, the PO number, else the campaign.
// Row ids: a:<company>:<e|d|i|o|c>:<id>  (e = estimate bill, d / i / o = estimate / invoice / PO on the deal, c = company only)
import { Company, Contact, companyKey, stageChanged, upsertCompany } from './models.js';
import { str, validEmail } from './utils.js';

const ACCOUNT = ['account', 'old_client'];
export const ACCOUNT_HEADERS = ['S.No', 'Brand Name', 'Company Name', 'GST Certificate/ Number', 'Status', 'Campaign Name', 'Campaign Type', 'SPOC Person', 'Mobile No', 'Email ID', 'Estimate No.', 'Estimate Date', 'Description', 'Basic Amount', 'GST', 'Amount', 'PO', 'PO Link', 'Invoice Date', 'Invoice No', 'Invoice Link', 'BASIC AMOUNT', 'GST (2)', 'Client Deducted TDS', 'AMOUNT RCVD', 'Remarks', 'Drive Folder'];
export const ACCOUNT_NUMBERS = ['Basic Amount', 'GST', 'Amount', 'BASIC AMOUNT', 'GST (2)', 'AMOUNT RCVD'];
export const ACCOUNT_DATES = ['Estimate Date', 'Invoice Date'];

const lc = (s) => String(s || '').trim().toLowerCase();
const keyNo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** GOV2627-0017, GOV2627-017 and GOV26-27-017 are the same invoice */
export const invKey = (v) => {
  const m = String(v || '').toUpperCase().replace(/\s/g, '').match(/^([A-Z]+)(\d{2})-?(\d{2})-0*(\d+)$/);
  return m ? `${m[1]}${m[2]}${m[3]}-${Number(m[4])}` : keyNo(v);
};
const NOT_A_PO = /^(not provided|no po( raised)?|none|na|n\/a|-)$/i;
const poSame = (a, b) => {
  const x = keyNo(a).replace(/^PO/, '');
  const y = keyNo(b).replace(/^PO/, '');
  return !!x && !!y && (x === y || x.endsWith(y) || y.endsWith(x));
};
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => {
  if (typeof v === 'number') return v;
  const t = String(v ?? '').replace(/[₹,\s]/g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : 0;
};
const isInvoice = (x) => /^invoice/.test(x.kind);
/** TDS kept as "0.02" by an older import is "2%" */
const tdsText = (v) => {
  const s = String(v ?? '').trim();
  const frac = s.match(/^0?\.(\d+)$/);
  if (frac) return `${round2(Number(`0.${frac[1]}`) * 100)}%`;
  if (/^\d+(\.\d+)?$/.test(s) && Number(s) > 0) return `${s}%`;
  return s;
};

/** an invoice's payments: the ones whose reference names it */
const paidFor = (deal, inv) => (deal?.payments || []).filter((p) => inv.number && invKey(String(p.reference || '').replace(/^Invoice\s+/i, '').split(/[\s·]/)[0]) === invKey(inv.number));

/** every campaign line of these accounts (companies with nothing get one line of their own) */
export async function accountLines(companies) {
  const { ClientDoc } = await import('./documents.js');
  const { Deal } = await import('./lifecycle.js');
  const ids = companies.map((c) => c._id);
  const [ests, deals] = await Promise.all([ClientDoc.find({ company: { $in: ids }, kind: 'estimate', status: { $ne: 'replaced' } }).lean(), Deal.find({ company: { $in: ids } }).sort({ createdAt: 1 }).lean()]);
  const out = new Map();
  for (const c of companies) {
    const cid = String(c._id);
    const lines = [];
    const byDate = (a, b) => String(a.date || '9').localeCompare(String(b.date || '9')) || String(a.number || '').localeCompare(String(b.number || ''));
    ests
      .filter((e) => String(e.company) === cid)
      .map((e) => ({ e, date: e.estimate?.date || '', number: e.number }))
      .sort(byDate)
      .forEach(({ e }) => lines.push({ id: `a:${cid}:e:${e._id}`, est: e, campaign: e.fields?.campaign || '' }));
    const myDeals = deals.filter((d) => String(d.company) === cid);
    const docs = [];
    for (const d of myDeals) for (const x of d.documents || []) docs.push({ deal: d, x });
    docs
      .filter(({ x }) => x.kind === 'estimate' && !x.doc)
      .sort((a, b) => byDate(a.x, b.x))
      .forEach(({ deal, x }) => lines.push({ id: `a:${cid}:d:${deal._id}.${x._id}`, dest: x, deal, campaign: x.campaign || '' }));
    // invoices: to the bill they came from, else the first line of the same campaign with no invoice yet
    for (const { deal, x } of docs.filter(({ x }) => isInvoice(x)).sort((a, b) => byDate(a.x, b.x))) {
      let line = lines.find((l) => !l.inv && l.est && x.doc && String(l.est._id) === String(x.doc));
      if (!line && x.campaign) line = lines.find((l) => !l.inv && lc(l.campaign) === lc(x.campaign));
      if (line) Object.assign(line, { inv: x, deal: line.deal || deal, campaign: line.campaign || x.campaign });
      else lines.push({ id: `a:${cid}:i:${deal._id}.${x._id}`, inv: x, deal, campaign: x.campaign || '' });
    }
    // POs: to the line with the same PO number, else the first line of the same campaign with no PO yet
    for (const { deal, x } of docs.filter(({ x }) => x.kind === 'po')) {
      let line = lines.find((l) => !l.po && l.est?.fields?.po && poSame(l.est.fields.po, x.number));
      if (!line && x.campaign) line = lines.find((l) => !l.po && !l.est?.fields?.po && lc(l.campaign) === lc(x.campaign));
      if (line) Object.assign(line, { po: x, deal: line.deal || deal, campaign: line.campaign || x.campaign });
      else lines.push({ id: `a:${cid}:o:${deal._id}.${x._id}`, po: x, deal, campaign: x.campaign || '' });
    }
    for (const l of lines) if (!l.deal) l.deal = myDeals[myDeals.length - 1] || null;
    // money received: the payments that name the invoice; else (a payment typed on the company page) one whose amount
    // fits the invoice: its total, its total less the TDS kept, or the amount + TDS
    const used = new Set();
    for (const l of lines) {
      if (!l.inv) continue;
      const deal = myDeals.find((d) => (d.documents || []).some((x) => String(x._id) === String(l.inv._id))) || l.deal;
      const named = paidFor(deal, l.inv);
      named.forEach((p) => used.add(String(p._id)));
      l.payments = named;
    }
    for (const l of lines) {
      if (!l.inv || l.payments.length) continue;
      const inv = l.inv;
      const rate = parseFloat(String(tdsText(inv.tdsRate)).replace('%', '')) || 0;
      const fits = (p) => {
        const a = Number(p.amount) || 0;
        const t = Number(p.tds) || 0;
        const tot = Number(inv.amount) || 0;
        return tot > 0 && [a + t, a, a + ((Number(inv.basic) || 0) * rate) / 100].some((x) => Math.abs(x - tot) < 2);
      };
      for (const d of myDeals) {
        const p = (d.payments || []).find((x) => !used.has(String(x._id)) && !/^Invoice\s/i.test(String(x.reference || '')) && fits(x));
        if (p) {
          used.add(String(p._id));
          l.payments = [p];
          break;
        }
      }
    }
    // one payment for two or three invoices together (e.g. both advances paid at once): shared out, each its net amount
    const open = lines.filter((l) => l.inv && !l.payments.length);
    const net = (inv) => {
      const rate = parseFloat(String(tdsText(inv.tdsRate)).replace('%', '')) || 0;
      return (Number(inv.amount) || 0) - ((Number(inv.basic) || 0) * rate) / 100;
    };
    for (const d of myDeals) {
      for (const p of d.payments || []) {
        if (used.has(String(p._id)) || /^Invoice\s/i.test(String(p.reference || ''))) continue;
        const a = Number(p.amount) || 0;
        const free = open.filter((l) => !l.payments.length && (d.documents || []).some((x) => String(x._id) === String(l.inv._id)));
        const sets = [];
        for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) {
          sets.push([free[i], free[j]]);
          for (let k = j + 1; k < free.length; k++) sets.push([free[i], free[j], free[k]]);
        }
        const hit = sets.find((g) => Math.abs(g.reduce((n, l) => n + net(l.inv), 0) - a) < 2 || Math.abs(g.reduce((n, l) => n + (Number(l.inv.amount) || 0), 0) - a - (Number(p.tds) || 0)) < 2);
        if (!hit) continue;
        used.add(String(p._id));
        const total = hit.reduce((n, l) => n + net(l.inv), 0);
        hit.forEach((l) => (l.payments = [{ _id: p._id, amount: Math.round((a * net(l.inv)) / total), shared: true }]));
      }
    }
    if (!lines.length) lines.push({ id: `a:${cid}:c:${cid}`, deal: myDeals[myDeals.length - 1] || null, campaign: c.campaign || '' });
    out.set(cid, lines);
  }
  return out;
}

const partsOf = (l) => [l.dest, l.inv, l.po].filter(Boolean);
const lineSpoc = (l) => l.est?.fields?.spoc || l.inv?.spoc || l.po?.spoc || l.dest?.spoc || '';
const lineStatus = (l) => l.inv?.status || l.po?.status || l.est?.fields?.sheetStatus || l.dest?.status || '';
const lineRemarks = (l) => l.inv?.remarks || l.po?.remarks || l.est?.fields?.remarks || l.dest?.remarks || '';
const lineType = (l) => l.est?.fields?.campaignType || l.dest?.campaignType || l.inv?.campaignType || l.po?.campaignType || '';

/** the sheet row of a line (values by the sheet's column names) */
export function lineValues(c, l, people, main) {
  const spocEmail = lineSpoc(l);
  const p = (spocEmail && people.get(spocEmail.toLowerCase())) || main || null;
  const e = l.est?.estimate || {};
  const poNo = l.po?.number || (l.est?.fields?.po && !NOT_A_PO.test(l.est.fields.po) ? l.est.fields.po : '') || '';
  const inv = l.inv;
  const paid = inv ? (l.payments || []).reduce((n, x) => n + (Number(x.amount) || 0), 0) : 0;
  return {
    'Brand Name': c.brand || c.name,
    'Company Name': c.billing?.legalName || '',
    'GST Certificate/ Number': c.billing?.gst || '',
    Status: lineStatus(l),
    'Campaign Name': l.campaign || '',
    'Campaign Type': lineType(l),
    'SPOC Person': p?.name || '',
    'Mobile No': p?.phone || '',
    'Email ID': p?.email || spocEmail || '',
    'Estimate No.': l.est?.number || '',
    'Estimate Date': l.est ? e.date || '' : l.dest?.date || '',
    Description: l.est ? e.title || '' : l.dest?.description || l.inv?.description || '',
    'Basic Amount': l.est ? e.subtotal ?? '' : l.dest ? l.dest.basic || '' : '',
    GST: l.est ? e.gst ?? '' : l.dest ? l.dest.gst || '' : '',
    Amount: l.est ? e.total ?? '' : l.dest ? l.dest.amount || '' : '',
    PO: poNo,
    'PO Link': l.po?.link || l.est?.fields?.poLink || '',
    'Invoice Date': inv?.date || '',
    'Invoice No': inv?.number || '',
    'Invoice Link': inv?.link || '',
    'BASIC AMOUNT': inv ? inv.basic || (inv.amount ? round2(inv.amount / 1.18) : '') : '',
    'GST (2)': inv ? inv.gst || (inv.amount && !inv.basic ? round2(inv.amount - inv.amount / 1.18) : '') : '',
    'Client Deducted TDS': inv ? tdsText(inv.tdsRate) : '',
    'AMOUNT RCVD': paid || '',
    Remarks: lineRemarks(l),
    'Drive Folder': c.driveFolder || '',
  };
}

/** every row of the Accounts tab, numbered 1, 2, 3 … in date order */
export async function accountRows() {
  const cos = await Company.find({ stage: { $in: ACCOUNT } }).lean();
  const all = await accountLines(cos);
  const people = await Contact.find({ companyId: { $in: cos.map((c) => c._id) } }).select('name email phone companyId fromReply createdAt updatedAt').sort({ createdAt: 1 }).lean();
  const byEmail = new Map(people.filter((p) => p.email).map((p) => [p.email.toLowerCase(), p]));
  const mainOf = new Map();
  for (const p of people) {
    const k = String(p.companyId);
    const cur = mainOf.get(k);
    if (!cur || (!cur.email && p.email) || (cur.fromReply && !p.fromReply && p.email)) mainOf.set(k, p);
  }
  const rows = [];
  for (const c of cos) {
    for (const l of all.get(String(c._id))) {
      const sortKey = l.est?.estimate?.date || l.dest?.date || l.inv?.date || l.po?.date || (l.est?.createdAt || l.inv?.at || l.po?.at || c.stageAt || c.createdAt ? new Date(l.est?.createdAt || l.inv?.at || l.po?.at || c.stageAt || c.createdAt).toISOString().slice(0, 10) : '9');
      const stamps = [c.updatedAt, l.est?.updatedAt, l.deal?.updatedAt].filter(Boolean).map((d) => new Date(d).getTime());
      rows.push({ id: l.id, sortKey, values: lineValues(c, l, byEmail, mainOf.get(String(c._id))), updatedAt: new Date(Math.max(0, ...stamps)).toISOString(), company: String(c._id) });
    }
  }
  rows.sort((a, b) => String(a.sortKey).localeCompare(String(b.sortKey)) || a.id.localeCompare(b.id));
  return rows.map((r, i) => ({ id: r.id, order: (i + 1) * 1000, values: { 'S.No': String(i + 1), ...r.values }, updatedAt: r.updatedAt, company: r.company }));
}

/* ---------------- sheet -> CRM ---------------- */

/** the company of a new row: by brand or company name (made, and made an account, when it is not in the CRM) */
async function companyForNew(v) {
  const brand = str(v['Brand Name'], 200);
  const legal = str(v['Company Name'], 200);
  if (!brand && !legal) return { skip: 'Type the Brand Name' };
  const re = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  let c = brand ? await Company.findOne({ $or: [{ brand: re(brand) }, { key: companyKey(brand) }] }) : null;
  if (!c && legal) c = await Company.findOne({ $or: [{ 'billing.legalName': re(legal) }, { key: companyKey(legal) }] });
  if (!c) c = await upsertCompany(brand || legal, { source: 'Google Sheet' });
  if (!c) return { skip: 'Type the Brand Name' };
  if (!ACCOUNT.includes(c.stage)) {
    const from = c.stage;
    c.stage = 'account';
    await c.save();
    await stageChanged(c, from, 'account'); // an account gets its deal and tasks, as when converted in the CRM
  }
  return { c };
}

async function dealOf(c) {
  const { Deal } = await import('./lifecycle.js');
  let d = await Deal.findOne({ company: c._id }).sort({ createdAt: -1 });
  if (!d) d = await Deal.create({ company: c._id, title: c.name, step: 'execution', timeline: [{ by: 'Team sheet', text: 'Made from the team sheet (Accounts tab)' }] });
  return d;
}

/**
 * one Accounts row typed in the sheet (only the cells that changed come, for a row the CRM made).
 * Returns { id, changed, note? } like the other tabs.
 */
export async function applyAccountLine(r) {
  const { ClientDoc, claimEstimateNumber, estimateTotals } = await import('./documents.js');
  const { Deal } = await import('./lifecycle.js');
  let v = r.values || {};
  if (!r.id) v = Object.fromEntries(Object.entries(v).filter(([, x]) => str(x) !== ''));
  const has = (k) => k in v;
  const val = (k, max = 500) => str(v[k], max);
  const notes = [];
  let changes = 0;

  // the company and the line
  let c;
  let cid;
  let lineId = r.id;
  if (r.id) {
    const m = String(r.id).match(/^a:([a-f0-9]{24}):([edioc]):(.+)$/);
    if (!m) return { skip: 'This row belongs to another tab' };
    cid = m[1];
    c = await Company.findById(cid);
    if (!c) return { skip: 'Not in the CRM any more (deleted there)' };
  } else {
    const got = await companyForNew(v);
    if (got.skip) return got;
    c = got.c;
    cid = String(c._id);
  }

  // company columns
  if (has('Brand Name') && val('Brand Name', 200) && val('Brand Name', 200) !== (c.brand || c.name)) (c.brand = val('Brand Name', 200)), changes++;
  if (has('Company Name') && val('Company Name', 200) !== (c.billing?.legalName || '')) (c.billing = { ...(c.billing?.toObject?.() || c.billing || {}), legalName: val('Company Name', 200) }), changes++;
  if (has('GST Certificate/ Number')) {
    const gst = val('GST Certificate/ Number', 20).toUpperCase().replace(/\s/g, '');
    if (gst !== (c.billing?.gst || '')) {
      if (!gst || /^\d{2}[A-Z0-9]{13}$/.test(gst)) (c.billing = { ...(c.billing?.toObject?.() || c.billing || {}), gst }), changes++;
      else notes.push(['GST Certificate/ Number', `"${gst}" is not a GST number (15 characters)`]);
    }
  }
  if (changes) await c.save();

  // the line as the CRM has it now
  let lines = (await accountLines([c.toObject()])).get(cid);
  let line = lineId ? lines.find((l) => l.id === lineId) : null;
  if (lineId && !line) return { skip: 'This campaign row was joined with another row in the CRM (its invoice / PO was matched). Edit that row.' };
  const deal = line?.deal ? await Deal.findById(line.deal._id) : await dealOf(c);
  const docOf = (x) => (x ? deal.documents.id(x._id) : null);
  let dest = docOf(line?.dest);
  let inv = docOf(line?.inv);
  let po = docOf(line?.po);
  let est = line?.est ? await ClientDoc.findById(line.est._id) : null;
  let dealChanged = false;
  let estChanged = false;
  const campaign = has('Campaign Name') ? val('Campaign Name', 200) : line?.campaign || '';
  const ctype = has('Campaign Type') ? val('Campaign Type', 60) : line ? lineType(line) : '';

  // the estimate number: a bill on the company page
  if (has('Estimate No.')) {
    const number = val('Estimate No.', 40).toUpperCase();
    if (number && est && number !== est.number) {
      if (await ClientDoc.exists({ kind: 'estimate', number, _id: { $ne: est._id } })) notes.push(['Estimate No.', `${number} is already used by another estimate`]);
      else (est.number = number), (estChanged = true);
    } else if (number && !est) {
      const other = await ClientDoc.findOne({ kind: 'estimate', number });
      if (other) notes.push(['Estimate No.', `${number} is already used by another estimate`]);
      else {
        // made from what the row says (an estimate with no number on the deal becomes this bill)
        const basic = num(has('Basic Amount') ? v['Basic Amount'] : dest?.basic);
        const tot = basic ? estimateTotals({ items: [{ kind: 'campaign', desc: val('Description', 300) || dest?.description || campaign || 'Campaign', qty: 1, rate: basic }], gstRate: 18 }) : { items: [], subtotal: 0, gstRate: 18, gst: 0, total: num(v.Amount) };
        est = await ClientDoc.create({ company: c._id, kind: 'estimate', status: 'outside', number, estimate: { title: val('Description', 120) || dest?.description || campaign, date: parseDay(v['Estimate Date']) || dest?.date || today(), billTo: { name: c.billing?.legalName || c.name, address: c.billing?.address || '', gst: c.billing?.gst || '' }, ...tot }, fields: { campaign, campaignType: ctype, sheetStatus: dest?.status || '', remarks: dest?.remarks || '', spoc: dest?.spoc || '' }, outside: { note: 'Added in the team sheet', by: 'Team sheet', at: new Date() }, by: 'Team sheet' });
        await claimEstimateNumber(number).catch(() => {});
        if (dest) deal.documents.pull(dest._id), (dest = null), (dealChanged = true);
        changes++;
      }
    }
  }
  // estimate date, description, amounts
  const estCols = ['Estimate Date', 'Description', 'Basic Amount', 'GST', 'Amount'].filter(has);
  if (estCols.length && !est && !dest && estCols.some((k) => val(k))) {
    deal.documents.push({ kind: 'estimate', name: `Estimate – ${campaign || 'campaign'}`, number: '', campaign, campaignType: ctype, note: 'Added in the team sheet', by: 'Team sheet' });
    dest = deal.documents[deal.documents.length - 1];
    dealChanged = true;
  }
  if (est) {
    const e = est.estimate?.toObject?.() || est.estimate || {};
    const day = parseDay(v['Estimate Date']);
    if (day && day !== e.date) (e.date = day), (estChanged = true);
    if (has('Description') && val('Description', 300) !== (e.title || '')) (e.title = val('Description', 300)), (estChanged = true);
    if (has('Basic Amount') && num(v['Basic Amount']) && num(v['Basic Amount']) !== e.subtotal) {
      const rate = e.noGst ? 0 : e.gstRate ?? 18;
      const items = e.items?.length === 1 ? [{ ...e.items[0], qty: 1, rate: num(v['Basic Amount']), amount: num(v['Basic Amount']) }] : [{ kind: 'campaign', desc: e.title || campaign || 'Campaign', qty: 1, rate: num(v['Basic Amount']) }];
      Object.assign(e, estimateTotals({ items, gstRate: rate }));
      estChanged = true;
    } else if (has('Amount') && num(v.Amount) && num(v.Amount) !== e.total && !has('Basic Amount')) {
      const rate = e.noGst ? 0 : e.gstRate ?? 18;
      e.subtotal = round2(num(v.Amount) / (1 + rate / 100));
      e.gst = round2(num(v.Amount) - e.subtotal);
      e.total = num(v.Amount);
      e.items = [{ kind: 'campaign', desc: e.title || campaign || 'Campaign', qty: 1, rate: e.subtotal, amount: e.subtotal }];
      estChanged = true;
    }
    if (estChanged) (est.estimate = e), est.markModified('estimate');
  } else if (dest) {
    const day = parseDay(v['Estimate Date']);
    if (day && day !== dest.date) (dest.date = day), (dealChanged = true);
    if (has('Description') && val('Description', 500) !== (dest.description || '')) (dest.description = val('Description', 500)), (dealChanged = true);
    const b = has('Basic Amount') ? num(v['Basic Amount']) : null;
    const g = has('GST') ? num(v.GST) : null;
    const a = has('Amount') ? num(v.Amount) : null;
    if (b !== null && b !== (dest.basic || 0)) (dest.basic = b), (dealChanged = true);
    if (g !== null && g !== (dest.gst || 0)) (dest.gst = g), (dealChanged = true);
    else if (b !== null && g === null && b) (dest.gst = round2(b * 0.18)), (dealChanged = true);
    if (a !== null && a !== (dest.amount || 0)) (dest.amount = Math.round(a)), (dealChanged = true);
    else if (b !== null && a === null && b) (dest.amount = Math.round((dest.basic || 0) + (dest.gst || 0))), (dealChanged = true);
  }

  // PO
  if ((has('PO') && val('PO')) || (has('PO Link') && val('PO Link'))) {
    const no = val('PO', 60);
    if (!po && no && !NOT_A_PO.test(no) && !(est?.fields?.po && poSame(est.fields.po, no))) {
      deal.documents.push({ kind: 'po', name: `PO ${no}`, number: no, campaign, campaignType: ctype, note: 'Added in the team sheet', by: 'Team sheet' });
      po = deal.documents[deal.documents.length - 1];
      dealChanged = true;
    }
  }
  if (has('PO')) {
    const no = val('PO', 60);
    if (po && no !== (po.number || '')) (po.number = no), (po.name = `PO ${no}`), (dealChanged = true);
    if (est && (est.fields?.po || '') !== no && (est.fields?.po || !po)) (est.fields = { ...(est.fields || {}), po: no }), (estChanged = true);
  }
  if (has('PO Link')) {
    const link = val('PO Link', 500);
    if (po && link !== (po.link || '')) (po.link = link), (dealChanged = true);
    else if (!po && est && link !== (est.fields?.poLink || '')) (est.fields = { ...(est.fields || {}), poLink: link }), (estChanged = true);
  }

  // invoice
  const invCols = ['Invoice Date', 'Invoice No', 'Invoice Link', 'BASIC AMOUNT', 'GST (2)', 'Client Deducted TDS'].filter(has);
  if (!inv && invCols.some((k) => val(k))) {
    const no = val('Invoice No', 60).toUpperCase();
    const twin = no ? deal.documents.find((x) => isInvoice(x) && invKey(x.number) === invKey(no)) : null;
    if (twin) notes.push(['Invoice No', `Invoice ${no} is already on another row of ${c.brand || c.name}`]);
    else {
      deal.documents.push({ kind: /advance/i.test(val('Status')) ? 'invoice_advance' : 'invoice_final', name: no ? `Invoice ${no}` : 'Tax invoice', number: no, client: c.billing?.legalName || c.name, campaign, campaignType: ctype, doc: est ? String(est._id) : undefined, note: 'Added in the team sheet', by: 'Team sheet' });
      inv = deal.documents[deal.documents.length - 1];
      dealChanged = true;
    }
  }
  if (inv) {
    const set = (k, nv) => {
      if (nv !== (inv[k] ?? '') && !(typeof nv === 'number' && nv === Number(inv[k] || 0))) (inv[k] = nv), (dealChanged = true);
    };
    if (has('Invoice Date') && parseDay(v['Invoice Date'])) set('date', parseDay(v['Invoice Date']));
    if (has('Invoice No') && val('Invoice No', 60).toUpperCase() !== (inv.number || '')) {
      const no = val('Invoice No', 60).toUpperCase();
      if (no && deal.documents.some((x) => isInvoice(x) && String(x._id) !== String(inv._id) && invKey(x.number) === invKey(no))) notes.push(['Invoice No', `Invoice ${no} is already on another row`]);
      else set('number', no), no && set('name', `Invoice ${no}`);
    }
    if (has('Invoice Link')) set('link', val('Invoice Link', 500));
    if (has('BASIC AMOUNT')) set('basic', num(v['BASIC AMOUNT']));
    if (has('GST (2)')) set('gst', num(v['GST (2)']));
    else if (has('BASIC AMOUNT') && num(v['BASIC AMOUNT'])) set('gst', round2(num(v['BASIC AMOUNT']) * 0.18));
    if (has('BASIC AMOUNT') || has('GST (2)')) set('amount', Math.round((inv.basic || 0) + (inv.gst || 0)));
    if (has('Client Deducted TDS')) set('tdsRate', tdsText(val('Client Deducted TDS', 20)));
  }

  // money received for the invoice
  if (has('AMOUNT RCVD')) {
    const want = num(v['AMOUNT RCVD']);
    if (!inv) {
      if (want) notes.push(['AMOUNT RCVD', 'AMOUNT RCVD needs the Invoice No first (the money is kept against the invoice)']);
    } else {
      const now = (line?.inv && String(line.inv._id) === String(inv._id) ? line.payments || [] : paidFor(deal, inv)).reduce((n, x) => n + (Number(x.amount) || 0), 0);
      if (want > now + 0.5) {
        const amount = Math.round(want - now);
        const kind = /advance/i.test(val('Status') || inv.status) && !now ? 'advance' : 'final';
        deal.payments.push({ kind, amount, date: today(), reference: str(`Invoice ${inv.number || ''} · from the team sheet`, 120), by: 'Team sheet' });
        deal.timeline.push({ by: 'Team sheet', text: `Payment of ₹${amount.toLocaleString('en-IN')} received for invoice ${inv.number || ''} — typed in the team sheet` });
        dealChanged = true;
      } else if (want < now - 0.5) notes.push(['AMOUNT RCVD', `The CRM has ₹${Math.round(now).toLocaleString('en-IN')} received. A payment is taken off on the account's page in the CRM, not here.`]);
    }
  }

  // status, remarks, campaign, type, SPOC: on every part of the line
  const parts = [dest, inv, po].filter(Boolean);
  const head = inv || po || (est ? null : dest);
  if (has('Status')) {
    const s = val('Status', 60);
    if (head && s !== (head.status || '')) (head.status = s), (dealChanged = true);
    else if (!head && est && s !== (est.fields?.sheetStatus || '')) (est.fields = { ...(est.fields || {}), sheetStatus: s }), (estChanged = true);
  }
  if (has('Remarks')) {
    const s = val('Remarks', 2000);
    if (head && s !== (head.remarks || '')) (head.remarks = s), (dealChanged = true);
    else if (!head && est && s !== (est.fields?.remarks || '')) (est.fields = { ...(est.fields || {}), remarks: s }), (estChanged = true);
  }
  if (has('Campaign Name') || has('Campaign Type') || !r.id) {
    for (const x of parts) {
      if (campaign !== (x.campaign || '') && (has('Campaign Name') || !r.id)) (x.campaign = campaign), (dealChanged = true);
      if (ctype !== (x.campaignType || '') && (has('Campaign Type') || !r.id)) (x.campaignType = ctype), (dealChanged = true);
    }
    if (est && campaign !== (est.fields?.campaign || '') && (has('Campaign Name') || !r.id)) (est.fields = { ...(est.fields || {}), campaign }), (estChanged = true);
    if (est && ctype !== (est.fields?.campaignType || '') && (has('Campaign Type') || !r.id)) (est.fields = { ...(est.fields || {}), campaignType: ctype }), (estChanged = true);
  }

  // the SPOC: a person of this company (found by email, else made); name and mobile go on that person
  if (has('Email ID') || has('SPOC Person') || has('Mobile No')) {
    const typed = has('Email ID') ? str(v['Email ID'], 200) : '';
    const email = typed ? validEmail(typed.replace(/\s/g, '')) : '';
    if (typed && !email) notes.push(['Email ID', `"${typed}" is not an email address`]);
    const curEmail = line ? lineSpoc(line) : '';
    let p = email ? await Contact.findOne({ email }) : curEmail ? await Contact.findOne({ email: curEmail.toLowerCase() }) : null;
    if (!p && !email && !curEmail) {
      // no SPOC saved on this line: the main person of the company (what the row showed)
      p = await Contact.findOne({ companyId: c._id, email: { $nin: [null, ''] }, fromReply: { $ne: true } }).sort({ createdAt: 1 });
    }
    if (!p && (email || val('SPOC Person'))) p = await Contact.create({ ...(email ? { email } : {}), name: val('SPOC Person', 120), phone: val('Mobile No', 60), company: c.name, companyId: c._id, source: 'Google Sheet', batch: 'Google Sheet', status: 'replied' });
    if (p) {
      let pc = 0;
      if (!p.companyId) (p.companyId = c._id), (p.company = c.name), pc++;
      if (has('SPOC Person') && val('SPOC Person', 120) && val('SPOC Person', 120) !== (p.name || '')) (p.name = val('SPOC Person', 120)), pc++;
      if (has('Mobile No') && val('Mobile No', 60) !== (p.phone || '')) (p.phone = val('Mobile No', 60)), pc++;
      if (pc) await p.save(), (changes += pc);
      if (p.email && lc(p.email) !== lc(curEmail)) {
        for (const x of parts) if (lc(x.spoc) !== lc(p.email)) (x.spoc = p.email), (dealChanged = true);
        if (est) (est.fields = { ...(est.fields || {}), spoc: p.email }), (estChanged = true);
      }
    }
  }

  if (estChanged) {
    est.markModified('fields');
    await est.save();
    changes++;
  }
  if (dealChanged) {
    deal.markModified('documents');
    await deal.save();
    changes++;
  }
  // the id of this row now (a new row, or a row that became an estimate bill)
  lines = (await accountLines([c.toObject()])).get(cid);
  const mine = (est && lines.find((l) => l.est && String(l.est._id) === String(est._id))) || (dest && lines.find((l) => l.dest && String(l.dest._id) === String(dest._id))) || (inv && lines.find((l) => l.inv && String(l.inv._id) === String(inv._id))) || (po && lines.find((l) => l.po && String(l.po._id) === String(po._id))) || lines.find((l) => l.id === lineId) || (!r.id ? lines.find((l) => /:c:/.test(l.id)) : null);
  const id = mine?.id || lineId || `a:${cid}:c:${cid}`;
  const res = { id, changed: changes };
  if (r.id && id !== r.id) res.moved = true;
  if (notes.length) (res.note = [...new Set(notes.map((n) => n[1]))].join('\n')), (res.bad = [...new Set(notes.map((n) => n[0]))]);
  return res;
}

/* small helpers (the same as the sheet routes use) */
let parseDayFn = null;
export const useParseDay = (fn) => (parseDayFn = fn);
function parseDay(v) {
  return parseDayFn ? parseDayFn(v) : /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
}
const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
export const isAccountRowId = (id) => /^a:[a-f0-9]{24}:/.test(String(id || ''));
export const companyOfRow = (id) => (String(id || '').match(/^a:([a-f0-9]{24}):/) || [])[1] || '';
