'use client';
// Agreement → estimate → payment on an Opportunity's company page (admin). Nothing is sent until "Send" is pressed;
// every PDF can be downloaded at any time (draft, sent, accepted).
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LuBold, LuCheck, LuDownload, LuEye, LuFileText, LuFolderOpen, LuHeading2, LuItalic, LuList, LuListOrdered, LuLock, LuPencil, LuReceiptIndianRupee, LuSend, LuUnderline, LuWallet } from 'react-icons/lu';
import { API_URL, api, getToken, notify } from '@/lib/api';
import { ConfirmDialog, openFile } from '@/lib/hr';
import { useColumns } from '@/lib/columns';

// tick chips above the bills table (Number and the buttons always show)
const BILL_COLS = [
  { k: 'number', label: "Number", must: true },
  { k: 'for', label: "For" },
  { k: 'subtotal', label: "Without GST" },
  { k: 'gst', label: "GST" },
  { k: 'total', label: "Total" },
  { k: 'date', label: "Bill date", on: false },
  { k: 'billTo', label: "Bill to", on: false },
  { k: 'gstNo', label: "GST number", on: false },
  { k: 'rate', label: "GST %", on: false },
  { k: 'campaign', label: "Campaign" },
  { k: 'campaignType', label: "Campaign type", on: false },
  { k: 'po', label: "PO", on: false },
  { k: 'status', label: "Status" },
  { k: 'actions', label: "Actions", must: true },
];
const CAMPAIGN_TYPES = ['One Time', 'Monthly', 'Yearly', 'Barter', 'Paid', 'Other'];
const BILL_STATUSES = ['Invoice to be raised', '50% Advance rcvd', 'Monthly Invoice', 'Closed'];

const inr = (n) => Math.round(Number(n) || 0).toLocaleString('en-IN');
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const STATUS = { draft: 'Draft', queued: 'Waiting to go', sent: 'Sent', accepted: 'Accepted', changes: 'Changes asked', replaced: 'Replaced', outside: 'Done outside the CRM' };

