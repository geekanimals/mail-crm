'use client';
// LinkedIn: every LinkedIn follow-up in one place, laid out like Pipeline: the stages on top (with "To do today"),
// then one row per person. People come from Contacts ("LinkedIn follow-up") and, by themselves, from uploaded sheets
// whose Sheet Status / Remarks talk about LinkedIn. A name opens the same company page as Pipeline, on the LinkedIn tab.
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LuChevronLeft, LuChevronRight, LuCopy, LuLinkedin, LuMousePointerClick, LuPencil, LuSend, LuSettings2, LuUserPlus, LuX } from 'react-icons/lu';
import { api, leadHref, notify, num } from '@/lib/api';
import { plCss } from '@/components/CompanyDetails';
import { STAGE } from '@/components/PersonDetails';
import { LI_STAGES, LiActions, LiAdd, LiMore, liCss, liDay } from '@/components/LinkedIn';
import { useColumns } from '@/lib/columns';

// tick chips above the LinkedIn follow-ups board table (Person always shows)
const LB_COLS = [
  { k: 'person', label: "Person", must: true },
  { k: 'company', label: "Company" },
  { k: 'stage', label: "LinkedIn stage" },
  { k: 'next', label: "Next" },
  { k: 'last', label: "Last" },
  { k: 'actions', label: "Actions" },
  { k: 'emailAddr', label: "Email", on: false },
  { k: 'followups', label: "Follow-ups sent", on: false },
];

// tick chips above the "everyone with LinkedIn" table (Person always shows)
const LP_COLS = [
  { k: 'person', label: "Person", must: true },
  { k: 'company', label: "Company" },
  { k: 'linkedin', label: "LinkedIn" },
  { k: 'listatus', label: "LinkedIn status" },
  { k: 'last', label: "What happened last" },
  { k: 'email', label: "Email status" },
  { k: 'phone', label: "Phone", on: false },
  { k: 'emailAddr', label: "Email", on: false },
];

