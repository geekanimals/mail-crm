'use client';
// Pipeline: every company / brand by stage (cold lead -> hot lead -> opportunity -> account, + old clients),
// many contact points (members) per company, notes, and team tasks on each account.
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { STAGES, plCss } from '@/components/CompanyDetails';
import AddCompany from '@/components/AddCompany';
import { LuChevronLeft, LuChevronRight, LuHandshake, LuPencil, LuPlus, LuSheet } from 'react-icons/lu';
import { api, campaignName, date, num, notify } from '@/lib/api';
import { useColumns } from '@/lib/columns';

// tick chips above the table: Company and Stage always show, the rest can be ticked on or off
const COLS = [
  { k: 'name', label: 'Company', must: true },
  { k: 'stage', label: 'Stage', must: true },
  { k: 'campaign', label: 'Campaign' },
  { k: 'people', label: 'People' },
  { k: 'tasks', label: 'Open tasks' },
  { k: 'updated', label: 'Updated' },
  { k: 'brand', label: 'Brand', on: false },
  { k: 'industry', label: 'Industry', on: false },
  { k: 'location', label: 'City', on: false },
  { k: 'website', label: 'Website', on: false },
  { k: 'linkedin', label: 'LinkedIn', on: false },
  { k: 'owner', label: 'Owner', on: false },
  { k: 'team', label: 'Team', on: false },
  { k: 'gst', label: 'GST', on: false },
  { k: 'legalName', label: 'Name on bill', on: false },
  { k: 'address', label: 'Billing address', on: false },
  { k: 'paid', label: 'Received', on: false },
  { k: 'drive', label: 'Drive folder', on: false },
  { k: 'source', label: 'Source', on: false },
  { k: 'stageAt', label: 'In stage since', on: false },
  { k: 'created', label: 'Added on', on: false },
  { k: 'notes', label: 'Notes', on: false },
];
const STATUS_CLASS = { Live: 'live', 'In Production': 'live', Sourcing: 'soon', Approval: 'soon', Draft: 'draft', Completed: 'done' };
const link = (u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);
const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

const CRM_STATUS_CLASS = (st) => (/closed|done|paid/i.test(st) ? 'done' : /advance|monthly|live|running/i.test(st) ? 'live' : st ? 'soon' : '');

/** the account's campaigns: its own (bills / invoices, with their status), then Bounty's running ones, then the one typed by hand */
function Campaigns({ c }) {
  const own = c.campaigns || [];
  const bounty = (c.bountyCampaigns || []).filter((x) => !own.some((o) => o.name.toLowerCase() === x.name.toLowerCase()));
  const live = bounty.filter((x) => x.running);
  const showB = (live.length ? live : own.length ? [] : bounty.slice(0, 1)).slice(0, 2);
  const typed = c.campaign && ![...own, ...bounty].some((x) => x.name.toLowerCase() === c.campaign.toLowerCase()) ? c.campaign : '';
  if (!own.length && !showB.length && !typed) return <span className="muted">—</span>;
  const shown = own.slice(0, 4);
  return (
    <div className="pl-camps">
      {own.length > 1 && <small className="pl-ccount">{own.length} campaigns</small>}
      {shown.map((x) => (
        <span key={`o-${x.name}`} className="pl-camp" title={x.status ? `Status: ${x.status}` : 'Campaign of this account'}>
          <b>{x.name}</b> {x.status && <em className={`pl-cs ${CRM_STATUS_CLASS(x.status)}`}>{x.status}</em>}
        </span>
      ))}
      {own.length > shown.length && <small className="muted" title={own.slice(shown.length).map((x) => `${x.name}${x.status ? ` (${x.status})` : ''}`).join('\n')}>+{own.length - shown.length} more</small>}
      {showB.map((x) => (
        <span key={`b-${x.name}${x.status}`} className="pl-camp" title={`On Bounty · ${x.status}${x.type ? ` · ${x.type}` : ''}`}>
          <b>{x.name}</b> <em className={`pl-cs ${STATUS_CLASS[x.status] || ''}`}>Bounty · {x.status}</em>
        </span>
      ))}
      {typed && <span className="pl-camp" title="Typed in the CRM"><b>{typed}</b> <em className="pl-cs typed">Typed</em></span>}
    </div>
  );
}