/** download or open a PDF of a document */
async function getPdf(id, { inline = false } = {}) {
  const res = await fetch(`${API_URL}/api/documents/${id}/pdf${inline ? '?inline=1' : ''}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'The PDF could not be made');
  const name = decodeURIComponent((res.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''([^;]+)/)?.[1] || 'document.pdf');
  return { url: URL.createObjectURL(await res.blob()), name };
}
export async function downloadPdf(id) {
  try {
    const { url, name } = await getPdf(id);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) {
    notify(e.message, 'error');
  }
}

export default function ClientDocs({ companyId, onFlow, onChanged, historyOnly = false }) {
  const [f, setF] = useState(null);
  const [open, setOpen] = useState(null); // doc id in the editor
  const [camp, setCamp] = useState(null); // { id, campaign, campaignType, po, poLink, status }: campaign details of a bill
  const [pay, setPay] = useState(null); // { amount, date, reference }
  const [outside, setOutside] = useState(null); // { kind, note, number, title, date, items, gstRate, gst, noGst }
  const [tdsEdit, setTdsEdit] = useState(null); // { index, share }: the TDS of a payment already saved
  const [preview, setPreview] = useState(null); // { id, title }: a PDF shown in a box (with Download)
  const [busy, setBusy] = useState(false);
  const billCols = useColumns('bills', BILL_COLS);
  const onBill = billCols.show;
  const billExtra = ['date', 'billTo', 'gstNo', 'rate', 'campaign', 'campaignType', 'po', 'status'].filter((k) => onBill(k)).length;
  const billColCount = BILL_COLS.filter((d) => onBill(d.k)).length;
  const load = useCallback(
    () =>
      api(`/api/documents/company/${companyId}`)
        .then((r) => {
          setF(r);
          onFlow?.(r);
        })
        .catch((e) => notify(e.message, 'error')),
    [companyId, onFlow]
  );
  useEffect(() => {
    load();
  }, [load]);
  const run = async (fn, msg) => {
    setBusy(true);
    try {
      const out = await fn();
      if (msg) notify(msg);
      await load();
      onChanged?.();
      return out;
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (!f) return <div className="cd-box"><p className="small muted">Loading…</p></div>;
  const a = f.agreement;
  const makeAgreement = async () => {
    const d = await run(() => api(`/api/documents/company/${companyId}/agreement`, { method: 'POST' }));
    if (d?._id) setOpen(d._id);
  };
  const makeEstimate = async () => {
    const d = await run(() => api(`/api/documents/company/${companyId}/estimate`, { method: 'POST' }));
    if (d?._id) setOpen(d._id);
  };
  // a bill made outside the CRM: the number starts as the next one of the series (after the last one used), Bill To from the company
  const newBill = () => setOutside({ kind: 'estimate', note: '', number: f.nextEstimateNumber || '', title: '', date: today(), gstRate: 18, items: [{ kind: 'campaign', desc: '', qty: '', rate: '' }], billName: f.company?.billing?.legalName || f.company?.name || '', billAddress: f.company?.billing?.address || '', gst: f.company?.billing?.gst || '', noGst: false });
  // change an agreement / bill that was added as done outside the CRM
  const editOutside = (d) =>
    setOutside(
      d.kind === 'estimate'
        ? { editId: d._id, kind: 'estimate', note: d.outside?.note || '', number: d.number || '', title: d.estimate?.title || '', date: d.estimate?.date || today(), gstRate: d.estimate?.gstRate ?? 18, items: (d.estimate?.items || []).length ? d.estimate.items.map((it) => ({ kind: it.kind || 'campaign', desc: it.desc || '', qty: it.qty ?? '', rate: it.rate ?? (it.qty ? '' : it.amount ?? ''), ...(it.qty || it.rate ? {} : { amount: it.amount }) })) : [{ kind: 'campaign', desc: d.estimate?.title || '', qty: '', rate: d.estimate?.subtotal || '' }], billName: d.estimate?.billTo?.name || '', billAddress: d.estimate?.billTo?.address || '', gst: d.estimate?.billTo?.gst || '', noGst: Boolean(d.estimate?.noGst) }
        : { editId: d._id, kind: 'agreement', note: d.outside?.note || '', signedBy: d.accepted?.name || '', designation: d.accepted?.designation || '', signedOn: d.accepted?.at ? new Date(d.accepted.at).toISOString().slice(0, 10) : '' }
    );
  const saveOutside = () => run(() => (outside.editId ? api(`/api/documents/${outside.editId}/outside`, { method: 'PUT', body: outside }) : api(`/api/documents/company/${companyId}/outside`, { method: 'POST', body: outside })), outside.editId ? 'Changes saved' : 'Saved');
  const billsTable = (
<>{billCols.picker}<div className="cd-items-wrap">
              <table className="cd-bills">
                <thead><tr>{BILL_COLS.filter((d) => onBill(d.k)).map((d) => <th key={d.k}>{d.k === 'actions' ? '' : d.label}</th>)}</tr></thead>
                <tbody>
                  {f.bills.map((b) => (
                    <tr key={b._id}>
                      <td><b>{b.number || '—'}</b><small className={`cd-chip ${b.status}`}>{b.status === 'outside' ? 'Outside the CRM' : 'Sent'}</small></td>
                      {onBill('for') && <td>{b.estimate?.title || '—'}<small>{(b.estimate?.items || []).map((it) => `${lineName(it)} ₹${inr(it.amount)}`).join(' · ')}</small></td>}
                      {onBill('subtotal') && <td className="cd-num">₹{inr(b.estimate?.subtotal)}</td>}
                      {onBill('gst') && <td className="cd-num">₹{inr(b.estimate?.gst)}</td>}
                      {onBill('total') && <td className="cd-num"><b>₹{inr(b.estimate?.total)}</b></td>}
                      {onBill('date') && <td>{b.estimate?.date || '—'}</td>}
                      {onBill('billTo') && <td>{b.estimate?.billTo?.name || '—'}</td>}
                      {onBill('gstNo') && <td>{b.estimate?.billTo?.gst || (b.estimate?.noGst ? 'No GST' : '—')}</td>}
                      {onBill('rate') && <td className="cd-num">{b.estimate?.noGst ? '—' : `${b.estimate?.gstRate ?? 18}%`}</td>}
                      {onBill('campaign') && <td>{b.fields?.campaign || '—'}</td>}
                      {onBill('campaignType') && <td>{b.fields?.campaignType || '—'}</td>}
                      {onBill('po') && <td>{b.fields?.po ? (b.fields?.poLink ? <a href={b.fields.poLink} target="_blank" rel="noopener noreferrer">{b.fields.po}</a> : b.fields.po) : '—'}</td>}
                      {onBill('status') && <td>{b.fields?.sheetStatus ? <small className="cd-chip">{b.fields.sheetStatus}</small> : '—'}</td>}
                      <td className="cd-billact"><button className="btn ghost sm" onClick={() => setPreview({ id: b._id, title: `Estimate ${b.number || ''}` })}><LuEye /> Preview</button><button className="btn ghost sm" onClick={() => downloadPdf(b._id)}><LuDownload /> PDF</button><button className="btn ghost sm" onClick={() => setCamp(camp?.id === b._id ? null : { id: b._id, campaign: b.fields?.campaign || '', campaignType: b.fields?.campaignType || '', po: b.fields?.po || '', poLink: b.fields?.poLink || '', status: b.fields?.sheetStatus || '' })}>Campaign · PO</button>{b.status !== 'outside' ? <button className="btn ghost sm" onClick={() => setOpen(b._id)}>Details</button> : <button className="btn ghost sm" onClick={() => editOutside(b)}><LuPencil /> Edit</button>}</td>
                    </tr>
                  )).flatMap((row, i) => (camp?.id === f.bills[i]._id ? [row, (
                    <tr key={`${f.bills[i]._id}-camp`} className="cd-camprow">
                      <td colSpan={billColCount}>
                        <form className="cd-campform" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/api/documents/${camp.id}/campaign`, { method: 'PUT', body: camp }), 'Campaign details saved')) setCamp(null); }}>
                          <label>Campaign name<input value={camp.campaign} onChange={(e) => setCamp({ ...camp, campaign: e.target.value })} placeholder="e.g. Olio Pizza" /></label>
                          <label>Campaign type<select value={camp.campaignType} onChange={(e) => setCamp({ ...camp, campaignType: e.target.value })}><option value="">—</option>{[...new Set([...CAMPAIGN_TYPES, camp.campaignType].filter(Boolean))].map((x) => <option key={x}>{x}</option>)}</select></label>
                          <label>PO number<input value={camp.po} onChange={(e) => setCamp({ ...camp, po: e.target.value })} placeholder="e.g. MR/PO/26-27/935" /></label>
                          <label>PO link<input value={camp.poLink} onChange={(e) => setCamp({ ...camp, poLink: e.target.value })} placeholder="https://drive.google.com/…" /></label>
                          <label>Status<input list="cd-bill-status" value={camp.status} onChange={(e) => setCamp({ ...camp, status: e.target.value })} placeholder="e.g. Closed" /></label>
                          <datalist id="cd-bill-status">{BILL_STATUSES.map((x) => <option key={x} value={x} />)}</datalist>
                          <div className="cd-campbtns"><button className="btn sm" disabled={busy}>Save</button><button type="button" className="btn ghost sm" onClick={() => setCamp(null)}>Cancel</button></div>
                        </form>
                      </td>
                    </tr>
                  )] : [row]))}
                </tbody>
                {f.bills.length > 1 && <tfoot><tr><td colSpan={onBill('for') ? 2 : 1}><b>All bills</b></td>{onBill('subtotal') && <td className="cd-num">₹{inr(f.subtotal)}</td>}{onBill('gst') && <td className="cd-num">₹{inr(f.total - f.subtotal)}</td>}{onBill('total') && <td className="cd-num"><b>₹{inr(f.total)}</b></td>}{billExtra > 0 && <td colSpan={billExtra} />}<td /></tr></tfoot>}
              </table>
            </div></>
  );
  const payList = (
    <>
          {(f.company.payments || []).map((p, i) => (
            <div key={i} className="cd-payrow">
              <p className="small">Received <b>₹{inr(p.amount)}</b> on {p.date}{p.reference ? ` · ${p.reference}` : ''} · by {p.by}</p>
              {p.tdsAt ? (
                <p className="small">TDS deducted <b>₹{inr(p.tds)}</b>{p.share && p.share < 100 ? ` (${p.share}% of ₹${inr(p.tdsTotal)} on the bills)` : ''}{(p.tdsLines || []).length ? ` · ${p.tdsLines.map((l) => `${l.rate}% on ${l.desc || l.number}`).join(', ')}` : ' · no TDS'} <button type="button" className="btn ghost sm" onClick={() => setTdsEdit({ index: i, share: p.share || 100 })}>Change</button></p>
              ) : (
                <p className="small cd-warn">How much TDS did they deduct? <button type="button" className="btn sm" onClick={() => setTdsEdit({ index: i, share: p.share || (i === 0 ? f.advancePercent : Math.min(100, Math.max(1, Math.round((p.amount / Math.max(1, f.total)) * 100)))) })}>Fill in the TDS</button></p>
              )}
              {tdsEdit?.index === i && <TdsForm f={f} share={tdsEdit.share} busy={busy} onCancel={() => setTdsEdit(null)} onSave={async (tds, share) => (await run(() => api(`/api/documents/company/${companyId}/payment/${i}/tds`, { method: 'PUT', body: { tds, share } }), 'TDS saved')) && setTdsEdit(null)} />}
            </div>
          ))}
    </>
  );
  const payForm = pay && (

            <form
              className="cd-payform"
              onSubmit={async (ev) => {
                ev.preventDefault();
                const ok = await run(() => api(`/api/documents/company/${companyId}/payment`, { method: 'POST', body: pay }), 'Payment saved');
                if (ok) setPay(null);
              }}
            >
              <TdsForm f={f} share={pay.share} inline onChange={(tds, share, expected) => setPay((x) => ({ ...x, tds, share, amount: x.typed ? x.amount : String(expected) }))} />
              <div className="cd-form">
                <label className="field">Amount received (₹)<input required inputMode="numeric" value={pay.amount ?? ''} onChange={(ev) => setPay({ ...pay, amount: ev.target.value, typed: true })} /></label>
                <label className="field">Date<input type="date" value={pay.date} onChange={(ev) => setPay({ ...pay, date: ev.target.value })} /></label>
                <label className="field">Reference (UTR / cheque)<input value={pay.reference} onChange={(ev) => setPay({ ...pay, reference: ev.target.value })} /></label>
              </div>
              <div className="row"><button className="btn sm" disabled={busy}>Save</button><button type="button" className="btn ghost sm" onClick={() => setPay(null)}>Cancel</button></div>
            </form>
  );
  const extras = (
    <>
      {outside && (
        <Modal onClose={() => setOutside(null)} wide={outside.kind === 'estimate'}>
          <h3>{outside.editId ? 'Change the ' : ''}{outside.kind === 'agreement' ? (outside.editId ? 'agreement done outside the CRM' : 'Agreement done outside the CRM') : outside.editId ? `bill ${outside.number || ''}` : 'Bill (estimate) made outside the CRM'}</h3>
          <p className="small muted">{outside.editId ? 'Change anything and save. The deal and the totals are updated too.' : f.account ? 'Kept with this account and its deal.' : 'For a deal that was already in progress. The next step opens right away.'}</p>
          {outside.kind === 'agreement' && (
            <div className="cd-grid">
              <label className="field">Signed by (their name)<input value={outside.signedBy || ''} onChange={(ev) => setOutside({ ...outside, signedBy: ev.target.value })} placeholder="e.g. Riya Sharma" /></label>
              <label className="field">Their designation<input value={outside.designation || ''} onChange={(ev) => setOutside({ ...outside, designation: ev.target.value })} placeholder="e.g. Brand Manager" /></label>
              <label className="field">Signed on<input type="date" max={today()} value={outside.signedOn || ''} onChange={(ev) => setOutside({ ...outside, signedOn: ev.target.value })} /></label>
            </div>
          )}
          {outside.kind === 'estimate' && (
            <>
              <div className="cd-grid">
                <label className="field">Estimate number (as on that bill)<input required value={outside.number} onChange={(ev) => setOutside({ ...outside, number: ev.target.value.toUpperCase() })} placeholder={f.nextEstimateNumber || 'EST26-27-015'} /></label>
                <label className="field">Date of the bill<input type="date" value={outside.date} onChange={(ev) => setOutside({ ...outside, date: ev.target.value })} /></label>
                <label className="field">What was it for?<input value={outside.title} onChange={(ev) => setOutside({ ...outside, title: ev.target.value })} placeholder="Campaign 1, Hamper order …" /></label>
                <label className="field">GST %<input inputMode="decimal" value={outside.gstRate} onChange={(ev) => setOutside({ ...outside, gstRate: ev.target.value })} /></label>
              </div>
              <ItemsEditor items={outside.items} gstRate={outside.gstRate} onChange={(items) => setOutside({ ...outside, items })} />
              <p className="small muted">TDS is not written on the bill. When their payment comes, press “Payment received”: it asks the TDS % they deducted on each line.</p>
              <div className="cd-grid">
                <label className="field">Bill To (name on the bill)<input value={outside.billName || ''} onChange={(ev) => setOutside({ ...outside, billName: ev.target.value })} placeholder={f.company?.name} /></label>
                <label className="field">Client’s GST number<input value={outside.gst} disabled={outside.noGst} onChange={(ev) => setOutside({ ...outside, gst: ev.target.value.toUpperCase() })} placeholder="29ABCDE1234F1Z5" /></label>
                <label className="field cd-wide">Billing address<textarea rows={3} value={outside.billAddress || ''} onChange={(ev) => setOutside({ ...outside, billAddress: ev.target.value })} placeholder="Street, area, city – PIN" /></label>
              </div>
              <label className="cd-checkline small"><input type="checkbox" checked={outside.noGst} onChange={(ev) => setOutside({ ...outside, noGst: ev.target.checked })} /> The client has no GST number</label>
            </>
          )}
          <label className="field">Note (optional)<input value={outside.note} onChange={(ev) => setOutside({ ...outside, note: ev.target.value })} placeholder="Signed copy received on WhatsApp" /></label>
          <div className="row cd-end">
            <button className="btn ghost" onClick={() => setOutside(null)}>Cancel</button>
            <button className="btn" disabled={busy} onClick={async () => (await saveOutside()) && setOutside(null)}>{outside.editId ? 'Save changes' : 'Save'}</button>
          </div>
        </Modal>
      )}
      {open && <DocEditor id={open} contacts={f.contacts} onClose={() => (setOpen(null), load(), onChanged?.())} />}
      {preview && <PdfView id={preview.id} title={preview.title} onClose={() => setPreview(null)} />}
    </>
  );
  if (historyOnly || f.account) return <AccountBilling {...{ f, a, billsTable, payList, payForm, extras, setOutside, newBill, setPay, pay, editOutside }} />;
  const old = f.history.filter((d) => d.status === 'replaced' || (d.kind === 'agreement' && a && d._id !== a._id && d.status !== 'draft'));

  return (
    <div className="cd-box">
      <style>{css}</style>
      <b className="cd-title"><LuFileText /> Agreement, estimate and payment</b>
      <p className="small muted">Step by step before the account. Nothing is emailed until you press Send. Every PDF can be downloaded at any time.</p>

      {/* 1. agreement */}
      <div className={`cd-step ${f.agreed ? 'ok' : ''}`}>
        <span className="cd-n">{f.agreed ? <LuCheck /> : 1}</span>
        <div className="cd-body">
          <b>Agreement {a ? <span className={`cd-chip ${a.status}`}>{STATUS[a.status]}{a.version > 1 ? ` · v${a.version}` : ''}</span> : null}</b>
          {!a && <p className="small muted">Made from your agreement template, filled for this campaign. You can change any line before sending.</p>}
          {a?.status === 'sent' && <p className="small">Sent to {a.sentTo} · {when(a.sentAt)}{a.viewedAt ? ` · opened ${when(a.viewedAt)}` : ' · not opened yet'}. Waiting for them to accept.</p>}
          {a?.status === 'accepted' && <p className="small">Accepted by <b>{a.accepted?.name}</b>{a.accepted?.designation ? `, ${a.accepted.designation}` : ''} · {when(a.accepted?.at)}</p>}
          {a?.status === 'changes' && (
            <div className="cd-changes">
              <b className="small">They asked for changes:</b>
              {(a.changes || []).map((c, i) => <p key={i} className="small">“{c.text}”{c.name ? ` – ${c.name}` : ''} · {when(c.at)}</p>)}
            </div>
          )}
          {a?.status === 'outside' && <p className="small">Marked as done outside the CRM{a.accepted?.name ? ` · signed by ${a.accepted.name}` : ''}{a.outside?.note ? `: ${a.outside.note}` : ''}. <button className="btn ghost sm" onClick={() => editOutside(a)}><LuPencil /> Edit</button></p>}
          {a?.status === 'queued' && <Queued d={a} busy={busy} onBack={() => run(() => api(`/api/documents/${a._id}/unqueue`, { method: 'POST' }), 'Back to draft')} />}
          {a && ['sent', 'accepted', 'changes'].includes(a.status) && <GstShared a={a} />}
          <div className="row cd-actions">
            {!a && <button className="btn sm" disabled={busy} onClick={makeAgreement}><LuFileText /> Make the agreement</button>}
            {a?.status === 'draft' && <button className="btn sm" onClick={() => setOpen(a._id)}>Continue the draft</button>}
            {a?.status === 'changes' && <button className="btn sm" disabled={busy} onClick={makeAgreement}>Make version {a.version + 1}</button>}
            {a && a.status !== 'outside' && <button className="btn ghost sm" onClick={() => downloadPdf(a._id)}><LuDownload /> {a.status === 'accepted' ? 'Accepted copy (PDF)' : 'PDF'}</button>}
            {a && ['sent', 'accepted', 'changes'].includes(a.status) && <button className="btn ghost sm" onClick={() => setOpen(a._id)}>View</button>}
            {!a && <button className="btn ghost sm" onClick={() => setOutside({ kind: 'agreement', note: '' })}>Already done outside the CRM</button>}
          </div>
        </div>
      </div>

      {/* 2. estimate(s): one bill or several (campaign 1, campaign 2, a hamper order …), each with its own number */}
      <div className={`cd-step ${f.estimateSent ? 'ok' : ''} ${!f.agreed ? 'locked' : ''}`}>
        <span className="cd-n">{f.estimateSent ? <LuCheck /> : f.agreed ? 2 : <LuLock />}</span>
        <div className="cd-body">
          <b>Estimate{f.bills.length > 1 ? 's' : ''}</b>
          {!f.agreed && <p className="small muted">Opens when the agreement is accepted.</p>}
          {f.agreed && !f.bills.length && !f.estimateDraft && <p className="small muted">The next number is {f.nextEstimateNumber} (you can change it). Make one bill with all the lines, or a separate bill for each campaign or hamper order.</p>}
          {f.bills.length > 0 && billsTable}
          {(f.queued || []).filter((q) => q.kind === 'estimate').map((q) => <Queued key={q._id} d={q} busy={busy} onBack={() => run(() => api(`/api/documents/${q._id}/unqueue`, { method: 'POST' }), 'Back to draft')} />)}
          {f.estimateDraft && <p className="small">Draft {f.estimateDraft.number}{f.estimateDraft.estimate?.title ? ` · ${f.estimateDraft.estimate.title}` : ''} · ₹{inr(f.estimateDraft.estimate?.total)} · not sent yet</p>}
          {f.agreed && (
            <div className="row cd-actions">
              {f.estimateDraft ? (
                <>
                  <button className="btn sm" onClick={() => setOpen(f.estimateDraft._id)}>Continue the draft</button>
                  <button className="btn ghost sm" onClick={() => setPreview({ id: f.estimateDraft._id, title: `Estimate ${f.estimateDraft.number} (draft)` })}><LuEye /> Preview</button>
                  <button className="btn ghost sm" onClick={() => downloadPdf(f.estimateDraft._id)}><LuDownload /> PDF</button>
                </>
              ) : (
                <button className={`btn ${f.bills.length ? 'ghost' : ''} sm`} disabled={busy} onClick={makeEstimate}><LuReceiptIndianRupee /> {f.bills.length || (f.queued || []).some((q) => q.kind === 'estimate') ? 'Make another estimate' : 'Make the estimate'}</button>
              )}
              <button className="btn ghost sm" onClick={newBill}>{f.bills.length ? 'Add a bill made outside the CRM' : 'Already sent outside the CRM'}</button>
            </div>
          )}
        </div>
      </div>

      {/* 3. payment: the TDS the client deducted is asked when their payment comes */}
      <div className={`cd-step ${f.paymentReceived ? 'ok' : ''} ${!f.estimateSent ? 'locked' : ''}`}>
        <span className="cd-n">{f.paymentReceived ? <LuCheck /> : f.estimateSent ? 3 : <LuLock />}</span>
        <div className="cd-body">
          <b>Advance payment</b>
          {!f.estimateSent && <p className="small muted">Opens when the estimate is sent.</p>}
          {f.estimateSent && !f.paymentReceived && <p className="small">{f.advancePercent}% advance due: <b>₹{inr(f.advanceDue)}</b> of ₹{inr(f.total)}{f.bills.length > 1 ? ` (${f.bills.length} bills)` : ''}. Also asked in Needs you.</p>}
          {payList}
          {f.estimateSent && !pay && <div className="row cd-actions"><button className={`btn ${f.paymentReceived ? 'ghost' : ''} sm`} onClick={() => setPay({ date: today(), reference: '', share: f.paymentReceived ? 100 : f.advancePercent })}><LuWallet /> {f.paymentReceived ? 'Add another payment' : 'Payment received'}</button></div>}
          {payForm}
        </div>
      </div>
      <div className={`cd-step ${!f.paymentReceived ? 'locked' : ''}`}>
        <span className="cd-n">{f.paymentReceived ? 4 : <LuLock />}</span>
        <div className="cd-body">
          <b>Checklist and account</b>
          <p className="small muted">{f.paymentReceived ? 'Tick the rest (brief, WhatsApp group…) with “Convert to account” below. The GST number was taken with the estimate.' : 'Opens when the advance is received.'}</p>
        </div>
      </div>

      {old.length > 0 && (
        <details className="cd-old">
          <summary className="small">Earlier versions ({old.length})</summary>
          {old.map((d) => (
            <div key={d._id} className="row cd-oldrow">
              <span className="small">{d.kind === 'estimate' ? d.number : `Agreement v${d.version}`} · {STATUS[d.status]} · {when(d.sentAt || d.createdAt)}</span>
              {(d.status !== 'outside' || d.kind === 'estimate') && <button className="btn ghost sm" onClick={() => downloadPdf(d._id)}><LuDownload /> PDF</button>}
            </div>
          ))}
        </details>
      )}

      {extras}
    </div>
  );
}

