'use client';
// "New +" in the CRM header: one place to add anything. Each item opens the form that already exists for it
// (Add joinee, Add company, Add contact, Give a task) or the new Meeting / Vendor forms — no second copy of a form.
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { LuBriefcase, LuCalendarPlus, LuGraduationCap, LuListTodo, LuPlus, LuTarget, LuTruck, LuUserPlus, LuUsers } from 'react-icons/lu';
import AddCompany from '@/components/AddCompany';

const ITEMS = [
  ['employee', 'Employee', LuUserPlus, '/team?tab=onboarding&add=employee'],
  ['intern', 'Intern', LuGraduationCap, '/team?tab=onboarding&add=intern'],
  ['meeting', 'Meeting', LuCalendarPlus, '/meetings?new=1'],
  ['account', 'Account', LuBriefcase, null],
  ['task', 'Task', LuListTodo, '/team?tab=work&part=given&new=1'],
  ['vendor', 'Vendor', LuTruck, '/vendors?new=1'],
  ['lead', 'Lead', LuTarget, null],
  ['contact', 'Contact', LuUsers, '/contacts?new=1'],
];

export default function NewMenu() {
  const [open, setOpen] = useState(false);
  const [company, setCompany] = useState(''); // 'account' | 'cold': the Add company form
  const ref = useRef(null);
  const router = useRouter();
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const go = (k, href) => {
    setOpen(false);
    if (!href) return setCompany(k === 'account' ? 'account' : 'cold');
    // loaded fresh: a page reads ?new=1 / ?add= when it opens (an in-app push can show it before the address changes)
    window.location.assign(href);
  };
  return (
    <div className="nm" ref={ref}>
      <style>{css}</style>
      <button type="button" className={`nm-btn ${open ? 'on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        <LuPlus /> New
      </button>
      {open && (
        <div className="nm-menu" role="menu">
          {ITEMS.map(([k, label, Icon, href]) => (
            <button key={k} type="button" role="menuitem" onClick={() => go(k, href)}>
              <Icon /> {label}
            </button>
          ))}
        </div>
      )}
      {company && (
        <AddCompany
          stage={company}
          onClose={() => setCompany('')}
          onSaved={(c) => { setCompany(''); router.push(`/lead?company=${c._id}&tab=company`); }}
        />
      )}
    </div>
  );
}

const css = `
.nm { position: relative; }
.nm-btn { display: inline-flex; align-items: center; gap: 6px; height: 40px; padding: 0 16px; border-radius: 12px; border: 0; background: var(--c-600, #0ea5c6); color: #fff; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 18px rgba(14,165,198,.25); }
.nm-btn:hover, .nm-btn.on { background: var(--c-700, #0b87a5); }
.nm-btn svg { font-size: 17px; }
.nm-menu { position: absolute; right: 0; top: calc(100% + 8px); z-index: 60; width: 220px; padding: 6px; border-radius: 14px; background: #fff; border: 1px solid rgba(148,163,184,.25); box-shadow: 0 18px 50px rgba(30,41,99,.18); display: grid; }
.nm-menu button { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 0; border-radius: 9px; background: none; font: inherit; font-size: 14px; color: #1e293b; text-align: left; cursor: pointer; }
.nm-menu button svg { font-size: 17px; color: #64748b; }
.nm-menu button:hover { background: var(--c-50, #ecfeff); color: var(--c-700, #0b87a5); }
.nm-menu button:hover svg { color: var(--c-700, #0b87a5); }
`;
