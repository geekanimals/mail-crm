'use client';
// One month as a calendar grid: holidays, optional holidays, birthdays, Geek / special / UN days, and (in the portal)
// my leaves and my meetings. Click a day to see everything on it. Used by HR's Calendar and the employee portal.
import { useMemo, useState } from 'react';
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu';

export const KIND_LOOK = {
  main: ['Holiday', '#dc2626', '#fee2e2'],
  optional: ['Optional holiday', '#b45309', '#fef3c7'],
  birthday: ['Birthday', '#db2777', '#fce7f3'],
  owned: ['Geek day', '#7c3aed', '#ede9fe'],
  special: ['Special day', '#0f766e', '#ccfbf1'],
  un: ['UN day', '#475569', '#f1f5f9'],
  leave: ['My leave', '#6d28d9', '#f3e8ff'],
  meeting: ['Meeting', '#0369a1', '#e0f2fe'],
};
const pad = (n) => String(n).padStart(2, '0');
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const monthName = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
export const shift = (m, n) => {
  const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};
const istDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const hm = (d) => new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

/**
 * month: YYYY-MM · days: [{ day, kind, title, notes }] · leaves: [{ from, to, status, half }] · meetings: [{ at, title, link, mins, with }]
 * hideUn: UN days are many — shown small; renderDay(item): extra buttons for an item in the day panel (HR: delete)
 */
export default function MonthCalendar({ month, onMonth, days = [], leaves = [], meetings = [], renderItem, footer, showMine = false }) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const [open, setOpen] = useState(today.slice(0, 7) === month ? today : '');
  const byDay = useMemo(() => {
    const m = new Map();
    const add = (d, x) => (m.get(d) || m.set(d, []).get(d)).push(x);
    for (const x of days) add(x.day, x);
    for (const l of leaves) {
      for (let d = l.from; d <= l.to; d = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + 1)).toISOString().slice(0, 10)) {
        if (d.slice(0, 7) === month) add(d, { kind: 'leave', title: `${l.half ? 'Half-day leave' : 'Leave'}${l.status === 'pending' ? ' (waiting for HR)' : ''}`, notes: l.reason });
      }
    }
    for (const mt of meetings) add(istDay(mt.at), { kind: 'meeting', title: mt.title, time: hm(mt.at), link: mt.link, mins: mt.mins, with: mt.with, past: new Date(mt.at) < new Date() });
    return m;
  }, [days, leaves, meetings, month]);

  const first = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const count = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${pad(i + 1)}`)];
  while (cells.length % 7) cells.push(null);
  const sel = open && open.slice(0, 7) === month ? open : '';
  const selItems = sel ? byDay.get(sel) || [] : [];
  const order = ['main', 'birthday', 'meeting', 'leave', 'owned', 'special', 'optional', 'un'];

  return (
    <div className="mc">
      <style>{css}</style>
      <div className="mc-head">
        <button className="mc-nav" onClick={() => onMonth(shift(month, -1))} aria-label="Previous month"><LuChevronLeft /></button>
        <b>{monthName(month)}</b>
        <button className="mc-nav" onClick={() => onMonth(shift(month, 1))} aria-label="Next month"><LuChevronRight /></button>
        {month !== today.slice(0, 7) && <button className="mc-today" onClick={() => { onMonth(today.slice(0, 7)); setOpen(today); }}>Today</button>}
      </div>
      <div className="mc-legend">
        {Object.entries(KIND_LOOK).filter(([k]) => (k !== 'leave' && k !== 'meeting') || showMine).map(([k, [l, c]]) => <span key={k}><i style={{ background: c }} />{l}</span>)}
      </div>
      <div className="mc-grid">
        {WEEK.map((w) => <div key={w} className={`mc-wd ${w === 'Sun' ? 'sun' : ''}`}>{w}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={`e${i}`} className="mc-cell empty" />;
          const items = [...(byDay.get(d) || [])].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
          const main = items.filter((x) => x.kind !== 'un');
          const un = items.length - main.length;
          const sunday = new Date(`${d}T00:00:00Z`).getUTCDay() === 0;
          const off = sunday || items.some((x) => x.kind === 'main');
          return (
            <button key={d} className={`mc-cell ${off ? 'off' : ''} ${d === today ? 'today' : ''} ${d === sel ? 'sel' : ''}`} onClick={() => setOpen(d === sel ? '' : d)}>
              <span className="mc-num">{+d.slice(8)}</span>
              {main.slice(0, 3).map((x, j) => {
                const [, c, bg] = KIND_LOOK[x.kind] || KIND_LOOK.un;
                return <span key={j} className={`mc-chip ${x.past ? 'past' : ''}`} style={{ color: c, background: bg }} title={x.title}>{x.kind === 'birthday' ? '🎂 ' : ''}{x.time ? `${x.time} ` : ''}{x.title}</span>;
              })}
              {main.length > 3 && <span className="mc-more">+{main.length - 3} more</span>}
              {un > 0 && <span className="mc-un">{un} UN day{un > 1 ? 's' : ''}</span>}
            </button>
          );
        })}
      </div>
      {sel && (
        <div className="mc-panel">
          <b>{new Date(`${sel}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</b>
          {!selItems.length && <p className="mc-none">{new Date(`${sel}T00:00:00Z`).getUTCDay() === 0 ? 'Sunday — weekly off.' : 'Nothing on this day.'}</p>}
          {[...selItems].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map((x, j) => {
            const [label, c, bg] = KIND_LOOK[x.kind] || KIND_LOOK.un;
            return (
              <div key={j} className="mc-item">
                <span className="mc-tag" style={{ color: c, background: bg }}>{label}</span>
                <div>
                  <span>{x.time ? `${x.time} · ` : ''}{x.title}{x.kind === 'main' ? ' — holiday, no attendance needed' : ''}</span>
                  {x.with?.length > 0 && <small>With {x.with.join(', ')}</small>}
                  {x.notes && <small>{x.notes}</small>}
                </div>
                {x.link && !x.past && <a className="mc-join" href={x.link} target="_blank" rel="noreferrer">Join</a>}
                {renderItem && renderItem(x)}
              </div>
            );
          })}
        </div>
      )}
      {footer}
    </div>
  );
}