/** waiting for the next sending window: today's email limit (shared with the follow-ups) was used up */
function Queued({ d, busy, onBack }) {
  return (
    <div className="cd-queued small">
      <span>
        <b>{d.kind === 'agreement' ? 'Agreement' : `Estimate ${d.number}`} is waiting to go</b> to {d.mail?.to}. Today’s email limit was used up, so it goes first in the next sending window (before any follow-up).
        {d.sendError ? <em> Last try: {d.sendError}</em> : null}
      </span>
      <button type="button" className="btn ghost sm" disabled={busy} onClick={onBack}>Back to draft</button>
    </div>
  );
}

/** a PDF in a box, with Download (estimates made here or outside the CRM, drafts) */
function PdfView({ id, title, onClose }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let u;
    getPdf(id, { inline: true })
      .then((r) => {
        u = r.url;
        setUrl(r.url);
      })
      .catch((e) => {
        notify(e.message, 'error');
        onClose();
      });
    return () => u && URL.revokeObjectURL(u);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal onClose={onClose} wide>
      <div className="row cd-between">
        <h3>{title}</h3>
        <div className="row">
          <button type="button" className="btn sm" onClick={() => downloadPdf(id)}><LuDownload /> Download PDF</button>
          <button type="button" className="btn ghost sm" onClick={onClose}>Close</button>
        </div>
      </div>
      <div className="cd-pdf">{url ? <iframe title={title} src={url} /> : <p className="muted">Making the PDF…</p>}</div>
    </Modal>
  );
}

