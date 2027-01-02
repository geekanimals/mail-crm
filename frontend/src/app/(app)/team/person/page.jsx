'use client';
// One employee on one page (Employees › name): role, access, attendance with check-in / check-out times, work tracking,
// leaves, tasks, reports, targets, pay, documents, joining & exit. Opens from any employee name in the CRM.
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { LuArrowLeft, LuPencil } from 'react-icons/lu';
import { api, notify, setUrlParams, urlParam } from '@/lib/api';
import { thisMonth } from '@/lib/hr';
import EmployeeProfile from '@/lib/EmployeeProfile';
import { Details } from '../People';
import { hrCss } from '../hrCss';

export default function EmployeePageWrap() {
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <EmployeePage />
    </Suspense>
  );
}

function EmployeePage() {
  const id = useSearchParams().get('id') || '';
  const [month, setMonthState] = useState(() => urlParam('month', thisMonth())); // kept in the address: a refresh shows the same month
  const setMonth = (m) => {
    setMonthState(m);
    setUrlParams({ month: m === thisMonth() ? '' : m });
  };
  const [data, setData] = useState(null);
  const [e, setE] = useState(null); // the employee record the details section edits (documents, salary, history)
  const [error, setError] = useState('');
  const load = useCallback(() => {
    if (!id) return;
    api(`/api/hr/employees/${id}/profile?month=${month}`).then(setData).catch((err) => setError(err.message));
    api(`/api/hr/employees/${id}`).then(setE).catch(() => {});
  }, [id, month]);
  useEffect(() => {
    load();
  }, [load]);

  if (!id || error) {
    return (
      <div className="card">
        <p>{error || 'No employee chosen.'}</p>
        <Link className="btn ghost sm" href="/team"><LuArrowLeft /> Back to Employees</Link>
      </div>
    );
  }
  return (
    <div className="empg">
      <nav className="empg-crumb">
        <Link href="/team"><LuArrowLeft /> Employees</Link>
        <span>›</span>
        <b>{data?.person?.name || '…'}</b>
      </nav>
      <EmployeeProfile
        data={data && data.month === month ? data : null}
        full
        month={month}
        onMonth={setMonth}
        headActions={<Link className="btn ghost sm" href={`/team?edit=${id}`}><LuPencil /> Edit details</Link>}
        details={e ? <Details e={e} embedded onClose={() => {}} onEdit={() => {}} reload={load} /> : <p className="muted">Loading…</p>}
        joiningLink={<div><Link className="btn ghost sm" href="/team?tab=onboarding">Open in Joining & Exit</Link></div>}
      />
      <style>{hrCss}</style>
      <style>{`
.empg { display: grid; gap: 18px; padding-bottom: 40px; }
.empg-crumb { display: flex; align-items: center; gap: 10px; font-size: 14px; color: var(--muted, #64748b); }
.empg-crumb a { display: inline-flex; align-items: center; gap: 6px; color: #0e7490; text-decoration: none; font-weight: 600; }
.empg-crumb a:hover { text-decoration: underline; }
.empg-crumb b { color: #0f172a; }
/* Details & documents: the same pieces as the Employees page, laid out for a full page */
.hr-embedded { display: grid; gap: 16px; padding: 26px 28px; }
.hr-embedded h3 { margin: 14px 0 0; font-size: 12.5px; text-transform: uppercase; letter-spacing: .05em; color: #64748b; }
.hr-embedded .hr-stats { grid-template-columns: repeat(4, minmax(0, 200px)); gap: 12px; }
.hr-embedded .hr-stats div { padding: 14px 16px; gap: 2px; }
.hr-embedded .hr-dl { grid-template-columns: 200px 1fr; gap: 10px 20px; padding: 16px 20px; font-size: 14px; max-width: 900px; }
.hr-embedded .hr-item { padding: 12px 0; }
@media (max-width: 760px) { .hr-embedded .hr-stats { grid-template-columns: 1fr 1fr; } .hr-embedded .hr-dl { grid-template-columns: 1fr; } }
`}</style>
    </div>
  );
}