const css = `
.mc { display: grid; gap: 14px; }
.mc-head { display: flex; align-items: center; gap: 10px; }
.mc-head b { font-size: 18px; min-width: 170px; text-align: center; }
.mc-nav, .mc-today { border: 1px solid rgba(148,163,184,.35); background: rgba(255,255,255,.8); border-radius: 10px; height: 34px; min-width: 34px; display: grid; place-items: center; cursor: pointer; color: inherit; font: inherit; font-size: 13px; padding: 0 10px; }
.mc-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; color: #64748b; }
.mc-legend span { display: inline-flex; align-items: center; gap: 6px; }
.mc-legend i { width: 9px; height: 9px; border-radius: 3px; display: inline-block; }
.mc-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; }
.mc-wd { font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; letter-spacing: .04em; padding: 0 6px 2px; }
.mc-wd.sun { color: #dc2626; }
.mc-cell { min-height: 104px; border-radius: 12px; border: 1px solid rgba(148,163,184,.25); background: rgba(255,255,255,.75); padding: 8px; display: flex; flex-direction: column; gap: 4px; align-items: stretch; text-align: left; cursor: pointer; font: inherit; color: inherit; min-width: 0; }
.mc-cell.empty { background: transparent; border: 0; cursor: default; }
.mc-cell.off { background: rgba(248,250,252,.7); }
.mc-cell.off .mc-num { color: #dc2626; }
.mc-cell.today { border-color: var(--c-600, #0ea5c6); box-shadow: inset 0 0 0 1px var(--c-600, #0ea5c6); }
.mc-cell.sel { border-color: #334155; }
.mc-cell:hover { border-color: rgba(100,116,139,.6); }
.mc-num { font-size: 13px; font-weight: 700; color: #334155; }
.mc-chip { font-size: 11.5px; font-weight: 600; padding: 2px 6px; border-radius: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mc-chip.past { opacity: .55; }
.mc-more, .mc-un { font-size: 11px; color: #64748b; padding-left: 2px; }
.mc-panel { border-radius: 14px; border: 1px solid rgba(148,163,184,.3); background: rgba(255,255,255,.85); padding: 16px 18px; display: grid; gap: 10px; }
.mc-none { margin: 0; color: #64748b; font-size: 14px; }
.mc-item { display: flex; align-items: flex-start; gap: 12px; font-size: 14px; }
.mc-item > div { flex: 1; display: grid; gap: 2px; min-width: 0; }
.mc-item small { color: #64748b; font-size: 12.5px; }
.mc-tag { font-size: 11.5px; font-weight: 700; padding: 3px 9px; border-radius: 99px; white-space: nowrap; }
.mc-join { font-size: 13px; font-weight: 600; color: #0369a1; text-decoration: none; padding: 4px 10px; border-radius: 8px; background: #e0f2fe; }
@media (max-width: 760px) { .mc-cell { min-height: 64px; padding: 5px; } .mc-chip { font-size: 10px; padding: 1px 4px; } .mc-un { display: none; } }
`;
