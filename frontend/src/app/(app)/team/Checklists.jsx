'use client';
// Joining & Exit (HR): start a joining or an exit for someone, tick the items, change the lists.
// The employee sees the same checklist on the Home page of their portal and ticks their own items.
// Used on the CRM's Employees page and, for HR logins, inside the portal (portal = true brings its own styles).
import { useCallback, useEffect, useState } from 'react';
import { LuArrowDown, LuArrowUp, LuListChecks, LuLogIn, LuLogOut, LuPlus, LuSettings, LuTrash2, LuX } from 'react-icons/lu';
import { api, notify } from '@/lib/api';
import { AttachButton, Avatar, ConfirmDialog, FileList, addDay, fullDay, rupees, todayStr } from '@/lib/hr';
import { useColumns } from '@/lib/columns';
import Joinees from './Joinees';

// tick chips above the joining & exit table (Person and Open always show)
const CK_COLS = [
  { k: 'person', label: "Person", must: true },
  { k: 'checklist', label: "Checklist" },
  { k: 'dates', label: "Dates" },
  { k: 'progress', label: "Progress" },
  { k: 'next', label: "Next due" },
  { k: 'open', label: "Open", must: true },
  { k: 'email', label: "Email", on: false },
  { k: 'startedBy', label: "Started by", on: false },
  { k: 'created', label: "Started on", on: false },
  { k: 'closed', label: "Closed on", on: false },
];

const KIND = { join: 'Joining', exit: 'Exit' };
const TYPE = { employee: 'Employee', intern: 'Intern' };
const WHO = { hr: 'HR', employee: 'Employee' };
const LISTS = [['join_employee', 'New joinee (employee)'], ['join_intern', 'Intern joinee'], ['exit_employee', 'Exit (employee)'], ['exit_intern', 'Exit (intern)']];

const Progress = ({ s }) => (
  <div className="ck-prog">
    <div className="hr-progress"><span style={{ width: `${s.total ? Math.round((s.done / s.total) * 100) : 0}%` }} /></div>
    <small>{s.done}/{s.total} done{s.late ? <b className="ck-late"> · {s.late} late</b> : ''}</small>
  </div>
);

