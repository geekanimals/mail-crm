'use client';
// Joining & Exit → People: HR adds an intern / employee once; the rest runs by itself.
// Onboarding email (employees: with the offer letter) → the Google Form → access email (no password) → exit →
// internship certificate / experience letter → access off after the last day. Every email has a preview and can be
// edited before sending; every letter can be made from the template or uploaded as a ready PDF (kept in R2).
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LuCheck, LuFileText, LuHistory, LuLogOut, LuMail, LuSettings, LuUpload, LuUserMinus, LuUserPlus, LuX } from 'react-icons/lu';
import { API_URL, api, getToken, notify } from '@/lib/api';
import { Avatar, fullDay, openFile, rupees, todayStr } from '@/lib/hr';

const STEPS = [
  ['added', 'Added'],
  ['offer_sent', 'Email sent'],
  ['form_filled', 'Form filled'],
  ['access_sent', 'Working'],
  ['exit_started', 'Leaving'],
  ['left', 'Left'],
];
// people who did not join through this flow get only the steps that really happen to them
const STEPS_TEAM = [['access_sent', 'Working'], ['exit_started', 'Leaving'], ['left', 'Left']];
const STEPS_PAST = [['exit_started', 'Letter to send'], ['left', 'Done']];
const stepsOf = (o) => (o.source === 'past' ? STEPS_PAST : o.source === 'team' ? STEPS_TEAM : STEPS);
const stepAt = (o) => Math.max(0, stepsOf(o).findIndex(([k]) => k === o.stage));
const FILTERS = [
  ['joining', 'Joining', (o) => ['added', 'offer_sent', 'form_filled'].includes(o.stage)],
  ['working', 'Working', (o) => o.stage === 'access_sent'],
  ['leaving', 'Leaving', (o) => o.stage === 'exit_started'],
  ['left', 'Left', (o) => o.stage === 'left'],
  ['all', 'All', () => true],
];
const t12 = (hm = '') => {
  const [h, m] = String(hm).split(':').map(Number);
  return Number.isFinite(h) ? `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` : hm;
};
const payOf = (o) => (o.type === 'intern' ? (o.pay?.paid && o.pay?.amount ? `${rupees(o.pay.amount)} / month` : 'Unpaid') : o.pay?.amount ? `${rupees(o.pay.amount)} / month` : '—');
const bountyRule = (f) => f.type === 'employee' && /market|manage/i.test(`${f.designation || ''} ${f.department || ''}`);

// every pop-up is drawn at page level (above the header and the tracking pill; never inside a glass card or another pop-up).
// Inside the employee portal it keeps the portal's look (its styles hang on .ck-portal).
const Scope = createContext('');
function Pop({ onClose, pdf = false, children }) {
  const scope = useContext(Scope);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className={scope}>
      <div
        className={`hr-overlay jn-ov${pdf ? ' jn-pdf' : ''}`}
        onClick={(e) => {
          e.stopPropagation(); // a pop-up over a pop-up: closing this one never closes the one behind
          if (e.target === e.currentTarget) onClose?.();
        }}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}

/** what HR should do next for this person (one button in the list) */
function nextStep(o) {
  if (!o.addedByHr && o.stage === 'form_filled') return { label: 'Approve access', warn: true };
  if (o.stage === 'added') return { label: 'Send onboarding email' };
  if (o.stage === 'offer_sent') return { label: 'Waiting for the form', wait: true };
  if (o.stage === 'form_filled') return { label: 'Send access', warn: true };
  if (o.stage === 'exit_started') return o.mails?.some((m) => m.kind === 'letter') ? (o.user ? { label: `Access off after ${fullDay(o.exit?.lastDay)}`, wait: true } : { label: `${o.letterName} sent`, wait: true }) : { label: `Send ${o.letterName}` };
  return null;
}

