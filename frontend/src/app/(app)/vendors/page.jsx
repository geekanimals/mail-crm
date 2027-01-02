'use client';
// Vendors (admin): the people and shops Geek works with (printer, courier / parcel …). Added here by hand, or from the
// website's partner form. A joining email sends the vendor a link to their form; what the email says and what the form
// asks are set in "Email & form templates". ?new=1 (New + → Vendor) opens the Add vendor form.
import { useCallback, useEffect, useState } from 'react';
import { LuMail, LuPencil, LuPlus, LuSettings2, LuTrash2, LuX } from 'react-icons/lu';
import { api, date, notify, setUrlParams } from '@/lib/api';
import { ConfirmDialog, FileList } from '@/lib/hr';
import WebsiteForms from '@/lib/website-forms';

const EMPTY = { name: '', company: '', category: '', phone: '', email: '', notes: '', invite: true };
const STATUS = { added: ['Added', 'st-added'], invited: ['Email sent', 'st-invited'], joined: ['Details filled', 'st-joined'] };

export default function VendorsPage() {
  const [view, setViewState] = useState(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'website' ? 'website' : 'ours'));
  const setView = (v) => {
    setViewState(v);
    setUrlParams({ tab: v === 'website' ? 'website' : '' });
  };
  const [d, setD] = useState(null);
  const [form, setForm] = useState(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('new') === '1' ? EMPTY : null));
  const [open, setOpen] = useState(null); // the vendor whose details are open
  const [mail, setMail] = useState(null); // { vendor, to, subject, text }: the joining email before it goes
  const [tpl, setTpl] = useState(false);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('/api/vendors').then(setD).catch((e) => notify(e.message, 'error')), []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (form || typeof window === 'undefined') return;
    if (window.location.search.includes('new=1')) setUrlParams({ new: '' });
  }, [form]);

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const v = form._id ? await api(`/api/vendors/${form._id}`, { method: 'PUT', body: form }) : await api('/api/vendors', { method: 'POST', body: form });
      notify(form._id ? 'Saved' : form.invite && form.email ? `Vendor added · joining email sent to ${form.email}` : 'Vendor added');
      setForm(null);
      if (open?._id === v._id) setOpen(v);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  const openMail = async (v) => {
    try {
      setMail({ vendor: v, ...(await api(`/api/vendors/${v._id}/invite`)) });
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const sendMail = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const v = await api(`/api/vendors/${mail.vendor._id}/invite`, { method: 'POST', body: { subject: mail.subject, text: mail.text } });
      notify(`Joining email sent to ${mail.to}`);
      setMail(null);
      if (open?._id === v._id) setOpen(v);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  const remove = (v) => setAsk({
    title: `Delete ${v.company || v.name}?`, text: 'Their details and the files they sent are removed from the vendor list.', confirm: 'Delete', danger: true,
    run: async () => {
      await api(`/api/vendors/${v._id}`, { method: 'DELETE' });
      notify('Vendor deleted');
      setOpen(null);
      load();
    },
  });

  const list = d?.vendors || [];
  return (
    <>
      <style>{css}</style>
      <div className="page-title">
        <div>
          <h1>Vendors</h1>
          <p>Printers, couriers and everyone else Geek works with.</p>
        </div>
        <div className="row">
          <button className="btn ghost" onClick={() => setTpl(true)}><LuSettings2 /> Email &amp; form templates</button>
          <button className="btn" onClick={() => setForm(EMPTY)}><LuPlus /> Add vendor</button>
        </div>
      </div>
      <div className="vd-sub">
        <button className={view === 'ours' ? 'on' : ''} onClick={() => setView('ours')}>Our vendors{list.length ? ` (${list.length})` : ''}</button>
        <button className={view === 'website' ? 'on' : ''} onClick={() => setView('website')}>From the website</button>
      </div>

      {view === 'website' ? <WebsiteForms form="vendor" bare /> : (
        <div className="card">
          {!d ? <p className="muted">Loading…</p> : !list.length ? (
            <div className="vd-empty">
              <b>No vendors yet</b>
              <p className="muted">Add a printer, courier or anyone you work with. They get an email with a form for their details.</p>
              <button className="btn" onClick={() => setForm(EMPTY)}><LuPlus /> Add vendor</button>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Vendor</th><th>What they do</th><th>Phone</th><th>Email</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {list.map((v) => (
                    <tr key={v._id}>
                      <td><button className="vd-name" onClick={() => setOpen(v)}><b>{v.company || v.name}</b>{v.company && <small>{v.name}</small>}</button></td>
                      <td>{v.category || '—'}</td>
                      <td>{v.phone || '—'}</td>
                      <td>{v.email || '—'}</td>
                      <td><span className={`vd-st ${STATUS[v.status][1]}`}>{STATUS[v.status][0]}</span></td>
                      <td className="vd-act">
                        {v.email && v.status !== 'joined' && <button className="btn ghost sm" onClick={() => openMail(v)}><LuMail /> {v.status === 'invited' ? 'Send again' : 'Send joining email'}</button>}
                        <button className="btn ghost sm" onClick={() => setOpen(v)}>Open</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {open && (
        <div className="vd-ov" onClick={() => setOpen(null)}>
          <div className="vd-panel" onClick={(e) => e.stopPropagation()}>
            <div className="vd-panel-head">
              <div>
                <h2>{open.company || open.name}</h2>
                <p className="muted">{[open.company && open.name, open.category].filter(Boolean).join(' · ')}</p>
              </div>
              <button className="vd-x" onClick={() => setOpen(null)} aria-label="Close"><LuX /></button>
            </div>
            <span className={`vd-st ${STATUS[open.status][1]}`}>{STATUS[open.status][0]}{open.joinedAt ? ` · ${date(open.joinedAt)}` : open.invitedAt ? ` · ${date(open.invitedAt)}` : ''}</span>
            <dl className="vd-dl">
              <dt>Phone</dt><dd>{open.phone || '—'}</dd>
              <dt>Email</dt><dd>{open.email || '—'}</dd>
              {open.notes && <><dt>Notes</dt><dd>{open.notes}</dd></>}
            </dl>
            <h3>Their details</h3>
            {Object.keys(open.details || {}).length ? (
              <dl className="vd-dl">
                {(tplFields(d) || []).filter((f) => open.details[f.k]).map((f) => <div key={f.k} className="vd-pair"><dt>{f.label}</dt><dd>{open.details[f.k]}</dd></div>)}
                {Object.entries(open.details).filter(([k]) => !(tplFields(d) || []).some((f) => f.k === k)).map(([k, val]) => <div key={k} className="vd-pair"><dt>{k}</dt><dd>{val}</dd></div>)}
              </dl>
            ) : <p className="muted">{open.status === 'invited' ? 'The form is sent — waiting for them to fill it in.' : 'Not filled in yet. Send the joining email to ask for them.'}</p>}
            {open.files?.length > 0 && <><h3>Documents</h3><FileList files={open.files} /></>}
            {open.link && <p className="muted small">Their form: <a href={open.link} target="_blank" rel="noreferrer">open the link</a></p>}
            <div className="row vd-panel-foot">
              {open.email && <button className="btn" onClick={() => openMail(open)}><LuMail /> {open.status === 'added' ? 'Send joining email' : 'Send again'}</button>}
              <button className="btn ghost" onClick={() => setForm({ ...EMPTY, ...open, invite: false })}><LuPencil /> Edit</button>
              <button className="btn ghost vd-del" onClick={() => remove(open)}><LuTrash2 /> Delete</button>
            </div>
          </div>
        </div>
      )}

      {form && (
        <div className="vd-ov vd-center" onClick={() => setForm(null)}>
          <form className="vd-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h2>{form._id ? 'Edit vendor' : 'Add vendor'}</h2>
            <div className="vd-grid">
              <label className="field">Person&apos;s name *<input required autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Ramesh Kumar" /></label>
              <label className="field">Shop / business<input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} placeholder="e.g. Sai Printers" /></label>
              <label className="field">What they do
                <input list="vd-cats" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Printing, Courier …" />
                <datalist id="vd-cats">{(d?.categories || []).map((c) => <option key={c} value={c} />)}</datalist>
              </label>
              <label className="field">Phone<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="98xxxxxxxx" /></label>
              <label className="field vd-wide">Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="vendor@example.com" /></label>
              <label className="field vd-wide">Notes<textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Rates, how we work with them …" /></label>
            </div>
            {!form._id && (
              <label className="vd-check">
                <input type="checkbox" checked={!!form.invite} onChange={(e) => setForm({ ...form, invite: e.target.checked })} disabled={!form.email} />
                Send the joining email now {form.email ? '' : '(add an email first)'}
              </label>
            )}
            <div className="row">
              <button className="btn" disabled={busy}>{busy ? 'Saving…' : form._id ? 'Save' : 'Add vendor'}</button>
              <button type="button" className="btn ghost" onClick={() => setForm(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}

      {mail && (
        <div className="vd-ov vd-center" onClick={() => setMail(null)}>
          <form className="vd-modal" onClick={(e) => e.stopPropagation()} onSubmit={sendMail}>
            <h2>Joining email</h2>
            <p className="muted small">To {mail.to} · you can change the words for this vendor only.</p>
            <label className="field">Subject<input value={mail.subject} onChange={(e) => setMail({ ...mail, subject: e.target.value })} /></label>
            <label className="field">Message<textarea rows={10} value={mail.text} onChange={(e) => setMail({ ...mail, text: e.target.value })} /></label>
            <div className="row">
              <button className="btn" disabled={busy}><LuMail /> {busy ? 'Sending…' : 'Send'}</button>
              <button type="button" className="btn ghost" onClick={() => setMail(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}

      {tpl && <Templates onClose={() => setTpl(false)} onSaved={load} />}
      <ConfirmDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

const tplFields = (d) => d?.fields;

/** what the joining email says and what the vendor's form asks */
function Templates({ onClose, onSaved }) {
  const [t, setT] = useState(null);
  const [defaults, setDefaults] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/api/vendors/templates').then((r) => { setT(r.templates); setDefaults(r.defaults); }).catch((e) => notify(e.message, 'error'));
  }, []);
  if (!t) return null;
  const setField = (i, v) => setT({ ...t, fields: t.fields.map((f, j) => (j === i ? { ...f, ...v } : f)) });
  const move = (i, by) => {
    const f = [...t.fields];
    const [x] = f.splice(i, 1);
    f.splice(i + by, 0, x);
    setT({ ...t, fields: f });
  };
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/vendors/templates', { method: 'PUT', body: t });
      notify('Templates saved');
      onSaved?.();
      onClose();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <div className="vd-ov vd-center" onClick={onClose}>
      <form className="vd-modal wide" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>Email &amp; form templates</h2>
        <h3>Joining email</h3>
        <p className="muted small">You can use {'{name}'}, {'{company}'}, {'{category}'} and {'{link}'} (the form link, required).</p>
        <label className="field">Subject<input value={t.subject} onChange={(e) => setT({ ...t, subject: e.target.value })} /></label>
        <label className="field">Message<textarea rows={8} value={t.body} onChange={(e) => setT({ ...t, body: e.target.value })} /></label>
        {!t.body.includes('{link}') && <p className="vd-warn">Add {'{link}'} to the message, or the vendor gets no form.</p>}

        <h3>The vendor&apos;s form</h3>
        <label className="field">Line at the top of the form<textarea rows={2} value={t.intro} onChange={(e) => setT({ ...t, intro: e.target.value })} /></label>
        <div className="vd-fields">
          {t.fields.map((f, i) => (
            <div key={i} className="vd-frow">
              <input value={f.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder="Question" />
              <label><input type="checkbox" checked={!!f.req} onChange={(e) => setField(i, { req: e.target.checked })} /> Required</label>
              <label><input type="checkbox" checked={!!f.long} onChange={(e) => setField(i, { long: e.target.checked })} /> Long answer</label>
              <button type="button" className="btn ghost sm" disabled={!i} onClick={() => move(i, -1)} aria-label="Up">↑</button>
              <button type="button" className="btn ghost sm" disabled={i === t.fields.length - 1} onClick={() => move(i, 1)} aria-label="Down">↓</button>
              <button type="button" className="btn ghost sm vd-del" onClick={() => setT({ ...t, fields: t.fields.filter((_, j) => j !== i) })} aria-label="Remove"><LuX /></button>
            </div>
          ))}
          <button type="button" className="btn ghost sm" onClick={() => setT({ ...t, fields: [...t.fields, { label: '', req: false, long: false }] })}><LuPlus /> Add a question</button>
        </div>
        <label className="vd-check"><input type="checkbox" checked={t.files !== false} onChange={(e) => setT({ ...t, files: e.target.checked })} /> Ask for documents</label>
        {t.files !== false && <label className="field">Documents line<input value={t.filesLabel} onChange={(e) => setT({ ...t, filesLabel: e.target.value })} /></label>}
        <label className="field">Message after they send the form<input value={t.thanks} onChange={(e) => setT({ ...t, thanks: e.target.value })} /></label>
        <div className="row">
          <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save templates'}</button>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          {defaults && <button type="button" className="btn ghost" onClick={() => setT(defaults)}>Back to the default</button>}
        </div>
      </form>
    </div>
  );
}

const css = `
.vd-sub { display: inline-flex; width: fit-content; gap: 4px; background: #f1f5f9; border-radius: 12px; padding: 4px; margin-bottom: 16px; }
.vd-sub button { border: 0; background: none; border-radius: 9px; padding: 8px 18px; font: inherit; font-size: 14px; color: #475569; cursor: pointer; }
.vd-sub button.on { background: #fff; color: var(--c-700, #0b87a5); font-weight: 600; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
.vd-empty { text-align: center; padding: 40px 20px; display: grid; gap: 10px; justify-items: center; }
.vd-name { background: none; border: 0; padding: 0; font: inherit; text-align: left; cursor: pointer; color: inherit; display: grid; gap: 2px; }
.vd-name:hover b { color: var(--c-700); text-decoration: underline; }
.vd-name small { color: #64748b; font-size: 12.5px; }
.vd-st { display: inline-block; font-size: 12.5px; font-weight: 600; padding: 3px 10px; border-radius: 99px; }
.st-added { background: #f1f5f9; color: #475569; } .st-invited { background: #fef3c7; color: #b45309; } .st-joined { background: #dcfce7; color: #15803d; }
.vd-act { white-space: nowrap; text-align: right; }
.vd-act .btn { margin-left: 6px; }
.vd-ov { position: fixed; inset: 0; background: rgba(14,42,51,.2); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); z-index: 40; display: flex; justify-content: flex-end; }
.vd-center { align-items: center; justify-content: center; }
.vd-modal { background: #fff; border-radius: 20px; padding: 26px; width: 560px; max-width: calc(100% - 24px); max-height: calc(100vh - 40px); overflow-y: auto; display: grid; gap: 14px; box-shadow: 0 20px 60px rgba(30,41,99,.2); }
.vd-modal.wide { width: 760px; }
.vd-modal h3, .vd-panel h3 { font-size: 12.5px; text-transform: uppercase; letter-spacing: .05em; color: #64748b; margin: 8px 0 0; }
.vd-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.vd-wide { grid-column: 1 / -1; }
.vd-check { display: flex; gap: 8px; align-items: center; font-size: 14px; cursor: pointer; }
.vd-check input { width: auto; }
.vd-warn { color: #b91c1c; font-size: 13px; margin: 0; }
.vd-fields { display: grid; gap: 8px; }
.vd-frow { display: grid; grid-template-columns: 1fr auto auto auto auto auto; gap: 10px; align-items: center; }
.vd-frow label { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; color: #475569; white-space: nowrap; }
.vd-frow label input { width: auto; }
.vd-del:hover { color: #e11d48 !important; }
.vd-panel { background: rgba(255,255,255,.97); width: 520px; max-width: 100%; height: 100%; overflow-y: auto; padding: 26px; display: flex; flex-direction: column; gap: 14px; box-shadow: -20px 0 60px rgba(30,41,99,.15); }
.vd-panel-head { display: flex; justify-content: space-between; gap: 12px; }
.vd-panel-head h2 { margin: 0; }
.vd-panel-head p { margin: 4px 0 0; }
.vd-x { background: none; border: 0; font-size: 20px; cursor: pointer; color: #64748b; height: 32px; }
.vd-dl { display: grid; grid-template-columns: 150px 1fr; gap: 8px 14px; font-size: 14px; margin: 0; background: rgba(248,250,252,.9); border-radius: 14px; padding: 14px 16px; }
.vd-dl dt { color: #64748b; } .vd-dl dd { margin: 0; white-space: pre-line; word-break: break-word; }
.vd-pair { display: contents; }
.vd-panel-foot { margin-top: auto; padding-top: 10px; gap: 8px; flex-wrap: wrap; }
@media (max-width: 640px) { .vd-grid { grid-template-columns: 1fr; } .vd-frow { grid-template-columns: 1fr 1fr; } }
`;
