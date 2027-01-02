'use client';
// My calendar (employee portal): holidays, optional holidays, birthdays, Geek / special / UN days, my leaves and all my
// meetings (past and coming) — one month at a time, click a day for everything on it.
import { useEffect, useState } from 'react';
import { api, notify, setUrlParams, urlParam } from '@/lib/api';
import MonthCalendar from '@/lib/MonthCalendar';

const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);

export default function MyCalendar() {
  const [month, setMonthState] = useState(() => urlParam('month', thisMonth()));
  const setMonth = (m) => { setMonthState(m); setUrlParams({ month: m === thisMonth() ? '' : m }); };
  const [d, setD] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/me/calendar', { query: { month } }).then((r) => live && setD(r)).catch((e) => notify(e.message, 'error'));
    return () => { live = false; };
  }, [month]);
  const shown = d && d.month === month ? d : null;
  return (
    <section className="pt-card">
      <MonthCalendar showMine month={month} onMonth={setMonth} days={shown?.days || []} leaves={shown?.leaves || []} meetings={shown?.meetings || []} />
      {!shown && <p className="pt-muted">Loading…</p>}
    </section>
  );
}