export default function Joinees({ onChanged: tellParent, onOpenChecklist, focus, startAdd = false }) {
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('joining');
  const [adding, setAdding] = useState(!!startAdd); // opened from Employees → "Add joinee", or New + → Employee / Intern ('employee' | 'intern')
  const [openId, setOpenId] = useState(() => focus?.id || null); // opened from the Checklists view: straight to that person's panel
  const [templates, setTemplates] = useState(false);
  const [teamExit, setTeamExit] = useState(false);
  const [past, setPast] = useState(false);
  const root = useRef(null);
  const [scope, setScope] = useState('');
  useEffect(() => {
    if (root.current?.closest('.ck-portal')) setScope('ck-portal');
  }, []);
  const parent = useRef(tellParent);
  useEffect(() => {
    parent.current = tellParent;
  }, [tellParent]);
  const first = useRef(true);
  const load = useCallback(() => {
    if (!first.current) parent.current?.(); // after a change: checklists + the counts at the top follow the flow
    first.current = false;
    return api('/api/hr/onboarding').then(setData).catch((e) => notify(e.message, 'error'));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const list = data?.list || [];
  const shown = list.filter(FILTERS.find((f) => f[0] === filter)[2]);
  const count = (k) => list.filter(FILTERS.find((f) => f[0] === k)[2]).length;
  return (
    <Scope.Provider value={scope}>
    <div className="card jn" ref={root}>
      <style>{css}</style>
      <div className="row hr-toolbar">
        <div className="row jn-actions">
          <button className="btn" onClick={() => setAdding(true)}><LuUserPlus /> Add joinee</button>
          <button className="btn ghost" onClick={() => setTeamExit(true)}><LuUserMinus /> Exit for a team member</button>
          <button className="btn ghost" onClick={() => setPast(true)}><LuHistory /> Past intern / employee</button>
        </div>
        <button className="btn ghost" onClick={() => setTemplates(true)}><LuSettings /> Email & letter templates</button>
      </div>
      <div className="jn-filter">
          <div className="jn-seg">
            {FILTERS.map(([k, l]) => (
              <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}{k !== 'all' && count(k) ? <span>{count(k)}</span> : null}</button>
            ))}
          </div>
      </div>
      {!data ? <p className="muted">Loading…</p> : shown.length === 0 ? (
        <div className="jn-empty">
          <LuUserPlus />
          <p>{filter === 'joining' ? 'Nobody joining right now.' : 'Nobody here.'}</p>
          {filter === 'joining' && <p className="muted small">Press <b>Add joinee</b> for a new intern or employee. Their onboarding email, the form, the portal access and the joining checklist then follow by themselves.</p>}
        </div>
      ) : (
        <div className="jn-list">
          {shown.map((o) => {
            const n = nextStep(o);
            return (
              <button key={o._id} className="jn-row" onClick={() => setOpenId(o._id)}>
                <div className="tm-who"><Avatar name={o.name} size={38} /><div><b>{o.name}</b><span className="tm-sub">{o.designation || (o.type === 'intern' ? 'Intern' : 'Employee')} · {o.email}</span></div></div>
                <div className="jn-mid">
                  <span className={`jn-type ${o.type}`}>{o.type === 'intern' ? 'Intern' : 'Employee'}</span>
                  {o.bounty && o.user && <span className="jn-bounty" title="Marketing / management: gets Bounty as Executive">Bounty</span>}
                  {o.source === 'past' && <span className="jn-src">Past · letter only</span>}
                  <span className="muted small">{o.stage === 'exit_started' || o.stage === 'left' ? `Last day ${fullDay(o.exit?.lastDay)}` : `Joins ${fullDay(o.joiningDate)}`}</span>
                </div>
                <Steps o={o} />
                <span className={`jn-next ${n?.warn ? 'warn' : ''} ${n?.wait ? 'wait' : ''}`}>{n ? n.label : 'Open'}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
      {adding && <AddJoinee type={typeof startAdd === 'string' ? startAdd : 'intern'} onClose={() => setAdding(false)} onDone={(o) => { setAdding(false); load(); setOpenId(o._id); }} />}
      {openId && <Person id={openId} onClose={() => setOpenId(null)} onChanged={load} onOpenChecklist={onOpenChecklist ? (cid) => { setOpenId(null); onOpenChecklist(cid); } : null} />}
      {templates && <Templates onClose={() => setTemplates(false)} />}
      {teamExit && <TeamExit list={list} onClose={() => setTeamExit(false)} onDone={(o) => { setTeamExit(false); load(); setFilter('leaving'); setOpenId(o._id); }} />}
      {past && <PastPerson onClose={() => setPast(false)} onDone={(o) => { setPast(false); load(); setFilter('leaving'); setOpenId(o._id); }} />}
    </Scope.Provider>
  );
}

function Steps({ o }) {
  const steps = stepsOf(o);
  const at = stepAt(o);
  return (
    <div className="jn-steps" title={steps[at][1]}>
      {steps.map(([k, l], i) => <span key={k} className={i < at ? 'done' : i === at ? 'now' : ''}>{i === at ? l : ''}</span>)}
    </div>
  );
}

/* ---------------- add / edit a joinee ---------------- */
function JoineeFields({ f, setF }) {
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const intern = f.type === 'intern';
  return (
    <>
      <div className="jn-seg big">
        {[['intern', 'Intern'], ['employee', 'Employee']].map(([k, l]) => (
          <button type="button" key={k} className={f.type === k ? 'on' : ''} onClick={() => setF({ ...f, type: k, hours: k === 'intern' ? { from: '10:00', to: '18:00' } : { from: '09:30', to: '18:30' } })}>{l}</button>
        ))}
      </div>
      <div className="hr-grid two">
        <label>Full name<input value={f.name} onChange={set('name')} required /></label>
        <label>Email<input type="email" value={f.email} onChange={set('email')} required /></label>
        <label>Designation<input value={f.designation} onChange={set('designation')} placeholder={intern ? 'e.g. Graphic Design Intern' : 'e.g. Marketing Executive'} /></label>
        <label>Department<input value={f.department} onChange={set('department')} placeholder="e.g. Marketing" /></label>
        <label>Phone<input value={f.phone} onChange={set('phone')} /></label>
        <label>Joining date<input type="date" value={f.joiningDate} onChange={set('joiningDate')} required /></label>
      </div>
      <h4 className="jn-h">Working time</h4>
      <div className="hr-grid two">
        <label>Working days<input value={f.days} onChange={set('days')} placeholder="Monday to Saturday (6 days a week)" /></label>
        <label>Work mode<select value={f.workMode} onChange={set('workMode')}>{['Work From Office', 'Remote (Work From Home)', 'Hybrid'].map((m) => <option key={m}>{m}</option>)}</select></label>
        <label>Starts at<input type="time" value={f.hours.from} onChange={(e) => setF({ ...f, hours: { ...f.hours, from: e.target.value } })} /></label>
        <label>Ends at<input type="time" value={f.hours.to} onChange={(e) => setF({ ...f, hours: { ...f.hours, to: e.target.value } })} /></label>
      </div>
      <h4 className="jn-h">{intern ? 'Stipend' : 'Salary'}</h4>
      {intern ? (
        <div className="hr-grid three">
          <label>Internship<select value={f.pay.paid ? 'paid' : 'unpaid'} onChange={(e) => setF({ ...f, pay: { ...f.pay, paid: e.target.value === 'paid' } })}><option value="paid">Paid</option><option value="unpaid">Unpaid</option></select></label>
          {f.pay.paid && <label>Stipend a month (₹)<input type="number" min="0" value={f.pay.amount || ''} onChange={(e) => setF({ ...f, pay: { ...f.pay, amount: e.target.value } })} /></label>}
          <label>Duration (months)<input type="number" min="0" max="24" value={f.durationMonths || ''} onChange={set('durationMonths')} /></label>
        </div>
      ) : (
        <div className="hr-grid two">
          <label>Monthly salary (₹)<input type="number" min="0" value={f.pay.amount || ''} onChange={(e) => setF({ ...f, pay: { ...f.pay, amount: e.target.value } })} /></label>
          <label>First month, if different (₹)<input type="number" min="0" value={f.pay.firstMonth || ''} onChange={(e) => setF({ ...f, pay: { ...f.pay, firstMonth: e.target.value } })} /></label>
          <label>Probation (months)<input type="number" min="0" max="24" value={f.probationMonths || ''} onChange={set('probationMonths')} /></label>
          <label>Paid leaves a month after probation<input type="number" min="0" max="5" step="0.5" value={f.leavesPerMonth ?? ''} onChange={set('leavesPerMonth')} /></label>
        </div>
      )}
      <p className={`jn-rule ${bountyRule(f) ? 'yes' : ''}`}>
        {bountyRule(f) ? 'Marketing / management: gets the employee portal + Bounty as Executive.' : intern ? 'Intern: gets the employee portal only (no Bounty).' : 'Gets the employee portal only. Bounty is only for marketing / management.'}
      </p>
    </>
  );
}

function AddJoinee({ type = 'intern', onClose, onDone }) {
  const [f, setF] = useState({ type, name: '', email: '', phone: '', designation: '', department: '', joiningDate: todayStr(), days: 'Monday to Saturday (6 days a week)', workMode: 'Work From Office', leavesPerMonth: 0.5, hours: type === 'intern' ? { from: '10:00', to: '18:00' } : { from: '09:30', to: '18:30' }, pay: { paid: true, amount: '', firstMonth: '' }, durationMonths: '', probationMonths: '' });
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const o = await api('/api/hr/onboarding', { method: 'POST', body: f });
      notify(`${o.name} added – now send the onboarding email`);
      onDone(o);
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <Pop onClose={onClose}>
      <form className="hr-modal jn-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row hr-panel-head"><h2>Add joinee</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button></div>
        <JoineeFields f={f} setF={setF} />
        <div className="row jn-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button>
        </div>
      </form>
    </Pop>
  );
}

/* ---------------- exit for someone already in the team ---------------- */
function TeamExit({ list, onClose, onDone }) {
  const [team, setTeam] = useState(null);
  const [f, setF] = useState({ user: '', lastDay: todayStr() });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/api/team').then(setTeam).catch((e) => notify(e.message, 'error'));
  }, []);
  const leaving = new Set(list.filter((o) => o.user && ['exit_started', 'left'].includes(o.stage)).map((o) => String(o.user)));
  const people = (team || []).filter((m) => m.active && !leaving.has(String(m._id)));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const o = await api('/api/hr/onboarding/team-exit', { method: 'POST', body: f });
      notify(`Exit started for ${o.name} – exit checklist is open`);
      onDone(o);
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <Pop onClose={onClose}>
      <form className="hr-modal jn-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row hr-panel-head"><h2>Exit for a team member</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button></div>
        <p className="muted small">For someone already working here. Then send the exit interview email and their certificate / experience letter; their access turns off by itself after the last day.</p>
        <div className="hr-grid two">
          <label>Team member
            <select value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} required>
              <option value="">{team ? 'Choose…' : 'Loading…'}</option>
              {people.map((m) => <option key={m._id} value={m._id}>{m.name}{m.title ? ` · ${m.title}` : ''}</option>)}
            </select>
          </label>
          <label>Last working day<input type="date" value={f.lastDay} onChange={(e) => setF({ ...f, lastDay: e.target.value })} required /></label>
        </div>
        <div className="row jn-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !f.user}>{busy ? 'Starting…' : 'Start exit'}</button>
        </div>
      </form>
    </Pop>
  );
}

/* ---------------- a past intern / employee: only their letter ---------------- */
function PastPerson({ onClose, onDone }) {
  const [f, setF] = useState({ type: 'intern', name: '', email: '', designation: '', department: '', joiningDate: '', leftOn: todayStr() });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const o = await api('/api/hr/onboarding/past', { method: 'POST', body: f });
      notify(`${o.name} added – now send the ${o.letterName.toLowerCase()}`);
      onDone(o);
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <Pop onClose={onClose}>
      <form className="hr-modal jn-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row hr-panel-head"><h2>Past intern / employee</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button></div>
        <p className="muted small">For someone who is not in the CRM (no login), to send their internship certificate or experience letter.</p>
        <div className="jn-seg big">
          {[['intern', 'Intern'], ['employee', 'Employee']].map(([k, l]) => <button type="button" key={k} className={f.type === k ? 'on' : ''} onClick={() => setF({ ...f, type: k })}>{l}</button>)}
        </div>
        <div className="hr-grid two">
          <label>Full name<input value={f.name} onChange={set('name')} required /></label>
          <label>Email<input type="email" value={f.email} onChange={set('email')} required /></label>
          <label>Designation<input value={f.designation} onChange={set('designation')} placeholder={f.type === 'intern' ? 'e.g. Influencer Marketing Intern' : 'e.g. Content Creator'} /></label>
          <label>Department<input value={f.department} onChange={set('department')} /></label>
          <label>Joining date<input type="date" value={f.joiningDate} onChange={set('joiningDate')} required /></label>
          <label>Date of leaving<input type="date" value={f.leftOn} onChange={set('leftOn')} required /></label>
        </div>
        <div className="row jn-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button>
        </div>
      </form>
    </Pop>
  );
}

/* ---------------- one person ---------------- */
function Person({ id, onClose, onChanged, onOpenChecklist }) {
  const [o, setO] = useState(null);
  const [mail, setMail] = useState(null); // 'onboard' | 'exit_interview' | 'letter'
  const [editing, setEditing] = useState(false);
  const [lastDay, setLastDay] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(() => api(`/api/hr/onboarding/${id}`).then(setO).catch((e) => notify(e.message, 'error')), [id]);
  useEffect(() => {
    load();
  }, [load]);
  const done = (x, msg) => {
    setO(x);
    onChanged();
    if (msg) notify(msg);
  };
  const call = async (key, path, body, msg) => {
    setBusy(key);
    try {
      done(await api(`/api/hr/onboarding/${id}${path}`, { method: 'POST', body }), msg);
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy('');
  };
  if (!o) return <Pop><div className="hr-modal jn-panel"><p className="muted">Loading…</p></div></Pop>;
  const at = stepAt(o);
  const answers = Object.entries(o.form?.answers || {});
  return (
    <Pop onClose={onClose}>
      <div className="hr-modal jn-panel" onClick={(e) => e.stopPropagation()}>
        <div className="row hr-panel-head">
          <div className="tm-who"><Avatar name={o.name} size={44} /><div><h2>{o.name}</h2><span className="tm-sub">{o.designation || o.type} · {o.email}</span></div></div>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button>
        </div>
        <div className="jn-track">
          {stepsOf(o).map(([k, l], i) => <div key={k} className={i < at ? 'done' : i === at ? 'now' : ''}><span>{i < at || (o.stage === 'left' && i === at) ? <LuCheck /> : i + 1}</span>{l}</div>)}
        </div>

        {/* 1. details */}
        <section className="jn-sec">
          <div className="row jn-sec-head"><h3>Details</h3>{!o.user && (o.source || 'new') === 'new' && <button className="btn ghost sm" onClick={() => setEditing(!editing)}>{editing ? 'Close' : 'Edit'}</button>}</div>
          {editing ? <EditDetails o={o} onSaved={(x) => { setEditing(false); done(x, 'Saved'); }} /> : (o.source || 'new') !== 'new' ? (
            <div className="jn-facts">
              <span><small>Type</small>{o.type === 'intern' ? 'Intern' : 'Employee'}</span>
              <span><small>Designation</small>{o.designation || '—'}</span>
              <span><small>Joining</small>{fullDay(o.joiningDate)}</span>
              <span><small>{o.user ? 'Last working day' : 'Left on'}</small>{fullDay(o.exit?.lastDay)}</span>
              <span><small>Access</small>{o.user ? (o.stage === 'left' ? 'Turned off' : 'Portal login') : 'No login'}</span>
            </div>
          ) : (
            <div className="jn-facts">
              <span><small>Type</small>{o.type === 'intern' ? 'Intern' : 'Employee'}</span>
              <span><small>Joining</small>{fullDay(o.joiningDate)}</span>
              <span><small>Working</small>{o.days} · {t12(o.hours?.from)}–{t12(o.hours?.to)} · {o.workMode || 'Work From Office'}</span>
              <span><small>{o.type === 'intern' ? 'Stipend' : 'Salary'}</small>{payOf(o)}</span>
              <span><small>{o.type === 'intern' ? 'Duration' : 'Probation'}</small>{(o.type === 'intern' ? o.durationMonths : o.probationMonths) ? `${o.type === 'intern' ? o.durationMonths : o.probationMonths} months` : '—'}</span>
              <span><small>Access</small>{o.bounty ? 'Portal + Bounty (Executive)' : 'Portal only'}</span>
            </div>
          )}
        </section>

        {/* their joining / exit checklist, right here */}
        <ChecklistBox o={o} onChanged={(x) => done(x)} onOpen={onOpenChecklist} />

        {/* 2. onboarding email (+ offer letter for employees) – only for people joining through this flow */}
        {(o.source || 'new') === 'new' && <section className="jn-sec">
          <div className="row jn-sec-head"><h3>Onboarding email</h3>{sentAt(o, 'onboard') && <span className="jn-ok"><LuCheck /> Sent {sentAt(o, 'onboard')}</span>}</div>
          {o.type === 'employee' && <LetterBox o={o} which="offer" title="Offer letter (attached to the email)" onSaved={(x) => done(x)} />}
          <button className="btn" onClick={() => setMail('onboard')}><LuMail /> {sentAt(o, 'onboard') ? 'Send again' : 'Preview & send'}</button>
        </section>}

        {/* 3. form + access */}
        {(o.source || 'new') === 'new' && <section className="jn-sec">
          <div className="row jn-sec-head"><h3>Onboarding form</h3>{o.form?.at ? <span className="jn-ok"><LuCheck /> Filled {new Date(o.form.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span> : <span className="muted small">Not filled yet</span>}</div>
          {!o.form?.at && <p className="muted small">When {o.name.split(' ')[0]} fills the Google Form, the answers and documents come here, the portal login is made and the access email goes out by itself.</p>}
          {answers.length > 0 && (
            <details className="jn-ans">
              <summary>Answers ({answers.length})</summary>
              <dl>{answers.map(([q, a]) => <div key={q}><dt>{q}</dt><dd>{Array.isArray(a) ? a.join(', ') : String(a)}</dd></div>)}</dl>
            </details>
          )}
          {o.form?.files?.length > 0 && (
            <div className="jn-files">{o.form.files.map((f) => <button key={f.file} className="jn-file" onClick={() => openFile({ id: f.file, name: f.name })}><LuFileText /> {f.name}</button>)}</div>
          )}
          {o.form?.at && !o.addedByHr && (
            <div className="jn-warn">
              <p><b>Not added by HR.</b> This email filled the form without being added first. Check the details, choose Intern or Employee, and approve to give access.</p>
              <div className="row jn-btns">
                <button className="btn" disabled={busy === 'acc'} onClick={() => call('acc', '/access', { type: 'intern' }, 'Access sent')}>Approve as intern</button>
                <button className="btn ghost" disabled={busy === 'acc'} onClick={() => call('acc', '/access', { type: 'employee' }, 'Access sent')}>Approve as employee</button>
              </div>
            </div>
          )}
          {o.form?.at && o.addedByHr && (
            <div className="row jn-btns">
              {o.stage === 'form_filled' ? (
                <button className="btn" disabled={busy === 'acc'} onClick={() => call('acc', '/access', {}, 'Access sent')}>Send access</button>
              ) : (
                <>
                  <span className="jn-ok"><LuCheck /> Access sent {sentAt(o, 'access')}</span>
                  {o.stage === 'access_sent' && <button className="btn ghost sm" disabled={busy === 'acc'} onClick={() => call('acc', '/access', {}, 'Access email sent again with a new link')}>Send access email again</button>}
                </>
              )}
            </div>
          )}
        </section>}
        {o.source === 'team' && <p className="jn-note">Already in the team before this flow – joining details are in Employees. Only the exit runs here.</p>}
        {o.source === 'past' && <p className="jn-note">Past {o.type}, added only for the {o.letterName.toLowerCase()} – no login, nothing to turn off.</p>}

        {/* 4. exit */}
        {(o.user || o.source === 'past') && (
          <section className="jn-sec">
            <div className="row jn-sec-head"><h3>Exit</h3>{o.stage === 'left' && <span className="muted small">{o.user ? 'Left · access off' : 'Done'}</span>}</div>
            {o.stage === 'access_sent' && (
              <div className="row jn-btns">
                <label className="jn-inline">Last working day<input type="date" value={lastDay} onChange={(e) => setLastDay(e.target.value)} /></label>
                <button className="btn ghost" disabled={!lastDay || busy === 'exit'} onClick={() => call('exit', '/exit', { lastDay }, 'Exit started – exit checklist is open')}><LuLogOut /> Start exit</button>
              </div>
            )}
            {['exit_started', 'left'].includes(o.stage) && (
              <>
                <p className="muted small">{o.user ? 'Last working day' : 'Left on'}: <b>{fullDay(o.exit?.lastDay)}</b>.{o.stage === 'exit_started' && o.user ? ' Portal and Bounty access turn off by themselves after this day.' : ''}</p>
                {o.user && <div className="row jn-btns">
                  <button className="btn ghost" onClick={() => setMail('exit_interview')}><LuMail /> Exit interview email{sentAt(o, 'exit_interview') ? ' ✓' : ''}</button>
                  <span className="muted small">Includes a calendar invite with the Meet link.</span>
                </div>}
                <LetterBox o={o} which="exit" title={o.letterName} leftOn={o.exit?.leftOn || o.exit?.lastDay} onSaved={(x) => done(x)} />
                <div className="row jn-btns">
                  <button className="btn" onClick={() => setMail('letter')}><LuMail /> {sentAt(o, 'letter') ? `Send ${o.letterName} again` : `Send ${o.letterName}`}</button>
                  {o.stage === 'exit_started' && (o.user
                    ? <button className="btn ghost sm" disabled={busy === 'off'} onClick={() => confirm(`Turn off ${o.name}'s access now?`) && call('off', '/access-off', {}, 'Access turned off')}>Turn off access now</button>
                    : <button className="btn ghost sm" disabled={busy === 'off'} onClick={() => call('off', '/access-off', {}, 'Marked as left')}>Mark as done</button>)}
                </div>
              </>
            )}
          </section>
        )}

        {/* 5. what happened */}
        <section className="jn-sec">
          <details className="jn-ans">
            <summary>Emails & history ({(o.mails || []).length + (o.log || []).length})</summary>
            <ul className="jn-log">
              {[...(o.mails || []).map((m) => ({ at: m.at, text: `Email: ${m.subject}${m.file?.name ? ` (with ${m.file.name})` : ''} · ${m.by}`, file: m.file })), ...(o.log || [])]
                .sort((a, b) => new Date(b.at) - new Date(a.at))
                .map((x, i) => <li key={i}><small>{new Date(x.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</small> {x.text}{x.file?.id && <button className="jn-link" onClick={() => openFile(x.file)}>open</button>}</li>)}
            </ul>
          </details>
        </section>
      </div>
      {mail && <MailBox o={o} kind={mail} onClose={() => setMail(null)} onSent={(x) => { setMail(null); done(x, 'Email sent ✓'); }} />}
    </Pop>
  );
}
const sentAt = (o, kind) => {
  const m = [...(o.mails || [])].reverse().find((x) => x.kind === kind);
  return m ? new Date(m.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
};

function EditDetails({ o, onSaved }) {
  const [f, setF] = useState({ ...o, pay: { ...o.pay }, hours: { ...o.hours } });
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved(await api(`/api/hr/onboarding/${o._id}`, { method: 'PUT', body: f }));
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <form className="jn-edit" onSubmit={save}>
      <JoineeFields f={f} setF={setF} />
      <div className="row jn-foot"><span /><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
    </form>
  );
}

/* ---------------- the person's checklist inside their panel ---------------- */
function ChecklistBox({ o, onChanged, onOpen }) {
  const list = o.checklists || [];
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState('');
  if (o.source === 'past') return null;
  if (!list.length) {
    return (
      <section className="jn-sec">
        <div className="row jn-sec-head"><h3>Checklist</h3></div>
        <p className="muted small">{o.user ? 'No checklist yet.' : 'The joining checklist opens by itself as soon as the form is filled and access is sent — HR and the joinee then tick it from here and from their portal.'}</p>
      </section>
    );
  }
  const c = list.find((x) => x._id === pick) || list.find((x) => x.status === 'open') || list[0];
  const today = todayStr();
  const tick = async (it) => {
    setBusy(it._id);
    try {
      await api(`/api/hr/checklists/${c._id}/items/${it._id}`, { method: 'PUT', body: { done: !it.done } });
      onChanged(await api(`/api/hr/onboarding/${o._id}`));
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy('');
  };
  const pct = c.summary.total ? Math.round((c.summary.done / c.summary.total) * 100) : 0;
  return (
    <section className="jn-sec">
      <div className="row jn-sec-head">
        <h3>{c.kind === 'join' ? 'Joining checklist' : 'Exit checklist'}</h3>
        <div className="row jn-btns">
          {list.length > 1 && list.filter((x) => x._id !== c._id).map((x) => <button key={x._id} className="jn-link" onClick={() => setPick(x._id)}>See {x.kind === 'join' ? 'joining' : 'exit'} checklist</button>)}
          {onOpen && <button className="btn ghost sm" onClick={() => onOpen(c._id)}>Open full checklist</button>}
        </div>
      </div>
      <div className="jn-ck-prog">
        <div><span style={{ width: `${pct}%` }} /></div>
        <small>{c.summary.done} of {c.summary.total} done{c.summary.late ? <b> · {c.summary.late} late</b> : ''}{c.status !== 'open' ? ' · finished' : ''}</small>
      </div>
      <ul className="jn-ck">
        {c.items.map((it) => (
          <li key={it._id} className={`${it.done ? 'done' : ''} ${!it.done && it.due && it.due < today ? 'late' : ''}`}>
            <label>
              <input type="checkbox" checked={it.done} disabled={busy === it._id} onChange={() => tick(it)} />
              <span>{it.title}</span>
            </label>
            <small>{it.who === 'employee' ? 'Employee' : 'HR'}{it.due ? ` · ${fullDay(it.due)}` : ''}{it.done && it.doneBy ? ` · ✓ ${it.doneBy}` : ''}{it.files ? ` · ${it.files} file${it.files > 1 ? 's' : ''}` : ''}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------------- a letter: made from the template, or uploaded ---------------- */
async function pdfUrl(path, body) {
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` }, body: JSON.stringify(body || {}) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Could not make the PDF');
  return URL.createObjectURL(await res.blob());
}
function LetterBox({ o, which, title, leftOn: givenLeftOn, onSaved }) {
  const slot = which === 'offer' ? o.offerLetter : o.exit?.letter;
  const [edit, setEdit] = useState(null); // { text, template, fields }
  const [leftOn, setLeftOn] = useState(givenLeftOn || '');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState('');
  const base = `/api/hr/onboarding/${o._id}/letter/${which}`;
  const put = async (body, msg) => {
    setBusy('save');
    try {
      onSaved(await api(base, { method: 'PUT', body: { ...body, ...(which === 'exit' && leftOn ? { leftOn } : {}) } }));
      notify(msg);
      setEdit(null);
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy('');
  };
  const show = async (text) => {
    setBusy('pdf');
    try {
      setPreview(await pdfUrl(`${base}/preview`, { text, leftOn }));
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy('');
  };
  const startEdit = async () => {
    try {
      const d = await api(`${base}/text`);
      setEdit({ text: d.text || d.template, fields: d.fields });
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const upload = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) return notify('Upload the letter as a PDF', 'error');
    if (file.size > 10 * 1024 * 1024) return notify('The PDF is bigger than 10 MB', 'error');
    const r = new FileReader();
    r.onload = () => put({ name: file.name, data: String(r.result) }, 'Letter uploaded');
    r.readAsDataURL(file);
  };
  const uploaded = slot?.mode === 'uploaded' && slot.file?.id;
  return (
    <div className="jn-letter">
      <div className="row jn-letter-head">
        <b><LuFileText /> {title}</b>
        <span className={`jn-mode ${uploaded ? 'up' : ''}`}>{uploaded ? 'Uploaded PDF' : slot?.text ? 'Made from your edited text' : 'Made from the template'}</span>
      </div>
      {which === 'exit' && <label className="jn-inline">Date of leaving<input type="date" value={leftOn} onChange={(e) => setLeftOn(e.target.value)} /></label>}
      {uploaded && <button className="jn-file" onClick={() => openFile(slot.file)}><LuFileText /> {slot.file.name}</button>}
      {edit ? (
        <div className="jn-edit-letter">
          <textarea rows={14} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
          <p className="muted small">Blank line = new paragraph · {'"# "'} title · {'"## "'} heading · words in {'{ }'} are filled in: {Object.keys(edit.fields || {}).filter((k) => !/Link$/.test(k)).map((k) => `{${k}}`).join(' ')}</p>
          <div className="row jn-btns">
            <button className="btn ghost sm" disabled={busy === 'pdf'} onClick={() => show(edit.text)}>{busy === 'pdf' ? 'Making…' : 'Preview PDF'}</button>
            <button className="btn sm" disabled={busy === 'save'} onClick={() => put({ text: edit.text }, 'Letter text saved')}>Save text</button>
            <button className="btn ghost sm" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="row jn-btns">
          {!uploaded && <button className="btn ghost sm" disabled={busy === 'pdf'} onClick={() => show(slot?.text)}>{busy === 'pdf' ? 'Making…' : 'Preview PDF'}</button>}
          <button className="btn ghost sm" onClick={startEdit}>{uploaded ? 'Make from template instead' : 'Edit text'}</button>
          <label className="btn ghost sm jn-up"><LuUpload /> {uploaded ? 'Upload another PDF' : 'Upload your own PDF'}<input type="file" accept="application/pdf,.pdf" hidden onChange={upload} /></label>
          {(uploaded || slot?.text) && <button className="jn-link" disabled={busy === 'save'} onClick={() => put({ clear: true }, 'Back to the template')}>Use the template</button>}
        </div>
      )}
      {preview && (
        <Pop onClose={() => setPreview('')} pdf>
          <div className="hr-modal" onClick={(e) => e.stopPropagation()}>
            <div className="row hr-panel-head"><h2>{title}</h2><button className="btn ghost sm" onClick={() => setPreview('')} aria-label="Close"><LuX /></button></div>
            <iframe src={preview} title={title} />
          </div>
        </Pop>
      )}
    </div>
  );
}

/* ---------------- email preview → edit → send ---------------- */
function MailBox({ o, kind, onClose, onSent }) {
  const [d, setD] = useState(null);
  const [extra, setExtra] = useState({ interviewAt: o.exit?.interview?.at || '', interviewLink: o.exit?.interview?.link || '', leftOn: o.exit?.leftOn || o.exit?.lastDay || '' });
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState('');
  const fetchDraft = useCallback(
    (x = {}) =>
      api(`/api/hr/onboarding/${o._id}/email/${kind}`, { query: kind === 'exit_interview' ? { interviewAt: x.interviewAt, interviewLink: x.interviewLink } : {} })
        .then(setD)
        .catch((e) => notify(e.message, 'error')),
    [o._id, kind]
  );
  useEffect(() => {
    fetchDraft(extra);
  }, [fetchDraft]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    setBusy(true);
    try {
      onSent(await api(`/api/hr/onboarding/${o._id}/email/${kind}`, { method: 'POST', body: { subject: d.subject, text: d.text, ...extra } }));
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  const seeAttach = async () => {
    try {
      if (d.attachMode === 'uploaded') {
        const slot = d.attach === 'offer_letter' ? o.offerLetter : o.exit?.letter;
        return openFile(slot.file);
      }
      const slot = d.attach === 'offer_letter' ? o.offerLetter : o.exit?.letter;
      setPdf(await pdfUrl(`/api/hr/onboarding/${o._id}/letter/${d.attach === 'offer_letter' ? 'offer' : 'exit'}/preview`, { text: slot?.text, leftOn: extra.leftOn }));
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  return (
    <Pop onClose={onClose}>
      <div className="hr-modal jn-mail" onClick={(e) => e.stopPropagation()}>
        <div className="row hr-panel-head"><h2>{kind === 'onboard' ? 'Onboarding email' : kind === 'exit_interview' ? 'Exit interview email' : `${o.letterName} email`}</h2><button className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button></div>
        {!d ? <p className="muted">Loading…</p> : (
          <>
            <p className="muted small">To: <b>{d.to}</b></p>
            {kind === 'exit_interview' && (
              <div className="hr-grid two">
                <label>Date & time<input type="datetime-local" value={extra.interviewAt} onChange={(e) => setExtra({ ...extra, interviewAt: e.target.value })} onBlur={() => fetchDraft(extra)} /></label>
                <label>Meet link<input value={extra.interviewLink} onChange={(e) => setExtra({ ...extra, interviewLink: e.target.value })} onBlur={() => fetchDraft(extra)} placeholder="https://meet.google.com/…" /></label>
              </div>
            )}
            <label>Subject<input value={d.subject} onChange={(e) => setD({ ...d, subject: e.target.value })} /></label>
            <label>Message<textarea rows={16} value={d.text} onChange={(e) => setD({ ...d, text: e.target.value })} /></label>
            {d.attach && (
              <div className="jn-attach"><LuFileText /> <b>{d.attachName}</b> <span className="muted small">({d.attachMode === 'uploaded' ? 'your uploaded PDF' : 'made from the template'})</span><button className="jn-link" onClick={seeAttach}>see it</button></div>
            )}
            <p className="muted small">Changes here are for this email only. To change it for everyone, use <b>Email & letter templates</b>.</p>
            <div className="row jn-foot">
              <button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn" disabled={busy || (kind === 'exit_interview' && !extra.interviewAt)} onClick={send}>{busy ? 'Sending…' : 'Send email'}</button>
            </div>
          </>
        )}
      </div>
      {pdf && (
        <Pop onClose={() => setPdf('')} pdf>
          <div className="hr-modal" onClick={(e) => e.stopPropagation()}>
            <div className="row hr-panel-head"><h2>{d?.attachName}</h2><button className="btn ghost sm" onClick={() => setPdf('')} aria-label="Close"><LuX /></button></div>
            <iframe src={pdf} title="Letter" />
          </div>
        </Pop>
      )}
    </Pop>
  );
}

/* ---------------- templates ---------------- */
const TPL = [
  ['onboard_intern', 'Intern onboarding email', true],
  ['onboard_employee', 'Employee onboarding email', true],
  ['offer_letter', 'Offer letter (PDF)', false],
  ['access', 'Access email', true],
  ['exit_interview', 'Exit interview email', true],
  ['internship_certificate', 'Internship certificate (PDF)', false],
  ['experience_letter', 'Experience letter (PDF)', false],
  ['letter_mail', 'Email with the certificate / letter', true],
];
function Templates({ onClose }) {
  const [t, setT] = useState(null);
  const [defaults, setDefaults] = useState(null);
  const [on, setOn] = useState('onboard_intern');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/api/hr/onboarding/templates').then((d) => (setT(d.templates), setDefaults(d.defaults))).catch((e) => notify(e.message, 'error'));
  }, []);
  const save = async () => {
    setBusy(true);
    try {
      setT((await api('/api/hr/onboarding/templates', { method: 'PUT', body: t })).templates);
      notify('Templates saved');
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  const cur = TPL.find((x) => x[0] === on);
  return (
    <Pop onClose={onClose}>
      <div className="hr-modal jn-tpl" onClick={(e) => e.stopPropagation()}>
        <div className="row hr-panel-head"><h2>Email & letter templates</h2><button className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button></div>
        {!t ? <p className="muted">Loading…</p> : (
          <div className="jn-tpl-body">
            <nav>{TPL.map(([k, l]) => <button key={k} className={on === k ? 'on' : ''} onClick={() => setOn(k)}>{l}</button>)}</nav>
            <div className="jn-tpl-edit">
              <label>Onboarding form link (the {'{formLink}'} in the emails)<input value={t.formLink} onChange={(e) => setT({ ...t, formLink: e.target.value })} /></label>
              {cur[2] && <label>Subject<input value={t[on].subject} onChange={(e) => setT({ ...t, [on]: { ...t[on], subject: e.target.value } })} /></label>}
              <label>{cur[2] ? 'Message' : 'Letter text'}<textarea rows={18} value={t[on].text} onChange={(e) => setT({ ...t, [on]: { ...t[on], text: e.target.value } })} /></label>
              <p className="muted small">Filled in for each person: {'{name} {firstName} {email} {designation} {area} {workMode} {joiningDateLong} {joiningDateOrdinal} {durationTitle} {salaryLine} {probationLine} {department} {joiningDate} {days} {hours} {pay} {duration} {probation} {lastDay} {leftOn} {interviewAt} {interviewLink} {formLink} {portalLink} {setPasswordLink} {today}'}{cur[2] ? '' : ' · Blank line = new paragraph, "# " title, "## " heading.'}</p>
              <div className="row jn-foot">
                <button className="jn-link" onClick={() => setT({ ...t, [on]: { ...defaults[on] } })}>Back to the default</button>
                <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save templates'}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Pop>
  );
}

const css = `
.jn-ov { position: fixed; inset: 0; z-index: 300; overflow-y: auto; padding: 32px 20px; box-sizing: border-box; display: flex; align-items: flex-start; justify-content: center; background: rgba(14,42,51,.28); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
.jn-ov > .hr-modal { margin: auto; background: #fff; border-radius: 20px; padding: 24px; max-width: 100%; box-sizing: border-box; display: flex; flex-direction: column; box-shadow: 0 24px 70px rgba(15,23,42,.22); }
.jn-ov .hr-panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.jn-ov h2 { margin: 0; font-size: 19px; }
.jn-ov input, .jn-ov select, .jn-ov textarea { font: inherit; font-size: 14px; padding: 10px 12px; border-radius: 11px; border: 1px solid rgba(148,163,184,.45); background: #fff; color: #0f172a; width: 100%; box-sizing: border-box; }
.jn-ov input:focus, .jn-ov select:focus, .jn-ov textarea:focus { outline: none; border-color: var(--c-300, #7ad7ea); box-shadow: 0 0 0 3px rgba(50,193,223,.15); }
.jn-ov .hr-grid { display: grid; gap: 14px; }
.jn-ov .hr-grid.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.jn-ov .hr-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.jn .hr-toolbar { justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.jn-filter { margin-bottom: 18px; }
.jn-actions { gap: 12px; flex-wrap: wrap; align-items: center; }
.jn-seg { display: inline-flex; flex-wrap: wrap; gap: 4px; background: #f1f5f9; border-radius: 99px; padding: 4px; }
.jn-seg button { border: 0; background: none; border-radius: 99px; padding: 7px 14px; font: inherit; font-size: 13px; color: #475569; cursor: pointer; display: inline-flex; gap: 6px; align-items: center; }
.jn-seg button.on { background: #fff; color: var(--c-700, #0b87a5); font-weight: 600; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
.jn-seg button span { background: var(--c-100, #e0f7fb); color: var(--c-700, #0b87a5); border-radius: 99px; padding: 0 7px; font-size: 11.5px; font-weight: 600; }
.jn-seg.big { align-self: flex-start; }
.jn-seg.big button { padding: 8px 22px; font-size: 14px; }
.jn-empty { text-align: center; padding: 44px 16px; color: #64748b; }
.jn-empty svg { font-size: 34px; color: var(--c-500, #1aa9c8); }
.jn-empty p { margin: 8px auto 0; max-width: 520px; line-height: 1.55; }
.jn-list { display: flex; flex-direction: column; gap: 10px; }
.jn-row { display: grid; grid-template-columns: minmax(220px, 1.4fr) minmax(170px, 1fr) minmax(180px, 1fr) 190px; gap: 18px; align-items: center; text-align: left; background: #fff; border: 1px solid rgba(148,163,184,.22); border-radius: 16px; padding: 14px 18px; font: inherit; color: inherit; cursor: pointer; transition: border-color .15s, box-shadow .15s; }
.jn-row:hover { border-color: var(--c-300, #7ad7ea); box-shadow: 0 6px 18px rgba(15,23,42,.06); }
.jn-mid { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.jn-type { font-size: 12px; font-weight: 600; border-radius: 99px; padding: 3px 10px; background: #eef2ff; color: #4338ca; }
.jn-type.employee { background: #ecfdf3; color: #15803d; }
.jn-ck-prog { width: 100%; display: flex; flex-direction: column; gap: 6px; }
.jn-ck-prog > div { height: 8px; border-radius: 99px; background: #eef2f6; overflow: hidden; }
.jn-ck-prog > div span { display: block; height: 100%; border-radius: 99px; background: linear-gradient(90deg, #4fcde7, #1fb0cf); }
.jn-ck-prog small { font-size: 12.5px; color: #64748b; }
.jn-ck-prog b { color: #dc2626; }
.jn-ck { list-style: none; margin: 0; padding: 0; width: 100%; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.jn-ck li { border: 1px solid rgba(148,163,184,.22); border-radius: 12px; padding: 9px 12px; display: flex; flex-direction: column; gap: 3px; background: #fff; }
.jn-ck li.done { background: #f8fafc; }
.jn-ck li.done span { text-decoration: line-through; color: #64748b; }
.jn-ck li.late { border-color: rgba(220,38,38,.35); background: #fff7f7; }
.jn-ck label { display: flex !important; flex-direction: row !important; align-items: flex-start; gap: 9px; font-size: 13.5px !important; color: #0f172a !important; cursor: pointer; }
.jn-ck input[type=checkbox] { width: 16px !important; height: 16px; margin-top: 2px; flex-shrink: 0; padding: 0 !important; }
.jn-ck small { font-size: 11.5px; color: #94a3b8; padding-left: 25px; }
.jn-src { font-size: 12px; font-weight: 600; border-radius: 99px; padding: 3px 10px; background: #f1f5f9; color: #475569; }
.jn-note { margin: 0; width: 100%; box-sizing: border-box; font-size: 13.5px; color: #475569; background: #f8fafc; border-radius: 12px; padding: 10px 14px; }
.jn-bounty { font-size: 12px; font-weight: 600; border-radius: 99px; padding: 3px 10px; background: #fff7ed; color: #c2410c; }
.jn-steps { display: flex; gap: 4px; align-items: center; }
.jn-steps span { height: 6px; flex: 1; border-radius: 99px; background: #e2e8f0; font-size: 0; }
.jn-steps span.done { background: var(--c-300, #7ad7ea); }
.jn-steps span.now { flex: 3; height: auto; background: var(--c-100, #e0f7fb); color: var(--c-700, #0b87a5); font-size: 12px; font-weight: 600; padding: 3px 8px; text-align: center; white-space: nowrap; }
.jn-next { justify-self: end; font-size: 13px; font-weight: 600; color: var(--c-700, #0b87a5); background: var(--c-100, #e0f7fb); border-radius: 10px; padding: 7px 12px; text-align: center; }
.jn-next.warn { background: #fff7ed; color: #c2410c; }
.jn-next.wait { background: #f8fafc; color: #64748b; font-weight: 500; }
.jn-modal { width: 640px; gap: 14px; }
.jn-modal label, .jn-panel label, .jn-mail label, .jn-tpl label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: #475569; }
.jn-h { margin: 6px 0 -4px; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: #94a3b8; }
.hr-grid.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.jn-rule { margin: 0; font-size: 13px; border-radius: 12px; padding: 10px 12px; background: #f8fafc; color: #475569; }
.jn-rule.yes { background: #fff7ed; color: #9a3412; }
.jn-foot { justify-content: space-between; gap: 10px; margin-top: 6px; flex-wrap: wrap; align-items: center; }
.jn-panel { width: 760px; gap: 18px; }
.jn-track { display: flex; gap: 6px; flex-wrap: wrap; }
.jn-track div { flex: 1; min-width: 92px; display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 12px; color: #94a3b8; text-align: center; }
.jn-track span { width: 28px; height: 28px; border-radius: 99px; display: grid; place-items: center; background: #f1f5f9; font-weight: 600; font-size: 12.5px; }
.jn-track .done { color: #475569; }
.jn-track .done span { background: var(--c-500, #1aa9c8); color: #fff; }
.jn-track .now { color: var(--c-700, #0b87a5); font-weight: 600; }
.jn-track .now span { background: var(--c-100, #e0f7fb); color: var(--c-700, #0b87a5); box-shadow: 0 0 0 2px var(--c-300, #7ad7ea); }
.jn-sec { border-top: 1px solid rgba(148,163,184,.2); padding-top: 16px; display: flex; flex-direction: column; gap: 12px; align-items: flex-start; }
.jn-sec > * { max-width: 100%; }
.jn-sec-head { width: 100%; justify-content: space-between; align-items: center; gap: 10px; }
.jn-sec h3 { margin: 0; font-size: 15.5px; }
.jn-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px 20px; width: 100%; }
.jn-facts span { display: flex; flex-direction: column; gap: 2px; font-size: 14px; }
.jn-facts small { font-size: 12px; color: #94a3b8; }
.jn-edit { width: 100%; display: flex; flex-direction: column; gap: 12px; }
.jn-ok { display: inline-flex; gap: 5px; align-items: center; font-size: 13px; color: #15803d; font-weight: 600; }
.jn-btns { gap: 8px; flex-wrap: wrap; align-items: flex-end; }
.jn-inline { flex-direction: column; }
.jn-inline input { padding: 7px 10px; }
.jn-letter { width: 100%; box-sizing: border-box; background: #f8fafc; border-radius: 14px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
.jn-letter-head { width: 100%; justify-content: space-between; gap: 10px; align-items: center; }
.jn-letter-head b { display: inline-flex; gap: 6px; align-items: center; font-size: 14px; }
.jn-mode { font-size: 12px; color: #64748b; background: #fff; border-radius: 99px; padding: 3px 10px; border: 1px solid rgba(148,163,184,.3); }
.jn-mode.up { color: #15803d; border-color: #bbf7d0; background: #f0fdf4; }
.jn-edit-letter { width: 100%; display: flex; flex-direction: column; gap: 8px; }
.jn-edit-letter textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 13.5px; line-height: 1.55; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,.4); }
.jn-up { cursor: pointer; display: inline-flex; gap: 6px; align-items: center; flex-direction: row !important; color: inherit !important; font-size: inherit !important; }
.jn-link { background: none; border: 0; padding: 0 4px; font: inherit; font-size: 13px; color: var(--c-700, #0b87a5); cursor: pointer; }
.jn-link:hover { text-decoration: underline; }
.jn-files { display: flex; flex-wrap: wrap; gap: 8px; }
.jn-file { display: inline-flex; gap: 6px; align-items: center; background: #fff; border: 1px solid rgba(148,163,184,.3); border-radius: 10px; padding: 7px 11px; font: inherit; font-size: 13px; color: #0f172a; cursor: pointer; }
.jn-file:hover { border-color: var(--c-300, #7ad7ea); }
.jn-ans { width: 100%; }
.jn-ans summary { cursor: pointer; font-size: 13.5px; color: #475569; font-weight: 600; }
.jn-ans dl { margin: 10px 0 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 20px; }
.jn-ans dt { font-size: 12px; color: #94a3b8; }
.jn-ans dd { margin: 2px 0 0; font-size: 13.5px; white-space: pre-wrap; word-break: break-word; }
.jn-warn { width: 100%; box-sizing: border-box; background: #fff7ed; border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.jn-warn p { margin: 0; font-size: 13.5px; color: #7c2d12; line-height: 1.5; }
.jn-log { margin: 10px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.jn-log small { color: #94a3b8; margin-right: 6px; }
.jn-mail { width: 680px; gap: 12px; }
.jn-mail textarea, .jn-tpl textarea { font: inherit; font-size: 13.5px; line-height: 1.55; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,.4); }
.jn-attach { display: flex; gap: 6px; align-items: center; background: #f8fafc; border-radius: 10px; padding: 9px 12px; font-size: 13.5px; }
.jn-pdf .hr-modal { width: min(880px, 94vw); height: 88vh; gap: 10px; }
.jn-pdf iframe { flex: 1; width: 100%; border: 0; border-radius: 10px; background: #f1f5f9; }
.jn-tpl { width: min(980px, 95vw); }
.jn-tpl-body { display: grid; grid-template-columns: 220px 1fr; gap: 20px; }
.jn-tpl-body nav { display: flex; flex-direction: column; gap: 4px; }
.jn-tpl-body nav button { text-align: left; border: 0; background: none; border-radius: 10px; padding: 9px 12px; font: inherit; font-size: 13.5px; color: #475569; cursor: pointer; }
.jn-tpl-body nav button.on { background: var(--c-100, #e0f7fb); color: var(--c-700, #0b87a5); font-weight: 600; }
.jn-tpl-edit { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
@media (max-width: 900px) {
  .jn-row { grid-template-columns: 1fr; gap: 10px; }
  .jn-next { justify-self: start; }
  .jn-facts, .jn-ans dl, .hr-grid.three { grid-template-columns: 1fr 1fr; }
  .jn-ck { grid-template-columns: 1fr; }
  .jn-tpl-body { grid-template-columns: 1fr; }
  .jn-tpl-body nav { flex-direction: row; flex-wrap: wrap; }
}
`;
