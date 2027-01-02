'use client';
// Tick chips above a table: tick a chip to show that column, untick to hide it.
// Columns marked `must` are always shown (their chip stays ticked with a lock).
// Each login's choice is saved on the server (/api/columns), so it is the same on every device.
//
//   const cols = useColumns('pipeline', [
//     { k: 'name', label: 'Company', must: true },
//     { k: 'stage', label: 'Stage', must: true },
//     { k: 'gst', label: 'GST', on: false },   // on: false = hidden until ticked
//   ]);
//   {cols.picker}
//   <th>…</th> {cols.show('gst') && <th>GST</th>}
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LuCheck, LuColumns3, LuLock, LuRotateCcw } from 'react-icons/lu';
import { api, getToken } from '@/lib/api';

// one load per login (the token), shared by every table on the page
let cache = { token: null, all: null };
function loadAll() {
  const token = getToken();
  if (cache.token !== token || !cache.all) cache = { token, all: api('/api/columns').then((r) => r.tables || {}).catch(() => ({})) };
  return cache.all;
}

export function useColumns(table, defs) {
  const [saved, setSaved] = useState({}); // { columnKey: true | false } – only what this login changed
  const timer = useRef(null);
  const [open, setOpen] = useState(false); // the folded picker: chips show only after "Columns" is clicked
  useEffect(() => {
    let live = true;
    loadAll().then((all) => live && setSaved(all[table] || {}));
    return () => {
      live = false;
    };
  }, [table]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const byKey = useMemo(() => Object.fromEntries(defs.map((d) => [d.k, d])), [defs]);
  const isOn = useCallback((d) => Boolean(d.must) || (d.k in saved ? saved[d.k] : d.on !== false), [saved]);
  const show = useCallback((k) => (byKey[k] ? isOn(byKey[k]) : true), [byKey, isOn]);

  const save = (next) => {
    setSaved(next);
    loadAll().then((all) => {
      all[table] = next; // other tables on the page see it too
    });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => api(`/api/columns/${table}`, { method: 'PUT', body: { cols: next } }).catch(() => {}), 500);
  };
  const toggle = (d) => {
    if (d.must) return;
    const next = { ...saved };
    const want = !isOn(d);
    if (want === (d.on !== false)) delete next[d.k]; // back to the table's own default
    else next[d.k] = want;
    save(next);
  };
  const changed = Object.keys(saved).some((k) => byKey[k] && !byKey[k].must);
  const count = defs.filter(isOn).length;

  const picker = (
    <div className="colpick" role="group" aria-label="Columns to show">
      <style>{colCss}</style>
      <span className="colpick-l">Columns <small>{count}/{defs.length}</small></span>
      {defs.map((d) => {
        const on = isOn(d);
        return (
          <button
            key={d.k}
            type="button"
            className={`colpick-c${on ? ' on' : ''}${d.must ? ' must' : ''}`}
            aria-pressed={on}
            title={d.must ? 'Always shown' : on ? `Hide ${d.label}` : `Show ${d.label}`}
            onClick={() => toggle(d)}
          >
            <i>{on && (d.must ? <LuLock /> : <LuCheck />)}</i>
            {d.label}
          </button>
        );
      })}
      {changed && (
        <button type="button" className="colpick-reset" onClick={() => save({})} title="Back to the default columns">
          <LuRotateCcw /> Reset
        </button>
      )}
    </div>
  );

  // the same picker behind one small button, for pages that should stay calm
  const pickerFolded = (
    <div className="colfold">
      <style>{colCss}</style>
      <button type="button" className={`colfold-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
        <LuColumns3 /> Columns <small>{count}/{defs.length}</small>
      </button>
      {open && picker}
    </div>
  );

  return { show, picker, pickerFolded, count };
}

export const colCss = `
.colfold { margin: 0 0 14px; display: grid; gap: 12px; justify-items: start; }
.colfold .colpick { margin: 0; }
.colfold-btn { display: inline-flex; align-items: center; gap: 7px; padding: 7px 14px; border-radius: 999px; border: 1px solid rgba(148,163,184,.35); background: #fff; color: #475569; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; }
.colfold-btn small { color: #94a3b8; }
.colfold-btn.on, .colfold-btn:hover { border-color: var(--c-200, #a5e4f3); color: var(--c-700, #0b87a5); }
.colpick { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 16px; }
.colpick-l { font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; letter-spacing: .04em; margin-right: 4px; }
.colpick-l small { font-weight: 500; text-transform: none; letter-spacing: 0; color: #94a3b8; margin-left: 4px; }
.colpick-c { display: inline-flex; align-items: center; gap: 8px; padding: 7px 14px 7px 9px; border-radius: 999px; border: 1px solid rgba(148,163,184,.35); background: #fff; color: #64748b; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; transition: background .15s, border-color .15s, color .15s; }
.colpick-c i { width: 18px; height: 18px; border-radius: 6px; border: 1.5px solid #cbd5e1; display: grid; place-items: center; font-style: normal; background: #fff; flex: none; }
.colpick-c i svg { width: 12px; height: 12px; }
.colpick-c:hover { border-color: var(--c-300, #7ad7ea); color: #334155; }
.colpick-c.on { border-color: var(--c-500, #1aa9c8); background: var(--c-50, rgba(50,193,223,.08)); color: #0f172a; font-weight: 600; }
.colpick-c.on i { background: var(--c-700, #0b87a5); border-color: var(--c-700, #0b87a5); color: #fff; }
.colpick-c.must { cursor: default; }
.colpick-c.must i { background: #475569; border-color: #475569; }
.colpick-c:focus-visible, .colpick-reset:focus-visible { outline: 2px solid var(--c-500, #1aa9c8); outline-offset: 2px; }
.colpick-reset { display: inline-flex; align-items: center; gap: 6px; border: 0; background: transparent; color: var(--c-700, #0b87a5); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; padding: 7px 8px; border-radius: 10px; }
.colpick-reset:hover { background: var(--c-50, rgba(50,193,223,.08)); }
@media (max-width: 640px) { .colpick { gap: 6px; } .colpick-c { padding: 6px 11px 6px 8px; font-size: 12.5px; } }
`;
