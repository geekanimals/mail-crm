'use client';
// Add a company by hand: a client that came from outside (referral, call, event …) with everything the normal
// flow has — details, Bill To, people, team — straight as an account or at any other stage.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { LuPlus, LuTrash2, LuX } from 'react-icons/lu';
import { STAGES } from '@/components/CompanyDetails';
import { api, notify } from '@/lib/api';

const PERSON = { name: '', email: '', phone: '', title: '', linkedin: '' };
const START = { name: '', stage: 'account', source: 'Outside lead', website: '', industry: '', location: '', linkedin: '', notes: '', billing: { legalName: '', address: '', gst: '' }, team: [], people: [{ ...PERSON }] };

export default function AddCompany({ onClose, onSaved, stage = 'account' }) {
  const [f, setF] = useState({ ...START, stage }); // New + → Lead starts as a cold lead, → Account as an account
  const [team, setTeam] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/api/companies/team').then((r) => setTeam(r.team || [])).catch(() => {});
  }, []);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const bill = (k) => (e) => setF({ ...f, billing: { ...f.billing, [k]: k === 'gst' ? e.target.value.toUpperCase() : e.target.value } });
  const person = (i, k) => (e) => setF({ ...f, people: f.people.map((p, j) => (j === i ? { ...p, [k]: e.target.value } : p)) });

  const save = async (e) => {
    e.preventDefault();
    const people = f.people.filter((p) => p.name.trim() || p.email.trim());
    const bad = people.find((p) => p.email.trim() && !/^\S+@\S+\.\S+$/.test(p.email.trim()));
    if (bad) return notify(`Check the email of ${bad.name || 'a person'}`, 'error');
    setBusy(true);
    try {
      const { people: _p, ...body } = f;
      const c = await api('/api/companies', { method: 'POST', body });
      const failed = [];
      for (const p of people) {
        try {
          await api(`/api/companies/${c._id}/members`, { method: 'POST', body: p });
        } catch (err) {
          failed.push(`${p.name || p.email}: ${err.message}`);
        }
      }
      notify(failed.length ? `${c.name} added. Not added: ${failed.join('; ')}` : `${c.name} added${people.length ? ` with ${people.length} ${people.length === 1 ? 'person' : 'people'}` : ''}`, failed.length ? 'error' : undefined);
      onSaved(c);
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="ac-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <style>{css}</style>
      <form className="ac-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="ac-head">
          <div>
            <h3>Add a company</h3>
            <p className="small muted">For a client that came from outside (referral, call, event…). It gets the same page as every other company: agreement, bills, payments, people, team and tasks.</p>
          </div>
          <button type="button" className="ac-x" onClick={onClose} aria-label="Close"><LuX /></button>
        </div>

        <b className="ac-sec">Company</b>
        <div className="ac-grid">
          <label className="field">Company / brand name *<input required autoFocus value={f.name} onChange={set('name')} placeholder="e.g. Fit.Zone" /></label>
          <label className="field">Stage
            <select value={f.stage} onChange={set('stage')}>
              {STAGES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="field">Where did they come from?<input value={f.source} onChange={set('source')} placeholder="Referral, call, event …" /></label>
          <label className="field">Industry<input value={f.industry} onChange={set('industry')} placeholder="Wellness and Fitness Services" /></label>
          <label className="field">Location<input value={f.location} onChange={set('location')} placeholder="Bengaluru" /></label>
          <label className="field">Website<input value={f.website} onChange={set('website')} placeholder="https://brand.com" /></label>
          <label className="field ac-wide">Company LinkedIn<input value={f.linkedin} onChange={set('linkedin')} placeholder="linkedin.com/company/…" /></label>
        </div>
        {f.stage === 'account' && <p className="small ac-note">Added straight as an account, with its deal. Add the signed agreement and the bills on its page.</p>}
        {f.stage === 'opportunity' && <p className="small ac-note">As an Opportunity it goes through agreement → estimate → advance → Convert to account, like the others.</p>}

        <b className="ac-sec">Billing (Bill To)</b>
        <div className="ac-grid">
          <label className="field">Name on the bill (legal name)<input value={f.billing.legalName} onChange={bill('legalName')} placeholder={f.name || 'Brand Pvt Ltd'} /></label>
          <label className="field">GST number<input value={f.billing.gst} onChange={bill('gst')} placeholder="29ABCDE1234F1Z5" /></label>
          <label className="field ac-wide">Billing address<textarea rows={3} value={f.billing.address} onChange={bill('address')} placeholder="Street, area, city – PIN" /></label>
        </div>

        <b className="ac-sec">People</b>
        {f.people.map((p, i) => (
          <div key={i} className="ac-person">
            <input value={p.name} onChange={person(i, 'name')} placeholder="Name" />
            <input type="email" value={p.email} onChange={person(i, 'email')} placeholder="Email" />
            <input value={p.phone} onChange={person(i, 'phone')} placeholder="Phone" />
            <input value={p.title} onChange={person(i, 'title')} placeholder="Designation" />
            <input value={p.linkedin} onChange={person(i, 'linkedin')} placeholder="LinkedIn profile" />
            <button type="button" className="ac-del" title="Remove" onClick={() => setF({ ...f, people: f.people.filter((_x, j) => j !== i) })}><LuTrash2 /></button>
          </div>
        ))}
        <button type="button" className="btn ghost sm ac-add" onClick={() => setF({ ...f, people: [...f.people, { ...PERSON }] })}><LuPlus /> Add a person</button>

        {team.length > 0 && (
          <>
            <b className="ac-sec">Team on this account</b>
            <div className="ac-team">
              {team.map((m) => (
                <label key={m} className={`ac-chip ${f.team.includes(m) ? 'on' : ''}`}>
                  <input type="checkbox" checked={f.team.includes(m)} onChange={(e) => setF({ ...f, team: e.target.checked ? [...f.team, m] : f.team.filter((x) => x !== m) })} /> {m}
                </label>
              ))}
            </div>
          </>
        )}

        <label className="field">Notes<textarea rows={3} value={f.notes} onChange={set('notes')} placeholder="What they need, who referred them …" /></label>

        <div className="ac-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !f.name.trim()}>{busy ? 'Saving…' : 'Add company'}</button>
        </div>
      </form>
    </div>,
    document.body
  );
}

const css = `
.ac-overlay { position: fixed; inset: 0; background: rgba(15,23,42,.45); z-index: 100; display: grid; place-items: start center; overflow-y: auto; padding: 32px 16px; }
.ac-modal { background: #fff; border-radius: 20px; padding: 22px; width: 860px; max-width: 100%; box-shadow: 0 20px 60px rgba(30,41,99,.25); display: flex; flex-direction: column; gap: 12px; color: #0e2a33; }
.ac-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.ac-head h3 { margin: 0 0 4px; font-size: 19px; }
.ac-head p { margin: 0; }
.ac-x { border: 0; background: #f1f5f9; border-radius: 50%; width: 32px; height: 32px; display: grid; place-items: center; cursor: pointer; flex: none; }
.ac-sec { font-size: 12px; letter-spacing: .06em; text-transform: uppercase; color: #64748b; margin-top: 6px; padding-top: 10px; border-top: 1px solid #eef2f6; }
.ac-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); gap: 10px; }
.ac-wide { grid-column: 1 / -1; }
.ac-note { margin: 0; background: #ecfeff; color: #0e7490; padding: 8px 12px; border-radius: 10px; }
.ac-person { display: grid; grid-template-columns: 1.1fr 1.4fr 1fr 1fr 1.2fr auto; gap: 8px; align-items: center; }
.ac-person input { min-width: 0; }
.ac-del { border: 0; background: none; color: #dc2626; cursor: pointer; padding: 6px; font-size: 16px; }
.ac-add { align-self: flex-start; }
.ac-team { display: flex; flex-wrap: wrap; gap: 8px; }
.ac-chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 99px; border: 1px solid #e2e8f0; font-size: 13px; cursor: pointer; }
.ac-chip.on { background: #e0f7fc; border-color: #67cde3; color: #0e7490; font-weight: 600; }
.ac-foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 10px; border-top: 1px solid #eef2f6; }
@media (max-width: 760px) { .ac-person { grid-template-columns: 1fr 1fr; padding: 10px; border: 1px solid #eef2f6; border-radius: 12px; } }
`;
