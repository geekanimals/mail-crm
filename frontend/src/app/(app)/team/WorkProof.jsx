'use client';
// Work-from-home proof (HR): one day of everyone — where they checked in and out (live location, internet, laptop),
// the selfie, today's tasks and end-of-day report, and the flags to accept or reject. Usual work locations to approve,
// laptops to register, working hours.
import { useCallback, useEffect, useState } from 'react';
import { LuCamera, LuChevronLeft, LuChevronRight, LuMapPin, LuRoute, LuSettings } from 'react-icons/lu';
import { api, notify } from '@/lib/api';
import Link from 'next/link';
import { Avatar, addDay, dayLabel, employeeHref, monthLabel, shiftMonth, thisMonth, time, todayStr, Who, PlanTicks } from '@/lib/hr';

const map = (l) => (l?.lat ? `https://www.google.com/maps?q=${l.lat},${l.lng}` : '');
const metres = (a, b) => {
  if (!a?.lat || !b?.lat) return null;
  const r = (d) => (d * Math.PI) / 180;
  const x = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.sqrt(x)));
};
const km = (m) => (m == null ? '' : m >= 1000 ? `${Math.round(m / 100) / 10} km` : `${m} m`);
const FLAG = { open: 'New', explained: 'Explained', accepted: 'Accepted', rejected: 'Rejected' };

function Side({ label, p, home, at }) {
  if (!p) return <div className="wpa-side"><span>{label}</span><b>—</b></div>;
  const d = metres(home, p.loc);
  return (
    <div className="wpa-side">
      <span>{label} · {time(at)}</span>
      <b>{p.usual === false ? `Another place: ${p.place || '—'}` : label === 'Check-in' ? 'Usual location' : ''}</b>
      {p.usual === false && p.reason && <small>Why: {p.reason}</small>}
      {p.addr && <small>Address: {p.addr}</small>}
      <small>
        {p.loc ? <a href={map(p.loc)} target="_blank" rel="noreferrer"><LuMapPin /> Map (±{p.loc.acc || '?'} m)</a> : <em>No location ({p.locError || 'not shared'})</em>}
        {d != null && ` · ${km(d)} from usual`}
      </small>
      <small>Internet: {p.net?.isp || '—'}{p.net?.city ? ` · ${p.net.city}` : ''}{p.ip ? ` · ${p.ip}` : ''}</small>
      <small>Laptop: {p.deviceLabel || '—'} {p.device ? (p.knownDevice ? '· registered' : '· not registered') : ''}</small>
    </div>
  );
}

const hm = (m) => (m == null ? '—' : m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`);
// why a portal was silent (the portal tells it when it can)
const WHY = { closed: 'Tab closed', signed_out: 'Signed out', offline: 'No internet', asleep: 'Laptop asleep', background: 'Tab paused in background', locked: 'Locked, no reports', nosignal: 'No signal', paused_likely: 'Probably paused by Chrome' };
const WHY_HELP = { locked: 'The screen was locked and the portal then sent nothing (often the laptop went to sleep after locking)', nosignal: 'Chrome closed, laptop off or asleep, or no internet — the portal could not say which', paused_likely: 'Nothing heard yet. Chrome already paused this person\'s tab earlier today (Energy / Memory Saver), so most likely the same again — it is told for sure when the tab wakes up' };
/** "Tab closed 20m · No internet 10m" (biggest first) */
const whySplit = (c) => Object.entries(c || {}).filter(([, m]) => m > 0).sort((x, y) => y[1] - x[1]).map(([k, m]) => `${WHY[k] || k} ${hm(m)}`).join(' · ');
const LIVE = { active: ['Working', '#10b981'], idle: ['Idle', '#f59e0b'], locked: ['Screen locked', '#f97316'], break: ['On a break', '#60a5fa'], moving: ['Moving place', '#818cf8'], paused: ['Paused', '#a78bfa'], offline: ['Portal closed', '#64748b'], done: ['Checked out', '#94a3b8'], out: ['Not checked in', '#cbd5e1'] };
const RESULT = { full: 'Full day', half: 'Half day', absent: 'Absent' };
// why this person's board may go quiet (from what their tracking tab last said)
const NOTE = { old: 'Old portal open — ask them to refresh', nosound: 'Portal not clicked after refresh — tracking can pause' };
const routeUrl = (pts) => {
  const p = pts.filter((x, i) => i === 0 || i === pts.length - 1 || i % Math.ceil(pts.length / 8) === 0).slice(0, 10);
  return p.length > 1 ? `https://www.google.com/maps/dir/${p.map((x) => `${x.lat},${x.lng}`).join('/')}` : p.length ? map(p[0]) : '';
};