export default function LinkedinPage() {
  const [filter, setFilterState] = useState(null); // 'all' (everyone with a LinkedIn profile) | 'today' | '' (the board) | a stage | 'not_added'
  const [d, setD] = useState(null);
  const [q, setQ] = useState('');
  const [more, setMore] = useState(null); // { c, mode }
  const router = useRouter();
  const peopleCols = useColumns('linkedin-people', LP_COLS);
  const boardCols = useColumns('linkedin-board', LB_COLS);
  const onP = peopleCols.show;
  const onB = boardCols.show;
  // a name opens the person's full page (company, all tabs), on the LinkedIn tab; Back comes here again
  const openPerson = (c) => router.push(leadHref({ _id: c.contact._id, companyId: c.company?._id }, 'linkedin'));
  const load = useCallback(() => api('/api/linkedin/board', { query: { q } }).then(setD).catch((e) => notify(e.message, 'error')), [q]);
  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);
  // the chosen stage is kept in the link (Back from a person lands on it); first visit: today's work if there is any
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('stage');
    if (v !== null) setTimeout(() => setFilterState(v), 0);
  }, []);
  const setFilter = (v) => {
    setFilterState(v);
    setSel(new Set());
    setNaPage(1);
    window.history.replaceState(null, '', `/linkedin?stage=${v}`);
  };
  const shown = filter ?? 'all';
  const LIST_VIEWS = ['all', 'not_added'];
  const rows = useMemo(() => {
    const all = d?.cards || [];
    const list = shown === 'today' ? all.filter((c) => c.due) : shown ? all.filter((c) => c.stage === shown) : all;
    return [...list].sort((a, b) => (a.nextAt ? new Date(a.nextAt) : Infinity) - (b.nextAt ? new Date(b.nextAt) : Infinity));
  }, [d, shown]);
  // people with a LinkedIn profile who are not on the board yet
  const [na, setNa] = useState(null);
  const [naPage, setNaPage] = useState(1);
  const listShow = LIST_VIEWS.includes(shown) ? shown : 'not_added';
  const loadNa = useCallback(() => api('/api/linkedin/not-added', { query: { q, page: naPage, show: listShow } }).then(setNa).catch((e) => notify(e.message, 'error')), [q, naPage, listShow]);
  const [status, setStatus] = useState(null); // the "Update status" box: { ids, names, lead, startStage, needLink }
  useEffect(() => {
    const t = setTimeout(loadNa, 250);
    return () => clearTimeout(t);
  }, [loadNa]);
  // ticked rows and what to mark them as
  const [sel, setSel] = useState(() => new Set());
  const [bulk, setBulk] = useState({ stage: 'request_sent', at: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), followups: '1' });
  const [busy, setBusy] = useState(false);
  const notAdded = LIST_VIEWS.includes(shown); // a list of contacts (not only board cards)
  const tick = (id) => setSel((x) => {
    const n = new Set(x);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const pageIds = notAdded ? (na?.people || []).map((p) => p._id) : rows.map((c) => c._id);
  const allTicked = pageIds.length > 0 && pageIds.every((id) => sel.has(id));
  const tickAll = () => setSel((x) => {
    const n = new Set(x);
    pageIds.forEach((id) => (allTicked ? n.delete(id) : n.add(id)));
    return n;
  });
  const markBulk = async () => {
    setBusy(true);
    try {
      const at = bulk.stage === 'todo' ? undefined : `${bulk.at}T12:00:00+05:30`;
      if (notAdded) {
        // ticked contacts: new ones are added at that stage, the ones already on the board are moved
        const ticked = (na?.people || []).filter((p) => sel.has(p._id));
        const fresh = ticked.filter((p) => !p.lead).map((p) => p._id);
        const onBoard = ticked.filter((p) => p.lead).map((p) => p.lead._id);
        const label = LI_STAGES.find(([k]) => k === bulk.stage)?.[1];
        const r1 = fresh.length ? await api('/api/linkedin/add', { method: 'POST', body: { ids: fresh, stage: bulk.stage, at, followups: Number(bulk.followups) } }) : { added: 0 };
        const r2 = onBoard.length ? await api('/api/linkedin/bulk-move', { method: 'POST', body: { ids: onBoard, stage: bulk.stage, at, followups: Number(bulk.followups) } }) : { moved: 0 };
        notify(`${r1.added + r2.moved} marked as “${label}”`);
      } else {
        const r = await api('/api/linkedin/bulk-move', { method: 'POST', body: { ids: [...sel], stage: bulk.stage, at, followups: Number(bulk.followups) } });
        notify(`Moved ${r.moved} to “${LI_STAGES.find(([k]) => k === bulk.stage)?.[1]}”`);
      }
      setSel(new Set());
      load();
      loadNa();
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  const done = () => {
    load();
    loadNa();
  };

  return (
    <>
      <style>{plCss + liCss + pageCss}</style>
      <div className="page-title">
        <div>
          <h1><LuLinkedin /> LinkedIn</h1>
          <p>Every LinkedIn follow-up in one place. A reply here stops that person’s email follow-ups.</p>
        </div>
        <Link href="/settings#linkedin-settings" className="btn ghost sm li-setlink"><LuSettings2 /> Days and messages</Link>
      </div>
      <ol className="li-how">
        <li><LuCopy /> <span><b>Copy</b> the ready message</span></li>
        <li><LuLinkedin /> <span><b>Open</b> their profile</span></li>
        <li><LuSend /> <span><b>Send</b> it on LinkedIn</span></li>
        <li><LuMousePointerClick /> <span><b>Press</b> the blue button: the next date is set</span></li>
      </ol>

      {na?.summary && (
        <div className="li-summary">
          <span>People with a LinkedIn profile <b>{num(na.summary.withProfile)}</b></span>
          <span>on the LinkedIn board <b>{num(na.summary.onBoard)}</b></span>
          <span>not added yet <b>{num(na.summary.notAdded)}</b></span>
        </div>
      )}
      <div className="pl-stages li-stages">
        <button className={`${shown === 'all' ? 'on' : ''} li-all-chip`} onClick={() => setFilter('all')} title="Everyone with a LinkedIn profile, with their LinkedIn status"><span>Everyone with LinkedIn</span><b>{num(na?.summary?.withProfile || 0)}</b></button>
        <button className={`${shown === 'today' ? 'on' : ''} li-today-chip`} onClick={() => setFilter('today')}><span>To do today</span><b>{num(d?.today || 0)}</b>{d?.overdue ? <em>{d.overdue} late</em> : null}</button>
        <button className={shown === '' ? 'on' : ''} onClick={() => setFilter('')} title="Everyone on the LinkedIn board"><span>On the board</span><b>{num(d?.cards?.length || 0)}</b></button>
        {LI_STAGES.map(([k, l]) => (
          <button key={k} className={`${shown === k ? 'on' : ''} s-${k}`} onClick={() => setFilter(k)}><span>{l}</span><b>{num(d?.counts?.[k] || 0)}</b></button>
        ))}
        <button className={`${shown === 'not_added' ? 'on' : ''} li-na-chip`} onClick={() => setFilter('not_added')} title="Contacts with a LinkedIn profile who are not on the board yet"><span>Not added yet</span><b>{num(na?.summary?.notAdded || 0)}</b></button>
      </div>

      <div className="card">
        <div className="row pl-filters">
          <input placeholder="Search name, company or email…" value={q} onChange={(e) => { setQ(e.target.value); setNaPage(1); }} />
        </div>
        {sel.size > 0 && (
          <div className="li-bulk">
            <b>{sel.size} ticked</b>
            <span>{notAdded ? 'Mark them as' : 'Move them to'}</span>
            <select value={bulk.stage} onChange={(e) => setBulk({ ...bulk, stage: e.target.value })}>{LI_STAGES.map(([k, l]) => <option key={k} value={k}>{k === 'todo' ? 'To do (nothing sent yet)' : l}</option>)}</select>
            {bulk.stage === 'followup' && <label>Follow-ups sent <input type="number" min={1} max={10} value={bulk.followups} onChange={(e) => setBulk({ ...bulk, followups: e.target.value })} /></label>}
            {bulk.stage !== 'todo' && <label>on <input type="date" value={bulk.at} max={new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())} onChange={(e) => setBulk({ ...bulk, at: e.target.value })} /></label>}
            <button className="btn sm" disabled={busy} onClick={markBulk}><LuUserPlus /> {notAdded ? 'Save' : 'Move'}</button>
            <button className="btn ghost sm" onClick={() => setSel(new Set())}><LuX /> Clear</button>
            {bulk.stage === 'replied' && <small className="li-warn">Replied stops their email follow-ups.</small>}
          </div>
        )}
        {notAdded && (
          !na || na.show !== listShow ? <p className="muted">Loading…</p> : na.people.length === 0 ? <p className="empty">{shown === 'not_added' ? 'Everyone with a LinkedIn profile is on the board.' : 'No one found.'}</p> : (
            <>
              <p className="muted small li-na-help">{shown === 'all' ? 'Everyone with a LinkedIn profile and their LinkedIn status. Press “Update” on a person to say what happened with them on LinkedIn, or tick many and mark them together.' : 'Contacts with a LinkedIn profile who are not in LinkedIn follow-ups. Already talked to some of them? Press “Update”, or tick many and choose where it is (for example “Connection sent” on the day it went).'}</p>
              {peopleCols.picker}
              <div className="table-wrap">
                <table className="cards li-table">
                  <thead><tr><th className="li-tickcell"><input type="checkbox" checked={allTicked} onChange={tickAll} title="Tick everyone on this page" /></th>{LP_COLS.filter((d) => onP(d.k)).map((d) => <th key={d.k}>{d.label}</th>)}</tr></thead>
                  <tbody>
                    {na.people.map((p) => (
                      <tr key={p._id} className={sel.has(p._id) ? 'ticked' : ''}>
                        <td className="li-tickcell"><input type="checkbox" checked={sel.has(p._id)} onChange={() => tick(p._id)} /></td>
                        <td><button className="pl-name" onClick={() => router.push(leadHref({ _id: p._id, companyId: p.company?._id }, 'linkedin'))}><b>{p.name}</b><small>{p.title || p.email}</small></button></td>
                        {onP('company') && <td data-label="Company">{p.company ? <span className="li-co"><b>{p.company.name}</b>{p.company.stage && <span className={`stage ${p.company.stage}`}>{STAGE[p.company.stage] || p.company.stage}</span>}</span> : '—'}</td>}
                        {onP('linkedin') && <td data-label="LinkedIn">{/linkedin\.com\/in\//i.test(p.linkedin) ? <a className="li-prof" href={p.linkedin} target="_blank" rel="noopener noreferrer"><LuLinkedin /> Profile</a> : <span className="muted small">No link</span>}</td>}
                        {onP('listatus') && <td data-label="LinkedIn status">
                          <span className="li-statcell">
                            {p.lead ? <span className={`li-chip s-${p.lead.stage}`}>{LI_STAGES.find(([k]) => k === p.lead.stage)?.[1]}{p.lead.stage === 'followup' ? ` · ${p.lead.followups}` : ''}</span> : <span className="li-chip li-none">Not added</span>}
                            <button type="button" className="btn ghost sm" onClick={() => setStatus({ ids: [p._id], names: [p.name], lead: p.lead, needLink: !/linkedin\.com\/in\//i.test(p.linkedin) })}><LuPencil /> Update</button>
                          </span>
                        </td>}
                        {onP('last') && <td data-label="What happened last" className="li-lastcell"><span title={p.lead?.last ? `${p.lead.last.text}${p.lead.last.note ? `: ${p.lead.last.note}` : ''}` : ''}>{p.lead?.last ? `${p.lead.last.text}${p.lead.last.note ? `: ${p.lead.last.note}` : ''}` : '—'}</span></td>}
                        {onP('email') && <td data-label="Email status"><span className={`badge ${p.status}`}>{p.status}</span></td>}
                        {onP('phone') && <td data-label="Phone">{p.phone || '—'}</td>}
                        {onP('emailAddr') && <td data-label="Email">{p.email || '—'}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {na.pages > 1 && (
                <div className="row pl-pager">
                  <button className="btn ghost sm" disabled={naPage <= 1} onClick={() => setNaPage(naPage - 1)}><LuChevronLeft /> Prev</button>
                  <span className="small muted">Page {naPage} of {na.pages} · {num(na.total)} people</span>
                  <button className="btn ghost sm" disabled={naPage >= na.pages} onClick={() => setNaPage(naPage + 1)}>Next <LuChevronRight /></button>
                </div>
              )}
            </>
          )
        )}
        {notAdded ? null : !d ? (
          <p className="muted">Loading…</p>
        ) : d.cards.length === 0 ? (
          <p className="empty">No one in LinkedIn follow-ups yet. Open <Link href="/contacts">Contacts</Link>, pick people and press <b>LinkedIn follow-up</b>.</p>
        ) : rows.length === 0 ? (
          <p className="empty">{shown === 'today' ? 'Nothing to send today. 🎉' : 'No one at this stage.'}</p>
        ) : (
          <>{boardCols.picker}<div className="table-wrap">
            <table className="cards li-table">
              <thead><tr><th className="li-tickcell"><input type="checkbox" checked={allTicked} onChange={tickAll} title="Tick everyone shown" /></th>{LB_COLS.filter((d) => onB(d.k)).map((d) => <th key={d.k}>{d.k === 'actions' ? '' : d.label}</th>)}</tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c._id} className={`${c.overdue ? 'late' : c.due ? 'due' : ''} ${sel.has(c._id) ? 'ticked' : ''}`}>
                    <td className="li-tickcell"><input type="checkbox" checked={sel.has(c._id)} onChange={() => tick(c._id)} /></td>
                    <td>
                      <button className="pl-name" onClick={() => openPerson(c)} title="Open their page (LinkedIn tab)">
                        <b>{c.contact.name}</b>
                        <small>{c.contact.title || c.contact.email}</small>
                      </button>
                    </td>
                    {onB('company') && <td data-label="Company">
                      {c.company ? (
                        <span className="li-co"><b>{c.company.name}</b>{c.company.stage && <span className={`stage ${c.company.stage}`}>{STAGE[c.company.stage] || c.company.stage}</span>}</span>
                      ) : '—'}
                    </td>}
                    {onB('stage') && <td data-label="LinkedIn stage">
                      <span className="li-statcell">
                        <span className={`li-chip s-${c.stage}`}>{LI_STAGES.find(([k]) => k === c.stage)?.[1]}{c.stage === 'followup' ? ` · ${c.followups}` : ''}</span>
                        <button type="button" className="btn ghost sm" onClick={() => setStatus({ ids: [c.contact._id], names: [c.contact.name], lead: c, needLink: !c.contact.linkedin })} title="Say what happened"><LuPencil /> Update</button>
                      </span>
                    </td>}
                    {onB('next') && <td data-label="Next">
                      {c.next ? <span className={`li-nextcell ${c.overdue ? 'late' : c.due ? 'due' : ''}`}><b>{c.next}</b><small>{c.nextAt ? liDay(c.nextAt) : ''}{c.overdue ? ' · late' : c.due ? ' · today' : ''}</small></span> : <span className="muted small">{c.closedReason || '—'}</span>}
                    </td>}
                    {onB('last') && <td data-label="Last" className="li-lastcell"><span title={`${c.last?.text || ''}${c.last?.note ? `: ${c.last.note}` : ''}`}>{c.last ? `${c.last.text}${c.last.note ? `: ${c.last.note}` : ''}` : '—'}</span></td>}
                    {onB('actions') && <td className="li-actcell"><LiActions c={c} compact onDone={done} onMore={(mode) => setMore({ c, mode })} /></td>}
                    {onB('emailAddr') && <td data-label="Email">{c.contact.email || '—'}</td>}
                    {onB('followups') && <td data-label="Follow-ups sent">{c.followups || 0}</td>}
                    {onB('phone') && <td data-label="Phone">{c.contact.phone || '—'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div></>
        )}
      </div>

      {status && <LiAdd {...status} update onClose={() => setStatus(null)} onDone={done} />}
      {more && <LiMore c={more.c} mode={more.mode} onClose={() => setMore(null)} onDone={done} onRemoved={done} />}
    </>
  );
}

const pageCss = `
.page-title h1 { display: flex; align-items: center; gap: 8px; }
.li-setlink { display: inline-flex; align-items: center; gap: 6px; text-decoration: none; align-self: flex-start; white-space: nowrap; }
.li-how { list-style: none; counter-reset: s; display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 0; padding: 0; }
.li-how li { counter-increment: s; display: flex; align-items: center; gap: 8px; background: rgba(255,255,255,.7); border: 1px solid rgba(148,163,184,.22); border-radius: 12px; padding: 8px 10px; font-size: 13px; color: #334155; }
.li-how li::before { content: counter(s); width: 20px; height: 20px; border-radius: 99px; background: #0a66c2; color: #fff; font-size: 11px; font-weight: 700; display: grid; place-items: center; flex: none; }
.li-how svg { color: #0a66c2; flex: none; }
.li-stages button span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.li-stages button em { font-style: normal; font-size: 11px; font-weight: 700; color: #dc2626; }
.li-stages button.on em { color: #fff; }
.li-table td { vertical-align: middle; }
.li-table .li-chip { white-space: nowrap; }
.li-table tr.late td:first-child { box-shadow: inset 3px 0 0 #ef4444; }
.li-table tr.due td:first-child { box-shadow: inset 3px 0 0 #f59e0b; }
.li-table tr.ticked td { background: #f0f9ff; }
.li-tickcell { width: 34px; }
.li-tickcell input { width: 16px; height: 16px; }
.li-stages { grid-template-columns: repeat(6, minmax(0, 1fr)); }
.li-all-chip { font-weight: 700; }
.li-statcell { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.li-statcell .btn { padding: 3px 9px; font-size: 12px; display: inline-flex; align-items: center; gap: 4px; }
.li-chip.li-none { background: #f1f5f9; color: #64748b; }
.li-na-chip { border-style: dashed !important; }
.li-summary { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: center; font-size: 13px; color: #475569; background: rgba(255,255,255,.7); border: 1px solid rgba(148,163,184,.22); border-radius: 12px; padding: 9px 14px; }
.li-summary b { color: #0e2a33; margin-left: 4px; }
.li-summary span + span::before { content: '·'; margin-right: 18px; color: #cbd5e1; }
.li-bulk { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px; padding: 10px 12px; margin-bottom: 12px; font-size: 13.5px; }
.li-bulk select, .li-bulk input { padding: 6px 8px; border-radius: 9px; border: 1px solid #cbd5e1; font: inherit; font-size: 13px; width: auto; }
.li-bulk label { display: inline-flex; align-items: center; gap: 6px; }
.li-bulk input[type=number] { width: 60px; }
.li-na-help { margin: 0 0 10px; }
.li-prof { display: inline-flex; align-items: center; gap: 5px; color: #0a66c2; font-weight: 600; text-decoration: none; font-size: 13px; }
.li-co { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.li-co b { font-weight: 600; font-size: 13.5px; }
.li-nextcell { display: flex; flex-direction: column; gap: 1px; font-size: 13px; }
.li-nextcell small { color: #64748b; font-size: 12px; }
.li-nextcell.due b, .li-nextcell.due small { color: #b45309; }
.li-nextcell.late b, .li-nextcell.late small { color: #dc2626; }
.li-lastcell { max-width: 260px; }
.li-lastcell span { font-size: 12.5px; color: #475569; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.li-actcell { width: 190px; }
@media (max-width: 1200px) { .li-stages { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 800px) { .li-how { grid-template-columns: 1fr 1fr; } .li-stages { grid-template-columns: repeat(3, minmax(0, 1fr)); } .li-actcell { width: auto; } }
`;