export default function PipelinePage() {
  const [stage, setStage] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [adding, setAdding] = useState(false); // the "Add company" form
  const [sheetUrl, setSheetUrl] = useState(''); // the team's Google Sheet (synced with the CRM)
  const router = useRouter();
  const cols = useColumns('pipeline', COLS);
  const on = cols.show;
  useEffect(() => {
    api('/api/sheet-sync').then((r) => setSheetUrl(r.url || '')).catch(() => {});
  }, []);
  const editSheet = async () => {
    const url = window.prompt('Team Google Sheet link (synced with the CRM). Leave empty to remove it.', sheetUrl);
    if (url === null) return;
    try {
      setSheetUrl((await api('/api/sheet-sync', { method: 'PUT', body: { url: url.trim() } })).url);
      notify('Sheet link saved');
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const open = (id, convert) => router.push(`/lead?company=${id}${convert ? '&convert=1' : ''}`); // the one page for this company

  const load = useCallback(() => {
    api('/api/companies', { query: { stage, search, page } }).then(setData).catch((e) => notify(e.message, 'error'));
  }, [stage, search, page]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  // old links (/pipeline?open=id) open the company's page
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('open');
    if (id) router.replace(`/lead?company=${id}`);
  }, [router]);

  const update = async (c, body) => {
    try {
      await api(`/api/companies/${c._id}`, { method: 'PUT', body });
      load();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const counts = data?.counts || {};
  const all = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <>
      <style>{plCss + sheetCss}</style>
      <div className="page-title">
        <div>
          <h1>Pipeline</h1>
          <p>Cold lead → Hot lead (they replied) → Opportunity (talks going on) → Account (converted). An account gets its team, their tasks and messages.</p>
        </div>
        <div className="pl-head-btns">
          {sheetUrl ? (
            <span className="pl-sheet">
              <a className="btn soft" href={sheetUrl} target="_blank" rel="noreferrer" title="Leads, opportunities and accounts – edits sync with the CRM every 5 minutes"><LuSheet /> Team Google Sheet</a>
              <button className="pl-sheet-edit" onClick={editSheet} title="Change the sheet link" aria-label="Change the sheet link"><LuPencil /></button>
            </span>
          ) : (
            <button className="btn soft" onClick={editSheet}><LuSheet /> Add team sheet link</button>
          )}
          <button className="btn" onClick={() => setAdding(true)}><LuPlus /> Add company</button>
        </div>
      </div>

      {(
        <>
          <div className="pl-stages">
            <button className={stage === '' ? 'on' : ''} onClick={() => { setStage(''); setPage(1); }}><span>All</span><b>{num(all)}</b></button>
            {STAGES.map(([k, v]) => (
              <button key={k} className={`${stage === k ? 'on' : ''} s-${k}`} onClick={() => { setStage(k); setPage(1); }}><span>{v}</span><b>{num(counts[k] || 0)}</b></button>
            ))}
          </div>

          <div className="card">
            <div className="row pl-filters">
              <input placeholder="Search company, industry or city…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </div>
            {cols.picker}
            {!data ? (
              <p className="muted">Loading…</p>
            ) : data.items.length === 0 ? (
              <p className="empty">No companies here yet. Import your sheet from the Import page, or <button type="button" style={{ background: "none", border: 0, padding: 0, font: "inherit", color: "var(--c-700)", fontWeight: 600, cursor: "pointer" }} onClick={() => setAdding(true)}>add one</button>.</p>
            ) : (
              <div className="table-wrap">
                <table className="cards">
                  <thead><tr>{COLS.filter((d) => on(d.k)).map((d) => <th key={d.k}>{d.label}</th>)}</tr></thead>
                  <tbody>
                    {data.items.map((c) => (
                      <tr key={c._id}>
                        <td>
                          <button className="pl-name" onClick={() => open(c._id)}>
                            <b>{c.name}</b>
                            <small>{[c.industry, c.location].filter(Boolean).join(' · ') || campaignName(c.source) || ''}</small>
                          </button>
                        </td>
                        <td data-label="Stage">
                          <select className={`pl-stage s-${c.stage}`} value={c.stage} onChange={(e) => (e.target.value === 'account' ? open(c._id, true) : update(c, { stage: e.target.value }))}>
                            {STAGES.map(([k, v]) => <option key={k} value={k} disabled={k === 'account' && !['opportunity', 'account'].includes(c.stage)}>{v}{k === 'account' && !['opportunity', 'account'].includes(c.stage) ? ' (after Opportunity)' : ''}</option>)}
                          </select>
                          {c.stage === 'opportunity' && (
                            <button className="pl-convert" title="Convert to account" onClick={() => open(c._id, true)}><LuHandshake /> Convert</button>
                          )}
                        </td>
                        {on('campaign') && <td data-label="Campaign"><Campaigns c={c} /></td>}
                        {on('people') && <td data-label="People"><b>{c.contacts}</b> <small className="muted">{c.contactNames.join(', ')}</small></td>}
                        {on('tasks') && <td data-label="Open tasks">{c.openTasks || '—'}</td>}
                        {on('updated') && <td data-label="Updated" className="pl-nowrap">{date(c.updatedAt)}</td>}
                        {on('brand') && <td data-label="Brand">{c.brand || '—'}</td>}
                        {on('industry') && <td data-label="Industry">{c.industry || '—'}</td>}
                        {on('location') && <td data-label="City">{c.location || '—'}</td>}
                        {on('website') && <td data-label="Website">{c.website ? <a href={link(c.website)} target="_blank" rel="noreferrer">{c.website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')}</a> : '—'}</td>}
                        {on('linkedin') && <td data-label="LinkedIn">{c.linkedin ? <a href={link(c.linkedin)} target="_blank" rel="noreferrer">Open</a> : '—'}</td>}
                        {on('owner') && <td data-label="Owner">{c.owner || '—'}</td>}
                        {on('team') && <td data-label="Team">{c.team?.length ? c.team.join(', ') : '—'}</td>}
                        {on('gst') && <td data-label="GST">{c.billing?.gst || '—'}</td>}
                        {on('legalName') && <td data-label="Name on bill">{c.billing?.legalName || '—'}</td>}
                        {on('address') && <td data-label="Billing address" className="pl-long">{c.billing?.address || '—'}</td>}
                        {on('paid') && <td data-label="Received">{c.paid ? money(c.paid) : '—'}</td>}
                        {on('drive') && <td data-label="Drive folder">{c.driveFolder ? <a href={link(c.driveFolder)} target="_blank" rel="noreferrer">Open folder</a> : '—'}</td>}
                        {on('source') && <td data-label="Source">{campaignName(c.source) || c.source || '—'}</td>}
                        {on('stageAt') && <td data-label="In stage since" className="pl-nowrap">{c.stageAt ? date(c.stageAt) : '—'}</td>}
                        {on('created') && <td data-label="Added on" className="pl-nowrap">{date(c.createdAt)}</td>}
                        {on('notes') && <td data-label="Notes" className="pl-long">{c.notes ? (c.notes.length > 140 ? `${c.notes.slice(0, 140)}…` : c.notes) : '—'}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data && data.pages > 1 && (
              <div className="row pl-pager">
                <button className="btn ghost sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><LuChevronLeft /> Prev</button>
                <span className="small muted">Page {page} of {data.pages} · {num(data.total)} companies</span>
                <button className="btn ghost sm" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next <LuChevronRight /></button>
              </div>
            )}
          </div>
        </>
      )}

      {adding && <AddCompany onClose={() => setAdding(false)} onSaved={(c) => (setAdding(false), router.push(`/lead?company=${c._id}&tab=company`))} />}
    </>
  );
}

const sheetCss = `
.pl-head-btns { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.pl-sheet { display: inline-flex; align-items: center; gap: 4px; }
.pl-sheet .btn svg { color: #16a34a; }
.pl-sheet-edit { border: 0; background: transparent; color: #64748b; padding: 8px; border-radius: 10px; cursor: pointer; display: grid; place-items: center; }
.pl-sheet-edit:hover { background: rgba(50,193,223,.1); color: var(--c-700); }
.pl-camps { display: flex; flex-direction: column; gap: 6px; min-width: 160px; }
.pl-camp { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; line-height: 1.35; }
.pl-camp b { font-weight: 600; color: #0f172a; }
.pl-cs { font-style: normal; font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: #f1f5f9; color: #64748b; white-space: nowrap; }
.pl-cs.live { background: #dcfce7; color: #15803d; }
.pl-cs.soon { background: #fef3c7; color: #b45309; }
.pl-cs.typed { background: var(--c-100); color: var(--c-700); }
.pl-cs.done { background: #f1f5f9; color: #475569; }
.pl-ccount { font-size: 11.5px; font-weight: 600; color: var(--c-700); text-transform: uppercase; letter-spacing: .03em; }
.pl-nowrap { white-space: nowrap; }
.pl-long { max-width: 280px; white-space: normal; line-height: 1.45; }
`;