/** who is working right now (refreshes every minute) */
/** live status of everyone (today only), refreshed every minute; ask(user|'all') asks for a selfie now */
function useLive(on, onCheck) {
  const [d, setD] = useState(null);
  const load = useCallback(() => api('/api/hr/live').then(setD).catch(() => {}), []);
  useEffect(() => {
    if (!on) return undefined;
    load();
    const iv = setInterval(load, 60000);
    return () => clearInterval(iv);
  }, [on, load]);
  const ask = async (user) => {
    try {
      const r = await api('/api/hr/presence', { method: 'POST', body: { user } });
      notify(r.asked ? `Asked ${r.asked === 1 && user !== 'all' ? 'them' : `${r.asked} people`} to show their face (answer within ${d?.rules?.answerIn || ''} min)${r.open ? ` · ${r.open} already have one open` : ''}` : r.open ? 'A check is already open — wait for the answer' : 'Nobody is checked in');
      onCheck?.();
      load();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const byId = new Map((on && d?.people ? d.people : []).map((p) => [String(p._id), p]));
  return { byId, ask };
}

/** one line in a person's row: live status now, and what needs a look (today only) */
function LiveLine({ p, onAsk }) {
  const [label, color] = LIVE[p.status] || LIVE.out;
  const problems = [
    p.status !== 'done' && NOTE[p.note],
    p.away && `Away from work location (${km(p.awayBy)})`,
    p.stats?.breakMax > 0 && p.stats.breakUsed > p.stats.breakMax && `Break over by ${hm(p.stats.breakUsed - p.stats.breakMax)}`,
    p.quiet && 'No work saved for 2+ hours',
  ].filter(Boolean);
  return (
    <div className="wpa-liveline">
      <span className="wpa-livedot" title={p.silent ? WHY_HELP[p.silent.why] || '' : ''}><i style={{ background: color }} />{p.status === 'offline' && p.silent ? `${WHY[p.silent.why] || label} ${['closed', 'signed_out'].includes(p.silent.why) ? 'at' : 'since'} ${time(p.silent.since)}` : <>{label}{p.lastSeen && p.status === 'offline' ? ` since ${time(p.lastSeen)}` : ''}</>}</span>
      {p.ext && <em className="wpa-ext" title="The Geek Tracker extension is reporting for this person">Extension</em>}
      {problems.length > 0 && <span className="wpa-warn">{problems.join(' · ')}</span>}
      {['active', 'idle', 'locked', 'offline'].includes(p.status) && <button className="btn ghost sm" title="Ask for a selfie now" onClick={() => onAsk(p._id)}><LuCamera /> Selfie check</button>}
    </div>
  );
}

/** the day as a bar: working / idle / locked / not known, with breaks */
function Timeline({ a }) {
  const start = new Date(a.checkIn).getTime();
  const end = a.checkOut ? new Date(a.checkOut).getTime() : Date.now();
  const span = Math.max(1, end - start);
  const color = { active: '#10b981', idle: '#f59e0b', locked: '#f97316', unknown: '#a3a3a3' };
  return (
    <div className="wpa-tl" title="Green: working · amber: idle · orange: screen locked · grey: activity not known · blue: break · striped: portal silent (reason listed below)">
      {(a.timeline || []).map((p, i) => {
        const t = new Date(p.at).getTime();
        return <span key={i} style={{ left: `${((t - start) / span) * 100}%`, width: `${Math.max(0.4, (5 * 60000 / span) * 100)}%`, background: color[p.s] || color.unknown }} />;
      })}
      {(a.stats?.gaps || []).map((g, i) => {
        const s = new Date(g.from).getTime();
        return <span key={`g${i}`} className={`gap g-${g.why}`} title={`${WHY[g.why] || g.why} ${time(g.from)}–${time(g.to)}`} style={{ left: `${((s - start) / span) * 100}%`, width: `${Math.max(0.4, ((new Date(g.to).getTime() - s) / span) * 100)}%` }} />;
      })}
      {(a.breaks || []).map((b, i) => {
        const s = new Date(b.start).getTime();
        const e = b.end ? new Date(b.end).getTime() : end;
        return <span key={`b${i}`} className={b.kind === 'pause' ? 'brk pause' : 'brk'} title={`${b.kind === 'pause' ? 'Paused' : b.kind === 'travel' ? 'Moving' : 'Break'} ${time(b.start)}–${b.end ? time(b.end) : 'now'}`} style={{ left: `${((s - start) / span) * 100}%`, width: `${Math.max(0.4, ((e - s) / span) * 100)}%` }} />;
      })}
    </div>
  );
}

// sites that are often not work (shown in amber; YouTube etc. can be work for some roles — check with their tasks)
const FUN = /(^|\.)(youtube\.com|netflix\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|hotstar\.com|primevideo\.com|jiocinema\.com|sonyliv\.com|spotify\.com|reddit\.com|snapchat\.com|primevideo\.com|zee5\.com|mxplayer\.in|cricbuzz\.com|espncricinfo\.com)$/;
function Sites({ list, max }) {
  const shown = max ? list.slice(0, max) : list;
  return (
    <div className="wpa-sites">
      {shown.map((x) => <span key={x.host} className={FUN.test(x.host) ? 'fun' : x.host === '(another app)' ? 'app' : ''} title={FUN.test(x.host) ? 'Often not work — check with their tasks' : x.host === '(another app)' ? 'Chrome was not in front (another program on the laptop)' : ''}>{x.host === '(another app)' ? 'Another app' : x.host} <b>{hm(x.mins)}</b></span>)}
      {max && list.length > max && <span className="more">+{list.length - max} more in Details</span>}
    </div>
  );
}


/** one person's day: the summary always shows (times, active time, timeline, tasks, report, flags to decide);
 *  where, internet, laptop, gaps, checks, selfies and the rest open with "Details" */
function PersonDay({ p, day, call, live, onAsk }) {
  const [open, setOpen] = useState(false);
  const a = p.attendance;
  const unknown = [a?.in, a?.out].find((x) => x?.device && !x.knownDevice);
  const toDecide = (a?.flags || []).filter((f) => ['open', 'explained'].includes(f.status));
  const decided = (a?.flags || []).filter((f) => !['open', 'explained'].includes(f.status));
  const flagRow = (f) => (
    <div key={f._id} className={`wpa-flag ${f.status}`}>
      <div>
        <b>{f.text}</b>
        {f.why && <small>Their reason: “{f.why}”</small>}
      </div>
      {['open', 'explained'].includes(f.status) ? (
        <div className="row">
          <button className="btn sm" onClick={() => call(`/api/hr/attendance/${a._id}/flags/${f._id}`, 'POST', { accept: true })}>Accept</button>
          <button className="btn ghost sm" onClick={() => call(`/api/hr/attendance/${a._id}/flags/${f._id}`, 'POST', { accept: false })}>Reject</button>
        </div>
      ) : <small>{FLAG[f.status]}{f.decidedBy ? ` by ${f.decidedBy}` : ''}</small>}
    </div>
  );
  const devices = p.devices?.length > 0 && (
    <small className="muted">Laptops: {p.devices.map((d) => <span key={d.id} className="wpa-dev">{d.label} <button className="em-x" title="Remove" onClick={() => call(`/api/hr/employees/${p._id}/devices/${d.id}`, 'DELETE', null, 'Removed')}>×</button></span>)}</small>
  );
  if (!a?.checkIn) {
    return (
      <div className="wpa-person slim">
        <div className="wpa-who">
          <Avatar name={p.name} photo={p.photo} size={32} />
          <div><b><Link className="wpa-name" href={employeeHref(p._id)} title="Open their page">{p.name}</Link></b><small>{p.title || ''} · {p.onLeave ? 'On leave' : day === todayStr() ? 'Not checked in yet' : 'No check-in'} · {p.workPlace?.lat ? `Usual: ${p.workPlace.label}${p.workPlace.status !== 'approved' ? ' (not approved)' : ''}` : 'No usual location saved'}</small></div>
        </div>
        {devices}
      </div>
    );
  }
  const working = Math.max(0, a.stats.checkedIn - a.stats.breaks);
  const active = a.stats.active + a.stats.unknown;
  const pct = working ? Math.round((active / working) * 100) : 0;
  const showResult = a.checkOut || day < todayStr() || a.result?.final;
  return (
    <div className="wpa-person">
      <div className="wpa-who">
        <Avatar name={p.name} photo={a.in?.selfie || p.photo} size={44} />
        <div>
          <b><Link className="wpa-name" href={employeeHref(p._id)} title="Open their page">{p.name}</Link> <small className="wpa-role">{p.title || ''}</small></b>
          <small>In {time(a.checkIn)}{a.in?.usual === false ? ` · another place: ${a.in.place || '—'}` : ''} · Out {a.checkOut ? time(a.checkOut) : '—'}</small>
        </div>
        <div className="wpa-kpis">
          <span><b style={{ color: pct >= 75 ? '#059669' : pct >= 50 ? '#d97706' : '#dc2626' }}>{hm(active)}</b> active of {hm(working)}</span>
          <span className={a.stats.breakMax > 0 && a.stats.breakUsed > a.stats.breakMax ? 'over' : ''}>Break <b>{hm(a.stats.breakUsed ?? a.stats.breaks)}</b>{a.stats.breakMax ? `/${a.stats.breakMax}m` : ''}</span>
          {toDecide.length > 0 && <span className="wpa-tag">{toDecide.length} to decide</span>}
          <button className="btn ghost sm" onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>
        </div>
      </div>
      {live && <LiveLine p={live} onAsk={onAsk} />}
      <Timeline a={a} />
      <small className="wpa-plansum">
        Day&apos;s tasks: {a.planDone ? <b>{a.planDone.done} of {a.planDone.total} done</b> : a.plan ? 'written' : <b className="no">not written</b>}
        {' · '}End-of-day report: {a.report ? 'sent' : a.checkOut ? '—' : 'not checked out yet'}
        {' · '}<button type="button" className="wpa-a wpa-btnlink" onClick={() => window.dispatchEvent(new CustomEvent('hr-tab', { detail: 'work' }))}>See the list in Work</button>
      </small>
      {a.sites?.length > 0 ? (
        <div className="wpa-web"><span>Websites today</span><Sites list={a.sites} max={6} /></div>
      ) : !a.ext && <small className="muted">Websites: not known — the Geek Tracker extension is not installed for {p.name.split(' ')[0]}</small>}
      {toDecide.length > 0 && <div className="wpa-flags">{toDecide.map(flagRow)}</div>}
      {showResult && (
        <div className="wpa-result">
          <span>Day: suggested <b>{RESULT[a.stats.suggested]}</b>{a.result?.final ? <> · HR decided <b>{RESULT[a.result.final]}</b></> : ''}</span>
          <div className="row">
            {['full', 'half', 'absent'].map((k) => <button key={k} className={`btn sm ${a.result?.final === k ? '' : 'ghost'}`} onClick={() => call(`/api/hr/attendance/${a._id}/result`, 'POST', { final: a.result?.final === k ? '' : k }, a.result?.final === k ? 'Back to normal' : `Marked ${RESULT[k]} — payroll follows it`)}>{RESULT[k]}</button>)}
          </div>
        </div>
      )}
      {open && (
        <div className="wpa-details">
          <div className="wpa-sides">
            <Side label="Check-in" p={a.in} home={p.workPlace} at={a.checkIn} />
            <Side label="Check-out" p={a.out} home={p.workPlace} at={a.checkOut} />
          </div>
          <small className="muted">{p.workPlace?.lat ? `Usual: ${p.workPlace.label}${p.workPlace.status !== 'approved' ? ' (not approved)' : ''}` : 'No usual location saved'}</small>
          <div className="wpa-stats">
            <span>Checked in <b>{hm(a.stats.checkedIn)}</b></span>
            <span>Idle / locked <b>{hm(a.stats.idle + a.stats.locked)}</b></span>
            <span title={whySplit(a.stats.closedWhy)}>Portal closed <b>{hm(a.stats.offline)}</b></span>
            <span>At work location <b>{a.stats.locChecks ? `${a.stats.atSpot}/${a.stats.locChecks} checks` : '—'}</b></span>
            <span>Changes saved <b>{a.stats.work}</b></span>
          </div>
          {a.sites?.length > 6 && <div className="wpa-web"><span>All websites today</span><Sites list={a.sites} /></div>}
          {a.stats.gaps?.length > 0 && (
            <div className="wpa-gaps">
              {a.stats.gaps.map((g, i) => <span key={i} className={`g-${g.why}`} title={WHY_HELP[g.why] || ''}>{time(g.from)}–{time(g.to)} · <b>{WHY[g.why] || g.why}</b> ({hm(g.mins)})</span>)}
            </div>
          )}
          {!showResult && (
            <div className="wpa-result">
              <span>Day so far: suggested <b>{RESULT[a.stats.suggested]}</b> (the day is still going)</span>
              <div className="row">
                {['full', 'half', 'absent'].map((k) => <button key={k} className={`btn sm ${a.result?.final === k ? '' : 'ghost'}`} onClick={() => call(`/api/hr/attendance/${a._id}/result`, 'POST', { final: a.result?.final === k ? '' : k }, a.result?.final === k ? 'Back to normal' : `Marked ${RESULT[k]} — payroll follows it`)}>{RESULT[k]}</button>)}
              </div>
            </div>
          )}
          {(a.route?.length > 0 || a.checks?.length > 0 || a.moves?.length > 0 || a.away?.length > 0 || a.in?.selfie || a.out?.selfie) && (
            <div className="wpa-more">
              {a.route?.length > 0 && <a href={routeUrl(a.route)} target="_blank" rel="noreferrer"><LuRoute /> Location checks on the map ({a.route.length}, {a.route.filter((x) => x.far).length} away)</a>}
              {a.checks?.map((c) => (
                <span key={c._id} className={`wpa-check ${c.answered ? 'ok' : 'miss'}`}>
                  {c.selfie ? <Avatar name="" photo={c.selfie} size={36} /> : <LuCamera />}
                  {c.by === 'manager' ? 'Manager check' : c.by === 'auto' ? `Automatic check (${c.why === 'back' ? 'portal opened again' : 'idle'})` : 'Random check'} {time(c.ask)} · {c.answered ? `answered ${time(c.answered)}${c.d != null ? ` · ${km(c.d)} from work location` : ''}` : 'not answered'}
                </span>
              ))}
              {a.moves?.map((m, i) => <span key={`m${i}`}>Moved {time(m.at)} to {m.place} — {m.reason} · <a href={map(m.loc)} target="_blank" rel="noreferrer">map</a></span>)}
              {a.away?.map((w, i) => <span key={`w${i}`}>Away {time(w.from)}–{time(w.to)}: {w.kind === 'work' ? `work (${w.note})` : 'break'}</span>)}
              {(a.in?.selfie || a.out?.selfie || a.checks?.some((c) => c.selfie)) && (
                <button className="btn ghost sm wpa-del" onClick={() => window.confirm(`Delete all selfie photos of ${p.name} for this day? This cannot be undone.`) && call(`/api/hr/attendance/${a._id}/delete-photos`, 'POST', {}, 'Photos deleted')}>Delete this day&apos;s photos</button>
              )}
            </div>
          )}
          {unknown && <button className="btn ghost sm" onClick={() => call(`/api/hr/employees/${p._id}/devices`, 'POST', { id: unknown.device, label: unknown.deviceLabel }, 'Laptop registered')}>Register this laptop ({unknown.deviceLabel || 'laptop'})</button>}
          {decided.length > 0 && <div className="wpa-flags">{decided.map(flagRow)}</div>}
          {devices}
        </div>
      )}
    </div>
  );
}

/** daily task lists: one employee (or everyone) for a date range — what they planned, edits, report, finished tasks */
export function TaskLists({ people }) {
  const [user, setUser] = useState('all');
  const [to, setTo] = useState(todayStr());
  const [from, setFrom] = useState(addDay(todayStr(), -6));
  const [d, setD] = useState(null);
  useEffect(() => {
    setD(null);
    api('/api/hr/daily-plans', { query: { user, from, to } }).then(setD).catch((e) => notify(e.message, 'error'));
  }, [user, from, to]);
  const byDay = new Map();
  for (const r of d?.days || []) {
    if (!byDay.has(r.day)) byDay.set(r.day, []);
    byDay.get(r.day).push(r);
  }
  return (
    <div className="card">
      <style>{css}</style>
      <div className="wpa-head">
        <h2>Daily task lists</h2>
        <div className="row wpa-filters">
          <label>Employee<select value={user} onChange={(e) => setUser(e.target.value)}>
            <option value="all">Everyone</option>
            {people.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
          </select></label>
          <label>From<input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To<input type="date" value={to} max={todayStr()} onChange={(e) => setTo(e.target.value)} /></label>
          <button className="btn ghost sm" onClick={() => { setFrom(todayStr()); setTo(todayStr()); }}>Today</button>
          <button className="btn ghost sm" onClick={() => { setFrom(addDay(todayStr(), -6)); setTo(todayStr()); }}>Last 7 days</button>
        </div>
      </div>
      {!d ? <p className="muted">Loading…</p> : !d.days.length ? <p className="muted">No check-ins in these dates.</p> : (
        <div className="wpa-plans">
          {[...byDay.entries()].map(([day, rows]) => (
            <div key={day} className="wpa-plan-day">
              <h3>{dayLabel(day)}</h3>
              {rows.map((r) => (
                <div key={`${r.user}${day}`} className="wpa-plan">
                  <div className="wpa-plan-who">
                    <Who name={r.name} photo={r.photo} />
                    <small>In {time(r.checkIn)} · Out {r.checkOut ? time(r.checkOut) : '—'}{r.planEdits ? ` · list edited ${r.planEdits} time${r.planEdits > 1 ? 's' : ''}` : ''}</small>
                  </div>
                  <div className="wpa-texts">
                    <div><span>Tasks for the day{r.planDone ? <b className={`wpa-donecount ${r.planDone.done === r.planDone.total ? 'all' : ''}`}> · {r.planDone.done} of {r.planDone.total} done</b> : null}</span><PlanTicks items={r.planItems} plan={r.plan} /></div>
                    <div><span>End-of-day report</span><p>{r.report || (r.checkOut ? '—' : 'Not checked out')}</p></div>
                  </div>
                  {r.doneTasks.length > 0 && <small className="wpa-done">Finished given tasks: {r.doneTasks.map((t) => `${t.title} (${time(t.at)})`).join(' · ')}</small>}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** a month of everyone */
export function ReportCard() {
  const [month, setMonth] = useState(thisMonth());
  const [d, setD] = useState(null);
  useEffect(() => {
    api('/api/hr/report-card', { query: { month } }).then(setD).catch((e) => notify(e.message, 'error'));
  }, [month]);
  return (
    <div className="card">
      <style>{css}</style>
      <div className="wpa-head">
        <div className="row">
          <button className="btn ghost sm" onClick={() => setMonth(shiftMonth(month, -1))}><LuChevronLeft /></button>
          <h2>Report card · {monthLabel(month)}</h2>
          <button className="btn ghost sm" disabled={month >= thisMonth()} onClick={() => setMonth(shiftMonth(month, 1))}><LuChevronRight /></button>
        </div>
      </div>
      {!d ? <p className="muted">Loading…</p> : (
        <div className="wpa-table">
          <table>
            <thead><tr><th>Employee</th><th>Days</th><th>Checked in</th><th>Active</th><th>Active %</th><th>Idle</th><th>Break</th><th>Portal closed</th><th>Changes saved</th><th>Late</th><th>Outside</th><th>Missed checks</th><th>Flags (rejected)</th><th>Full / half / absent</th></tr></thead>
            <tbody>
              {d.people.map((p) => (
                <tr key={p._id}>
                  <td><Who name={p.name} photo={p.photo} /></td>
                  <td>{p.days}{p.untracked ? <small className="muted" title="Days before tracking started: present, no activity data"> ({p.untracked} old)</small> : ''}</td>
                  <td>{hm(p.checkedIn)}</td>
                  <td>{hm(p.active)}</td>
                  <td><b style={{ color: p.activePct >= 75 ? '#059669' : p.activePct >= 50 ? '#d97706' : '#dc2626' }}>{p.activePct}%</b></td>
                  <td>{hm(p.idle)}</td>
                  <td>{hm(p.breakUsed ?? p.breaks)}{p.breakOver ? <small className="wpa-over" title="Days the break went over the limit"> · {p.breakOver} over</small> : ''}</td>
                  <td title={whySplit(p.closedWhy)}>{hm(p.offline)}{whySplit(p.closedWhy) && <small className="tm-sub">{whySplit(p.closedWhy)}</small>}</td>
                  <td>{p.work}</td>
                  <td>{p.late}</td>
                  <td>{p.outside}</td>
                  <td>{p.missedChecks}</td>
                  <td>{p.flags} ({p.rejected})</td>
                  <td>{p.full || 0} / {p.half || 0} / {p.absent || 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function WorkProof() {
  const [day, setDay] = useState(todayStr());
  const [data, setData] = useState(null);
  const [places, setPlaces] = useState([]);
  const [rules, setRules] = useState(null); // the rules form, when open
  const load = useCallback(() => {
    api('/api/hr/proof', { query: { day } }).then(setData).catch((e) => notify(e.message, 'error'));
    api('/api/hr/work-places').then(setPlaces).catch(() => {});
  }, [day]);
  useEffect(() => {
    load();
  }, [load]);
  const call = async (path, method, body, msg) => {
    try {
      await api(path, { method, body });
      if (msg) notify(msg);
      load();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const saveRules = async (e) => {
    e.preventDefault();
    try {
      await api('/api/hr/attendance-rules', { method: 'PUT', body: rules });
      notify('Saved');
      setRules(null);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const people = data?.people || [];
  const isToday = day === todayStr();
  const { byId: live, ask } = useLive(isToday, load);
  const inCount = people.filter((p) => p.attendance?.checkIn).length;
  const flagged = people.filter((p) => p.attendance?.flags?.some((f) => ['open', 'explained'].includes(f.status))).length;
  return (
    <>
      <style>{css}</style>
      {places.length > 0 && (
        <div className="card">
          <h2>Usual work locations to approve ({places.length})</h2>
          {places.map((p) => (
            <div key={p._id} className="hr-item">
              <div>
                <Who name={p.name} photo={p.photo} />
                <small>{p.place.label} · <a href={map(p.place)} target="_blank" rel="noreferrer">See on map</a> {p.place.typed ? <b className="wpa-typed" title="Their live location was rough (a computer without GPS), so they typed the address and picked it on the map">Address typed{p.place.liveAcc ? ` (live location was ±${Math.round(p.place.liveAcc / 1000)} km)` : ''}</b> : `(±${p.place.acc || '?'} m)`}</small>
              </div>
              <div className="row">
                <button className="btn sm" onClick={() => call(`/api/hr/employees/${p._id}/work-place`, 'POST', { approve: true }, 'Approved')}>Approve</button>
                <button className="btn ghost sm" onClick={() => call(`/api/hr/employees/${p._id}/work-place`, 'POST', { approve: false }, 'Rejected — they save it again')}>Reject</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="card">
        <div className="wpa-head">
          <div className="row">
            <button className="btn ghost sm" onClick={() => setDay(addDay(day, -1))}><LuChevronLeft /></button>
            <h2>{isToday ? `Today · ${dayLabel(day)}` : dayLabel(day)}</h2>
            <button className="btn ghost sm" disabled={day >= todayStr()} onClick={() => setDay(addDay(day, 1))}><LuChevronRight /></button>
          </div>
          <div className="row">
            <span className="wpa-count">{inCount} checked in · {flagged} with flags</span>
            {isToday && <button className="btn ghost sm" onClick={() => ask('all')}><LuCamera /> Selfie check for everyone</button>}
            <button className="btn ghost sm" onClick={() => setRules(rules ? null : data?.rules)}><LuSettings /> Working hours</button>
          </div>
        </div>
        {rules && (
          <form className="wpa-rules" onSubmit={saveRules}>
            <label>Work starts<input type="time" value={rules.start} onChange={(e) => setRules({ ...rules, start: e.target.value })} /></label>
            <label>Work ends<input type="time" value={rules.end} onChange={(e) => setRules({ ...rules, end: e.target.value })} /></label>
            <label>Late after (minutes)<input type="number" min="0" value={rules.grace} onChange={(e) => setRules({ ...rules, grace: e.target.value })} /></label>
            <label>Same place within (metres)<input type="number" min="100" value={rules.radius} onChange={(e) => setRules({ ...rules, radius: e.target.value })} /></label>
            <label>Random selfie checks a day<input type="number" min="0" max="6" value={rules.checks} onChange={(e) => setRules({ ...rules, checks: e.target.value })} /></label>
            <label>Minutes to answer a check<input type="number" min="2" value={rules.answerIn} onChange={(e) => setRules({ ...rules, answerIn: e.target.value })} /></label>
            <label>Ask after away (minutes)<input type="number" min="5" value={rules.idleAsk} onChange={(e) => setRules({ ...rules, idleAsk: e.target.value })} /></label>
            <label>Active hours for a full day<input type="number" min="1" value={rules.fullHours} onChange={(e) => setRules({ ...rules, fullHours: e.target.value })} /></label>
            <label>Active hours for a half day<input type="number" min="1" value={rules.halfHours} onChange={(e) => setRules({ ...rules, halfHours: e.target.value })} /></label>
            <label>Alert after no work (hours)<input type="number" min="1" value={rules.quietHours} onChange={(e) => setRules({ ...rules, quietHours: e.target.value })} /></label>
            <label>Automatic selfie checks a day (0 = off)<input type="number" min="0" max="6" value={rules.autoChecks} onChange={(e) => setRules({ ...rules, autoChecks: e.target.value })} /></label>
            <label>Break allowed a day (minutes, 0 = no limit)<input type="number" min="0" max="240" value={rules.breakMax ?? 30} onChange={(e) => setRules({ ...rules, breakMax: e.target.value })} /></label>
            <label>Automatic check after idle (minutes)<input type="number" min="5" value={rules.autoIdle} onChange={(e) => setRules({ ...rules, autoIdle: e.target.value })} /></label>
            <div className="row"><button className="btn sm">Save</button><button type="button" className="btn ghost sm" onClick={() => setRules(null)}>Cancel</button></div>
          </form>
        )}
        {!data ? <p className="muted">Loading…</p> : (
          <div className="wpa-list">
            {people.filter((p) => p.attendance?.checkIn).map((p) => <PersonDay key={p._id} p={p} day={day} call={call} live={live.get(String(p._id))} onAsk={ask} />)}
            {people.some((p) => !p.attendance?.checkIn) && (
              <details className="wpa-absent">
                <summary>Not checked in ({people.filter((p) => !p.attendance?.checkIn).length}): {people.filter((p) => !p.attendance?.checkIn).map((p) => `${p.name}${p.onLeave ? ' (on leave)' : ''}`).join(', ')}</summary>
                {people.filter((p) => !p.attendance?.checkIn).map((p) => <PersonDay key={p._id} p={p} day={day} call={call} />)}
              </details>
            )}
          </div>
        )}
      </div>
    </>
  );
}

const css = `
.wpa-liveline { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 10px 0 2px; font-size: 13px; }
.wpa-livedot { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; color: #334155; }
.wpa-livedot i { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
.wpa-liveline .wpa-warn { color: #b91c1c; }
.wpa-plansum { display: block; margin-top: 12px; color: #475569; font-size: 13px; }
.wpa-plansum b.no { color: #b91c1c; }
.wpa-a { color: var(--c-700); font-weight: 600; text-decoration: none; }
.wpa-a:hover { text-decoration: underline; }
.wpa-btnlink { background: none; border: 0; padding: 0; font: inherit; font-size: 13px; cursor: pointer; }
.wpa-donecount { color: #b45309; text-transform: none; letter-spacing: 0; }
.wpa-donecount.all { color: #047857; }
.wpa-views { display: flex; gap: 8px; margin-bottom: 16px; }
.wpa-live { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
.wpa-chip { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border-radius: 12px; border: 1px solid rgba(148,163,184,.25); }
.wpa-chip > div { display: grid; gap: 2px; flex: 1; min-width: 0; }
.wpa-chip small { color: var(--muted, #64748b); font-size: 12px; display: flex; align-items: center; gap: 6px; }
.wpa-chip small i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.wpa-warn { color: #dc2626 !important; }
.wpa-split { color: var(--muted, #64748b) !important; }
.wpa-stats span.over, .wpa-stats span.over b, .wpa-over { color: #dc2626 !important; }
.wpa-stats { display: flex; flex-wrap: wrap; gap: 10px 22px; font-size: 13px; color: var(--muted, #64748b); }
.wpa-stats b { color: var(--ink, #0f172a); margin-left: 4px; }
.wpa-tl { position: relative; height: 14px; border-radius: 7px; background: rgba(148,163,184,.15); overflow: hidden; }
.wpa-tl span { position: absolute; top: 0; bottom: 0; }
.wpa-tl span.brk { background: rgba(96,165,250,.7); }
.wpa-tl span.brk.pause { background: rgba(167,139,250,.75); }
.wpa-tl span.gap { background: repeating-linear-gradient(135deg, rgba(100,116,139,.35) 0 4px, transparent 4px 8px); }
.wpa-tl span.gap.g-offline { background: repeating-linear-gradient(135deg, rgba(220,38,38,.35) 0 4px, transparent 4px 8px); }
.wpa-typed { color: #b45309; font-weight: 600; }
.wpa-gaps { display: flex; flex-wrap: wrap; gap: 6px 8px; margin-top: 8px; }
.wpa-gaps span { font-size: 12px; padding: 3px 9px; border-radius: 999px; background: rgba(100,116,139,.1); color: #475569; }
.wpa-gaps span.g-offline { background: rgba(220,38,38,.08); color: #b91c1c; }
.wpa-gaps span.g-closed, .wpa-gaps span.g-signed_out { background: rgba(15,23,42,.07); color: #0f172a; }
.wpa-result { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 13.5px; }
.wpa-more { display: grid; gap: 6px; font-size: 13px; }
.wpa-del { justify-self: start; color: #dc2626; }
.wpa-more a { display: inline-flex; align-items: center; gap: 6px; }
.wpa-check { display: inline-flex; align-items: center; gap: 8px; } .wpa-check.miss { color: #dc2626; }
.wpa-table { overflow-x: auto; } .wpa-table table { width: 100%; border-collapse: collapse; font-size: 13px; }
.wpa-table th, .wpa-table td { padding: 10px 12px; border-bottom: 1px solid rgba(148,163,184,.2); text-align: left; white-space: nowrap; }
.wpa-head { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 18px; }
.wpa-head h2 { margin: 0 8px; }
.wpa-count { color: var(--muted, #64748b); font-size: 13px; margin-right: 8px; }
.wpa-rules { display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-end; padding: 16px; margin-bottom: 18px; border-radius: 12px; background: rgba(148,163,184,.1); }
.wpa-rules label { display: grid; gap: 6px; font-size: 13px; }
.wpa-list { display: grid; gap: 18px; }
.wpa-person { display: grid; gap: 14px; padding: 18px 20px; border: 1px solid rgba(148,163,184,.25); border-radius: 14px; }
.wpa-who { display: flex; gap: 14px; align-items: flex-start; }
.wpa-who > div:nth-child(2) { display: grid; gap: 2px; flex: 1; }
.wpa-who small, .wpa-side small { color: var(--muted, #64748b); font-size: 12.5px; }
.wpa-selfie { margin-left: auto; }
.wpa-selfie img, .wpa-selfie > * { border-radius: 12px !important; }
.wpa-sides { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.wpa-side { display: grid; gap: 4px; padding: 12px 14px; border-radius: 12px; background: rgba(148,163,184,.08); }
.wpa-side > span { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted, #64748b); }
.wpa-side a { display: inline-flex; align-items: center; gap: 4px; }
.wpa-texts { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.wpa-texts span { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted, #64748b); }
.wpa-texts p { margin: 4px 0 0; white-space: pre-wrap; font-size: 13.5px; }
.wpa-flags { display: grid; gap: 8px; }
.wpa-flag { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 14px; border-radius: 10px; background: rgba(239,68,68,.1); }
.wpa-flag > div:first-child { display: grid; gap: 2px; }
.wpa-flag.explained { background: rgba(245,158,11,.14); } .wpa-flag.accepted { background: rgba(16,185,129,.12); } .wpa-flag.rejected { background: rgba(239,68,68,.16); }
.wpa-web { display: grid; gap: 6px; }
.wpa-web > span { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted, #64748b); }
.wpa-sites { display: flex; flex-wrap: wrap; gap: 6px 8px; }
.wpa-sites span { font-size: 12.5px; padding: 3px 10px; border-radius: 999px; background: rgba(148,163,184,.14); color: #334155; }
.wpa-sites span b { margin-left: 4px; }
.wpa-sites span.fun { background: rgba(245,158,11,.16); color: #92400e; }
.wpa-sites span.app { background: rgba(99,102,241,.12); color: #3730a3; }
.wpa-sites span.more { background: none; color: var(--muted, #64748b); }
.wpa-out { margin: 14px 2px 0; color: var(--muted, #64748b); font-size: 13px; }
.wpa-ext { font-style: normal; font-size: 11px; font-weight: 600; margin-left: 8px; padding: 2px 8px; border-radius: 999px; background: rgba(16,185,129,.12); color: #047857; }
.wpa-chip.s-offline { border-color: rgba(100,116,139,.35); background: rgba(100,116,139,.04); }
.wpa-person.slim { padding: 12px 16px; gap: 6px; }
.wpa-role { color: var(--muted, #64748b); font-weight: 400; font-size: 12.5px; margin-left: 6px; }
.wpa-name { color: inherit; text-decoration: none; }
.wpa-name:hover { color: #0e7490; text-decoration: underline; text-underline-offset: 3px; }
.wpa-kpis { margin-left: auto; display: flex; align-items: center; gap: 14px; flex-wrap: wrap; font-size: 13px; color: var(--muted, #64748b); }
.wpa-kpis b { color: var(--ink, #0f172a); }
.wpa-kpis .over, .wpa-kpis .over b { color: #dc2626; }
.wpa-tag { padding: 3px 10px; border-radius: 999px; background: rgba(239,68,68,.12); color: #b91c1c; font-weight: 600; font-size: 12px; }
.wpa-link { border: 0; background: none; padding: 4px 0 0; color: #0b87a5; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.wpa-details { display: grid; gap: 12px; padding-top: 12px; border-top: 1px dashed rgba(148,163,184,.35); }
.wpa-absent { margin-top: 4px; }
.wpa-absent summary { cursor: pointer; color: var(--muted, #64748b); font-size: 13px; padding: 10px 4px; }
.wpa-absent[open] { display: grid; gap: 10px; }
.wpa-filters { gap: 12px; align-items: flex-end; flex-wrap: wrap; }
.wpa-filters label { display: grid; gap: 4px; font-size: 12.5px; color: var(--muted, #64748b); }
.wpa-plans { display: grid; gap: 22px; }
.wpa-plan-day { display: grid; gap: 12px; }
.wpa-plan-day h3 { margin: 0; font-size: 15px; }
.wpa-plan { display: grid; gap: 10px; padding: 16px 18px; border: 1px solid rgba(148,163,184,.25); border-radius: 14px; }
.wpa-plan-who { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.wpa-plan-who small, .wpa-done { color: var(--muted, #64748b); font-size: 12.5px; }
.wpa-dev { display: inline-flex; align-items: center; gap: 4px; margin-left: 8px; padding: 2px 8px; border-radius: 999px; background: rgba(148,163,184,.15); }
.wpa-dev .em-x { border: 0; background: none; cursor: pointer; color: inherit; }
@media (max-width: 800px) { .wpa-sides, .wpa-texts { grid-template-columns: 1fr; } }
`;
