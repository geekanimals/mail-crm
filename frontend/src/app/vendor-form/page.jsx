'use client';
// A vendor's joining form: the link in their joining email (/vendor-form?t=…). No login. What it asks is set by the
// admin in Vendors → Email & form templates. They can open it again later and correct their details.
import { useEffect, useState } from 'react';
import { LuCheck, LuPaperclip, LuX } from 'react-icons/lu';
import { api } from '@/lib/api';

const LOGO = process.env.NEXT_PUBLIC_LOGO_URL || '/fav.png';
const toBase64 = (file) =>
  new Promise((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = bad;
    r.readAsDataURL(file);
  });

export default function VendorForm() {
  const [token, setToken] = useState('');
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [vals, setVals] = useState({});
  const [who, setWho] = useState({ company: '', phone: '', email: '' });
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState('');
  const [thanks, setThanks] = useState('');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('t') || '';
    (t ? api(`/api/public/vendor-form/${t}`) : Promise.reject(new Error('This link is not complete. Please open the link from your email again.')))
      .then((r) => {
        setToken(t);
        setD(r);
        setVals(r.details || {});
        setWho({ company: r.company, phone: r.phone, email: r.email });
        setFiles(r.uploaded || []);
      })
      .catch((e) => setError(e.message));
  }, []);
  const upload = async (e) => {
    const list = [...(e.target.files || [])];
    e.target.value = '';
    setError('');
    for (const f of list) {
      if (f.size > 10 * 1024 * 1024) { setError(`${f.name} is bigger than 10 MB`); continue; }
      setBusy('file');
      try {
        const r = await api(`/api/public/vendor-form/${token}/file`, { method: 'POST', body: { name: f.name, type: f.type, data: await toBase64(f) } });
        setFiles(r.uploaded);
      } catch (err) {
        setError(err.message);
      }
      setBusy('');
    }
  };
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy('send');
    try {
      const r = await api(`/api/public/vendor-form/${token}`, { method: 'POST', body: { details: vals, ...who } });
      setThanks(r.thanks);
    } catch (err) {
      setError(err.message);
    }
    setBusy('');
  };
  return (
    <div className="vf">
      <style>{css}</style>
      <div className="vf-card">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={LOGO} alt="Geek" className="vf-logo" />
        {thanks ? (
          <>
            <span className="vf-ok"><LuCheck /></span>
            <h1>Details sent</h1>
            <p>{thanks}</p>
          </>
        ) : !d ? (
          error ? <><h1>Vendor details</h1><p className="vf-err">{error}</p></> : <p>Loading…</p>
        ) : (
          <form onSubmit={submit}>
            <h1>Hi {d.name.split(' ')[0]}, welcome to Geek</h1>
            {d.intro && <p>{d.intro}</p>}
            {d.done && <p className="vf-note">You have sent your details already. You can correct them below and send again.</p>}
            <div className="vf-grid">
              <label>Shop / business<input value={who.company} onChange={(e) => setWho({ ...who, company: e.target.value })} /></label>
              <label>Phone<input value={who.phone} onChange={(e) => setWho({ ...who, phone: e.target.value })} /></label>
              <label className="vf-wide">Email<input type="email" value={who.email} onChange={(e) => setWho({ ...who, email: e.target.value })} /></label>
              {d.fields.map((f) => (
                <label key={f.k} className={f.long ? 'vf-wide' : ''}>
                  {f.label}{f.req ? ' *' : ''}
                  {f.long
                    ? <textarea rows={3} required={f.req} value={vals[f.k] || ''} onChange={(e) => setVals({ ...vals, [f.k]: e.target.value })} />
                    : <input required={f.req} value={vals[f.k] || ''} onChange={(e) => setVals({ ...vals, [f.k]: e.target.value })} />}
                </label>
              ))}
            </div>
            {d.files && (
              <div className="vf-files">
                <span>{d.filesLabel}</span>
                {files.map((f) => <small key={f.id}><LuPaperclip /> {f.name}</small>)}
                <label className="vf-pick">
                  <input type="file" multiple hidden onChange={upload} accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip" />
                  {busy === 'file' ? 'Uploading…' : '+ Add a file'}
                </label>
              </div>
            )}
            {error && <p className="vf-err"><LuX /> {error}</p>}
            <button className="vf-btn" disabled={!!busy}>{busy === 'send' ? 'Sending…' : 'Send my details'}</button>
          </form>
        )}
      </div>
    </div>
  );
}

const css = `
.vf { min-height: 100vh; display: grid; place-items: center; padding: 28px 18px; background: linear-gradient(135deg, #e0f7fb 0%, #f8fafc 55%, #eef2ff 100%); font-family: Inter, system-ui, -apple-system, Segoe UI, sans-serif; color: #0f172a; }
.vf-card { width: 100%; max-width: 640px; background: #fff; border-radius: 24px; padding: 36px 34px; box-shadow: 0 20px 50px rgba(15,23,42,.08); display: flex; flex-direction: column; gap: 14px; }
.vf-card form { display: flex; flex-direction: column; gap: 16px; }
.vf-logo { width: 48px; height: 48px; object-fit: contain; }
.vf h1 { margin: 4px 0 0; font-size: 24px; }
.vf p { margin: 0; color: #475569; line-height: 1.55; font-size: 14.5px; }
.vf-note { background: #f0f9ff; border-radius: 10px; padding: 10px 12px; }
.vf-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.vf-wide { grid-column: 1 / -1; }
.vf label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: #475569; }
.vf input, .vf textarea { font: inherit; font-size: 15px; padding: 11px 13px; border-radius: 12px; border: 1px solid rgba(148,163,184,.45); outline: none; width: 100%; box-sizing: border-box; resize: vertical; }
.vf input:focus, .vf textarea:focus { border-color: #32c1df; box-shadow: 0 0 0 3px rgba(50,193,223,.18); }
.vf-files { display: grid; gap: 8px; font-size: 13px; color: #475569; background: #f8fafc; border-radius: 14px; padding: 14px; }
.vf-files small { display: inline-flex; gap: 6px; align-items: center; color: #0b87a5; font-size: 13.5px; }
.vf-pick { cursor: pointer; color: #0b87a5 !important; font-weight: 600; font-size: 14px !important; }
.vf-btn { border: 0; border-radius: 12px; padding: 13px 16px; background: #0b87a5; color: #fff; font: inherit; font-weight: 600; font-size: 15px; cursor: pointer; }
.vf-btn:disabled { opacity: .6; }
.vf-err { background: #fef2f2; color: #b91c1c !important; border-radius: 10px; padding: 9px 12px; font-size: 13.5px; display: flex; gap: 6px; align-items: center; }
.vf-ok { width: 52px; height: 52px; border-radius: 99px; background: #dcfce7; color: #15803d; display: grid; place-items: center; font-size: 26px; }
@media (max-width: 560px) { .vf-grid { grid-template-columns: 1fr; } .vf-card { padding: 26px 20px; } }
`;
