'use client';
// The employee portal's bell (added to a meeting, moved, cancelled …) and the meeting alert: 10 minutes before a meeting
// starts, a card with a sound, a Join button and a browser notification (while the portal is open in a tab).
import { useCallback, useEffect, useRef, useState } from 'react';
import { LuBell, LuCheck, LuVideo, LuX } from 'react-icons/lu';
import { api } from '@/lib/api';
import { beep } from './WorkProof';

const ago = (d) => {
  const m = Math.round((Date.now() - new Date(d)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

export function NoticeBell() {
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const load = useCallback(() => api('/api/me/notices').then(setD).catch(() => {}), []);
  useEffect(() => {
    load();
    const iv = setInterval(load, 60000);
    return () => clearInterval(iv);
  }, [load]);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  if (!d) return null;
  const readAll = async () => {
    await api('/api/me/notices/read', { method: 'POST', body: {} }).catch(() => {});
    load();
  };
  return (
    <div className="nb" ref={ref}>
      <style>{css}</style>
      <button className={`nb-btn ${open ? 'on' : ''}`} onClick={() => setOpen(!open)} aria-label="Notifications" aria-expanded={open}>
        <LuBell />{d.unread > 0 && <i>{d.unread > 9 ? '9+' : d.unread}</i>}
      </button>
      {open && (
        <div className="nb-menu" role="dialog" aria-label="Notifications">
          <div className="nb-head"><b>Notifications</b>{d.unread > 0 && <button onClick={readAll}>Mark all as read</button>}</div>
          {!d.notices.length ? <p className="nb-empty">Nothing yet. Meetings you are added to show here.</p> : d.notices.map((n) => (
            <div key={n._id} className={`nb-item ${n.read ? 'read' : ''}`}>
              <div>
                <span>{n.text}</span>
                <small>{ago(n.createdAt)}</small>
              </div>
              {n.link && <a className="nb-join" href={n.link} target="_blank" rel="noreferrer" title="Open the meeting link"><LuVideo /></a>}
              {!n.read && <button className="nb-done" onClick={() => api('/api/me/notices/read', { method: 'POST', body: { id: n._id } }).then(load)} title="Mark as read"><LuCheck /></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 10 minutes before each of my meetings: a card + sound + browser notification, once per meeting */
export function MeetingAlert() {
  const [list, setList] = useState([]);
  const [show, setShow] = useState(null);
  const told = useRef(new Set());
  useEffect(() => {
    const get = () => api('/api/me/meetings').then((r) => setList(r.meetings || [])).catch(() => {});
    get();
    const iv = setInterval(get, 3 * 60000);
    return () => clearInterval(iv);
  }, []);
  useEffect(() => {
    const look = () => {
      const now = Date.now();
      const m = list.find((x) => {
        const start = new Date(x.at).getTime();
        return !told.current.has(x._id) && now >= start - 10 * 60000 && now < start + 5 * 60000;
      });
      if (!m) return;
      told.current.add(m._id);
      setShow(m);
      beep(3, true);
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          const n = new Notification(`Meeting at ${new Date(m.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`, { body: m.title, tag: `meeting-${m._id}` });
          n.onclick = () => { window.focus(); if (m.link) window.open(m.link, '_blank', 'noopener'); };
        }
      } catch {
        /* no browser notifications */
      }
    };
    look();
    const iv = setInterval(look, 20000);
    return () => clearInterval(iv);
  }, [list]);
  if (!show) return null;
  // eslint-disable-next-line react-hooks/purity -- minutes left, shown when the card opens
  const mins = Math.round((new Date(show.at).getTime() - Date.now()) / 60000);
  return (
    <div className="ma" role="alertdialog" aria-label="Meeting starting soon">
      <style>{css}</style>
      <button className="ma-x" onClick={() => setShow(null)} aria-label="Close"><LuX /></button>
      <small>{mins > 0 ? `Starts in ${mins} min` : 'Starting now'}</small>
      <b>{show.title}</b>
      {show.with?.length > 0 && <span>With {show.with.slice(0, 3).join(', ')}{show.with.length > 3 ? ` +${show.with.length - 3}` : ''}</span>}
      {show.place && <span>Place: {show.place}</span>}
      <div className="ma-row">
        {show.link && <a className="pt-btn solid" href={show.link} target="_blank" rel="noreferrer" onClick={() => setShow(null)}><LuVideo /> Join</a>}
        <button className="pt-btn" onClick={() => setShow(null)}>Later</button>
      </div>
    </div>
  );
}

const css = `
.nb { position: relative; }
.nb-btn { position: relative; width: 40px; height: 40px; border-radius: 12px; border: 1px solid rgba(11,60,75,.1); background: rgba(255,255,255,.7); color: #3b2f28; display: grid; place-items: center; cursor: pointer; font-size: 18px; }
.nb-btn.on, .nb-btn:hover { background: #fff; }
.nb-btn i { position: absolute; top: -5px; right: -5px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 99px; background: #e11d48; color: #fff; font-size: 11px; font-style: normal; font-weight: 700; display: grid; place-items: center; }
.nb-menu { position: absolute; right: 0; top: calc(100% + 8px); z-index: 60; width: 340px; max-height: 440px; overflow-y: auto; background: #fff; border-radius: 16px; border: 1px solid rgba(148,163,184,.25); box-shadow: 0 18px 50px rgba(30,41,99,.18); padding: 8px; }
.nb-head { display: flex; justify-content: space-between; align-items: center; padding: 6px 8px 10px; }
.nb-head button { background: none; border: 0; color: #b4532a; font: inherit; font-size: 12.5px; cursor: pointer; }
.nb-empty { margin: 0; padding: 14px 8px; color: #64748b; font-size: 13.5px; }
.nb-item { display: flex; gap: 8px; align-items: flex-start; padding: 10px 8px; border-radius: 10px; }
.nb-item:not(.read) { background: #fff7ed; }
.nb-item > div { flex: 1; display: grid; gap: 3px; font-size: 13.5px; line-height: 1.45; color: #1e293b; }
.nb-item small { color: #94a3b8; font-size: 12px; }
.nb-join, .nb-done { background: none; border: 0; color: #b4532a; cursor: pointer; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; font-size: 15px; }
.nb-join:hover, .nb-done:hover { background: #ffedd5; }
.ma { position: fixed; right: 24px; bottom: 96px; z-index: 80; width: 330px; background: #fff; border-radius: 18px; padding: 18px 18px 16px; box-shadow: 0 20px 60px rgba(30,41,99,.25); border: 2px solid #10b981; display: grid; gap: 6px; }
.ma small { color: #059669; font-weight: 700; font-size: 12.5px; text-transform: uppercase; letter-spacing: .04em; }
.ma b { font-size: 16px; color: #1e293b; }
.ma span { font-size: 13px; color: #64748b; }
.ma-row { display: flex; gap: 8px; margin-top: 8px; }
.ma-x { position: absolute; top: 10px; right: 10px; background: none; border: 0; color: #94a3b8; cursor: pointer; font-size: 16px; }
`;