export default function Checklists({ team: given, reloadOverview, portal = false, startAdd = false, view: shown, setView: show }) {
  const [status, setStatus] = useState('open');
  const [own, setOwn] = useState(null); // the portal has no team list: load it here
  const team = given || own;
  useEffect(() => {
    if (!given) api('/api/team').then(setOwn).catch((e) => notify(e.message, 'error'));
  }, [given]);
  const [list, setList] = useState(null);
  const colPick = useColumns('checklists', CK_COLS);
  const onCol = colPick.show;
  const [start, setStart] = useState(null); // 'join' | 'exit'
  const [openId, setOpenId] = useState(null);
  const [settings, setSettings] = useState(false);
  const load = useCallback(() => api('/api/hr/checklists', { query: { status } }).then(setList).catch((e) => notify(e.message, 'error')), [status]);
  useEffect(() => {
    load();
  }, [load]);
  const changed = () => {
    load();
    reloadOverview?.();
  };

  const [ownView, setOwnView] = useState('people'); // people joining & leaving (the flow) | checklists (kept in the address by the Employees page)
  const view = shown || ownView;
  const setView = show || setOwnView;
  const [focus, setFocus] = useState(null); // open this person's joining & exit panel
  // the joining & leaving flow starts / ticks checklists: show them fresh every time this view opens
  useEffect(() => {
    if (view === 'checklists') load();
  }, [view, load]);
  const counts = (list || []).reduce((a, c) => (c.status === 'open' ? { ...a, [c.kind]: (a[c.kind] || 0) + 1, late: a.late + c.summary.late } : a), { late: 0 });
  return (
    <div className={portal ? 'ck-portal' : 'ck-crm'}>
      <style>{css}</style>
      {portal && <style>{portalCss}</style>}
      <div className="ck-views">
        <button className={view === 'people' ? 'on' : ''} onClick={() => { setFocus(null); setView('people'); }}>Joining & leaving</button>
        <button className={view === 'checklists' ? 'on' : ''} onClick={() => setView('checklists')}>Checklists</button>
      </div>
      {view === 'people' && <Joinees onChanged={changed} focus={focus} startAdd={startAdd} onOpenChecklist={(id) => { setView('checklists'); setOpenId(id); }} />}
      {view === 'checklists' && <div className="card">
        <div className="row hr-toolbar">
          <div className="row ck-actions">
            <button className="btn" onClick={() => setStart('join')}><LuLogIn /> Start joining</button>
            <button className="btn ghost" onClick={() => setStart('exit')}><LuLogOut /> Start exit</button>
          </div>
          <div className="row ck-actions">
            <select className="hr-select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="open">In progress</option>
              <option value="closed">Finished / cancelled</option>
              <option value="all">All</option>
            </select>
            <button className="btn ghost" onClick={() => setSettings(true)}><LuSettings /> Checklist settings</button>
          </div>
        </div>
        {status === 'open' && list?.length > 0 && (
          <p className="muted small">{counts.join || 0} joining · {counts.exit || 0} exit{counts.late ? ` · ${counts.late} items late` : ''}</p>
        )}
        {!list ? <p className="muted">Loading…</p> : list.length === 0 ? (
          <div className="ck-empty">
            <LuListChecks />
            <p>{status === 'open' ? 'No joining or exit in progress.' : 'Nothing here yet.'}</p>
            {status === 'open' && <p className="muted small">Use <b>Start joining</b> when someone joins, and <b>Start exit</b> when someone resigns. Their checklist also shows on the Home page of their portal.</p>}
          </div>
        ) : (
          <>{colPick.pickerFolded}<div className="table-wrap">
            <table className="cards">
              <thead><tr>{CK_COLS.filter((d) => onCol(d.k) && d.k !== 'open').map((d) => <th key={d.k}>{d.label}</th>)}<th /></tr></thead>
              <tbody>
                {list.map((c) => (
                  <tr key={c._id} className={c.status === 'open' ? '' : 'tm-off'}>
                    <td data-label="Person"><div className="tm-who"><Avatar name={c.person.name} photo={c.person.photo} size={34} /><div><b>{c.person.name}</b><span className="tm-sub">{c.person.title || c.person.email}</span></div></div></td>
                    {onCol('checklist') && <td data-label="Checklist"><span className={`badge ${c.kind === 'join' ? 'replied' : 'paused'}`}>{KIND[c.kind]}</span> <span className="muted small">{TYPE[c.type]}</span>{c.status !== 'open' && <span className="tm-sub">{c.status === 'done' ? 'Finished' : 'Cancelled'}</span>}</td>}
                    {onCol('dates') && <td data-label="Dates">{c.kind === 'join' ? <>Joins {fullDay(c.start)}</> : <>Resigned {fullDay(c.start)}<span className="tm-sub">Last day {fullDay(c.end)}</span></>}</td>}
                    {onCol('progress') && <td data-label="Progress"><Progress s={c.summary} /></td>}
                    {onCol('next') && <td data-label="Next due">{c.status === 'open' && c.summary.next ? <span className={c.summary.next < todayStr() ? 'ck-late' : ''}>{fullDay(c.summary.next)}</span> : '—'}</td>}
                    {onCol('email') && <td data-label="Email">{c.person.email || '—'}</td>}
                    {onCol('startedBy') && <td data-label="Started by">{c.startedBy || '—'}</td>}
                    {onCol('created') && <td data-label="Started on">{c.createdAt ? fullDay(String(c.createdAt).slice(0, 10)) : '—'}</td>}
                    {onCol('closed') && <td data-label="Closed on">{c.closedAt ? fullDay(String(c.closedAt).slice(0, 10)) : '—'}</td>}
                    <td><div className="row ck-open">
                      {c.flow && <button className="btn ghost sm" title="Their joining & exit: emails, form, documents, letters" onClick={() => { setFocus({ id: c.flow, at: Date.now() }); setView('people'); }}>Joining & exit</button>}
                      <button className="btn sm" onClick={() => setOpenId(c._id)}>Open</button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div></>
        )}
      </div>}
      {start && <StartForm kind={start} team={team || []} onClose={() => setStart(null)} onDone={(c) => { setStart(null); changed(); setOpenId(c._id); }} />}
      {openId && <Panel id={openId} team={team || []} onClose={() => setOpenId(null)} onChanged={changed} />}
      {settings && <Settings onClose={() => setSettings(false)} />}
    </div>
  );
}

/* ---------------- start a joining / an exit ---------------- */
function StartForm({ kind, team, onClose, onDone }) {
  const [f, setF] = useState({ user: '', type: 'employee', start: todayStr(), end: '' });
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const pickUser = async (user) => {
    const m = team.find((x) => x._id === user);
    setF((v) => ({ ...v, user, type: m?.position === 'hr_intern' ? 'intern' : v.type }));
    setInfo(null);
    if (!user) return;
    try {
      const d = await api(`/api/hr/checklists/scale/${user}`);
      setInfo(d);
      if (kind === 'join' && d.joiningDate) setF((v) => ({ ...v, start: d.joiningDate }));
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const end = f.end || (f.start ? addDay(f.start, f.type === 'intern' ? 0 : 30) : '');
  const already = info?.open?.some((o) => o.kind === kind);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const c = await api('/api/hr/checklists', { method: 'POST', body: { ...f, kind, end: kind === 'exit' ? end : '' } });
      notify(kind === 'join' ? 'Joining checklist started ✓' : 'Exit checklist started ✓');
      onDone(c);
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  const people = team.filter((m) => m.active);
  return (
    <div className="hr-overlay" onClick={onClose}>
      <form className="hr-modal ck-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row hr-panel-head">
          <h2>{kind === 'join' ? 'Start joining' : 'Start exit'}</h2>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button>
        </div>
        <label>Employee
          <select value={f.user} onChange={(e) => pickUser(e.target.value)} required>
            <option value="">Choose…</option>
            {people.map((m) => <option key={m._id} value={m._id}>{m.name}{m.title ? ` · ${m.title}` : ''}</option>)}
          </select>
        </label>
        {kind === 'join' && <p className="muted small ck-tip">Not in the list? Add them first in <b>Employees → Add employee</b> (that makes their login).</p>}
        <div className="ck-seg">
          {Object.entries(TYPE).map(([k, l]) => <button type="button" key={k} className={f.type === k ? 'on' : ''} onClick={() => setF({ ...f, type: k })}>{l}</button>)}
        </div>
        <div className={`hr-grid ${kind === 'exit' ? 'two' : ''} ck-grid`}>
          <label>{kind === 'join' ? 'Joining date' : 'Resignation date'}<input type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} required /></label>
          {kind === 'exit' && <label>Last working day<input type="date" value={end} min={f.start} onChange={(e) => setF({ ...f, end: e.target.value })} required /></label>}
        </div>
        {kind === 'exit' && !f.end && f.type === 'employee' && <p className="muted small ck-tip">30 days notice period: the last day is set 30 days after the resignation. You can change it.</p>}
        {already && <p className="ck-warn">This person already has an open {kind === 'join' ? 'joining' : 'exit'} checklist.</p>}
        {kind === 'join' && info && (
          <div className="ck-scale">
            <b>Hiring scale</b>
            {info.scale ? (
              <>
                <span>{rupees(info.monthly)} a month · {info.scale.label}</span>
                <ul>{info.scale.rules.map((r) => <li key={r}>{r}</li>)}</ul>
              </>
            ) : <span className="muted">No salary saved for them yet (Employees → their details → salary).</span>}
          </div>
        )}
        <div className="row ck-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !f.user || already}>{busy ? 'Starting…' : 'Start checklist'}</button>
        </div>
      </form>
    </div>
  );
}

/* ---------------- one checklist ---------------- */
function Panel({ id, team, onClose, onChanged }) {
  const [c, setC] = useState(null);
  const [more, setMore] = useState({}); // items with the note / link / file row opened
  const [ask, setAsk] = useState(null);
  const [add, setAdd] = useState({ title: '', who: 'hr', due: '' });
  const [handover, setHandover] = useState(null);
  const load = useCallback(() => api(`/api/hr/checklists/${id}`).then(setC).catch((e) => notify(e.message, 'error')), [id]);
  useEffect(() => {
    load();
  }, [load]);
  const put = async (path, body, msg) => {
    try {
      const d = await api(`/api/hr/checklists/${id}${path}`, { method: 'PUT', body });
      setC(d);
      onChanged();
      if (msg) notify(msg);
      return d;
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const item = (it, body, msg) => put(`/items/${it._id}`, body, msg);
  const addItem = async (e) => {
    e.preventDefault();
    if (!add.title.trim()) return;
    try {
      setC(await api(`/api/hr/checklists/${id}/items`, { method: 'POST', body: add }));
      setAdd({ title: '', who: 'hr', due: '' });
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const loginOff = async (to) => {
    try {
      await api(`/api/team/${c.person._id}`, { method: 'PUT', body: { active: false, ...(to ? { handoverTo: to } : {}) } });
      notify(`${c.person.name} can no longer log in`);
      setHandover(null);
      load();
      onChanged();
    } catch (e) {
      if (e.data?.handover) setHandover({ count: e.data.handover, to: '' });
      else notify(e.message, 'error');
    }
  };
  if (!c) return <div className="hr-overlay"><div className="hr-panel"><p className="muted">Loading…</p></div></div>;
  const open = c.status === 'open';
  const today = todayStr();
  const groups = [['hr', 'HR does'], ['employee', 'Employee does (they tick it in their portal)']];
  return (
    <div className="hr-overlay" onClick={onClose}>
      <div className="hr-panel ck-panel" onClick={(e) => e.stopPropagation()}>
        <div className="row hr-panel-head">
          <div className="tm-who">
            <Avatar name={c.person.name} photo={c.person.photo} size={44} />
            <div>
              <h2>{c.person.name}</h2>
              <span className="tm-sub">{KIND[c.kind]} · {TYPE[c.type]}{c.status !== 'open' ? ` · ${c.status === 'done' ? 'Finished' : 'Cancelled'}` : ''}</span>
            </div>
          </div>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button>
        </div>

        <div className={`hr-grid ${c.kind === 'exit' ? 'two' : ''} ck-grid`}>
          <label>{c.kind === 'join' ? 'Joining date' : 'Resignation date'}<input type="date" value={c.start} disabled={c.status === 'cancelled'} onChange={(e) => e.target.value && put('', { start: e.target.value }, 'Dates changed · due dates moved')} /></label>
          {c.kind === 'exit' && <label>Last working day<input type="date" value={c.end} min={c.start} disabled={c.status === 'cancelled'} onChange={(e) => e.target.value && put('', { end: e.target.value }, 'Last day changed · due dates moved')} /></label>}
        </div>
        <Progress s={c.summary} />
        {c.scale && <p className="muted small">Hiring scale: {c.scale.label} · {c.scale.rules.join(' · ')}</p>}

        {groups.map(([who, label]) => {
          const items = c.items.filter((i) => i.who === who);
          if (!items.length) return null;
          return (
            <div key={who}>
              <h3>{label}</h3>
              {items.map((it) => (
                <div key={it._id} className={`ck-item ${it.done ? 'done' : ''} ${!it.done && it.due && it.due < today ? 'late' : ''}`}>
                  <div className="ck-line">
                    <input type="checkbox" checked={it.done} disabled={c.status === 'cancelled'} onChange={(e) => item(it, { done: e.target.checked }, e.target.checked ? 'Done ✓' : null)} aria-label={it.title} />
                    <div className="ck-text">
                      <b>{it.title}</b>
                      <small>
                        {it.done ? `Done by ${it.doneBy || '—'}${it.doneAt ? ` · ${fullDay(new Date(it.doneAt).toISOString().slice(0, 10))}` : ''}` : it.due ? `Due ${fullDay(it.due)}${it.due < today ? ' · late' : ''}` : 'No date'}
                        {it.file ? ' · needs a document' : ''}
                      </small>
                    </div>
                    <div className="row ck-tools">
                      <input type="date" className="ck-date" value={it.due || ''} title="Due date" disabled={c.status === 'cancelled'} onChange={(e) => item(it, { due: e.target.value })} />
                      <select className="hr-select sm" value={it.who} disabled={c.status === 'cancelled'} onChange={(e) => item(it, { who: e.target.value })} title="Who does it">
                        {Object.entries(WHO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                      </select>
                      <button className="btn ghost sm tm-del" title="Remove this item" onClick={() => setAsk({ title: `Remove "${it.title}"?`, text: 'Only from this person\u2019s checklist. The list in the settings stays.', confirm: 'Remove', danger: true, run: async () => { setC(await api(`/api/hr/checklists/${id}/items/${it._id}`, { method: 'DELETE' })); onChanged(); } })}><LuTrash2 /></button>
                    </div>
                  </div>
                  {(it.file || it.files.length > 0 || it.note || it.link || more[it._id]) ? (
                  <div className="ck-extra">
                    <FileList files={it.files} onRemove={c.status === 'cancelled' ? null : (i) => item(it, { files: it.files.filter((_, k) => k !== i) })} />
                    {it.link && <a className="hr-a" href={it.link} target="_blank" rel="noreferrer">🔗 {it.link.length > 60 ? `${it.link.slice(0, 60)}…` : it.link}</a>}
                    {c.status !== 'cancelled' && (
                      <div className="row ck-inputs">
                        <AttachButton className="btn ghost sm" forUser={c.person._id} label="Attach" onAdd={(files) => item(it, { files: [...it.files, ...files] }, 'Attached ✓ (also in their Documents)')} />
                        <input placeholder="Note" defaultValue={it.note} onBlur={(e) => e.target.value !== it.note && item(it, { note: e.target.value })} />
                        <input placeholder="Link (https://…)" defaultValue={it.link} onBlur={(e) => e.target.value !== it.link && item(it, { link: e.target.value })} />
                      </div>
                    )}
                  </div>
                  ) : c.status !== 'cancelled' && <button className="ck-more" onClick={() => setMore({ ...more, [it._id]: true })}>+ Note, link or file</button>}
                </div>
              ))}
            </div>
          );
        })}

        {c.status !== 'cancelled' && (
          <form className="row hr-addrow" onSubmit={addItem}>
            <input placeholder="Add an item for this person…" value={add.title} onChange={(e) => setAdd({ ...add, title: e.target.value })} />
            <select className="hr-select sm" value={add.who} onChange={(e) => setAdd({ ...add, who: e.target.value })}>{Object.entries(WHO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <input type="date" value={add.due} onChange={(e) => setAdd({ ...add, due: e.target.value })} />
            <button className="btn sm" disabled={!add.title.trim()}><LuPlus /> Add</button>
          </form>
        )}

        {c.kind === 'exit' && c.status !== 'cancelled' && (
          <div className="ck-login">
            <b>Login</b>
            {c.person.active ? (
              <>
                <p className="muted small">On the last day, turn off their CRM login (their data stays). {c.end > today ? `Last day is ${fullDay(c.end)}.` : ''}</p>
                <button className="btn red sm" onClick={() => setAsk({ title: `Turn off ${c.person.name}'s login?`, text: 'They will not be able to log in to the CRM or the portal any more. Their attendance, payslips and documents stay. You can turn it on again in Employees.', confirm: 'Turn off login', danger: true, run: () => loginOff() })}>Turn off login</button>
                {handover && (
                  <div className="ck-hand">
                    <p className="small">{c.person.name} has {handover.count} open client task(s). Choose who takes them over:</p>
                    <div className="row">
                      <select className="hr-select" value={handover.to} onChange={(e) => setHandover({ ...handover, to: e.target.value })}>
                        <option value="">Choose…</option>
                        {team.filter((x) => x.active && x._id !== c.person._id).map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}
                      </select>
                      <button className="btn sm" disabled={!handover.to} onClick={() => loginOff(handover.to)}>Hand over and turn off</button>
                    </div>
                  </div>
                )}
              </>
            ) : <p className="muted small">Login is turned off.</p>}
          </div>
        )}

        <div className="row ck-foot">
          {c.status === 'cancelled' ? (
            <button className="btn ghost sm" onClick={() => put('', { status: 'open' }, 'Opened again')}>Open again</button>
          ) : (
            <button className="btn ghost sm" onClick={() => setAsk({ title: `Cancel ${c.person.name}'s ${c.kind === 'join' ? 'joining' : 'exit'} checklist?`, text: 'For example when they did not join, or took the resignation back. It leaves their portal; you can open it again.', confirm: 'Cancel checklist', danger: true, run: () => put('', { status: 'cancelled' }, 'Cancelled') })}>Cancel checklist</button>
          )}
          {!open && <button className="btn ghost sm tm-del" onClick={() => setAsk({ title: 'Delete this checklist for good?', text: 'The documents already saved in their Documents stay.', confirm: 'Delete', danger: true, run: async () => { await api(`/api/hr/checklists/${id}`, { method: 'DELETE' }); onChanged(); onClose(); } })}><LuTrash2 /> Delete</button>}
        </div>
        <ConfirmDialog ask={ask} onClose={() => setAsk(null)} />
      </div>
    </div>
  );
}

/* ---------------- the four lists ---------------- */
function Settings({ onClose }) {
  const [data, setData] = useState(null);
  const [key, setKey] = useState('join_employee');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    api('/api/hr/checklists/templates').then(setData).catch((e) => notify(e.message, 'error'));
  }, []);
  if (!data) return <div className="hr-overlay"><div className="hr-panel"><p className="muted">Loading…</p></div></div>;
  const list = data.templates[key];
  const exit = key.startsWith('exit');
  const set = (next) => {
    setData({ ...data, templates: { ...data.templates, [key]: next } });
    setDirty(true);
  };
  const edit = (i, patch) => set(list.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const move = (i, d) => {
    const n = [...list];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    set(n);
  };
  const save = async () => {
    setBusy(true);
    try {
      const d = await api('/api/hr/checklists/templates', { method: 'PUT', body: { templates: data.templates } });
      setData({ ...data, templates: d.templates });
      setDirty(false);
      notify('Checklists saved ✓ (new joinings / exits use them)');
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  return (
    <div className="hr-overlay" onClick={onClose}>
      <div className="hr-panel ck-panel wide" onClick={(e) => e.stopPropagation()}>
        <div className="row hr-panel-head">
          <div>
            <h2>Checklist settings</h2>
            <span className="tm-sub">Used when a joining or an exit is started. Checklists already running don&apos;t change.</span>
          </div>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close"><LuX /></button>
        </div>
        <div className="ck-seg">
          {LISTS.map(([k, l]) => <button key={k} className={key === k ? 'on' : ''} onClick={() => setKey(k)}>{l} ({data.templates[k].length})</button>)}
        </div>
        <p className="muted small">Due date: days after (+) or before (−) the {exit ? 'resignation date or the last working day' : 'joining date'}.</p>
        {list.map((x, i) => (
          <div key={i} className="ck-trow">
            <div className="ck-move">
              <button className="btn ghost sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Up"><LuArrowUp /></button>
              <button className="btn ghost sm" disabled={i === list.length - 1} onClick={() => move(i, 1)} aria-label="Down"><LuArrowDown /></button>
            </div>
            <input value={x.title} onChange={(e) => edit(i, { title: e.target.value })} placeholder="Item" />
            <select className="hr-select sm" value={x.who} onChange={(e) => edit(i, { who: e.target.value })}>{Object.entries(WHO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <input type="number" className="hr-num" value={x.days} onChange={(e) => edit(i, { days: e.target.value === '' ? '' : Number(e.target.value) })} title="Days" />
            {exit ? (
              <select className="hr-select sm" value={x.from} onChange={(e) => edit(i, { from: e.target.value })}>
                <option value="start">days from resignation</option>
                <option value="end">days from last day</option>
              </select>
            ) : <span className="muted small ck-from">days from joining</span>}
            <label className="tm-switch" title="Asks for a document"><input type="checkbox" checked={x.file} onChange={(e) => edit(i, { file: e.target.checked })} /> Document</label>
            <button className="btn ghost sm tm-del" onClick={() => set(list.filter((_, k) => k !== i))} aria-label="Remove"><LuTrash2 /></button>
          </div>
        ))}
        <button className="btn ghost sm ck-addt" onClick={() => set([...list, { title: '', who: 'hr', from: exit ? 'end' : 'start', days: 0, file: false }])}><LuPlus /> Add item</button>
        <div className="row ck-foot">
          <button className="btn ghost" onClick={onClose}>{dirty ? 'Close without saving' : 'Close'}</button>
          <button className="btn" disabled={busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save checklists'}</button>
        </div>
      </div>
    </div>
  );
}

const css = `
.ck-actions { gap: 8px; flex-wrap: wrap; }
.ck-open { gap: 6px; flex-wrap: nowrap; justify-content: flex-end; }
.ck-views { display: inline-flex; gap: 4px; background: #f1f5f9; border-radius: 12px; padding: 4px; margin-bottom: 16px; }
.ck-views button { border: 0; background: none; border-radius: 9px; padding: 8px 18px; font: inherit; font-size: 14px; color: #475569; cursor: pointer; }
.ck-views button.on { background: #fff; color: var(--c-700, #0b87a5); font-weight: 600; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
.ck-empty { text-align: center; padding: 36px 16px; color: #64748b; }
.ck-empty svg { font-size: 34px; color: var(--c-500, #1aa9c8); }
.ck-empty p { margin: 8px auto 0; max-width: 520px; line-height: 1.55; }
.ck-prog { display: flex; flex-direction: column; gap: 4px; min-width: 150px; }
.ck-prog small { font-size: 12px; color: #64748b; }
.ck-late { color: #dc2626; font-weight: 600; }
.ck-modal { gap: 14px; width: 520px; }
.ck-modal label, .ck-panel label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: #475569; }
.ck-tip { margin: -6px 0 0; line-height: 1.5; }
.ck-warn { margin: 0; color: #b45309; background: #fffbeb; border-radius: 10px; padding: 8px 12px; font-size: 13px; }
.ck-seg { display: flex; flex-wrap: wrap; gap: 6px; }
.ck-seg button { border: 1px solid rgba(148,163,184,.35); background: #fff; border-radius: 99px; padding: 7px 14px; font: inherit; font-size: 13px; cursor: pointer; color: #334155; }
.ck-seg button.on { background: var(--c-100, #e0f7fb); border-color: var(--c-300, #7ad7ea); color: var(--c-700, #0b87a5); font-weight: 600; }
.ck-grid { align-items: end; }
.ck-scale { background: #f8fafc; border-radius: 14px; padding: 12px 14px; font-size: 13.5px; display: flex; flex-direction: column; gap: 4px; }
.ck-scale ul { margin: 4px 0 0 18px; padding: 0; color: #334155; }
.ck-foot { justify-content: space-between; gap: 10px; margin-top: 8px; flex-wrap: wrap; }
.ck-panel { gap: 14px; width: 680px; }
.ck-panel.wide { width: 920px; }
.ck-panel h3 { margin: 10px 0 2px; }
.ck-item { border: 1px solid rgba(148,163,184,.22); background: #fff; border-radius: 14px; padding: 12px 14px; margin-top: 8px; display: flex; flex-direction: column; gap: 8px; }
.ck-item.late { border-color: rgba(220,38,38,.35); background: #fff7f7; }
.ck-item.done { background: #f8fafc; }
.ck-item.done .ck-text b { text-decoration: line-through; color: #64748b; }
.ck-line { display: flex; align-items: flex-start; gap: 12px; }
.ck-line > input[type=checkbox] { width: 18px; height: 18px; margin-top: 2px; flex-shrink: 0; cursor: pointer; }
.ck-text { flex: 1; min-width: 0; }
.ck-text b { display: block; font-size: 14px; }
.ck-text small { color: #64748b; font-size: 12px; }
.ck-item.late .ck-text small { color: #dc2626; }
.ck-tools { gap: 6px; flex-wrap: nowrap; }
.ck-date { width: 140px; padding: 5px 8px; font-size: 13px; }
.ck-extra { padding-left: 30px; display: flex; flex-direction: column; gap: 6px; }
.ck-inputs { gap: 6px; flex-wrap: wrap; }
.ck-inputs input { flex: 1; min-width: 150px; padding: 6px 10px; font-size: 13px; }
.ck-login { background: #f8fafc; border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.ck-login p { margin: 0; }
.ck-hand { display: flex; flex-direction: column; gap: 6px; }
.ck-trow { display: grid; grid-template-columns: 64px minmax(220px, 1fr) 108px 68px 176px 104px 38px; gap: 10px; align-items: center; padding: 8px 0; border-bottom: 1px solid rgba(148,163,184,.15); }
.ck-trow .hr-num { width: 100%; }
.ck-trow .hr-select { min-width: 0; width: 100%; }
.ck-panel .ck-trow label.tm-switch, .ck-panel label.tm-switch { flex-direction: row; align-items: center; gap: 6px; }
.ck-more { align-self: flex-start; margin-left: 30px; background: none; border: 0; padding: 0; font: inherit; font-size: 12.5px; color: var(--c-700, #0b87a5); cursor: pointer; }
.ck-more:hover { text-decoration: underline; }
.ck-trow input:not([type=checkbox]) { padding: 7px 10px; }
.ck-move { display: flex; gap: 2px; }
.ck-from { font-size: 12px; }
.ck-addt { align-self: flex-start; }
@media (max-width: 900px) {
  .ck-trow { grid-template-columns: 1fr 1fr; }
  .ck-line { flex-wrap: wrap; }
  .ck-tools { flex-wrap: wrap; }
  .ck-extra { padding-left: 0; }
}
`;

// inside the portal the CRM's styles are not loaded: the same look, kept to this page
const portalCss = `
.ck-portal { --c: #32c1df; --c-100: #e0f7fb; --c-200: #b8ecf6; --c-300: #7ad7ea; --c-500: #1aa9c8; --c-700: #0b87a5; --muted: #64748b; --line: rgba(148,163,184,.25); color: #1e293b; }
.ck-portal .card { background: rgba(255,255,255,.85); border: 1px solid rgba(148,163,184,.2); border-radius: 22px; padding: 22px; box-shadow: 0 10px 30px rgba(30,41,59,.05); }
.ck-portal .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.ck-portal .muted { color: #64748b; }
.ck-portal .small { font-size: 13px; }
.ck-portal input, .ck-portal select { width: 100%; padding: 10px 12px; border: 1px solid rgba(15,23,42,.14); border-radius: 12px; background: #fff; color: #1e293b; font: inherit; font-size: 14px; outline: none; box-sizing: border-box; }
.ck-portal input:focus, .ck-portal select:focus { border-color: var(--c); box-shadow: 0 0 0 4px var(--c-100); }
.ck-portal input[type=checkbox] { width: auto; accent-color: var(--c-500); }
.ck-portal .ck-date { width: 140px; padding: 6px 8px; font-size: 13px; }
.ck-portal .ck-inputs input { flex: 1; min-width: 150px; width: auto; padding: 7px 10px; font-size: 13px; }
.ck-portal .ck-trow input:not([type=checkbox]) { padding: 7px 10px; }
.ck-portal .ck-trow .hr-num { width: 100%; }
.ck-portal .hr-addrow input[type=date] { width: 170px; }
.ck-portal .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 16px; border-radius: 13px; border: 1px solid transparent; background: linear-gradient(150deg, #4fcde7, #32c1df 55%, #1fb0cf); color: #fff; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.ck-portal .btn:disabled { opacity: .5; cursor: not-allowed; }
.ck-portal .btn svg { font-size: 16px; }
.ck-portal .btn.ghost { background: #fff; color: #1e293b; border-color: rgba(148,163,184,.35); }
.ck-portal .btn.ghost:hover { border-color: var(--c-300); color: var(--c-700); }
.ck-portal .btn.red { background: #fff; color: #e11d48; border-color: rgba(225,29,72,.25); }
.ck-portal .btn.red:hover { background: #e11d48; color: #fff; }
.ck-portal .btn.sm { padding: 7px 12px; font-size: 13px; border-radius: 11px; }
.ck-portal .tm-del:hover { background: rgba(225,29,72,.08) !important; color: #e11d48 !important; }
.ck-portal .hr-toolbar { justify-content: space-between; margin-bottom: 12px; gap: 12px; }
.ck-portal .hr-select { width: auto; min-width: 150px; padding: 8px 10px; }
.ck-portal .hr-select.sm { min-width: 0; padding: 5px 8px; font-size: 13px; }
.ck-portal .hr-num { width: 90px; padding: 6px 8px; }
.ck-portal .hr-grid { display: grid; grid-template-columns: 1fr; gap: 12px; align-items: end; }
.ck-portal .hr-grid.two { grid-template-columns: 1fr 1fr; }
.ck-portal .hr-a { color: var(--c-700); font-weight: 600; font-size: 13px; }
.ck-portal .hr-progress { height: 8px; border-radius: 99px; background: rgba(148,163,184,.2); overflow: hidden; }
.ck-portal .hr-progress span { display: block; height: 100%; background: linear-gradient(90deg, #5fd3eb, #1aa9c8); }
.ck-portal .hr-addrow { gap: 8px; margin: 10px 0; }
.ck-portal .hr-addrow input[type=date] { width: 170px; }
.ck-portal .hr-addrow input:not([type=date]) { flex: 1; min-width: 200px; }
.ck-portal .tm-who { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ck-portal .tm-sub { display: block; font-size: 12px; color: #64748b; }
.ck-portal .tm-off td { opacity: .55; }
.ck-portal .tm-switch { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; cursor: pointer; }
.ck-portal .badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px 4px 8px; border-radius: 999px; font-size: 12px; font-weight: 500; background: rgba(15,23,42,.05); color: #334155; }
.ck-portal .badge::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: #94a3b8; }
.ck-portal .badge.replied::before { background: #16a34a; }
.ck-portal .badge.paused::before { background: #f59e0b; }
.ck-portal .table-wrap { overflow-x: auto; }
.ck-portal table.cards { width: 100%; border-collapse: collapse; font-size: 14px; }
.ck-portal table.cards th { text-align: left; font-size: 12px; font-weight: 600; color: #64748b; padding: 10px 12px; background: rgba(224,247,251,.6); }
.ck-portal table.cards th:first-child { border-radius: 12px 0 0 12px; }
.ck-portal table.cards th:last-child { border-radius: 0 12px 12px 0; }
.ck-portal table.cards td { padding: 14px 12px; border-bottom: 1px solid rgba(148,163,184,.18); vertical-align: middle; }
.ck-portal .hr-overlay { position: fixed; inset: 0; background: rgba(14,42,51,.2); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); z-index: 60; display: flex; justify-content: flex-end; }
.ck-portal .hr-panel { background: rgba(255,255,255,.97); max-width: 100%; height: 100%; overflow-y: auto; padding: 24px; display: flex; flex-direction: column; box-sizing: border-box; box-shadow: -20px 0 60px rgba(30,41,99,.15); }
.ck-portal .hr-panel h2, .ck-portal .hr-modal h2 { margin: 0; font-size: 20px; }
.ck-portal .hr-panel h3 { font-size: 12.5px; text-transform: uppercase; letter-spacing: .05em; color: #64748b; }
.ck-portal .hr-panel-head { justify-content: space-between; align-items: flex-start; flex-wrap: nowrap; }
.ck-portal .hr-modal { margin: auto; background: #fff; border-radius: 20px; padding: 24px; max-width: calc(100% - 24px); display: flex; flex-direction: column; box-sizing: border-box; box-shadow: 0 20px 60px rgba(30,41,99,.2); }
@media (max-width: 760px) {
  .ck-portal .card { padding: 16px; border-radius: 18px; }
  .ck-portal table.cards thead { display: none; }
  .ck-portal table.cards, .ck-portal table.cards tbody, .ck-portal table.cards tr, .ck-portal table.cards td { display: block; width: 100%; box-sizing: border-box; }
  .ck-portal table.cards tr { background: #fff; border: 1px solid rgba(148,163,184,.25); border-radius: 16px; padding: 4px 14px; margin-bottom: 10px; }
  .ck-portal table.cards td { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px dashed rgba(148,163,184,.3); text-align: right; }
  .ck-portal table.cards td:last-child { border-bottom: 0; }
  .ck-portal table.cards td::before { content: attr(data-label); font-size: 12px; font-weight: 600; color: #64748b; text-align: left; }
  .ck-portal table.cards td:first-child { display: block; text-align: left; }
  .ck-portal table.cards td:first-child::before { content: none; }
  .ck-portal .hr-grid.two { grid-template-columns: 1fr; }
  .ck-portal .hr-panel { padding: 18px; }
}
`;
