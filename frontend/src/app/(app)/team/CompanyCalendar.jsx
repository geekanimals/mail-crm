'use client';
// Company calendar (HR): holidays (no attendance needed that day), optional holidays, birthdays (a paid holiday for the
// person), Geek / special / UN days. Import the "Holiday and Birthday Tracker" sheet, add or remove days, set who gets the
// posting tasks and how early, and the birthday gift line. Replaces the old Holidays list (main holidays are the same data).
import { useCallback, useEffect, useRef, useState } from 'react';
import { LuPlus, LuSettings2, LuTrash2, LuUpload, LuX } from 'react-icons/lu';
import { api, notify, setUrlParams, urlParam } from '@/lib/api';
import { ConfirmDialog } from '@/lib/hr';
import MonthCalendar from '@/lib/MonthCalendar';

const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
const POST_KINDS = [['un', 'UN days'], ['owned', 'Geek days'], ['special', 'Special days'], ['main', 'Holidays'], ['optional', 'Optional holidays']];
const toBase64 = (file) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = bad; r.readAsDataURL(file); });

export default function CompanyCalendar() {
  const [month, setMonthState] = useState(() => urlParam('month', thisMonth()));
  const setMonth = (m) => { setMonthState(m); setUrlParams({ month: m === thisMonth() ? '' : m }); };
  const year = month.slice(0, 4);
  const [d, setD] = useState(null);
  const [add, setAdd] = useState(null);
  const [panel, setPanel] = useState(false);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState('');
  const file = useRef(null);
  const load = useCallback(() => api('/api/hr/calendar', { query: { year } }).then(setD).catch((e) => notify(e.message, 'error')), [year]);
  useEffect(() => {
    load();
  }, [load]);

  const importFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setBusy('import');
    try {
      const r = await api('/api/hr/calendar/import', { method: 'POST', body: { data: await toBase64(f) } });
      notify(`Imported ${r.rows} rows: ${r.holidays} holidays, ${r.events} other days, ${r.birthdays.length} birthdays on the team${r.noDate.length ? ` · no date: ${r.noDate.join(', ')}` : ''}`);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy('');
  };
  const save = async (e) => {
    e.preventDefault();
    setBusy('add');
    try {
      await api('/api/hr/calendar', { method: 'POST', body: add });
      notify('Added to the calendar');
      setAdd(null);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy('');
  };
  const remove = (x) => setAsk({
    title: `Remove “${x.title}”?`, text: x.kind === 'main' ? 'It stops being a holiday: that day needs attendance again.' : x.kind === 'birthday' ? 'Their birthday is taken off the calendar (no wishes, no birthday holiday).' : 'It is taken off the calendar.', confirm: 'Remove', danger: true,
    run: async () => {
      if (x.kind === 'main') await api(`/api/hr/calendar/holiday/${x.holidayId}`, { method: 'DELETE' });
      else if (x.kind === 'birthday' && x.user) await api(`/api/hr/calendar/birthday/${x.user}`, { method: 'DELETE' });
      else await api(`/api/hr/calendar/event/${x._id}`, { method: 'DELETE' });
      notify('Removed');
      load();
    },
  });

  if (!d) return <p className="muted">Loading…</p>;
  const inMonth = d.days.filter((x) => x.day.slice(0, 7) === month);
  const posterName = d.team.find((t) => t._id === d.settings.poster)?.name;
  return (
    <>
      <div className="row hr-between cc-bar">
        <p className="muted small cc-line">
          Holidays need no attendance · birthdays are a paid holiday for that person · posting tasks go to {posterName ? <b>{posterName}</b> : <b>nobody yet</b>} {d.settings.daysBefore} day{d.settings.daysBefore === 1 ? '' : 's'} before · AI: {d.ai ? 'on (Gemini)' : 'off — plain wording is used'}
          <br />Calendar sheet: {d.sheet ? `synced ${new Date(d.sheet.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'not connected yet'} · Everyone’s Google Calendar: {d.google?.connected ? 'on (holidays, optional holidays, Geek and special days)' : 'off until Google Calendar is connected (Meetings page)'}
        </p>
        <div className="row">
          <input ref={file} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={importFile} />
          <button className="btn ghost sm" disabled={busy === 'import'} onClick={() => file.current?.click()}><LuUpload /> {busy === 'import' ? 'Importing…' : 'Import the sheet'}</button>
          <button className="btn ghost sm" onClick={() => setPanel(true)}><LuSettings2 /> Settings &amp; birthdays</button>
          <button className="btn sm" onClick={() => setAdd({ day: `${month}-01`, kind: 'main', title: '', user: '', notes: '' })}><LuPlus /> Add a day</button>
        </div>
      </div>
      <div className="card">
        <MonthCalendar
          month={month}
          onMonth={setMonth}
          days={inMonth}
          renderItem={(x) => (x.kind === 'leave' || x.kind === 'meeting' ? null : <button className="btn ghost sm tm-del" title="Remove" onClick={() => remove(x)}><LuTrash2 /></button>)}
        />
      </div>

      {add && (
        <div className="cc-ov" onClick={() => setAdd(null)}>
          <form className="cc-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <div className="cc-mhead"><h2>Add a day</h2><button type="button" onClick={() => setAdd(null)} aria-label="Close"><LuX /></button></div>
            <div className="cc-grid">
              <label className="field">Date<input type="date" required value={add.day} onChange={(e) => setAdd({ ...add, day: e.target.value })} /></label>
              <label className="field">Kind
                <select value={add.kind} onChange={(e) => setAdd({ ...add, kind: e.target.value })}>
                  {Object.entries(d.kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              {add.kind === 'birthday' ? (
                <label className="field cc-wide">Whose birthday
                  <select value={add.user} onChange={(e) => setAdd({ ...add, user: e.target.value })}>
                    <option value="">Someone not on the team (type the name below)</option>
                    {d.team.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
                  </select>
                </label>
              ) : null}
              {(add.kind !== 'birthday' || !add.user) && <label className="field cc-wide">{add.kind === 'birthday' ? 'Name' : 'Name of the day'}<input required value={add.title} onChange={(e) => setAdd({ ...add, title: e.target.value })} placeholder={add.kind === 'main' ? 'e.g. Republic Day' : add.kind === 'birthday' ? 'e.g. Mayank' : 'e.g. World Braille Day'} /></label>}
            </div>
            <p className="muted small">{add.kind === 'main' ? 'A holiday: nobody needs to check in and nobody is marked absent.' : add.kind === 'birthday' ? 'Everyone is reminded the day before; a team member gets a surprise card and the day as a paid holiday.' : 'Shows on everyone’s calendar; it can make a posting task (see Settings).'}</p>
            <div className="row"><button className="btn" disabled={busy === 'add'}>{busy === 'add' ? 'Saving…' : 'Add'}</button><button type="button" className="btn ghost" onClick={() => setAdd(null)}>Cancel</button></div>
          </form>
        </div>
      )}

      {panel && <Settings d={d} onClose={() => setPanel(false)} onSaved={load} />}
      <ConfirmDialog ask={ask} onClose={() => setAsk(null)} />
      <style>{css}</style>
    </>
  );
}

function Settings({ d, onClose, onSaved }) {
  const [s, setS] = useState(d.settings);
  const [bdays, setBdays] = useState(() => Object.fromEntries(d.team.map((t) => [t._id, t.birthday ? `${d.year}-${t.birthday}` : ''])));
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/hr/calendar/settings', { method: 'PUT', body: s });
      for (const t of d.team) {
        const was = t.birthday ? `${d.year}-${t.birthday}` : '';
        if (bdays[t._id] === was) continue;
        if (bdays[t._id]) await api('/api/hr/calendar', { method: 'POST', body: { day: bdays[t._id], kind: 'birthday', user: t._id } });
        else await api(`/api/hr/calendar/birthday/${t._id}`, { method: 'DELETE' });
      }
      notify('Saved');
      onSaved();
      onClose();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  const runNow = async () => {
    try {
      const r = await api('/api/hr/calendar/run', { method: 'POST' });
      notify(`Done: ${r.posts} posting task(s), ${r.notes} birthday notice(s) — nothing is ever sent twice`);
      onSaved();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <div className="cc-ov" onClick={onClose}>
      <form className="cc-modal wide" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="cc-mhead"><h2>Settings &amp; birthdays</h2><button type="button" onClick={onClose} aria-label="Close"><LuX /></button></div>
        <h3>Posting tasks</h3>
        <div className="cc-grid">
          <label className="field">Posting tasks go to
            <select value={s.poster || ''} onChange={(e) => setS({ ...s, poster: e.target.value })}>
              <option value="">Nobody (no posting tasks)</option>
              {d.team.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
            </select>
          </label>
          <label className="field">How early
            <select value={s.daysBefore} onChange={(e) => setS({ ...s, daysBefore: Number(e.target.value) })}>
              {[0, 1, 2, 3, 5, 7].map((n) => <option key={n} value={n}>{n === 0 ? 'On the day' : `${n} day${n > 1 ? 's' : ''} before`}</option>)}
            </select>
          </label>
        </div>
        <div className="cc-kinds">
          {POST_KINDS.map(([k, l]) => (
            <label key={k}><input type="checkbox" checked={s.kinds.includes(k)} onChange={(e) => setS({ ...s, kinds: e.target.checked ? [...s.kinds, k] : s.kinds.filter((x) => x !== k) })} /> {l}</label>
          ))}
        </div>
        <p className="muted small">They can do it themselves or pass it to someone in their team. {d.ai ? 'Each task comes with an AI post idea and caption.' : 'Add GEMINI_API_KEY on the server for AI post ideas.'}</p>

        <h3>Birthday card</h3>
        <label className="field">Gift line (shown the day before, on their portal)<textarea rows={3} value={s.gift} onChange={(e) => setS({ ...s, gift: e.target.value })} /></label>

        <h3>Team birthdays</h3>
        <div className="cc-bdays">
          {d.team.map((t) => (
            <label key={t._id}><span>{t.name}</span><input type="date" value={bdays[t._id] || ''} onChange={(e) => setBdays({ ...bdays, [t._id]: e.target.value })} /></label>
          ))}
        </div>
        <p className="muted small">Only the day and month count; it repeats every year. {d.lastRun ? `This morning's job last ran ${new Date(d.lastRun.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.` : ''}</p>
        <div className="row">
          <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn ghost" onClick={runNow} title="Make today's posting tasks and birthday notices now (it runs by itself every morning at 9)">Run today&apos;s reminders now</button>
        </div>
      </form>
    </div>
  );
}

const css = `
.cc-bar { margin-bottom: 14px; align-items: center; }
.cc-line { margin: 0; max-width: 760px; line-height: 1.55; }
.cc-ov { position: fixed; inset: 0; background: rgba(14,42,51,.2); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); z-index: 40; display: flex; align-items: center; justify-content: center; }
.cc-modal { background: #fff; border-radius: 20px; padding: 26px; width: 520px; max-width: calc(100% - 24px); max-height: calc(100vh - 40px); overflow-y: auto; display: grid; gap: 14px; box-shadow: 0 20px 60px rgba(30,41,99,.2); }
.cc-modal.wide { width: 720px; }
.cc-modal h3 { font-size: 12.5px; text-transform: uppercase; letter-spacing: .05em; color: #64748b; margin: 8px 0 0; }
.cc-mhead { display: flex; justify-content: space-between; align-items: center; }
.cc-mhead h2 { margin: 0; }
.cc-mhead button { background: none; border: 0; cursor: pointer; color: #64748b; font-size: 18px; }
.cc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.cc-wide { grid-column: 1 / -1; }
.cc-kinds { display: flex; flex-wrap: wrap; gap: 8px 18px; font-size: 14px; }
.cc-kinds label { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.cc-kinds input { width: auto; }
.cc-bdays { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 18px; }
.cc-bdays label { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 14px; }
.cc-bdays input { width: 170px; }
@media (max-width: 640px) { .cc-grid, .cc-bdays { grid-template-columns: 1fr; } }
`;
