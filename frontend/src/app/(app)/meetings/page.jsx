'use client';
// Meetings (admin): make a meeting now or for later, with employees, leads / contacts and outside guests.
// With Google Calendar connected (HR ma'am's account) each meeting gets a Google Meet link, sits on her calendar and Google
// invites and reminds everyone; employees also see it on their portal Home. ?new=1 (New + → Meeting) opens the form.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LuCalendarPlus, LuCheck, LuExternalLink, LuPencil, LuPlus, LuVideo, LuX } from 'react-icons/lu';
import { api, notify, setUrlParams, urlParam } from '@/lib/api';
import { ConfirmDialog } from '@/lib/hr';

const MINS = [15, 30, 45, 60, 90, 120];
const ist = (d, o) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
const dayKey = (d) => ist(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
const dayName = (d) => {
  const k = dayKey(d);
  if (k === dayKey(new Date())) return 'Today';
  if (k === dayKey(Date.now() + 86400000)) return 'Tomorrow';
  return ist(d, { weekday: 'long', day: 'numeric', month: 'short' });
};
const hm = (d) => ist(d, { hour: 'numeric', minute: '2-digit' });
const istParts = (d) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};
const blank = () => ({ title: '', when: 'later', ...istParts(Date.now() + 3600000), mins: 30, users: [], contacts: [], emails: '', meet: true, link: '', place: '', agenda: '' });