/* ---------------- an account: the agreement, every bill and every payment in one place (kept on its deal too) ---------------- */
const DOC_KIND = { contract: 'Agreement', estimate: 'Estimate', po: 'PO', invoice_advance: 'Advance invoice', invoice_final: 'Final invoice' };
function AccountBilling({ f, a, billsTable, payList, payForm, extras, setOutside, newBill, setPay, pay, editOutside }) {
  const deal = f.deal;
  const companyTds = (f.company.payments || []).reduce((n, p) => n + (p.tds || 0), 0);
  const billed = deal ? deal.value : f.total;
  const received = deal ? deal.received : f.paid;
  const tds = deal ? deal.tds : companyTds;
  const balance = Math.max(0, billed - received - tds);
  const dealDocs = (deal?.documents || []).filter((x) => !x.doc && x.kind !== 'contract'); // added in the deal's steps (not from a bill here)
  const dealPays = (deal?.payments || []).filter((p) => !p.ref); // marked received in the deal's steps
  return (
    <div className="cd-box">
      <style>{css}</style>
      <b className="cd-title"><LuFileText /> Agreement, bills and payments</b>
      <p className="small muted">Everything signed, billed and received for this account. Bills and payments added here also go to its deal{deal ? '' : ' (when it has one)'}.</p>
      {f.company.driveFolder && (
        <a className="cd-drive" href={f.company.driveFolder} target="_blank" rel="noreferrer"><LuFolderOpen /> Google Drive folder (every file of this account, synced with the team sheet)</a>
      )}
      <div className="cd-sum">
        <div><span>Total billed</span><b>₹{inr(billed)}</b></div>
        <div><span>Received</span><b>₹{inr(received)}</b></div>
        <div><span>TDS deducted</span><b>₹{inr(tds)}</b></div>
        <div className={balance > 0 ? 'due' : 'ok'}><span>Balance</span><b>₹{inr(balance)}</b></div>
      </div>

      <div className="cd-sec">
        <b>Agreement</b>
        {a ? (
          <p className="small">
            {a.status === 'accepted' || a.accepted?.name ? <>Signed by <b>{a.accepted?.name}</b>{a.accepted?.designation ? `, ${a.accepted.designation}` : ''}{a.accepted?.at ? ` · ${new Date(a.accepted.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</> : STATUS[a.status]}
            {a.status === 'outside' && (a.status === 'accepted' || a.accepted?.name) ? ' · done outside the CRM' : ''}{a.outside?.note ? ` · ${a.outside.note}` : ''}
            {a.status !== 'outside' ? <> <button className="btn ghost sm" onClick={() => downloadPdf(a._id)}><LuDownload /> PDF</button></> : <> <button className="btn ghost sm" onClick={() => editOutside(a)}><LuPencil /> Edit</button></>}
          </p>
        ) : (
          <div className="row cd-actions"><span className="small muted">Not saved yet.</span><button className="btn ghost sm" onClick={() => setOutside({ kind: 'agreement', note: '', signedBy: '', designation: '', signedOn: '' })}>Add the signed agreement</button></div>
        )}
        {a?.clientGst?.at && <GstShared a={a} />}
        {(deal?.documents || []).filter((x) => x.kind === 'contract').map((x) => <p key={x._id} className="small muted">On the deal: {x.name}</p>)}
      </div>

      <div className="cd-sec">
        <b>Bills</b>
        {f.bills.length > 0 ? billsTable : !dealDocs.length && <p className="small muted">No bill saved yet.</p>}
        {dealDocs.length > 0 && (
          <div className="cd-dealdocs">
            <small className="muted">From the deal’s steps</small>
            {dealDocs.map((x) => <p key={x._id} className="small">{DOC_KIND[x.kind] || x.kind}{x.number ? ` ${x.number}` : ''} · {x.name}{x.amount ? ` · ₹${inr(x.amount)}` : ''}</p>)}
          </div>
        )}
        <div className="row cd-actions"><button className="btn ghost sm" onClick={newBill}><LuReceiptIndianRupee /> Add a bill</button></div>
      </div>

      <div className="cd-sec">
        <b>Payments</b>
        {payList}
        {dealPays.map((p) => <p key={p._id} className="small cd-payrow">Received <b>₹{inr(p.amount)}</b> on {p.date}{p.reference ? ` · ${p.reference}` : ''} · {p.kind === 'advance' ? 'advance' : 'full payment'} (deal){p.tds ? ` · TDS ₹${inr(p.tds)}${p.tdsRate ? ` (${p.tdsRate}%)` : ''}` : ''} · by {p.by}</p>)}
        {!(f.company.payments || []).length && !dealPays.length && <p className="small muted">No payment saved yet.</p>}
        {!pay && (f.bills.length > 0 || deal?.billed > 0) && <div className="row cd-actions"><button className="btn ghost sm" onClick={() => setPay({ date: today(), reference: '', share: 100 })}><LuWallet /> Payment received</button></div>}
        {payForm}
      </div>
      {extras}
    </div>
  );
}

/* ---------------- the editor (agreement or estimate) ---------------- */
const FIELDS = [
  ['effectiveDate', 'Effective date', 'date'],
  ['clientName', 'Client legal entity'],
  ['brand', 'Campaign brand'],
  ['creators', 'Creator slots'],
  ['maxProfiles', 'Most profiles shown'],
  ['guarantee', 'Minimum guarantee'],
  ['fee', 'Agency fee (₹, without GST)'],
  ['paymentTerms', 'Payment terms'],
  ['nonBarterPayout', 'Non-barter payout per creator (₹)'],
  ['logisticsFee', 'Logistics fee'],
  ['carryMonths', 'Carry-forward (months)'],
  ['nonCircMonths', 'Non-circumvention (months)'],
  ['jurisdiction', 'Courts at'],
];
const ANNEX = [
  ['annexCreators', 'Number of creators'],
  ['annexPayment', 'Payment terms'],
  ['annexEligibility', 'Eligibility criteria'],
  ['annexConsideration', 'Creator consideration'],
  ['annexDeliverables', 'Deliverables'],
  ['annexTimelines', 'Timelines'],
  ['annexApproval', 'Approval process'],
];

// a field on the left -> its marked spot(s) in the document (<span data-f="…">), written the way the template writes it
const dmy = (v) => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v || '');
};
const MARKS = {
  effectiveDate: ['effective_date', dmy],
  clientName: ['client_name'],
  brand: ['brand'],
  creators: ['creators'],
  maxProfiles: ['max_profiles'],
  guarantee: ['guarantee'],
  fee: ['fee', (v) => (v ? `₹\u00A0${inr(v)}` : '')],
  paymentTerms: ['payment_terms'],
  nonBarterPayout: ['nonbarter_payout', (v) => (v ? `₹${inr(v)}` : '')],
  logisticsFee: ['logistics_fee'],
  carryMonths: ['carry_months'],
  nonCircMonths: ['noncirc_months'],
  jurisdiction: ['jurisdiction'],
  annexCreators: ['annex_creators'],
  annexPayment: ['annex_payment'],
  annexEligibility: ['annex_eligibility'],
  annexConsideration: ['annex_consideration'],
  annexDeliverables: ['annex_deliverables'],
  annexTimelines: ['annex_timelines'],
  annexApproval: ['annex_approval'],
};
const escHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const BLANK = '__________';
/** write text into a marked spot, keeping bold / italic / underline put on the whole value */
function fillSpot(el, text) {
  let t = el;
  while (t.childNodes.length === 1 && t.firstElementChild && ['B', 'STRONG', 'I', 'EM', 'U'].includes(t.firstElementChild.tagName)) t = t.firstElementChild;
  t.innerHTML = text ? escHtml(text).replace(/\n/g, '<br>') : BLANK;
}
const FIELD_OF = Object.fromEntries(Object.entries(MARKS).map(([f, [key]]) => [key, f]));
/** text typed into a marked spot of the document -> the value of its field on the left (null = leave the field) */
function fieldValue(f, text) {
  let v = String(text || '').replace(/\u00A0/g, ' ').trim();
  if (/^_+$/.test(v)) v = '';
  if (f === 'fee' || f === 'nonBarterPayout') return v.replace(/[^\d.]/g, '');
  if (f === 'effectiveDate') {
    if (!v) return '';
    const m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
  }
  return v;
}

export function DocEditor({ id, contacts = [], onClose }) {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState('edit');
  const [pdf, setPdf] = useState(null);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const html = useRef(''); // the document as it is now (the editor keeps its own text; React never rewrites it)
  const docBox = useRef(null); // the editor's element, to write a changed field into its marked spots
  const typed = useRef({}); // formatted fields typed in the document, tidied when the document loses focus
  const [docInit, setDocInit] = useState(''); // what the editor starts from (on load and after "Fill again")
  const [edited, setEdited] = useState(false);
  const [err, setErr] = useState(''); // shown right above the buttons (a toast can be missed behind the box)
  useEffect(() => {
    api(`/api/documents/${id}`)
      .then((x) => {
        html.current = x.html || '';
        setDocInit(x.html || '');
        setD(x);
      })
      .catch((e) => notify(e.message, 'error'));
  }, [id]);
  useEffect(() => () => pdf && URL.revokeObjectURL(pdf), [pdf]);
  if (!d) return <Modal onClose={onClose} wide><p className="muted">Loading…</p></Modal>;
  const draft = d.status === 'draft';
  const isAgreement = d.kind === 'agreement';
  const setField = (k, v) => {
    setD((x) => ({ ...x, fields: { ...x.fields, [k]: v } }));
    const [key, fmt] = MARKS[k] || [];
    const box = docBox.current;
    if (!key || !box) return;
    const spots = box.querySelectorAll(`[data-f="${key}"]`);
    if (!spots.length) return;
    const text = String((fmt ? fmt(v) : v) ?? '').trim();
    spots.forEach((el) => fillSpot(el, text));
    html.current = box.innerHTML;
  };
  const marked = /data-f=/.test(docInit);
  // typed in the document itself: the field on the left and the same field's other spots follow
  const fromDoc = (spot) => {
    const key = spot.dataset.f;
    const f = FIELD_OF[key];
    if (!f) return;
    const text = spot.innerText;
    docBox.current?.querySelectorAll(`[data-f="${key}"]`).forEach((el) => el !== spot && (el.innerHTML = spot.innerHTML));
    const v = fieldValue(f, text);
    if (v === null) return;
    setD((x) => ({ ...x, fields: { ...x.fields, [f]: v } }));
    if (MARKS[f][1]) typed.current[key] = [f, v]; // ₹ amounts and the date get their usual look when the typing stops
  };
  const tidy = () => {
    const box = docBox.current;
    if (!box || !Object.keys(typed.current).length) return;
    for (const [key, [f, v]] of Object.entries(typed.current)) {
      const text = String(MARKS[f][1](v) ?? '').trim();
      box.querySelectorAll(`[data-f="${key}"]`).forEach((el) => fillSpot(el, text));
    }
    typed.current = {};
    html.current = box.innerHTML;
  };
  const setMail = (k, v) => setD((x) => ({ ...x, mail: { ...x.mail, [k]: v } }));
  const setEst = (patch) => setD((x) => ({ ...x, estimate: { ...x.estimate, ...patch } }));
  const body = (extra = {}) => (isAgreement ? { fields: d.fields, html: html.current, mail: d.mail, ...extra } : { estimate: d.estimate, number: d.number, mail: d.mail, ...extra });
  const save = async (extra, quiet) => {
    if (!draft) return d;
    setBusy(true);
    try {
      const x = await api(`/api/documents/${id}`, { method: 'PUT', body: body(extra) });
      if (extra?.refill) {
        html.current = x.html;
        setDocInit(x.html);
        setEditorKey((k) => k + 1);
        setEdited(false);
      }
      setD((cur) => ({ ...cur, ...x, mail: cur.mail }));
      setErr('');
      if (!quiet) notify('Draft saved');
      return x;
    } catch (e) {
      setErr(e.message);
      notify(e.message, 'error');
      return null;
    } finally {
      setBusy(false);
    }
  };
  const preview = async () => {
    if (draft && !(await save(null, true))) return;
    try {
      const { url } = await getPdf(id, { inline: true });
      setPdf((old) => (old && URL.revokeObjectURL(old), url));
      setDocInit(html.current); // back on "Edit", the editor starts from the text as it is now (not as it was loaded)
      setTab('pdf');
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const download = async () => {
    if (draft && !(await save(null, true))) return;
    downloadPdf(id);
  };
  const refill = () =>
    edited
      ? setAsk({ title: 'Fill the document again from these values?', text: 'Your own changes in the document (text, bold, lists) will be replaced by the template filled with the values on the left.', confirm: 'Yes, fill again', danger: true, run: () => save({ refill: true }) })
      : save({ refill: true });
  const send = () => {
    // the usual mistakes are said here, before the question
    if (!isAgreement && !(estTotals(d.estimate).total > 0)) return setErr('Add the lines of the estimate first: the total is ₹0.');
    if (!String(d.mail?.to || '').trim()) return setErr('Enter the email it goes to.');
    if (!isAgreement && !d.estimate?.noGst && !String(d.estimate?.billTo?.gst || '').trim()) return setErr('Enter the client’s GST number, or tick “The client has no GST number”.');
    setErr('');
    const full = d.mailsLeft !== undefined && d.mailsLeft <= 0;
    setAsk({
      title: `${full ? 'Queue' : 'Send'} the ${isAgreement ? 'agreement' : `estimate ${d.number}`} to ${d.mail?.to || '…'}?`,
      text: full
        ? `Today’s email limit (${d.dailyLimit}) is used up by the follow-ups. It waits and goes first in the next sending window, before any follow-up. You can bring it back to a draft until then.`
        : `The PDF is attached${isAgreement ? ' with a “Review & accept” button and a “Share GST details” link' : ''}. It goes right now from the CRM’s email${d.mail?.cc ? `, with a copy to ${d.mail.cc}` : ''}, with your signature (name and mobile) under the message.`,
      confirm: full ? 'Yes, send it first next time' : 'Yes, send',
      run: async () => {
        try {
          if (!(await save(null, true))) throw new Error('Could not save the draft');
          const x = await api(`/api/documents/${id}/send`, { method: 'POST', body: { mail: d.mail } });
          notify(x.queued ? `Today’s limit is used up: the ${isAgreement ? 'agreement' : 'estimate'} goes first in the next sending window` : `${isAgreement ? 'Agreement' : 'Estimate'} sent`);
          setD((cur) => ({ ...cur, ...x }));
          onClose();
        } catch (e) {
          setErr(e.message); // the question closes; the reason stays above the buttons
          notify(e.message, 'error');
        }
      },
    });
  };
  const remove = () =>
    setAsk({
      title: 'Delete this draft?',
      text: isAgreement ? 'You can make a new one any time.' : `Its number ${d.number} is given back if no later estimate was made.`,
      confirm: 'Yes, delete',
      danger: true,
      run: async () => {
        await api(`/api/documents/${id}`, { method: 'DELETE' });
        onClose();
      },
    });

  return (
    <Modal onClose={onClose} wide>
      <style>{css}</style>
      <div className="row cd-between">
        <h3>{isAgreement ? `Agreement${d.version > 1 ? ` · version ${d.version}` : ''}` : `Estimate ${d.number}`} <span className={`cd-chip ${d.status}`}>{STATUS[d.status]}</span></h3>
        <div className="row">
          <div className="cd-tabs">
            <button type="button" className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>{draft ? 'Edit' : 'Details'}</button>
            <button type="button" className={tab === 'pdf' ? 'on' : ''} onClick={preview}>PDF preview</button>
          </div>
          <button type="button" className="btn ghost sm" onClick={onClose}>Close</button>
        </div>
      </div>

      {tab === 'pdf' ? (
        <div className="cd-pdf">
          <div className="row cd-pdfbar"><button type="button" className="btn ghost sm" onClick={download}><LuDownload /> Download this PDF</button></div>
          {pdf ? <iframe title="PDF" src={pdf} /> : <p className="muted">Making the PDF…</p>}
        </div>
      ) : (
        <>
          {!draft && (
            <div className="cd-info small">
              {d.sentAt && <p>Sent to <b>{d.sentTo}</b> · {when(d.sentAt)} by {d.sentBy}</p>}
              {d.viewedAt && <p>Opened by the client · {when(d.viewedAt)}</p>}
              {d.accepted?.at && <p>Accepted by <b>{d.accepted.name}</b>{d.accepted.designation ? `, ${d.accepted.designation}` : ''} · {when(d.accepted.at)}{d.accepted.email ? ` · ${d.accepted.email}` : ''}</p>}
              {(d.changes || []).map((c, i) => <p key={i}>Changes asked{c.name ? ` by ${c.name}` : ''}: “{c.text}” · {when(c.at)}</p>)}
              {d.reviewUrl && <p>Client’s link: <a href={d.reviewUrl} target="_blank" rel="noreferrer">{d.reviewUrl}</a></p>}
            </div>
          )}
          {isAgreement ? (
            <div className="cd-split">
              <fieldset className="cd-fields" disabled={!draft}>
                <b className="small">Campaign details</b>
                {draft && !marked && (
                  <div className="cd-note small">
                    This draft was made before the document filled itself. Press “Fill the document with these values” once; after that every change here shows in the document right away.
                    <button type="button" className="btn soft sm" disabled={busy} onClick={refill}>Fill the document with these values</button>
                  </div>
                )}
                {FIELDS.map(([k, l, t]) => <label key={k} className="field">{l}<input type={t || 'text'} value={d.fields?.[k] || ''} onChange={(e) => setField(k, e.target.value)} /></label>)}
                <b className="small">Annexure A</b>
                {ANNEX.map(([k, l]) => <label key={k} className="field">{l}<textarea rows={2} value={d.fields?.[k] || ''} onChange={(e) => setField(k, e.target.value)} /></label>)}
                {draft && <button type="button" className="btn soft sm" disabled={busy} onClick={refill}>Fill the whole document again</button>}
                <p className="small muted">Changes here show in the document right away. A blank shown as __________ must be filled before sending.</p>
              </fieldset>
              <div className="cd-docwrap">
                {draft && <Toolbar />}
                <DocBody
                  key={editorKey}
                  boxRef={docBox}
                  initial={docInit}
                  editable={draft}
                  onSpot={fromDoc}
                  onLeave={tidy}
                  onChange={(h) => {
                    html.current = h;
                    setEdited(true);
                  }}
                />
                {draft && <p className="small muted">Click anywhere in the document to change it, like a Google Doc. Keep the line “[Signatures]”: the signature block goes there.</p>}
              </div>
            </div>
          ) : (
            <fieldset className="cd-est" disabled={!draft}>
              <div className="cd-grid">
                <label className="field">Estimate number<input value={d.number || ''} onChange={(e) => setD((x) => ({ ...x, number: e.target.value.toUpperCase() }))} title="Filled in for you. You can type another number (for example one already used on a bill made by hand); it must not be used by any other estimate." /></label>
                <label className="field">What is this bill for?<input value={d.estimate?.title || ''} onChange={(e) => setEst({ title: e.target.value })} placeholder="Campaign 1, Hamper order …" /></label>
                <label className="field">Estimate date<input type="date" value={d.estimate?.date || ''} onChange={(e) => setEst({ date: e.target.value })} /></label>
                <label className="field cd-wide">Bill to (legal name)<input value={d.estimate?.billTo?.name || ''} onChange={(e) => setEst({ billTo: { ...d.estimate.billTo, name: e.target.value } })} /></label>
                <label className="field cd-wide">Address<textarea rows={3} value={d.estimate?.billTo?.address || ''} onChange={(e) => setEst({ billTo: { ...d.estimate.billTo, address: e.target.value } })} /></label>
                <label className="field">Client’s GST number<input value={d.estimate?.billTo?.gst || ''} disabled={Boolean(d.estimate?.noGst)} placeholder="29ABCDE1234F1Z5" onChange={(e) => setEst({ billTo: { ...d.estimate.billTo, gst: e.target.value.toUpperCase() } })} /></label>
                <label className="cd-checkline small"><input type="checkbox" checked={Boolean(d.estimate?.noGst)} onChange={(e) => setEst({ noGst: e.target.checked })} /> The client has no GST number</label>
                <label className="field">GST %<input inputMode="decimal" value={d.estimate?.gstRate ?? 18} onChange={(e) => setEst({ gstRate: e.target.value })} /></label>
              </div>
              <ItemsEditor items={d.estimate?.items?.length || !draft ? d.estimate?.items || [] : [{ kind: 'campaign', desc: '', qty: '', rate: '' }]} gstRate={d.estimate?.gstRate} editable={draft} onChange={(items) => setEst({ items })} />
              <label className="field">Terms & Conditions (one per line)<textarea rows={3} value={(d.estimate?.terms || []).join('\n')} onChange={(e) => setEst({ terms: e.target.value.split('\n') })} /></label>
            </fieldset>
          )}

          <fieldset className="cd-mail" disabled={!draft}>
            <b className="small">Email</b>
            <div className="cd-grid">
              <label className="field">To (commas between emails)<input list="cd-people" value={d.mail?.to || ''} onChange={(e) => setMail('to', e.target.value)} /></label>
              <label className="field">CC<input value={d.mail?.cc || ''} onChange={(e) => setMail('cc', e.target.value)} /></label>
              <label className="field cd-wide">Subject<input value={d.mail?.subject || ''} onChange={(e) => setMail('subject', e.target.value)} /></label>
              <label className="field cd-wide">Message<textarea rows={7} value={d.mail?.body || ''} onChange={(e) => setMail('body', e.target.value)} /></label>
            </div>
            <datalist id="cd-people">{contacts.map((p) => <option key={p._id} value={p.email}>{p.name}</option>)}</datalist>
            {isAgreement && draft && <p className="small muted">A “Review & accept” button and a “Share GST details” link (GST certificate upload or typed in) are added under the message automatically.</p>}
            {draft && d.signature && <p className="small muted cd-sig">Your signature goes under the message (the follow-ups use the same): <span>{d.signature}</span></p>}
          </fieldset>
        </>
      )}

      {err && <p className="cd-err" role="alert">{err}</p>}
      {d.status === 'queued' && <p className="cd-queued small">Waiting to go: today’s email limit was used up, so it goes first in the next sending window.</p>}
      <div className="row cd-actions cd-bottom">
        {draft && <button type="button" className="btn ghost" disabled={busy} onClick={() => save()}>Save draft</button>}
        <button type="button" className="btn ghost" onClick={download}><LuDownload /> Download PDF</button>
        {draft && <button type="button" className="btn ghost tm-del" onClick={remove}>Delete draft</button>}
        {draft && <button type="button" className="btn cd-send" disabled={busy} onClick={send}><LuSend /> Send</button>}
      </div>
      <ConfirmDialog ask={ask} onClose={() => setAsk(null)} />
    </Modal>
  );
}

/**
 * The TDS the client deducted, as written on their payment / invoice: a % for each bill line (on the amount without GST;
 * lines can have different %s, like 2% on the campaign and 1% on the hamper). Worked out for this payment's part of the bills.
 */
function TdsForm({ f, share: share0 = 100, inline = false, busy, onChange, onSave, onCancel }) {
  const lines = f.bills.flatMap((b) => (b.estimate?.items || []).map((it, i) => ({ key: `${b._id}:${i}`, number: b.number, desc: it.desc, kind: it.kind, amount: it.amount || 0, rate: it.tds || '' })));
  const [rates, setRates] = useState(() => Object.fromEntries(lines.map((l) => [l.key, l.rate === '' ? '' : String(l.rate)])));
  const [share, setShare] = useState(String(share0 || 100));
  const [all, setAll] = useState('');
  const num = (v) => Math.max(0, Number(String(v ?? '').replace(/[%\s]/g, '')) || 0);
  const tdsTotal = Math.round(lines.reduce((n, l) => n + (l.amount * num(rates[l.key])) / 100, 0) * 100) / 100;
  const sh = Math.min(100, Math.max(1, num(share) || 100));
  const tds = Math.round((tdsTotal * sh) / 100);
  const expected = Math.round(((f.total - tdsTotal) * sh) / 100);
  const clean = () => Object.fromEntries(Object.entries(rates).map(([k, v]) => [k, num(v)]));
  useEffect(() => {
    if (inline) onChange?.(clean(), sh, expected);
  }, [rates, share]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!lines.length) return null;
  return (
    <div className="cd-tds">
      <b className="small">TDS they deducted <span className="muted">(from their payment or invoice; leave empty if none)</span></b>
      <div className="row cd-tds-top small">
        <label>This payment is for <input inputMode="numeric" value={share} onChange={(e) => setShare(e.target.value)} />% of the bills</label>
        <label>Same TDS % on every line <input inputMode="decimal" value={all} placeholder="e.g. 2" onChange={(e) => (setAll(e.target.value), setRates(Object.fromEntries(lines.map((l) => [l.key, e.target.value]))))} /></label>
      </div>
      <div className="cd-items-wrap">
        <table className="cd-items cd-tds-table">
          <thead><tr><th>Bill</th><th>Line</th><th>Without GST (₹)</th><th>TDS %</th><th>TDS (₹)</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td>{l.number}</td>
                <td>{lineName(l)}</td>
                <td className="cd-num">{inr(l.amount)}</td>
                <td><input inputMode="decimal" value={rates[l.key] ?? ''} placeholder="0" onChange={(e) => setRates((r) => ({ ...r, [l.key]: e.target.value }))} /></td>
                <td className="cd-num">{inr((l.amount * num(rates[l.key])) / 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="cd-totals small">
        <span>TDS on the bills ₹{inr(tdsTotal)}</span>
        <span>TDS on this payment ({sh}%) <b>₹{inr(tds)}</b></span>
        <b>They should pay ₹{inr(expected)}</b>
      </div>
      {!inline && (
        <div className="row">
          <button type="button" className="btn sm" disabled={busy} onClick={() => onSave(clean(), sh)}>Save TDS</button>
          <button type="button" className="btn ghost sm" onClick={onCancel}>Cancel</button>
        </div>
      )}
    </div>
  );
}

const KINDS = [['campaign', 'Campaign'], ['hamper', 'Hamper'], ['courier', 'Courier charges'], ['other', 'Other']];
const KIND_NAME = Object.fromEntries(KINDS);
/** "Hamper: 50 Diwali hampers" (just "Courier charges" when the line says only that) */
const lineName = (it) => {
  const k = KIND_NAME[it.kind] || 'Campaign';
  const d = String(it.desc || '').trim();
  return !d || d.toLowerCase() === k.toLowerCase() ? k : `${k}: ${d}`;
};
/** the lines of a bill: what each one is (campaign, hamper, courier …), qty × rate = amount; GST and the total below */
function ItemsEditor({ items, gstRate, editable = true, onChange }) {
  const totals = estTotals({ items, gstRate });
  const setIt = (i, patch) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const add = (line, at = items.length) => onChange([...items.slice(0, at), line, ...items.slice(at)]);
  // a hamper line: its courier charges go right under it
  const lastHamper = items.map((x) => x.kind).lastIndexOf('hamper');
  return (
    <>
      <div className="cd-items-wrap">
        <table className="cd-items">
          <thead><tr><th>#</th><th>Type</th><th>Description</th><th>Qty</th><th>Rate (₹)</th><th>Amount (₹)</th><th /></tr></thead>
          <tbody>
            {items.map((it, i) => (
              <tr key={i} className={it.kind === 'courier' ? 'cd-sub' : ''}>
                <td>{i + 1}</td>
                <td><select value={it.kind || 'campaign'} disabled={!editable} onChange={(e) => setIt(i, { kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
                <td><input value={it.desc || ''} disabled={!editable} placeholder={it.kind === 'hamper' ? 'e.g. 50 Diwali hampers' : it.kind === 'courier' ? 'Courier charges' : 'e.g. 20 Barter Influencer'} onChange={(e) => setIt(i, { desc: e.target.value })} /></td>
                <td><input inputMode="numeric" value={it.qty ?? ''} disabled={!editable} onChange={(e) => setIt(i, { qty: e.target.value })} /></td>
                <td><input inputMode="numeric" value={it.rate ?? ''} disabled={!editable} onChange={(e) => setIt(i, { rate: e.target.value })} /></td>
                <td className="cd-num">{inr(totals.items[i]?.amount)}</td>
                <td>{editable && <button type="button" className="btn ghost sm" title="Remove this line" onClick={() => onChange(items.filter((_, j) => j !== i))}>✕</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="row cd-addlines">
          <button type="button" className="btn soft sm" onClick={() => add({ kind: 'campaign', desc: '', qty: '', rate: '' })}>+ Campaign line</button>
          <button type="button" className="btn soft sm" onClick={() => add({ kind: 'hamper', desc: '', qty: '', rate: '' })}>+ Hamper</button>
          <button type="button" className="btn soft sm" onClick={() => add({ kind: 'courier', desc: 'Courier charges', qty: '', rate: '' }, lastHamper >= 0 ? lastHamper + 1 : items.length)}>+ Courier charges</button>
          <button type="button" className="btn soft sm" onClick={() => add({ kind: 'other', desc: '', qty: '', rate: '' })}>+ Other</button>
        </div>
      )}
      <div className="cd-totals small">
        <span>Without GST ₹{inr(totals.subtotal)}</span>
        <span>GST {totals.gstRate}% ₹{inr(totals.gst)}</span>
        <b>Total ₹{inr(totals.total)}</b>
      </div>
    </>
  );
}

function estTotals(e = {}) {
  const items = (e.items || []).map((it) => {
    const qty = Number(it.qty) || 0;
    const rate = Number(String(it.rate ?? '').replace(/[,₹\s]/g, '')) || 0;
    const typed = Number(String(it.amount ?? '').replace(/[,₹\s]/g, '')) || 0;
    return { amount: Math.round((qty && rate ? qty * rate : typed || rate) * 100) / 100 };
  });
  const subtotal = items.reduce((n, it) => n + it.amount, 0);
  const gstRate = Number.isFinite(Number(e.gstRate)) && String(e.gstRate ?? '') !== '' ? Number(e.gstRate) : 18;
  const gst = Math.round(subtotal * gstRate) / 100;
  return { items, subtotal, gstRate, gst, total: subtotal + gst };
}

/** the marked spot (<span data-f>) the caret is in, if any */
function spotIn(node, box) {
  let n = node?.nodeType === 3 ? node.parentNode : node;
  while (n && n !== box) {
    if (n.dataset?.f) return n;
    n = n.parentNode;
  }
  return null;
}

/** the editable document: rendered once, then the browser keeps the text (re-rendering would move the cursor) */
const DocBody = memo(
  function DocBody({ initial, editable, onChange, onSpot, onLeave, boxRef }) {
    const own = useRef(null);
    useEffect(() => {
      const box = own.current;
      if (!box || !editable) return;
      // a blank (__________) or a whole value that is selected is replaced as one piece, so typed text never lands
      // in the middle of the underscores; emptying a value leaves the blank (the spot stays linked to its field)
      const before = (e) => {
        const sel = window.getSelection();
        if (!sel?.rangeCount) return;
        const spot = spotIn(sel.anchorNode, box);
        if (!spot || spotIn(sel.focusNode, box) !== spot) return;
        const whole = spot.textContent === BLANK || (!sel.isCollapsed && sel.toString() === spot.textContent);
        const t = e.inputType || '';
        if (t === 'insertParagraph') {
          // Enter inside a value: a new line within the same value (a new paragraph would copy the mark and split the value)
          e.preventDefault();
          if (spot.textContent !== BLANK) document.execCommand('insertLineBreak');
          return;
        }
        let text = null;
        if (t === 'insertText' || t === 'insertReplacementText') text = e.data ?? e.dataTransfer?.getData('text/plain') ?? null;
        else if (t === 'insertFromPaste' || t === 'insertFromDrop') text = e.dataTransfer?.getData('text/plain') ?? null;
        if (text !== null && text !== '' && whole) {
          e.preventDefault();
          fillSpot(spot, text);
        } else if (t.startsWith('delete') && (whole || (sel.isCollapsed && spot.textContent.length <= 1))) {
          e.preventDefault();
          fillSpot(spot, '');
        } else return;
        let inner = spot; // the caret goes inside any bold/italic around the value, so the next letters keep it
        while (inner.lastChild?.nodeType === 1 && inner.lastChild.tagName !== 'BR') inner = inner.lastChild;
        const r = document.createRange();
        r.selectNodeContents(inner);
        r.collapse(spot.textContent === BLANK);
        sel.removeAllRanges();
        sel.addRange(r);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      };
      box.addEventListener('beforeinput', before);
      return () => box.removeEventListener('beforeinput', before);
    }, [editable]);
    const setRef = (el) => {
      own.current = el;
      if (boxRef) boxRef.current = el;
    };
    const input = (e) => {
      const spot = spotIn(window.getSelection()?.anchorNode, e.currentTarget);
      if (spot) onSpot?.(spot); // onSpot only uses setters and refs, so the first one stays right
      onChange(e.currentTarget.innerHTML);
    };
    return <div ref={setRef} className={`cd-doc ${editable ? 'editable' : ''}`} contentEditable={editable} suppressContentEditableWarning onInput={input} onBlur={() => onLeave?.()} dangerouslySetInnerHTML={{ __html: initial }} />;
  },
  (a, b) => a.initial === b.initial && a.editable === b.editable
);

/** bold / italic / underline / heading / lists for the document */
export function Toolbar() {
  const cmd = (c, v) => (e) => {
    e.preventDefault();
    document.execCommand(c, false, v);
  };
  return (
    <div className="cd-toolbar">
      <button type="button" title="Bold" onMouseDown={cmd('bold')}><LuBold /></button>
      <button type="button" title="Italic" onMouseDown={cmd('italic')}><LuItalic /></button>
      <button type="button" title="Underline" onMouseDown={cmd('underline')}><LuUnderline /></button>
      <button type="button" title="Heading" onMouseDown={cmd('formatBlock', 'h2')}><LuHeading2 /></button>
      <button type="button" title="Normal text" onMouseDown={cmd('formatBlock', 'p')}>¶</button>
      <button type="button" title="Bullet list" onMouseDown={cmd('insertUnorderedList')}><LuList /></button>
      <button type="button" title="Numbered list" onMouseDown={cmd('insertOrderedList')}><LuListOrdered /></button>
    </div>
  );
}

/** the GST details the client shared with the link in the agreement email */
function GstShared({ a }) {
  const g = a.clientGst;
  if (!g?.at) return <p className="small muted">GST details: not shared by the client yet (the link is in the agreement email).</p>;
  return (
    <div className="cd-gst small">
      <b>GST details from the client</b> · {when(g.at)}{g.by ? ` · ${g.by}` : ''}
      <div>
        {g.noGst ? 'They have no GST number.' : g.gstin ? <>GST <b>{g.gstin}</b></> : 'No GST number typed.'}
        {g.legalName ? ` · ${g.legalName}` : ''}
        {g.address ? ` · ${g.address.replace(/\n/g, ', ')}` : ''}
      </div>
      {g.file?.id && <button type="button" className="btn ghost sm" onClick={() => openFile(g.file)}><LuDownload /> {g.file.name}</button>}
      <span className="muted">Saved as the company’s Bill To, so the estimate starts with it.</span>
    </div>
  );
}

function Modal({ children, onClose, wide }) {
  return createPortal(
    <div className="cd-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <style>{css}</style>
      <div className={`cd-modal ${wide ? 'wide' : ''}`} onClick={(e) => e.stopPropagation()}>{children}</div>
    </div>,
    document.body
  );
}

const css = `
.cd-box { border: 1px solid rgba(26,169,200,.25); background: #f5fcff; border-radius: 14px; padding: 14px; display: flex; flex-direction: column; gap: 10px; font-size: 13.5px; }
.cd-drive { display: inline-flex; align-items: center; gap: 6px; margin: 4px 0 12px; font-weight: 600; font-size: 13.5px; color: var(--c-700); }
.cd-title { display: flex; align-items: center; gap: 6px; }
.cd-step { display: flex; gap: 12px; align-items: flex-start; padding: 10px 0; border-top: 1px dashed rgba(148,163,184,.35); }
.cd-step.locked { opacity: .6; }
.cd-n { flex: none; width: 26px; height: 26px; border-radius: 50%; background: #e0f2fe; color: #0369a1; display: grid; place-items: center; font-weight: 700; font-size: 13px; }
.cd-step.ok .cd-n { background: #dcfce7; color: #15803d; }
.cd-body { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1; }
.cd-body > b { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cd-body p { margin: 0; }
.cd-actions { gap: 8px; flex-wrap: wrap; }
.cd-chip { font-size: 11.5px; font-weight: 700; padding: 2px 8px; border-radius: 99px; background: #f1f5f9; color: #475569; }
.cd-chip.sent { background: #e0f2fe; color: #0369a1; }
.cd-gst { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 10px; padding: 8px 12px; margin: 6px 0; }
.cd-chip.accepted, .cd-chip.outside { background: #dcfce7; color: #166534; }
.cd-chip.changes { background: #fef3c7; color: #92400e; }
.cd-chip.replaced { background: #f1f5f9; color: #94a3b8; }
.cd-changes { background: #fffbeb; border: 1px solid rgba(217,119,6,.25); border-radius: 10px; padding: 8px 10px; }
.cd-form { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; align-items: end; }
.cd-old summary { cursor: pointer; color: #475569; }
.cd-oldrow { justify-content: space-between; gap: 8px; padding: 4px 0; }
.cd-overlay { position: fixed; inset: 0; background: rgba(14,42,51,.35); backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); z-index: 70; display: flex; align-items: flex-start; justify-content: center; padding: 20px 12px; overflow-y: auto; }
.cd-modal { background: #fff; border-radius: 20px; padding: 20px; width: 460px; max-width: 100%; box-shadow: 0 20px 60px rgba(30,41,99,.25); display: flex; flex-direction: column; gap: 12px; color: #0e2a33; }
.cd-modal.wide { width: 1180px; }
.cd-modal h3 { margin: 0; font-size: 18px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cd-between { justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.cd-end { justify-content: flex-end; }
.cd-tabs { display: inline-flex; background: #eef2f6; border-radius: 99px; padding: 3px; }
.cd-tabs button { border: 0; background: transparent; font: inherit; font-size: 12.5px; font-weight: 600; padding: 5px 12px; border-radius: 99px; color: #64748b; cursor: pointer; }
.cd-tabs button.on { background: #fff; color: #0b87a5; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
.cd-err { background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; border-radius: 10px; padding: 9px 12px; margin: 0; font-size: 13.5px; }
.cd-queued { background: #fffbeb; border: 1px solid #fcd34d; color: #78350f; border-radius: 10px; padding: 9px 12px; display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin: 0; }
.cd-queued em { display: block; font-style: normal; color: #b91c1c; margin-top: 3px; }
.cd-sig span { white-space: pre-line; display: block; color: #334155; margin-top: 3px; }
.cd-pdfbar { justify-content: flex-end; margin-bottom: 8px; }
.cd-pdf iframe { width: 100%; height: 78vh; border: 1px solid rgba(148,163,184,.35); border-radius: 12px; }
.cd-info { background: #f8fafc; border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 3px; }
.cd-info p { margin: 0; overflow-wrap: anywhere; }
.cd-split { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 16px; align-items: start; }
.cd-fields, .cd-mail, .cd-est { border: 0; padding: 0; margin: 0; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.cd-note { background: #fffbeb; border: 1px solid #fcd34d; color: #78350f; border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.cd-checkline { display: flex; align-items: center; gap: 8px; color: #334155; }
.cd-fields { max-height: 72vh; overflow-y: auto; padding-right: 6px; }
.cd-fields textarea, .cd-mail textarea, .cd-est textarea { font-family: inherit; line-height: 1.5; }
.cd-docwrap { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.cd-toolbar { display: flex; gap: 4px; padding: 8px 0 6px; position: sticky; top: -20px; z-index: 2; background: #fff; border-bottom: 1px solid rgba(148,163,184,.25); } /* -20px: the overlay's padding, so no text shows above it */
.cd-toolbar button { border: 1px solid rgba(148,163,184,.4); background: #fff; border-radius: 8px; width: 32px; height: 30px; display: grid; place-items: center; cursor: pointer; font-weight: 700; color: #334155; }
.cd-toolbar button:hover { background: #f1f5f9; }
.cd-doc { border: 1px solid rgba(148,163,184,.35); border-radius: 12px; padding: 28px 36px; max-height: 68vh; overflow-y: auto; font-family: Arial, Helvetica, sans-serif; font-size: 13.5px; line-height: 1.6; color: #1f2328; background: #fff; }
.cd-doc.editable { outline: none; box-shadow: inset 0 0 0 2px rgba(26,169,200,.0); }
.cd-doc.editable:focus { box-shadow: 0 0 0 3px rgba(26,169,200,.25); }
.cd-doc h1 { text-align: center; font-size: 21px; margin: 0 0 14px; }
.cd-doc h2 { font-size: 15px; margin: 16px 0 6px; }
.cd-doc h3 { font-size: 14px; margin: 14px 0 6px; }
.cd-doc p { margin: 0 0 10px; text-align: justify; }
.cd-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.cd-wide { grid-column: 1 / -1; }
.cd-items { width: 100%; border-collapse: collapse; font-size: 13px; }
.cd-items th { background: #5f5f5f; color: #fff; padding: 7px; text-align: left; font-weight: 700; }
.cd-items td { border-bottom: 1px solid #e2e8f0; padding: 5px; }
.cd-items td input { width: 100%; font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(148,163,184,.4); min-width: 0; }
.cd-items td:nth-child(4) input, .cd-items td:nth-child(5) input { max-width: 100px; }
.cd-items td:nth-child(3) { min-width: 200px; }
.cd-num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.cd-items-wrap { overflow-x: auto; }
.cd-sum { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.cd-sum div { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 9px 12px; display: flex; flex-direction: column; gap: 2px; }
.cd-sum span { font-size: 12px; color: #64748b; }
.cd-sum b { font-size: 17px; color: #0e2a33; }
.cd-sum .due b { color: #b45309; } .cd-sum .ok b { color: #15803d; }
.cd-sec { border-top: 1px dashed rgba(148,163,184,.35); padding-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.cd-sec > b { font-size: 14px; }
.cd-sec p { margin: 0; }
.cd-dealdocs { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 3px; }
@media (max-width: 700px) { .cd-sum { grid-template-columns: 1fr 1fr; } }
.cd-items td select { font: inherit; padding: 6px; border-radius: 8px; border: 1px solid rgba(148,163,184,.4); background: #fff; }
.cd-items tr.cd-sub td:nth-child(3) input { border-style: dashed; }
.cd-addlines { gap: 6px; flex-wrap: wrap; }
.cd-bills { width: 100%; border-collapse: collapse; font-size: 13px; background: #fff; border-radius: 10px; overflow: hidden; }
.cd-bills th { text-align: left; background: #eef6fa; padding: 7px 8px; font-weight: 700; color: #334155; }
.cd-bills td { padding: 7px 8px; border-top: 1px solid #e2e8f0; vertical-align: top; }
.cd-bills td small { display: block; color: #64748b; font-size: 11.5px; margin-top: 2px; }
.cd-bills td .cd-chip { display: inline-block; margin-top: 3px; }
.cd-bills td small.cd-chip { white-space: nowrap; }
.cd-camprow td { background: #f8fbfd; }
.cd-campform { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px 16px; padding: 10px 4px; align-items: end; }
.cd-campform label { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; font-weight: 600; color: #475569; }
.cd-campform input, .cd-campform select { font: inherit; font-weight: 400; font-size: 13.5px; padding: 9px 11px; border: 1px solid #cbd5e1; border-radius: 10px; background: #fff; }
.cd-campbtns { display: flex; gap: 8px; }
.cd-bills tfoot td { background: #f8fafc; }
.cd-billact { white-space: nowrap; text-align: right; }
.cd-billact .btn { margin-left: 4px; }
.cd-payrow { border-top: 1px dashed rgba(148,163,184,.3); padding-top: 4px; }
.cd-payrow p { margin: 3px 0; }
.cd-warn { color: #92400e; }
.cd-payform { display: flex; flex-direction: column; gap: 10px; }
.cd-tds { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.cd-tds-top { gap: 16px; flex-wrap: wrap; }
.cd-tds-top input { width: 64px; padding: 5px 7px; border-radius: 8px; border: 1px solid rgba(148,163,184,.4); font: inherit; margin: 0 4px; }
.cd-tds-table td input { max-width: 80px; }
.cd-totals { display: flex; gap: 18px; justify-content: flex-end; align-items: baseline; flex-wrap: wrap; }
.cd-totals b { font-size: 15px; }
.cd-mail { border-top: 1px dashed rgba(148,163,184,.4); padding-top: 12px; }
.cd-bottom { justify-content: flex-end; border-top: 1px solid #eef2f6; padding-top: 12px; }
.cd-send { background: linear-gradient(150deg, #34d399, #16a34a); border-color: transparent; }
@media (max-width: 900px) { .cd-split { grid-template-columns: 1fr; } .cd-fields { max-height: none; } .cd-grid { grid-template-columns: 1fr; } }
`;
