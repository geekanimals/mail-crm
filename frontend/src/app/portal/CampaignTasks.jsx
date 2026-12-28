'use client';
// Campaign tasks (from Bounty's autopilot) in the employee portal.
//  mode "mine": the campaign steps you must finish today — move the creators in Bounty / the sheet and the task closes by itself
//  mode "complaints": HR + software admin — tasks still not done 2 days after the deadline, with the full history
import { useCallback, useEffect, useState } from 'react';
import { api, notify } from '@/lib/api';

const BOUNTY = process.env.NEXT_PUBLIC_BOUNTY_URL || 'https://bounty.geekcreativeagency.com';
const OWNER = { team: 'Team step', brand: 'Waiting on the brand', creator: 'Waiting on the creator', courier: 'Waiting on the courier' };
const EV = { opened: 'Task given', reminder: 'Reminder sent', progress: 'Some creators moved ahead', more: 'More creators reached this step', complaint: 'Complaint raised', done: 'Done' };
const when = (t) => (t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—');
const late = (h) => { const n = Number(h) || 0; return n <= 0 ? '' : n >= 48 ? `${Math.floor(n / 24)} days late` : `${n} h late`; };
const evText = (e) => {
  const d = e.detail || {};
  if (e.kind === 'opened') return `${d.count} creator(s) · due ${when(d.due_at)}`;
  if (e.kind === 'progress' || e.kind === 'more') return `${d.from} → ${d.to} left`;
  if (e.kind === 'reminder') return `${d.count} left${d.late ? ` · ${d.late} late` : ''}`;
  if (e.kind === 'complaint') return `${d.late} late · after ${d.reminders || 0} reminders`;
  return '';
};

export default function CampaignTasks({ mode = 'mine' }) {
  const [state, setState] = useState('open');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(0);
  const load = useCallback(() => {
    api(mode === 'complaints' ? '/api/campaign-tasks/complaints' : '/api/campaign-tasks/mine', { query: { state } })
      .then((d) => { setData(d); setErr(''); })
      .catch((e) => setErr(e.message));
  }, [mode, state]);
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 120000);
    return () => clearInterval(t);
  }, [load]);

  const close = async (id) => {
    setBusy(id);
    try {
      await api(`/api/campaign-tasks/complaints/${id}/resolve`, { method: 'POST', body: {} });
      notify('Complaint closed ✓');
      load();
    } catch (e) { notify(e.message, 'error'); }
    setBusy(0);
  };

  const tabs = mode === 'complaints' ? [['open', 'Open'], ['resolved', 'Closed'], ['all', 'All']] : [['open', 'To do'], ['done', 'Done']];
  const items = data?.items || [];
  return (
    <section className="pt-card ct">
      <style>{css}</style>
      <div className="em-row em-between">
        <div>
          <h2>{mode === 'complaints' ? 'Complaints' : 'Campaign tasks'}</h2>
          <p className="pt-muted">
            {mode === 'complaints'
              ? 'Campaign steps an employee did not finish 2 days after the deadline — who, which creators, how many reminders, and everything that happened.'
              : 'Bounty pushes every live campaign to Posted by its end date. These steps need you today — move the creators in Bounty or the campaign sheet and the task closes by itself. Reminders come at 10 AM and 4 PM; 2 days past the deadline it becomes a complaint.'}
          </p>
        </div>
        {mode === 'complaints' && data?.tasks && (
          <span className="ct-sum">{data.tasks.open} open tasks · {data.tasks.late} late · {data.tasks.done_today} done today</span>
        )}
      </div>
      <div className="em-tabs ct-tabs">
        {tabs.map(([k, l]) => (
          <button key={k} className={state === k ? 'on' : ''} onClick={() => setState(k)}>{l}{k === 'open' && data?.open ? ` (${data.open})` : ''}</button>
        ))}
      </div>

      {mode === 'mine' && state === 'open' && (data?.sheet_issues || []).length > 0 && (
        <div className="ct-sheet">
          <h4>📄 Sheet changes not saved — fix them in the sheet</h4>
          {data.sheet_issues.map((a) => {
            const x = a.details || {};
            return (
              <div key={a.id} className="ct-item bad">
                <div className="ct-head ct-static">
                  <div>
                    <span className="ct-camp">{a.campaign || x.campaign}{x.sheet ? ` · ${x.sheet}` : ''}</span>
                    <b>{x.creator || 'A creator'} · {x.column || 'a column'}</b>
                    <small className="ct-why">{a.body}</small>
                    {(x.typed || x.was) && <small>{[x.typed ? `Typed: ${x.typed}` : '', x.was ? `Bounty has: ${x.was}` : ''].filter(Boolean).join(' · ')}</small>}
                  </div>
                  <span className="ct-chip bad">{when(a.last_at)}</span>
                </div>
              </div>
            );
          })}
          <p className="pt-muted ct-note">Each one closes by itself once the sheet is fixed — saved, or put back to what Bounty has.</p>
        </div>
      )}
      {err ? <p className="ct-err">{err}</p> : !data ? <p className="pt-muted">Loading…</p> : items.length === 0 ? (
        <p className="ct-ok">{mode === 'complaints' ? (state === 'open' ? 'No complaints — everyone is on time ✓' : 'Nothing here.') : state === 'open' ? 'Nothing due today — your campaigns are on track ✓' : 'No finished tasks yet.'}</p>
      ) : mode === 'complaints' ? (
        <div className="em-col">
          {items.map((k) => (
            <div key={k.id} className={`ct-item bad ${k.resolved_at ? 'done' : ''}`}>
              <button className="ct-head" onClick={() => setOpen(open === k.id ? null : k.id)} aria-expanded={open === k.id}>
                <div>
                  <span className="ct-camp">{k.campaign}</span>
                  <b>{k.person_name} did not move {k.count} creator(s) at “{k.step}”</b>
                  <small>{k.todo}</small>
                </div>
                <span className="ct-chip bad">{k.resolved_at ? `Closed ${when(k.resolved_at)}` : late(k.worst_hours)}</span>
              </button>
              {open === k.id && (
                <div className="ct-more">
                  <dl className="em-dl">
                    <div className="em-pair"><dt>Employee</dt><dd>{k.person_name} ({k.person})</dd></div>
                    <div className="em-pair"><dt>Raised</dt><dd>{when(k.created_at)}</dd></div>
                    <div className="em-pair"><dt>Reminders sent</dt><dd>{k.reminders || 0}</dd></div>
                    {k.resolved_at && <div className="em-pair"><dt>Closed</dt><dd>{when(k.resolved_at)} · {k.resolved_by}{k.note ? ` — ${k.note}` : ''}</dd></div>}
                  </dl>
                  <h4>Creators not moved</h4>
                  <ul className="ct-list">{(k.items || []).map((c) => <li key={c.key}><span>{c.name}</span><span>due {when(c.due_at)}</span><b>{late(c.late_hours)}</b></li>)}</ul>
                  <h4>Everything that happened</h4>
                  <ul className="ct-list">{(k.history || []).map((e, i) => <li key={i}><span>{EV[e.kind] || e.kind}</span><span>{evText(e)}</span><b className="n">{when(e.at)}</b></li>)}</ul>
                  <div className="em-row">
                    <a className="pt-btn" href={`${BOUNTY}/vault/tasks/${k.task_id}`} target="_blank" rel="noreferrer">Open in Bounty ↗</a>
                    {!k.resolved_at && <button className="pt-btn ghost" disabled={busy === k.id} onClick={() => close(k.id)}>{busy === k.id ? '…' : 'Close complaint'}</button>}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="em-col">
          {items.map((t) => {
            const isLate = new Date(t.due_at).getTime() < Date.now();
            return (
              <div key={t.id} className={`ct-item ${t.complaint ? 'bad' : isLate ? 'late' : ''}`}>
                <button className="ct-head" onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
                  <div>
                    <span className="ct-camp">{t.campaign}{data.scope !== 'own' && t.person_name ? ` · ${t.person_name}` : ''}</span>
                    <b>{t.step} · {t.state === 'done' ? 'all moved ahead' : `${t.count} creator(s)`}{t.state !== 'done' && t.late ? ` · ${t.late} late` : ''}</b>
                    <small>{t.todo}</small>
                  </div>
                  <span className={`ct-chip ${t.state === 'done' ? 'ok' : t.complaint ? 'bad' : isLate ? 'warn' : ''}`}>
                    {t.state === 'done' ? `Done ${when(t.done_at)}` : t.complaint ? 'Complaint raised' : isLate ? `Overdue · ${when(t.due_at)}` : `Due ${when(t.due_at)}`}
                  </span>
                </button>
                {open === t.id && (
                  <div className="ct-more">
                    <p className="pt-muted">{OWNER[t.owner]}{t.reminders ? ` · ${t.reminders} reminder(s)` : ''}{t.ends_on ? ` · campaign ends ${new Date(t.ends_on).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}</p>
                    {t.items?.length > 0 && <ul className="ct-list">{t.items.map((c) => <li key={c.key}><span>{c.name}{c.key?.startsWith('i:') ? ' · Not on Geek' : ''}</span><span>due {when(c.due_at)}</span><b>{late(c.late_hours) || 'on time'}</b></li>)}</ul>}
                    <a className="pt-btn" href={`${BOUNTY}/vault/tasks/${t.id}`} target="_blank" rel="noreferrer">Open in Bounty ↗</a>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

const css = `
.ct-sheet { margin: 0 0 22px; }
.ct-sheet h4 { margin: 0 0 12px; font-size: 14.5px; }
.ct-sheet .em-col, .ct-sheet .ct-item { margin-bottom: 10px; }
.ct-static { cursor: default; }
.ct-why { color: #b42318 !important; }
.ct-note { font-size: 12.5px; margin: 6px 0 0; }

.ct-tabs { margin: 14px 0 16px; }
.ct-sum { font-size: 13px; font-weight: 700; color: #7a5a3a; }
.ct-err { color: #a3262b; }
.ct-ok { color: #2f7a4b; font-weight: 600; padding: 18px 0; }
.ct-item { border: 1px solid rgba(120, 90, 60, .16); border-left: 4px solid #c8b8a6; border-radius: 14px; background: rgba(255, 255, 255, .55); }
.ct-item.late { border-left-color: #d99a1e; }
.ct-item.bad { border-left-color: #c9473f; }
.ct-item.done { opacity: .75; }
.ct-head { width: 100%; display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; padding: 16px 18px; background: none; border: 0; text-align: left; cursor: pointer; color: inherit; font: inherit; }
.ct-head > div { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ct-camp { font-size: 11px; font-weight: 800; letter-spacing: .05em; text-transform: uppercase; color: #8a7460; }
.ct-head b { font-size: 15px; }
.ct-head small { color: #6d5d50; font-size: 13px; }
.ct-chip { font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 999px; background: #f1e8de; color: #6b4f33; white-space: nowrap; }
.ct-chip.warn { background: #fff0cf; color: #8a5a00; }
.ct-chip.bad { background: #fbe2df; color: #a3262b; }
.ct-chip.ok { background: #e2f3e8; color: #1f7a45; }
.ct-more { padding: 0 18px 18px; display: flex; flex-direction: column; gap: 12px; }
.ct-more h4 { margin: 6px 0 0; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: #8a7460; }
.ct-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid rgba(120, 90, 60, .12); }
.ct-list li { display: flex; gap: 12px; align-items: center; padding: 9px 0; border-bottom: 1px solid rgba(120, 90, 60, .12); font-size: 13px; }
.ct-list li span:first-child { flex: 1; font-weight: 600; }
.ct-list li span { color: #6d5d50; }
.ct-list li b { min-width: 90px; text-align: right; color: #a3262b; font-size: 12px; }
.ct-list li b.n { color: #6d5d50; font-weight: 500; }
`;