export default function MeetingsPage() {
  const [view, setViewState] = useState(() => urlParam('view', 'upcoming')); // kept in the address: a refresh shows the same list
  const setView = (v) => {
    setViewState(v);
    setUrlParams({ view: v === 'past' ? 'past' : '' });
  };
  const [d, setD] = useState(null);
  const [form, setForm] = useState(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('new') === '1' ? blank() : null));
  const [ask, setAsk] = useState(null);
  const load = useCallback(() => api('/api/meetings', { query: { when: view } }).then(setD).catch((e) => notify(e.message, 'error')), [view]);
  useEffect(() => {
    load();
  }, [load]);
  // back from Google after "Connect Google Calendar"
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('calendar') === 'connected') notify(`Google Calendar connected${q.get('email') ? ` (${q.get('email')})` : ''}`);
    if (q.get('calendar') === 'error') notify(`Google Calendar was not connected: ${q.get('why') || 'try again'}`, 'error');
    if (q.get('calendar') || q.get('new')) setUrlParams({ calendar: '', email: '', why: '', new: '' });
  }, []);

  const connect = async () => {
    try {
      window.location.assign((await api('/api/meetings/google/connect', { method: 'POST' })).url);
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const disconnect = () => setAsk({
    title: 'Disconnect Google Calendar?', text: 'New meetings will get no Meet link and the invite goes by email instead. Meetings already made stay in the calendar.', confirm: 'Disconnect', danger: true,
    run: async () => { await api('/api/meetings/google/disconnect', { method: 'POST' }); notify('Disconnected'); load(); },
  });
  const cancel = (m) => setAsk({
    title: `Cancel “${m.title}”?`, text: 'Everyone invited is told it is cancelled, and it is taken off the calendars.', confirm: 'Cancel meeting', danger: true,
    run: async () => { const r = await api(`/api/meetings/${m._id}/cancel`, { method: 'POST' }); notify(r.warning || 'Meeting cancelled — everyone is told', r.warning ? 'error' : undefined); load(); },
  });
  const done = async (m) => {
    try {
      await api(`/api/meetings/${m._id}/done`, { method: 'POST' });
      notify('Marked done');
      load();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const edit = (m) => {
    const p = istParts(m.at);
    setForm({
      _id: m._id, title: m.title, when: 'later', ...p, mins: m.mins, meet: m.meet, link: m.meet ? '' : m.link, place: m.place, agenda: m.agenda,
      users: m.people.filter((x) => x.kind === 'team').map((x) => ({ _id: x.user, name: x.name })),
      contacts: m.people.filter((x) => x.kind === 'lead').map((x) => ({ _id: x.contact, name: x.name, email: x.email })),
      emails: m.people.filter((x) => x.kind === 'guest').map((x) => x.email).join(', '),
    });
  };

  const g = d?.google;
  const groups = useMemo(() => {
    const out = [];
    for (const m of d?.meetings || []) {
      const name = dayName(m.at);
      if (!out.length || out.at(-1).name !== name) out.push({ name, list: [] });
      out.at(-1).list.push(m);
    }
    return out;
  }, [d]);
  return (
    <>
      <style>{css}</style>
      <div className="page-title">
        <div>
          <h1>Meetings</h1>
          <p>Make a meeting here — everyone is invited and it goes on the calendar.</p>
        </div>
        <button className="btn" onClick={() => setForm(blank())}><LuCalendarPlus /> New meeting</button>
      </div>

      {g && !g.connected && (
        <div className="card mt-connect">
          <div>
            <b>Connect Google Calendar</b>
            <p className="muted">{g.configured ? 'Sign in with HR ma’am’s Google account once. Then every meeting gets a Google Meet link, sits on her calendar, and Google invites and reminds everyone.' : 'One server setting is missing (GOOGLE_CLIENT_SECRET). Until then, invites go by email with no Meet link.'}</p>
            <p className="muted small">Redirect URI for Google Cloud: <code className="mt-code">{g.redirectUri}</code></p>
          </div>
          {g.configured && <button className="btn" onClick={connect}>Connect Google Calendar</button>}
        </div>
      )}
      {g?.connected && <p className="mt-gline"><i /> Google Calendar connected{g.email ? ` · ${g.email}` : ''} · <button onClick={disconnect}>Disconnect</button></p>}

      <div className="mt-sub">
        <button className={view === 'upcoming' ? 'on' : ''} onClick={() => setView('upcoming')}>Upcoming</button>
        <button className={view === 'past' ? 'on' : ''} onClick={() => setView('past')}>Past &amp; cancelled</button>
      </div>

      {!d ? <p className="muted">Loading…</p> : !groups.length ? (
        <div className="card mt-empty">
          <b>{view === 'upcoming' ? 'No meetings coming up' : 'No past meetings'}</b>
          {view === 'upcoming' && <button className="btn" onClick={() => setForm(blank())}><LuPlus /> New meeting</button>}
        </div>
      ) : groups.map((grp) => (
        <div key={grp.name} className="mt-day">
          <h3>{grp.name}</h3>
          {grp.list.map((m) => {
            const live = m.status === 'set' && Date.now() >= new Date(m.at) - 10 * 60000 && Date.now() <= new Date(m.at).getTime() + m.mins * 60000;
            return (
              <div key={m._id} className={`card mt-item ${m.status !== 'set' ? 'off' : ''}`}>
                <div className="mt-time">
                  <b>{hm(m.at)}</b>
                  <small>{m.mins} min</small>
                  {live && <span className="mt-live">Now</span>}
                  {m.status === 'cancelled' && <span className="mt-tag cancel">Cancelled</span>}
                  {m.status === 'done' && <span className="mt-tag done">Done</span>}
                </div>
                <div className="mt-main">
                  <b>{m.title}{m.source === 'calendar' && <span className="mt-src" title="Made straight in Google Calendar — the CRM read it in">From Google Calendar</span>}</b>
                  <div className="mt-people">{m.people.map((p, i) => <span key={i} className={`mt-p k-${p.kind}`} title={p.email}>{p.name || p.email}</span>)}</div>
                  {m.agenda && <p className="muted small">{m.agenda}</p>}
                  {m.place && <small className="muted">Place: {m.place}</small>}
                </div>
                <div className="mt-act">
                  {m.link && m.status === 'set' && <a className={`btn sm ${live ? '' : 'ghost'}`} href={m.link} target="_blank" rel="noreferrer"><LuVideo /> Join</a>}
                  {m.google?.htmlLink && <a className="btn ghost sm" href={m.google.htmlLink} target="_blank" rel="noreferrer" title="Open in Google Calendar"><LuExternalLink /></a>}
                  {m.status === 'set' && <button className="btn ghost sm" onClick={() => edit(m)}><LuPencil /> Change</button>}
                  {m.status === 'set' && new Date(m.at) < new Date() && <button className="btn ghost sm" onClick={() => done(m)}><LuCheck /> Done</button>}
                  {m.status === 'set' && <button className="btn ghost sm mt-del" onClick={() => cancel(m)}><LuX /> Cancel</button>}
                </div>
              </div>
            );
          })}
        </div>
      ))}

      {form && <MeetingForm f={form} setF={setForm} google={g} onSaved={load} />}
      <ConfirmDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function MeetingForm({ f, setF, google, onSaved }) {
  const [team, setTeam] = useState([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/api/meetings/team').then((r) => setTeam(r.team)).catch(() => {});
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) return undefined;
    const t = setTimeout(() => api('/api/contacts', { query: { q: q.trim(), limit: 8 } }).then((r) => setFound((r.items || []).filter((c) => c.email))).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q]);
  const picked = (u) => f.users.some((x) => String(x._id) === String(u._id));
  const toggle = (u) => setF({ ...f, users: picked(u) ? f.users.filter((x) => String(x._id) !== String(u._id)) : [...f.users, u] });
  const addContact = (c) => {
    if (!f.contacts.some((x) => x._id === c._id)) setF({ ...f, contacts: [...f.contacts, { _id: c._id, name: c.name, email: c.email, company: c.companyId?.name || c.company }] });
    setQ('');
    setFound([]);
  };
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        title: f.title, when: f.when, date: f.date, time: f.time, mins: f.mins, meet: f.meet, link: f.link, place: f.place, agenda: f.agenda,
        people: { users: f.users.map((x) => x._id), contacts: f.contacts.map((x) => x._id), emails: f.emails },
      };
      const r = f._id ? await api(`/api/meetings/${f._id}`, { method: 'PUT', body }) : await api('/api/meetings', { method: 'POST', body });
      notify(r.warning || (f._id ? 'Meeting changed — everyone is told' : 'Meeting made — everyone is invited'), r.warning ? 'error' : undefined);
      setF(null);
      onSaved();
      if (!f._id && f.when === 'now' && r.meeting.link) window.open(r.meeting.link, '_blank', 'noopener');
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  const count = f.users.length + f.contacts.length + f.emails.split(/[,\s;]+/).filter(Boolean).length;
  return (
    <div className="mt-ov" onClick={() => setF(null)}>
      <form className="mt-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>{f._id ? 'Change meeting' : 'New meeting'}</h2>
        <label className="field">What is it about? *<input required autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Weekly review, Call with Fit.Zone" /></label>

        <div className="mt-row">
          {!f._id && (
            <div className="mt-seg">
              <button type="button" className={f.when === 'now' ? 'on' : ''} onClick={() => setF({ ...f, when: 'now' })}>Now</button>
              <button type="button" className={f.when === 'later' ? 'on' : ''} onClick={() => setF({ ...f, when: 'later' })}>Schedule</button>
            </div>
          )}
          {f.when === 'later' && <>
            <label className="field">Date<input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
            <label className="field">Time<input type="time" required value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></label>
          </>}
          <label className="field">How long<select value={f.mins} onChange={(e) => setF({ ...f, mins: Number(e.target.value) })}>{MINS.map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} hr`}</option>)}</select></label>
        </div>

        <h3>Who joins {count ? `(${count})` : ''}</h3>
        <div className="mt-team">
          {team.map((u) => (
            <button type="button" key={u._id} className={picked(u) ? 'on' : ''} onClick={() => toggle(u)} title={u.email}>{picked(u) && <LuCheck />}{u.name}</button>
          ))}
        </div>
        <div className="mt-search">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Add a lead or contact — type a name, company or email" />
          {q.trim().length >= 2 && found.length > 0 && (
            <div className="mt-found">
              {found.map((c) => <button type="button" key={c._id} onClick={() => addContact(c)}><b>{c.name || c.email}</b><small>{[c.companyId?.name || c.company, c.email].filter(Boolean).join(' · ')}</small></button>)}
            </div>
          )}
        </div>
        {f.contacts.length > 0 && <div className="mt-people">{f.contacts.map((c) => <span key={c._id} className="mt-p k-lead">{c.name || c.email}<button type="button" onClick={() => setF({ ...f, contacts: f.contacts.filter((x) => x._id !== c._id) })}><LuX /></button></span>)}</div>}
        <label className="field">Other people (emails)<input value={f.emails} onChange={(e) => setF({ ...f, emails: e.target.value })} placeholder="name@company.com, another@company.com" /></label>

        <h3>Where</h3>
        <label className="mt-check"><input type="checkbox" checked={f.meet} onChange={(e) => setF({ ...f, meet: e.target.checked })} /> Google Meet link {google?.connected ? '(made automatically)' : '(connect Google Calendar first)'}</label>
        {!f.meet && <label className="field">Link (Zoom, Teams…)<input value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} placeholder="https://…" /></label>}
        <label className="field">Place (if in person)<input value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} placeholder="e.g. Office meeting room" /></label>
        <label className="field">Agenda<textarea rows={3} value={f.agenda} onChange={(e) => setF({ ...f, agenda: e.target.value })} placeholder="What will you talk about?" /></label>
        <p className="muted small">Everyone gets an invite{google?.connected ? ' from Google Calendar with the Meet link, and a reminder 10 minutes before' : ' by email with a calendar file'}. Employees also see it on their portal Home.</p>
        <div className="row">
          <button className="btn" disabled={busy || !count}>{busy ? 'Saving…' : f._id ? 'Save & tell everyone' : f.when === 'now' ? 'Start meeting' : 'Make meeting'}</button>
          <button type="button" className="btn ghost" onClick={() => setF(null)}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

const css = `
.mt-connect { display: flex; justify-content: space-between; align-items: center; gap: 20px; border: 1px solid rgba(14,165,198,.25); }
.mt-connect p { margin: 4px 0 0; max-width: 760px; line-height: 1.55; }
.mt-connect .btn { flex-shrink: 0; }
.mt-code { background: #f1f5f9; padding: 2px 8px; border-radius: 6px; font-size: 12.5px; user-select: all; }
.mt-gline { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #475569; margin: 0 0 14px; }
.mt-gline i { width: 8px; height: 8px; border-radius: 50%; background: #10b981; display: inline-block; }
.mt-gline button { background: none; border: 0; padding: 0; color: #64748b; text-decoration: underline; cursor: pointer; font: inherit; }
.mt-sub, .mt-seg { display: inline-flex; width: fit-content; gap: 4px; background: #f1f5f9; border-radius: 12px; padding: 4px; margin-bottom: 16px; }
.mt-seg { margin: 0; align-self: end; }
.mt-sub button, .mt-seg button { border: 0; background: none; border-radius: 9px; padding: 8px 18px; font: inherit; font-size: 14px; color: #475569; cursor: pointer; }
.mt-sub button.on, .mt-seg button.on { background: #fff; color: var(--c-700, #0b87a5); font-weight: 600; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
.mt-empty { text-align: center; display: grid; gap: 12px; justify-items: center; padding: 40px 20px; }
.mt-day { margin-bottom: 20px; }
.mt-day h3 { font-size: 13px; text-transform: uppercase; letter-spacing: .05em; color: #64748b; margin: 0 0 10px; }
.mt-item { display: grid; grid-template-columns: 110px 1fr auto; gap: 20px; align-items: start; margin-bottom: 10px; }
.mt-item.off { opacity: .6; }
.mt-time { display: grid; gap: 4px; justify-items: start; }
.mt-time b { font-size: 18px; color: var(--c-700, #0b87a5); }
.mt-time small { color: #64748b; }
.mt-live { font-size: 11.5px; font-weight: 700; color: #fff; background: #10b981; padding: 2px 9px; border-radius: 99px; }
.mt-tag { font-size: 11.5px; font-weight: 600; padding: 2px 9px; border-radius: 99px; }
.mt-tag.cancel { background: #fee2e2; color: #b91c1c; } .mt-tag.done { background: #dcfce7; color: #15803d; }
.mt-main { display: grid; gap: 8px; min-width: 0; }
.mt-main b { font-size: 15.5px; }
.mt-src { margin-left: 10px; font-size: 11.5px; font-weight: 600; padding: 2px 9px; border-radius: 99px; background: #eef2ff; color: #4338ca; vertical-align: middle; }
.mt-main p { margin: 0; }
.mt-people { display: flex; flex-wrap: wrap; gap: 6px; }
.mt-p { display: inline-flex; align-items: center; gap: 4px; font-size: 12.5px; padding: 3px 10px; border-radius: 99px; background: #f1f5f9; color: #334155; }
.mt-p.k-team { background: #e0f2fe; color: #075985; } .mt-p.k-lead { background: #fef3c7; color: #92400e; }
.mt-p button { background: none; border: 0; padding: 0; cursor: pointer; color: inherit; display: inline-flex; }
.mt-act { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.mt-del:hover { color: #e11d48 !important; }
.mt-ov { position: fixed; inset: 0; background: rgba(14,42,51,.2); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); z-index: 40; display: flex; align-items: center; justify-content: center; }
.mt-modal { background: #fff; border-radius: 20px; padding: 26px; width: 660px; max-width: calc(100% - 24px); max-height: calc(100vh - 40px); overflow-y: auto; display: grid; gap: 14px; box-shadow: 0 20px 60px rgba(30,41,99,.2); }
.mt-modal h2 { margin: 0; }
.mt-modal h3 { font-size: 12.5px; text-transform: uppercase; letter-spacing: .05em; color: #64748b; margin: 6px 0 0; }
.mt-row { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.mt-row .field { flex: 1; min-width: 130px; }
.mt-team { display: flex; flex-wrap: wrap; gap: 8px; }
.mt-team button { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; border-radius: 99px; border: 1px solid rgba(148,163,184,.4); background: #fff; font: inherit; font-size: 13.5px; color: #334155; cursor: pointer; }
.mt-team button.on { background: #e0f2fe; border-color: #7dd3fc; color: #075985; font-weight: 600; }
.mt-search { position: relative; }
.mt-search input { width: 100%; }
.mt-found { position: absolute; left: 0; right: 0; top: calc(100% + 4px); z-index: 5; background: #fff; border-radius: 12px; border: 1px solid rgba(148,163,184,.3); box-shadow: 0 12px 30px rgba(30,41,99,.14); padding: 6px; display: grid; max-height: 260px; overflow-y: auto; }
.mt-found button { display: grid; gap: 2px; text-align: left; border: 0; background: none; padding: 8px 10px; border-radius: 8px; cursor: pointer; font: inherit; }
.mt-found button:hover { background: #f0f9ff; }
.mt-found small { color: #64748b; font-size: 12px; }
.mt-check { display: flex; gap: 8px; align-items: center; font-size: 14px; cursor: pointer; }
.mt-check input { width: auto; }
@media (max-width: 760px) { .mt-item { grid-template-columns: 1fr; } .mt-act { justify-content: flex-start; } .mt-connect { flex-direction: column; align-items: flex-start; } }
`;
