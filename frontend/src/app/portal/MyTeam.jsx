'use client';
// My team (a head, e.g. Atul sir for Bhushan): give tasks to the people who report to you and see each one's day —
// check-in, the day's task list (done / not done), the tasks given to them, meetings and their Bounty campaign tasks.
// HR and the admin still see and manage everyone in the CRM.
import { useCallback, useEffect, useState } from 'react';
import { LuPencil, LuPlus, LuTrash2, LuX } from 'react-icons/lu';
import { api, notify } from '@/lib/api';
import { Avatar } from '@/lib/hr';

const blank = (user) => ({ user, title: '', details: '', due: '', priority: 'normal' });
const hm = (d) => (d ? new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');
const dueText = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');

export default function MyTeam() {
  const [d, setD] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('/api/me/team').then(setD).catch((e) => notify(e.message, 'error')), []);
  useEffect(() => {
    load();
    const iv = setInterval(() => document.visibilityState === 'visible' && load(), 120000);
    return () => clearInterval(iv);
  }, [load]);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (form._id) await api(`/api/me/team/tasks/${form._id}`, { method: 'PUT', body: form });
      else await api('/api/me/team/tasks', { method: 'POST', body: form });
      notify(form._id ? 'Task changed' : 'Task given — they are told on their portal');
      setForm(null);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  const remove = async (t) => {
    try {
      await api(`/api/me/team/tasks/${t._id}`, { method: 'DELETE' });
      notify('Task removed');
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  if (!d) return <p className="pt-muted">Loading…</p>;
  if (!d.team.length) return <section className="pt-card"><p className="pt-muted">Nobody reports to you yet. HR sets this on each person&apos;s page.</p></section>;
  return (
    <>
      <style>{css}</style>
      {d.team.map((m) => {
        const open = m.given.filter((t) => t.status !== 'done');
        const done = m.given.filter((t) => t.status === 'done');
        const t = m.today;
        return (
          <section key={m._id} className="pt-card mt-card">
            <div className="mt-head">
              <div className="mt-who">
                <Avatar name={m.name} photo={m.photo} size={44} />
                <div>
                  <b>{m.name}</b>
                  <small>{[m.title, m.code].filter(Boolean).join(' · ')}</small>
                </div>
              </div>
              <span className={`mt-state ${!t ? 'out' : t.checkOut ? 'done' : t.paused ? 'pause' : t.onBreak ? 'brk' : 'in'}`}>
                {!t ? 'Not checked in' : t.checkOut ? `Checked out ${hm(t.checkOut)}` : t.paused ? `Paused · in ${hm(t.checkIn)}` : t.onBreak ? `On a break · in ${hm(t.checkIn)}` : `Working · in ${hm(t.checkIn)}`}
              </span>
              <button className="pt-btn solid" onClick={() => setForm(blank(m._id))}><LuPlus /> Give a task</button>
            </div>

            <div className="mt-grid">
              <div className="mt-col">
                <h3>Today&apos;s task list{t?.planItems?.length ? ` · ${t.done} of ${t.planItems.length} done` : ''}</h3>
                {t?.planItems?.length ? (
                  <ul className="mt-ticks">
                    {t.planItems.map((x, i) => (
                      <li key={i} className={x.done === true ? 'y' : x.done === false ? 'n' : ''}>
                        <i>{x.done === true ? '✓' : x.done === false ? '✗' : '○'}</i>
                        <span>{x.text}{x.done === false && x.note ? <small> — {x.note}</small> : null}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="pt-muted">{t?.plan || (t ? 'Not written yet' : '—')}</p>}
                {t?.report && <p className="mt-report"><b>End-of-day report:</b> {t.report}</p>}
                {m.meetings.length > 0 && <>
                  <h3>Meetings today</h3>
                  <ul className="mt-simple">{m.meetings.map((x) => <li key={x._id} className={x.status === 'done' ? 'y' : ''}>{x.title.replace(/^Meeting: /, '')}</li>)}</ul>
                </>}
              </div>

              <div className="mt-col">
                <h3>Given tasks{open.length ? ` · ${open.length} open` : ''}</h3>
                {!m.given.length && <p className="pt-muted">No tasks given yet.</p>}
                {open.map((x) => (
                  <div key={x._id} className={`mt-task ${x.priority === 'high' ? 'hi' : ''}`}>
                    <div>
                      <b>{x.title}</b>
                      <small>{[x.status === 'doing' ? 'Doing' : 'To do', x.due && `due ${dueText(x.due)}`, x.givenBy && `from ${x.givenBy}`].filter(Boolean).join(' · ')}</small>
                    </div>
                    {x.mineToEdit && <span className="mt-act">
                      <button onClick={() => setForm({ _id: x._id, user: m._id, title: x.title, details: x.details || '', due: x.due || '', priority: x.priority || 'normal' })} title="Change"><LuPencil /></button>
                      <button onClick={() => remove(x)} title="Remove"><LuTrash2 /></button>
                    </span>}
                  </div>
                ))}
                {done.length > 0 && <p className="pt-muted mt-doneline">Done this week: {done.map((x) => x.title).join(' · ')}</p>}

                {m.bounty && <>
                  <h3>Bounty campaign tasks{m.bounty.open ? ` · ${m.bounty.open} open` : ''}</h3>
                  {m.bounty.error ? <p className="pt-muted">Bounty could not be reached just now.</p> : !m.bounty.items.length ? <p className="pt-muted">Nothing open on Bounty.</p> : (
                    <ul className="mt-simple">
                      {m.bounty.items.map((x, i) => (
                        <li key={i} className={x.complaint ? 'bad' : x.due && new Date(x.due) < new Date() ? 'late' : ''}>
                          {x.campaign ? `${x.campaign} · ` : ''}{x.step}{x.count ? ` · ${x.count} creator(s)` : ''}{x.due ? ` · due ${new Date(x.due).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </>}
              </div>
            </div>
          </section>
        );
      })}

      {form && (
        <div className="mt-ov" onClick={() => setForm(null)}>
          <form className="mt-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <div className="mt-mhead"><b>{form._id ? 'Change task' : `Give a task to ${d.team.find((x) => x._id === form.user)?.name || ''}`}</b><button type="button" onClick={() => setForm(null)} aria-label="Close"><LuX /></button></div>
            <label>Task *<input required autoFocus value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Post 2 reels for Fit.Zone" /></label>
            <label>Details<textarea rows={3} value={form.details} onChange={(e) => setForm({ ...form, details: e.target.value })} placeholder="Links, what exactly to do …" /></label>
            <div className="mt-row">
              <label>Due date<input type="date" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} /></label>
              <label>Priority<select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
            </div>
            <div className="mt-row">
              <button className="pt-btn solid" disabled={busy}>{busy ? 'Saving…' : form._id ? 'Save' : 'Give task'}</button>
              <button type="button" className="pt-btn" onClick={() => setForm(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

const css = `
.mt-card { display: grid; gap: 18px; }
.mt-head { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.mt-who { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 200px; }
.mt-who b { display: block; font-size: 16px; }
.mt-who small { color: #8a7a6e; font-size: 12.5px; }
.mt-state { font-size: 12.5px; font-weight: 600; padding: 5px 12px; border-radius: 99px; background: #f1ece6; color: #6b5a4e; }
.mt-state.in { background: #dcfce7; color: #15803d; } .mt-state.brk { background: #e0f2fe; color: #0369a1; } .mt-state.pause { background: #ede9fe; color: #6d28d9; } .mt-state.out { background: #fee2e2; color: #b91c1c; }
.mt-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; }
.mt-col { display: grid; gap: 10px; align-content: start; }
.mt-col h3 { margin: 4px 0 0; font-size: 12.5px; text-transform: uppercase; letter-spacing: .05em; color: #8a7a6e; }
.mt-col p { margin: 0; }
.mt-ticks, .mt-simple { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: 14px; }
.mt-ticks li { display: flex; gap: 8px; align-items: baseline; }
.mt-ticks i { font-style: normal; font-weight: 700; width: 16px; color: #a8a29e; }
.mt-ticks li.y i { color: #059669; } .mt-ticks li.n i { color: #dc2626; }
.mt-ticks li.y span { text-decoration: line-through; opacity: .65; }
.mt-ticks small { color: #b91c1c; }
.mt-simple li { padding: 8px 12px; border-radius: 10px; background: rgba(255,255,255,.6); border: 1px solid rgba(120,90,70,.12); }
.mt-simple li.y { opacity: .6; text-decoration: line-through; } .mt-simple li.late { border-color: rgba(217,119,6,.5); } .mt-simple li.bad { border-color: rgba(220,38,38,.5); }
.mt-report { font-size: 13.5px; line-height: 1.5; background: rgba(255,255,255,.6); border-radius: 10px; padding: 10px 12px; }
.mt-task { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 10px 12px; border-radius: 12px; background: rgba(255,255,255,.7); border: 1px solid rgba(120,90,70,.12); }
.mt-task.hi { border-left: 3px solid #dc2626; }
.mt-task b { display: block; font-size: 14px; }
.mt-task small { color: #8a7a6e; font-size: 12.5px; }
.mt-act { display: inline-flex; gap: 4px; }
.mt-act button { background: none; border: 0; cursor: pointer; color: #8a7a6e; width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center; }
.mt-act button:hover { background: #f5ede6; color: #b4532a; }
.mt-doneline { font-size: 13px; }
.mt-ov { position: fixed; inset: 0; z-index: 70; background: rgba(40,30,25,.25); backdrop-filter: blur(6px); display: grid; place-items: center; padding: 16px; }
.mt-modal { width: 520px; max-width: 100%; background: #fff; border-radius: 20px; padding: 24px; display: grid; gap: 14px; box-shadow: 0 20px 60px rgba(40,30,25,.25); }
.mt-mhead { display: flex; justify-content: space-between; align-items: center; }
.mt-mhead b { font-size: 17px; }
.mt-mhead button { background: none; border: 0; cursor: pointer; color: #8a7a6e; font-size: 18px; }
.mt-modal label { display: grid; gap: 6px; font-size: 13px; color: #6b5a4e; }
.mt-modal input, .mt-modal textarea, .mt-modal select { font: inherit; font-size: 14.5px; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(120,90,70,.25); }
.mt-row { display: flex; gap: 12px; flex-wrap: wrap; }
.mt-row label { flex: 1; min-width: 150px; }
@media (max-width: 860px) { .mt-grid { grid-template-columns: 1fr; } }
`;
