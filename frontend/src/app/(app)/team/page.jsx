'use client';
// Employees (HR) - admin side. Tabs: employees, attendance (day / month), work (daily task lists, given tasks, weekly reports, targets),
// leaves (requests, holidays), payroll, joining & exit. Every thing shows in one place only.
// Employees log in at /login with the email + password made here and use their own portal (/portal).
import { useCallback, useEffect, useState } from 'react';
import { api, notify, setUrlParams } from '@/lib/api';
import People from './People';
import Attendance from './Attendance';
import Leaves from './Leaves';
import { Reports, Targets, Tasks } from './Work';
import { TaskLists } from './WorkProof';
import { Payroll } from './Payroll';
import CompanyCalendar from './CompanyCalendar';
import Checklists from './Checklists';
import { hrCss as css } from './hrCss';

const TABS = [['onboarding', 'Joining & Exit'], ['people', 'Employees'], ['attendance', 'Attendance'], ['work', 'Work'], ['leaves', 'Leaves'], ['calendar', 'Calendar'], ['payroll', 'Payroll']];
// older links (?tab=tasks etc.) open where that part lives now: [tab, part]
const OLD = { tasks: ['work', 'given'], reports: ['work', 'reports'], targets: ['work', 'targets'], holidays: ['calendar', ''] };
const WORK = [['daily', 'Daily task lists'], ['given', 'Given tasks'], ['reports', 'Weekly reports'], ['targets', 'Targets']];

export default function EmployeesPage() {
  // ?tab=leaves opens that tab straight away
  const first = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('tab');
  const [tab, setTab] = useState(() => (OLD[first] ? OLD[first][0] : TABS.some(([k]) => k === first) ? first : 'people'));
  const [part, setPartState] = useState(() => (OLD[first] ? OLD[first][1] : typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('part') || '')); // the part inside Work / Leaves
  // the part inside a tab stays in the address, so a refresh opens the same place
  const setPart = (p) => {
    setPartState(p);
    setUrlParams({ part: p });
  };
  const [team, setTeam] = useState(null);
  const [overview, setOverview] = useState(null);

  const loadTeam = useCallback(() => api('/api/team').then(setTeam).catch((e) => notify(e.message, 'error')), []);
  const loadOverview = useCallback(() => api('/api/hr/overview').then(setOverview).catch(() => {}), []);
  const reload = useCallback(() => {
    loadTeam();
    loadOverview();
  }, [loadTeam, loadOverview]);
  useEffect(() => {
    reload();
  }, [reload]);
  // "Add joinee" from the Employees tab (true), or New + → Employee / Intern (?add=employee|intern), opens the form in Joining & Exit
  const [addJoinee, setAddJoinee] = useState(() => {
    const a = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('add');
    return ['employee', 'intern'].includes(a) ? a : false;
  });
  // New + → Task (?tab=work&part=given&new=1) opens the "Give a task" form
  const [newTask] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('new') === '1');
  const pick = (k, add = false) => {
    setAddJoinee(add);
    setPartState('');
    setTab(k);
    window.history.replaceState(null, '', k === 'people' ? '/team' : `/team?tab=${k}`);
  };

  // a link inside a tab asks for another tab: window.dispatchEvent(new CustomEvent('hr-tab', { detail: 'work' }))
  useEffect(() => {
    const go = (e) => pick(e.detail);
    window.addEventListener('hr-tab', go);
    return () => window.removeEventListener('hr-tab', go);
  });

  // "Edit details" on an employee's page comes here as ?edit=<id>: the Employees tab opens with that person's form
  const [editReq, setEditReq] = useState(null);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('edit');
    if (!id) return;
    window.history.replaceState(null, '', '/team');
    api(`/api/hr/employees/${id}`).then(setEditReq).catch((e) => notify(e.message, 'error'));
  }, []);

  const active = (team || []).filter((m) => m.active);
  const inToday = (overview?.people || []).filter((p) => p.checkIn).length;
  return (
    <>
      <style>{css}</style>
      <div className="page-title">
        <div>
          <h1>Employees</h1>
          <p>{active.length} active · {inToday} checked in today</p>
        </div>
      </div>
      <div className="tabs">
        {TABS.map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => { setEditReq(null); pick(k); }}>
            {l}{k === 'leaves' && overview?.pendingLeaves ? ` (${overview.pendingLeaves})` : ''}{k === 'attendance' && overview?.pendingFixes ? ` (${overview.pendingFixes})` : ''}{k === 'onboarding' && overview?.checklists?.late ? ` (${overview.checklists.late} late)` : ''}
          </button>
        ))}
      </div>
      {tab === 'people' && <People key={editReq?._id || 'list'} team={team} overview={overview} reload={reload} onAddJoinee={() => pick('onboarding', true)} editReq={editReq} />}
      {tab === 'onboarding' && <Checklists team={team} reloadOverview={loadOverview} startAdd={addJoinee} view={part === 'checklists' ? 'checklists' : 'people'} setView={(v) => setPart(v === 'checklists' ? 'checklists' : '')} />}
      {tab === 'attendance' && <Attendance reloadOverview={loadOverview} view={part === 'month' ? 'month' : 'today'} setView={(v) => setPart(v === 'month' ? 'month' : '')} />}
      {tab === 'leaves' && <Leaves team={active} reloadOverview={loadOverview} />}
      {tab === 'calendar' && <CompanyCalendar />}
      {tab === 'work' && <WorkTab part={part || 'daily'} setPart={setPart} team={active} reloadOverview={loadOverview} startNew={newTask} />}
      {tab === 'payroll' && <Payroll />}
    </>
  );
}

/** Work: everything about what people do — the day's lists they write, tasks HR gives, weekly reports, monthly targets */
function WorkTab({ part, setPart, team, reloadOverview, startNew = false }) {
  return (
    <>
      <div className="hr-sub">
        {WORK.map(([k, l]) => <button key={k} className={part === k ? 'on' : ''} onClick={() => setPart(k)}>{l}</button>)}
      </div>
      {part === 'daily' && <TaskLists people={team} />}
      {part === 'given' && <Tasks team={team} reloadOverview={reloadOverview} startNew={startNew} />}
      {part === 'reports' && <Reports />}
      {part === 'targets' && <Targets team={team} />}
    </>
  );
}


