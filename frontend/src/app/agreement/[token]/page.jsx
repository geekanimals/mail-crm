'use client';
// The client's "Review & accept" page (no login): read the agreement, download the PDF, accept it or ask for changes,
// and share the GST details for the estimate (#gst: upload the certificate and / or type them in).
import { use, useCallback, useEffect, useState } from 'react';
import { API_URL } from '@/lib/api';

const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
async function call(path, body) {
  const res = await fetch(`${API_URL}/api/public/agreement/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || 'Something went wrong. Please try again.');
  return data;
}

export default function AgreementPage({ params }) {
  const { token } = use(params);
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState(''); // '' | 'accept' | 'changes'
  const [form, setForm] = useState({ name: '', designation: '', email: '', agree: false, text: '' });
  const [busy, setBusy] = useState(false);
  const [doneMsg, setDoneMsg] = useState('');
  const load = useCallback(() => call(token).then(setD).catch((e) => setErr(e.message)), [token]);
  useEffect(() => {
    load();
  }, [load]);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      if (mode === 'accept') {
        const r = await call(`${token}/accept`, { name: form.name, designation: form.designation, email: form.email, agree: form.agree });
        setDoneMsg(`Thank you. The agreement is accepted.${r.emailed ? ' A copy has been emailed to you.' : ''} You can download the accepted copy with “Download PDF”.`);
      } else {
        await call(`${token}/changes`, { name: form.name, text: form.text });
        setDoneMsg('Thank you. Your changes have been sent to Geek Creative Agency. You will get a revised agreement by email.');
      }
      setMode('');
      await load();
    } catch (x) {
      setErr(x.message);
    }
    setBusy(false);
  };

  return (
    <main className="ag">
      <style>{css}</style>
      <header className="ag-top">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="Geek" className="ag-logo" />
        <span>Geek Creative Agency</span>
      </header>
      {!d && !err && <p className="ag-muted">Loading…</p>}
      {!d && err && <div className="ag-card"><h1>This link does not work</h1><p>{err}</p></div>}
      {d && (
        <>
          <div className="ag-card ag-head">
            <div>
              <h1>Agreement – Geek x {d.brand}</h1>
              <p className="ag-muted">For {d.clientName}{d.version > 1 ? ` · version ${d.version}` : ''}{d.sentAt ? ` · sent ${when(d.sentAt)}` : ''}</p>
            </div>
            <a className="ag-btn ghost" href={`${API_URL}/api/public/agreement/${token}/pdf`}>Download PDF</a>
          </div>
          {doneMsg && <div className="ag-card ag-ok">{doneMsg}</div>}
          {d.status === 'accepted' && d.accepted && <div className="ag-card ag-ok">Accepted by <b>{d.accepted.name}</b>{d.accepted.designation ? `, ${d.accepted.designation}` : ''} on {when(d.accepted.at)}.</div>}
          {d.status === 'replaced' && <div className="ag-card ag-warn">A newer version of this agreement was sent. Please use the link in the latest email.</div>}
          {d.status === 'changes' && !doneMsg && <div className="ag-card ag-warn">You asked for changes. Geek Creative Agency will send a revised agreement.</div>}

          <article className="ag-card ag-doc" dangerouslySetInnerHTML={{ __html: d.html }} />

          {d.status !== 'replaced' && <GstForm token={token} saved={d.gst} clientName={d.clientName} onSaved={load} />}

          {d.status === 'sent' && !mode && (
            <div className="ag-card ag-actions">
              <p>Please read the agreement. If everything is right, accept it. If something should change, tell us.</p>
              <div className="ag-row">
                <button className="ag-btn" onClick={() => setMode('accept')}>Accept the agreement</button>
                <button className="ag-btn ghost" onClick={() => setMode('changes')}>Request changes</button>
              </div>
            </div>
          )}
          {(d.status === 'sent' || (d.status === 'changes' && mode === 'changes')) && mode && (
            <form className="ag-card ag-form" onSubmit={submit}>
              <h2>{mode === 'accept' ? 'Accept the agreement' : 'Request changes'}</h2>
              <label>Your full name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              {mode === 'accept' ? (
                <>
                  <label>Designation<input required value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} placeholder="e.g. Marketing Head" /></label>
                  <label>Email (for your copy)<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
                  <label className="ag-check"><input type="checkbox" checked={form.agree} onChange={(e) => setForm({ ...form, agree: e.target.checked })} /> I have read the agreement and I accept it on behalf of {d.clientName}.</label>
                  <p className="ag-muted ag-small">Your name, designation and the time are recorded as your acceptance and written on the agreement.</p>
                </>
              ) : (
                <label>What should change?<textarea required rows={5} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} /></label>
              )}
              {err && <p className="ag-err">{err}</p>}
              <div className="ag-row">
                <button className="ag-btn" disabled={busy || (mode === 'accept' && !form.agree)}>{busy ? 'Please wait…' : mode === 'accept' ? 'Accept' : 'Send the changes'}</button>
                <button type="button" className="ag-btn ghost" onClick={() => setMode('')}>Back</button>
              </div>
            </form>
          )}
        </>
      )}
      <footer className="ag-muted ag-small">Geek Online Ventures Pvt. Ltd. · geekcreativeagency.com</footer>
    </main>
  );
}

const toBase64 = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Could not read the file'));
    r.readAsDataURL(file);
  });

/** GST details for the estimate: certificate (PDF / photo) and / or GST number, legal name, billing address */
function GstForm({ token, saved, clientName, onSaved }) {
  const [open, setOpen] = useState(false);
  const [g, setG] = useState({ gstin: saved?.gstin || '', legalName: saved?.legalName || clientName || '', address: saved?.address || '', noGst: Boolean(saved?.noGst), name: '' });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  useEffect(() => {
    if (typeof window === 'undefined' || window.location.hash !== '#gst') return;
    // the "Share GST details" link of the email: open the form and bring it into view (below a long agreement)
    Promise.resolve().then(() => setOpen(true));
    const t = setTimeout(() => document.getElementById('gst')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400);
    return () => clearTimeout(t);
  }, []);
  const send = async (e) => {
    e.preventDefault();
    setErr('');
    if (file && file.size > 5 * 1024 * 1024) return setErr('The file is bigger than 5 MB');
    if (!g.noGst && !file && !g.gstin.trim() && !saved?.file) return setErr('Please upload the GST certificate or type the GST number.');
    setBusy(true);
    try {
      const body = { ...g, ...(file ? { file: { name: file.name, type: file.type, data: await toBase64(file) } } : {}) };
      await call(`${token}/gst`, body);
      setOk('Thank you. Your GST details have been sent to Geek Creative Agency.');
      setFile(null);
      setOpen(false);
      await onSaved();
    } catch (x) {
      setErr(x.message);
    }
    setBusy(false);
  };
  return (
    <section id="gst" className="ag-card ag-form">
      <h2>GST details for the estimate</h2>
      {ok && <p className="ag-okline">{ok}</p>}
      {saved && !open && (
        <p className="ag-muted">
          Shared on {when(saved.at)}: {saved.noGst ? 'no GST number' : [saved.gstin && `GST ${saved.gstin}`, saved.file && 'GST certificate'].filter(Boolean).join(' · ')}
          {saved.legalName ? ` · ${saved.legalName}` : ''}
        </p>
      )}
      {!open ? (
        <div className="ag-row">
          <p className="ag-muted" style={{ margin: 0, flex: '1 1 260px' }}>{saved ? 'Something wrong? You can send them again.' : 'Upload your GST certificate, or type the GST number, legal name and billing address. We put them on the estimate.'}</p>
          <button type="button" className="ag-btn ghost" onClick={() => setOpen(true)}>{saved ? 'Change GST details' : 'Share GST details'}</button>
        </div>
      ) : (
        <form onSubmit={send} className="ag-form">
          <label className="ag-check"><input type="checkbox" checked={g.noGst} onChange={(e) => setG({ ...g, noGst: e.target.checked })} /> We don&apos;t have a GST number</label>
          {!g.noGst && (
            <>
              <label>GST certificate (PDF or photo, up to 5 MB)<input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} /></label>
              {saved?.file && !file && <p className="ag-muted ag-small" style={{ margin: 0 }}>A certificate is already shared. Choose a file only to replace it.</p>}
              <p className="ag-muted ag-small" style={{ margin: 0 }}>Or type the details:</p>
              <label>GST number<input value={g.gstin} maxLength={15} onChange={(e) => setG({ ...g, gstin: e.target.value.toUpperCase() })} placeholder="29ABCDE1234F1Z5" /></label>
            </>
          )}
          <label>Legal name (as on the bill)<input value={g.legalName} onChange={(e) => setG({ ...g, legalName: e.target.value })} placeholder="Company Pvt Ltd" /></label>
          <label>Billing address<textarea rows={3} value={g.address} onChange={(e) => setG({ ...g, address: e.target.value })} placeholder="Street, area, city – PIN" /></label>
          <label>Your name<input value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} /></label>
          {err && <p className="ag-err">{err}</p>}
          <div className="ag-row">
            <button className="ag-btn" disabled={busy}>{busy ? 'Sending…' : 'Send GST details'}</button>
            <button type="button" className="ag-btn ghost" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}

const css = `
.ag-okline { margin: 0; background: #ecfdf3; color: #14532d; padding: 10px 12px; border-radius: 10px; }
.ag-form input[type=file] { padding: 8px; background: #f8fafc; }
body { background: #eef3f7; margin: 0; }
.ag { max-width: 860px; margin: 0 auto; padding: 24px 16px 40px; font-family: Arial, Helvetica, sans-serif; color: #1f2328; display: flex; flex-direction: column; gap: 14px; }
.ag-top { display: flex; align-items: center; gap: 10px; font-weight: 700; color: #475569; }
.ag-logo { height: 28px; width: auto; }
.ag-card { background: #fff; border-radius: 16px; padding: 20px 22px; box-shadow: 0 8px 30px rgba(30,41,99,.06); }
.ag-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.ag-head h1 { margin: 0; font-size: 20px; }
.ag-head p { margin: 4px 0 0; }
.ag-muted { color: #64748b; }
.ag-small { font-size: 12.5px; }
.ag-ok { background: #ecfdf3; border: 1px solid #86efac; color: #14532d; }
.ag-warn { background: #fffbeb; border: 1px solid #fcd34d; color: #78350f; }
.ag-doc { font-size: 14.5px; line-height: 1.65; padding: 32px 40px; }
.ag-doc h1 { text-align: center; font-size: 22px; margin: 0 0 16px; }
.ag-doc h2 { font-size: 16px; margin: 20px 0 6px; }
.ag-doc p { margin: 0 0 12px; text-align: justify; }
.ag-actions p { margin: 0 0 12px; }
.ag-row { display: flex; gap: 10px; flex-wrap: wrap; }
.ag-btn { border: 0; background: #13aee6; color: #fff; font: inherit; font-weight: 700; padding: 11px 20px; border-radius: 10px; cursor: pointer; text-decoration: none; display: inline-block; }
.ag-btn:disabled { opacity: .55; cursor: default; }
.ag-btn.ghost { background: #fff; color: #0b87a5; border: 1px solid rgba(19,174,230,.45); }
.ag-form { display: flex; flex-direction: column; gap: 12px; }
.ag-form h2 { margin: 0; font-size: 17px; }
.ag-form label { display: flex; flex-direction: column; gap: 5px; font-size: 13.5px; font-weight: 600; color: #334155; }
.ag-form input, .ag-form textarea { font: inherit; font-weight: 400; padding: 10px 12px; border-radius: 10px; border: 1px solid #cbd5e1; }
.ag-form .ag-check { flex-direction: row; align-items: flex-start; gap: 8px; font-weight: 400; }
.ag-check input { margin-top: 3px; }
.ag-err { color: #b91c1c; margin: 0; }
footer { text-align: center; }
@media (max-width: 600px) { .ag-doc { padding: 20px 18px; } }
`;
