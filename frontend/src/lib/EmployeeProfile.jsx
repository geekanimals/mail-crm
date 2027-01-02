'use client';
// One employee on one page. HR / admin see everything (full); the person sees their own page without work tracking,
// access or HR-only details. data = GET /api/hr/employees/:id/profile or GET /api/me/overview.
import { useState } from 'react';
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu';
import { Avatar, FileList, dayLabel, fullDay, monthLabel, rupees, shiftMonth, thisMonth } from '@/lib/hr';
import { setUrlParams, urlParam } from '@/lib/api';

const dur = (m) => (m ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : '—');
const STATUS = {
  present: ['Present', 'ok'],
  'half-day': ['Half day', 'warn'],
  absent: ['Absent', 'bad'],
  leave: ['Leave', 'info'],
  holiday: ['Holiday', 'muted'],
  off: ['Sunday', 'muted'],
  today: ['Today', 'info'],
  future: ['—', 'muted'],
  'before-join': ['Before joining', 'muted'],
};
const TASK = { todo: 'To do', doing: 'Doing', done: 'Done' };

export default function EmployeeProfile({ data, full = false, month, onMonth, details, joiningLink, headActions }) {
  const tabs = [
    ['overview', 'Overview'],
    ['attendance', 'Attendance'],
    ...(full ? [['tracking', 'Work tracking']] : []),
    ['leaves', 'Leaves'],
    ['work', 'Tasks & reports'],
    ['pay', full ? 'Pay' : 'Payslips'],
    ['documents', full ? 'Details & documents' : 'Documents'],
    ...(full ? [['joining', 'Joining & exit']] : []),
  ];
  // the open tab stays in the address (?view=), so a refresh opens the same tab
  const [tab, setTabState] = useState(() => urlParam('view', 'overview'));
  const setTab = (k) => {
    setTabState(k);
    setUrlParams({ view: k === 'overview' ? '' : k });
  };
  if (!data) return <p className="muted ep-pad">Loading…</p>;
  const p = data.person;
  const s = data.attendance.summary;
  const t = data.today;
  const bal = data.leaves.balance;
  const openTasks = data.tasks.filter((x) => x.status !== 'done');
  const canNext = month < thisMonth();
  const daysIn = data.attendance.days.filter((d) => d.in && d.out).length;
  const worked = data.attendance.days.filter((d) => d.in && d.out).reduce((n, d) => n + d.worked, 0);

  const monthBar = (
    <div className="ep-month">
      <button className="btn ghost sm" onClick={() => onMonth(shiftMonth(month, -1))} aria-label="Previous month"><LuChevronLeft /></button>
      <b>{monthLabel(month)}</b>
      <button className="btn ghost sm" disabled={!canNext} onClick={() => onMonth(shiftMonth(month, 1))} aria-label="Next month"><LuChevronRight /></button>
    </div>
  );

  return (
    <div className="ep">
      <header className="ep-head">
        <Avatar name={p.name} photo={p.photo} size={64} />
        <div className="ep-id">
          <h2>{p.name} {!p.active && <span className="ep-tag bad">Login off</span>}</h2>
          <p>{[p.title, p.code].filter(Boolean).join(' · ') || p.email}</p>
          <div className="ep-tags">
            <span className={`ep-tag ${p.type === 'Intern' ? 'info' : 'ok'}`}>{p.type}</span>
            {p.positionLabel !== p.type && <span className="ep-tag">{p.positionLabel}</span>}
            {p.joiningDate && <span className="ep-tag muted">Joined {fullDay(p.joiningDate)}</span>}
          </div>
        </div>
        {headActions && <div className="ep-actions">{headActions}</div>}
      </header>

      <div className="ep-kpis">
        {month === thisMonth() ? (
          <div><span>Today</span><b>{t?.in ? `In ${t.in}${t.out ? ` · Out ${t.out}` : ''}` : t?.status === 'leave' ? 'On leave' : 'Not checked in'}</b><small>{t?.in ? `${dur(t.worked)} ${t.out ? 'worked' : 'so far'}` : `Hours ${p.hours}`}</small></div>
        ) : (
          <div><span>Hours worked · {monthLabel(month)}</span><b>{dur(worked)}</b><small>{daysIn ? `about ${dur(Math.round(worked / daysIn))} a day` : 'No check-ins'}</small></div>
        )}
        <div><span>{monthLabel(month)}</span><b>{s.present} present</b><small>{s.absent} absent · {s.paidLeave + s.unpaidLeave} leave</small></div>
        <div><span>Paid leave {bal.year}</span><b>{bal.available} left</b><small>{p.type === 'Intern' ? 'Interns: no paid leave' : `${bal.earned} earned · ${bal.used} used`}</small></div>
        <div><span>Tasks</span><b>{openTasks.length} open</b><small>{data.tasks.length - openTasks.length} done in 30 days</small></div>
      </div>

      <nav className="ep-tabs">
        {tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </nav>

      {tab === 'overview' && (
        <div className="ep-grid">
          <section className="ep-card">
            <h3>Role & work terms</h3>
            <dl className="ep-dl">
              <dt>Type</dt><dd>{p.type}</dd>
              <dt>Position</dt><dd>{p.positionLabel}</dd>
              <dt>Designation</dt><dd>{p.title || '—'}</dd>
              <dt>Joining date</dt><dd>{p.joiningDate ? fullDay(p.joiningDate) : '—'}</dd>
              <dt>Working hours</dt><dd>{p.hours}</dd>
              <dt>Working days</dt><dd>{p.days || '—'}</dd>
              <dt>Work mode</dt><dd>{p.workMode || '—'}</dd>
              <dt>Paid leave</dt><dd>{p.leaveRule}</dd>
              <dt>Reports to</dt><dd>{p.reportsTo?.name || '— (HR / admin)'}</dd>
              {p.teamOf?.length > 0 && <><dt>Their team</dt><dd>{p.teamOf.map((x) => x.name).join(', ')}</dd></>}
              {p.phone && <><dt>Phone</dt><dd>{p.phone}</dd></>}
              {full && <><dt>Last login</dt><dd>{p.lastLoginAt ? new Date(p.lastLoginAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'Never'}</dd></>}
            </dl>
          </section>
          {full && data.access && (
            <section className="ep-card">
              <h3>What they can open</h3>
              <table className="ep-table">
                <tbody>
                  {data.access.map((a) => (
                    <tr key={a.area}>
                      <td><b>{a.area}</b>{a.note && <small>{a.note}</small>}</td>
                      <td className="ep-right"><span className={`ep-tag ${/^(No|Off|No access)$/.test(a.level) ? 'muted' : 'ok'}`}>{a.level}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>
      )}

      {tab === 'attendance' && (
        <section className="ep-card">
          <div className="ep-row">{monthBar}<span className="muted small">Present {s.present} · Paid leave {s.paidLeave} · Unpaid leave {s.unpaidLeave} · Absent {s.absent} · Holidays {s.holidays}</span></div>
          <div className="ep-scroll">
            <table className="ep-table ep-days">
              <thead><tr><th>Day</th><th>Status</th><th>Check-in</th><th>Check-out</th><th>Worked</th><th>Late / early</th>{full && <th>Place</th>}<th>Day&apos;s tasks</th>{full && <th>Open flags</th>}</tr></thead>
              <tbody>
                {data.attendance.days.filter((d) => d.status !== 'future').map((d) => {
                  const [label, tone] = STATUS[d.status] || [d.status, 'muted'];
                  return (
                    <tr key={d.day} className={d.status === 'off' || d.status === 'holiday' ? 'dim' : ''}>
                      <td>{dayLabel(d.day)}</td>
                      <td><span className={`ep-tag ${tone}`}>{d.status === 'leave' ? `${d.leave?.half ? 'Half-day ' : ''}${d.leave?.paid ? 'paid' : 'unpaid'} leave` : d.holiday || label}</span>{d.fixPending && <small>Time fix asked</small>}</td>
                      <td>{d.in || '—'}</td>
                      <td>{d.out || (d.in ? (d.day === t?.day ? 'Still working' : 'No check-out') : '—')}</td>
                      <td>{d.in ? dur(d.worked) : '—'}{d.pauses?.length > 0 && <small>{d.pauses.length} pause{d.pauses.length > 1 ? 's' : ''} not counted</small>}</td>
                      <td>{[d.late && 'Late', d.early && 'Early out'].filter(Boolean).join(' · ') || '—'}</td>
                      {full && <td>{d.place || '—'}</td>}
                      <td className="ep-wrap" title={[d.planItems?.length ? d.planItems.map((x) => `${x.done === true ? '✓' : x.done === false ? '✗' : '○'} ${x.text}`).join('\n') : d.plan, d.report && `Report:\n${d.report}`].filter(Boolean).join('\n\n')}>{d.planDone ? <b className={d.planDone.done === d.planDone.total ? 'ep-ok' : 'ep-warn'}>{d.planDone.done} of {d.planDone.total} done</b> : d.plan ? d.plan.split('\n').slice(0, 2).join(' · ') : '—'}{d.planDone && d.planDone.notDone > 0 && <small>{d.planDone.notDone} not done</small>}</td>
                      {full && <td className="ep-wrap">{d.openFlags?.length ? d.openFlags.join(' · ') : '—'}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'tracking' && full && (
        <section className="ep-card">
          <div className="ep-row">{monthBar}</div>
          <div className="ep-kpis small">
            <div><span>Active</span><b>{dur(data.tracking.active)}</b></div>
            <div><span>Idle / locked</span><b>{dur(data.tracking.idle)}</b></div>
            <div><span>Breaks</span><b>{dur(data.tracking.breaks)}</b></div>
            <div><span>Paused (not work)</span><b>{dur(data.tracking.paused)}</b></div>
            <div><span>Late check-ins</span><b>{data.tracking.late}</b></div>
            <div><span>Early check-outs</span><b>{data.tracking.early}</b></div>
            <div><span>Open flags</span><b>{data.tracking.flags}</b></div>
          </div>
          <div className="ep-scroll">
            <table className="ep-table ep-days">
              <thead><tr><th>Day</th><th>In</th><th>Out</th><th>Worked</th><th>Active</th><th>Idle</th><th>Break</th><th>Paused</th><th>Selfie</th><th>Result</th></tr></thead>
              <tbody>
                {data.attendance.days.filter((d) => d.in).map((d) => (
                  <tr key={d.day}>
                    <td>{dayLabel(d.day)}</td>
                    <td>{d.in}</td>
                    <td>{d.out || '—'}</td>
                    <td>{dur(d.worked)}</td>
                    <td>{d.tracked === false ? 'Not tracked' : dur(d.active)}</td>
                    <td>{d.tracked === false ? '—' : dur(d.idle)}</td>
                    <td>{dur(d.breaks)}</td>
                    <td>{d.pauses?.length ? d.pauses.map((x) => `${x.from}–${x.to || 'now'}`).join(', ') : '—'}</td>
                    <td>{d.selfie ? 'Yes' : '—'}</td>
                    <td>{d.result || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.attendance.days.some((d) => d.in) && <p className="muted small ep-pad">No check-ins this month.</p>}
          </div>
          <div>
            <h3>Websites and apps used · {monthLabel(month)}</h3>
            {data.tracking.sites?.length ? (
              <div className="ep-sites">{data.tracking.sites.map((x) => <span key={x.host} className="ep-tag muted">{x.host} · {dur(x.mins)}</span>)}</div>
            ) : <p className="muted small">Nothing from the Geek Tracker extension this month.</p>}
          </div>
          <p className="muted small">Laptops used: {data.tracking.devices.length ? data.tracking.devices.map((x) => x.name || x.id.slice(0, 8)).join(', ') : 'none saved'} · Usual work location: {data.tracking.workPlace?.label || 'not saved'}. A day&apos;s full detail (route, selfies, gaps with reasons) is in Attendance → that day.</p>
        </section>
      )}

      {tab === 'leaves' && (
        <section className="ep-card">
          <div className="ep-kpis small">
            <div><span>Available</span><b>{bal.available}</b></div>
            <div><span>Earned {bal.year}</span><b>{bal.earned}</b></div>
            <div><span>Used</span><b>{bal.used}</b></div>
            <div><span>Unpaid days</span><b>{bal.unpaid}</b></div>
            <div><span>Pending</span><b>{bal.pending}</b></div>
          </div>
          <p className="muted small">{p.leaveRule}. Worked out automatically from the joining date; unused paid leave lapses on 31 December.</p>
          {data.leaves.list.length === 0 ? <p className="muted small">No leaves this year.</p> : (
            <table className="ep-table">
              <thead><tr><th>Dates</th><th>Days</th><th>Paid / unpaid</th><th>Reason</th><th>Status</th></tr></thead>
              <tbody>
                {data.leaves.list.map((l) => (
                  <tr key={l._id}>
                    <td>{l.from === l.to ? dayLabel(l.from) : `${dayLabel(l.from)} – ${dayLabel(l.to)}`}</td>
                    <td>{l.half ? 'Half day' : l.days}</td>
                    <td>{l.status === 'approved' ? `${l.paidDays} paid · ${l.unpaidDays} unpaid` : '—'}</td>
                    <td>{l.reason || '—'}</td>
                    <td><span className={`ep-tag ${l.status === 'approved' ? 'ok' : l.status === 'pending' ? 'warn' : 'muted'}`}>{l.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'work' && (
        <div className="ep-grid">
          <section className="ep-card">
            <h3>Tasks</h3>
            {data.tasks.length === 0 ? <p className="muted small">No tasks.</p> : data.tasks.map((x) => (
              <div key={x._id} className="ep-item">
                <div><b>{x.title}</b><small>{x.due ? `Due ${dayLabel(x.due)}` : 'No due date'}{x.step ? ' · client work' : ''}</small></div>
                <span className={`ep-tag ${x.status === 'done' ? 'ok' : x.due && x.due < new Date().toISOString().slice(0, 10) ? 'bad' : 'warn'}`}>{TASK[x.status] || x.status}</span>
              </div>
            ))}
          </section>
          <section className="ep-card">
            <h3>Weekly reports</h3>
            {data.reports.length === 0 ? <p className="muted small">No reports yet.</p> : data.reports.map((r) => (
              <div key={r._id} className="ep-item col">
                <b>Week of {dayLabel(r.week)}</b>
                <small className="ep-pre">{r.text || (r.files ? `${r.files} file(s)` : '—')}</small>
                {r.note && <small>HR note: {r.note}</small>}
              </div>
            ))}
            <h3 className="ep-gap">Targets · {monthLabel(month)}</h3>
            {data.targets.length === 0 ? <p className="muted small">No targets this month.</p> : data.targets.map((x) => (
              <div key={x._id} className="ep-item col">
                <b>{x.title || 'Targets'} · {x.items.filter((i) => i.done).length} of {x.items.length} done</b>
                {x.items.map((i, n) => <small key={n}>{i.done ? '✓' : '○'} {i.text}</small>)}
              </div>
            ))}
          </section>
        </div>
      )}

      {tab === 'pay' && (
        <div className="ep-grid">
          {full && data.pay && (
            <section className="ep-card">
              <h3>{data.pay.kind}</h3>
              {data.pay.kind === 'Stipend' ? (
                <dl className="ep-dl"><dt>Stipend</dt><dd>{data.pay.paid ? `${rupees(data.pay.amount)} a month` : 'Unpaid internship (no payslip)'}</dd></dl>
              ) : (
                <dl className="ep-dl">
                  <dt>Basic</dt><dd>{rupees(data.pay.basic)}</dd>
                  <dt>HRA</dt><dd>{rupees(data.pay.hra)}</dd>
                  <dt>Allowances</dt><dd>{rupees(data.pay.allowances)}</dd>
                  <dt>Gross</dt><dd><b>{rupees(data.pay.basic + data.pay.hra + data.pay.allowances)}</b></dd>
                </dl>
              )}
            </section>
          )}
          <section className="ep-card">
            <h3>Payslips</h3>
            {data.payslips.length === 0 ? <p className="muted small">No payslips yet.</p> : (
              <table className="ep-table">
                <thead><tr><th>Month</th><th>Gross</th><th>Net pay</th></tr></thead>
                <tbody>{data.payslips.map((x) => <tr key={x._id}><td>{monthLabel(x.month)}</td><td>{rupees(x.gross)}</td><td><b>{rupees(x.net)}</b></td></tr>)}</tbody>
              </table>
            )}
            <p className="muted small">{full ? 'Payslips are made and opened in the Payroll tab.' : 'Open a payslip from Payslips in your portal.'}</p>
          </section>
        </div>
      )}

      {tab === 'documents' && (full && details ? details : (
        <section className="ep-card">
          <h3>Documents</h3>
          {data.documents.length === 0 ? <p className="muted small">No documents yet.</p> : data.documents.map((d) => (
            <div key={d._id} className="ep-item">
              <div><b>{d.name}</b><small>{d.category}</small></div>
              {d.file?.id ? <FileList files={[d.file]} /> : d.link ? <a href={d.link} target="_blank" rel="noopener noreferrer">Open link</a> : null}
            </div>
          ))}
        </section>
      ))}

      {tab === 'joining' && full && (
        <section className="ep-card">
          <h3>Joining & exit</h3>
          {data.joining ? (
            <dl className="ep-dl">
              <dt>Hired as</dt><dd>{data.joining.type === 'intern' ? 'Intern' : 'Employee'}</dd>
              <dt>Stage</dt><dd>{String(data.joining.stage || '').replace(/_/g, ' ')}</dd>
              {data.joining.lastDay && <><dt>Last working day</dt><dd>{fullDay(data.joining.lastDay)}</dd></>}
              {data.joining.leftOn && <><dt>Left on</dt><dd>{fullDay(data.joining.leftOn)}</dd></>}
            </dl>
          ) : <p className="muted small">Not in Joining & Exit yet.</p>}
          <h3 className="ep-gap">Checklists</h3>
          {data.checklists.length === 0 ? <p className="muted small">No checklist.</p> : data.checklists.map((c) => (
            <div key={c._id} className="ep-item"><div><b>{c.kind === 'join' ? 'Joining' : 'Exit'} checklist</b><small>{c.done} of {c.total} done</small></div><span className={`ep-tag ${c.status === 'done' ? 'ok' : 'warn'}`}>{c.status}</span></div>
          ))}
          {joiningLink}
        </section>
      )}

      <style>{`
.ep { display: grid; gap: 22px; }
.ep-pad { padding: 20px; }
.ep-head { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
.ep-id { flex: 1; min-width: 220px; display: grid; gap: 6px; }
.ep-id h2 { margin: 0; font-size: 24px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ep-id p { margin: 0; color: var(--muted, #64748b); }
.ep-tags { display: flex; gap: 8px; flex-wrap: wrap; }
.ep-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.ep-tag { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 12.5px; font-weight: 600; background: #eef2f6; color: #334155; text-transform: none; white-space: nowrap; }
.ep-tag.ok { background: #e6f6ee; color: #137a4b; }
.ep-tag.warn { background: #fff4e0; color: #9a5b00; }
.ep-tag.bad { background: #fde8e8; color: #b42318; }
.ep-tag.info { background: #e6f3fb; color: #0e6a97; }
.ep-tag.muted { background: #f1f5f9; color: #64748b; }
.ep-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 14px; }
.ep-kpis > div { background: rgba(255,255,255,.75); border: 1px solid #e3edf2; border-radius: 16px; padding: 16px 18px; display: grid; gap: 4px; }
.ep-kpis.small > div { padding: 12px 14px; }
.ep-kpis span { font-size: 12.5px; color: var(--muted, #64748b); }
.ep-kpis b { font-size: 18px; }
.ep-kpis small { font-size: 12.5px; color: var(--muted, #64748b); }
.ep-tabs { display: flex; gap: 6px; flex-wrap: wrap; padding: 6px; background: rgba(255,255,255,.6); border: 1px solid #e3edf2; border-radius: 14px; }
.ep-tabs button { border: 0; background: transparent; padding: 9px 16px; border-radius: 10px; font: inherit; font-weight: 600; color: #475569; cursor: pointer; }
.ep-tabs button.on { background: #fff; color: #0e7490; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
.ep-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 18px; align-items: start; }
.ep-card { background: rgba(255,255,255,.82); border: 1px solid #e3edf2; border-radius: 18px; padding: 20px 22px; display: grid; gap: 14px; min-width: 0; }
.ep-card h3 { margin: 0; font-size: 16px; }
.ep-gap { margin-top: 10px !important; }
.ep-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ep-month { display: flex; align-items: center; gap: 10px; }
.ep-dl { display: grid; grid-template-columns: 150px 1fr; gap: 10px 16px; margin: 0; font-size: 14px; }
.ep-dl dt { color: var(--muted, #64748b); }
.ep-dl dd { margin: 0; overflow-wrap: anywhere; }
.ep-scroll { overflow-x: auto; }
.ep-table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.ep-table th { text-align: left; font-size: 12px; font-weight: 600; color: var(--muted, #64748b); padding: 8px 10px; border-bottom: 1px solid #e3edf2; white-space: nowrap; }
.ep-table td { padding: 10px; border-bottom: 1px solid #eef3f6; vertical-align: top; }
.ep-table td small { display: block; color: var(--muted, #64748b); font-size: 12px; margin-top: 2px; }
.ep-table tr.dim td { color: #94a3b8; }
.ep-days td { white-space: nowrap; }
.ep-days td.ep-ok { color: #047857; } .ep-warn { color: #b45309; }
.ep-wrap { white-space: normal; min-width: 180px; max-width: 320px; }
.ep-right { text-align: right; }
.ep-item { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid #eef3f6; }
.ep-item.col { flex-direction: column; align-items: flex-start; gap: 4px; }
.ep-item > div { display: grid; gap: 2px; min-width: 0; }
.ep-item small { color: var(--muted, #64748b); font-size: 12.5px; }
.ep-pre { white-space: pre-wrap; }
.ep-sites { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
@media (max-width: 700px) { .ep-dl { grid-template-columns: 1fr; gap: 2px 0; } .ep-dl dd { margin-bottom: 8px; } .ep-grid { grid-template-columns: 1fr; } }
`}</style>
    </div>
  );
}
