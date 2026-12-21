'use client';
// Joining & Exit (HR): start a joining or an exit for someone, tick the items, change the lists.
// The employee sees the same checklist on the Home page of their portal and ticks their own items.
import { useCallback, useEffect, useState } from 'react';
import { LuArrowDown, LuArrowUp, LuListChecks, LuLogIn, LuLogOut, LuPlus, LuSettings, LuTrash2, LuX } from 'react-icons/lu';
import { api, notify } from '@/lib/api';
import { AttachButton, Avatar, ConfirmDialog, FileList, addDay, fullDay, rupees, todayStr } from '@/lib/hr';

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

export default function Checklists({ team, reloadOverview }) {
  const [status, setStatus] = useState('open');
  const [list, setList] = useState(null);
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

  const counts = (list || []).reduce((a, c) => (c.status === 'open' ? { ...a, [c.kind]: (a[c.kind] || 0) + 1, late: a.late + c.summary.late } : a), { late: 0 });
  return (
    <>
      <style>{css}</style>
      <div className="card">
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
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Person</th><th>Checklist</th><th>Dates</th><th>Progress</th><th>Next due</th><th /></tr></thead>
              <tbody>
                {list.map((c) => (
                  <tr key={c._id} className={c.status === 'open' ? '' : 'tm-off'}>
                    <td data-label="Person"><div className="tm-who"><Avatar name={c.person.name} photo={c.person.photo} size={34} /><div><b>{c.person.name}</b><span className="tm-sub">{c.person.title || c.person.email}</span></div></div></td>
                    <td data-label="Checklist"><span className={`badge ${c.kind === 'join' ? 'replied' : 'paused'}`}>{KIND[c.kind]}</span> <span className="muted small">{TYPE[c.type]}</span>{c.status !== 'open' && <span className="tm-sub">{c.status === 'done' ? 'Finished' : 'Cancelled'}</span>}</td>
                    <td data-label="Dates">{c.kind === 'join' ? <>Joins {fullDay(c.start)}</> : <>Resigned {fullDay(c.start)}<span className="tm-sub">Last day {fullDay(c.end)}</span></>}</td>
                    <td data-label="Progress"><Progress s={c.summary} /></td>
                    <td data-label="Next due">{c.status === 'open' && c.summary.next ? <span className={c.summary.next < todayStr() ? 'ck-late' : ''}>{fullDay(c.summary.next)}</span> : '—'}</td>
                    <td><button className="btn sm" onClick={() => setOpenId(c._id)}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {start && <StartForm kind={start} team={team || []} onClose={() => setStart(null)} onDone={(c) => { setStart(null); changed(); setOpenId(c._id); }} />}
      {openId && <Panel id={openId} team={team || []} onClose={() => setOpenId(null)} onChanged={changed} />}
      {settings && <Settings onClose={() => setSettings(false)} />}
    </>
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
