'use client';
// Employee portal: my attendance, leaves, tasks, reports, targets, payslips and documents on one page
// (the same page HR sees, without work tracking or HR-only details).
import { useEffect, useState } from 'react';
import { api, notify, setUrlParams, urlParam } from '@/lib/api';
import { thisMonth } from '@/lib/hr';
import EmployeeProfile from '@/lib/EmployeeProfile';

export default function MyOverview() {
  const [month, setMonthState] = useState(() => urlParam('month', thisMonth())); // kept in the address: a refresh shows the same month
  const setMonth = (m) => {
    setMonthState(m);
    setUrlParams({ month: m === thisMonth() ? '' : m });
  };
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    api(`/api/me/overview?month=${month}`).then((d) => live && setData(d)).catch((e) => notify(e.message, 'error'));
    return () => {
      live = false;
    };
  }, [month]);
  return <EmployeeProfile data={data && data.month === month ? data : null} month={month} onMonth={setMonth} />;
}
