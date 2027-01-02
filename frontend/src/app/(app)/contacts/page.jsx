'use client';
// Contacts: every person with all their details (A to Z from the sheet), their company + pipeline stage,
// email status, and the full email history. Replied / unsubscribed / bounced people are never emailed again.
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CORE, FollowUp, STAGE, Value, ctCss, label } from '@/components/PersonDetails';
import { LuCalendarClock, LuChevronLeft, LuChevronRight, LuFileSpreadsheet, LuLinkedin, LuPause, LuPlay, LuUserPlus, LuX } from 'react-icons/lu';
import { LI_NAME, LiAdd } from '@/components/LinkedIn';
import { api, date, leadHref, num, notify } from '@/lib/api';
import { useIntern } from '@/lib/access';
import { useColumns } from '@/lib/columns';

// tick chips above the table (Name always shows); every column of the uploaded sheets gets its own chip too
const BASE_COLS = [
  { k: 'name', label: 'Name', must: true },
  { k: 'company', label: 'Company' },
  { k: 'followups', label: 'Follow-ups' },
  { k: 'phone', label: 'Phone' },
  { k: 'linkedin', label: 'LinkedIn' },
  { k: 'status', label: 'Email status' },
  { k: 'emailed', label: 'Last emailed' },
  { k: 'leadStatus', label: 'Lead status', on: false },
  { k: 'website', label: 'Website', on: false },
  { k: 'industry', label: 'Industry', on: false },
  { k: 'location', label: 'City', on: false },
  { k: 'referredBy', label: 'Referred by', on: false },
  { k: 'source', label: 'Source', on: false },
  { k: 'replied', label: 'Replied on', on: false },
  { k: 'leadDate', label: 'Lead date', on: false },
  { k: 'added', label: 'Added on', on: false },
  { k: 'notes', label: 'Notes', on: false },
];
const sheetKey = (k) => `s_${String(k).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 50)}`;

const TABS = ['', 'new', 'contacted', 'replied', 'unsubscribed', 'bounced'];
const SEQS = [['', 'Everyone'], ['running', 'Follow-ups running'], ['paused', 'Paused'], ['none', 'Not in follow-ups']];
// column filters in the table headings
const COL_FILTERS = {
  stage: [['', 'Any stage'], ['cold', 'Cold lead'], ['hot', 'Hot lead'], ['opportunity', 'Opportunity'], ['account', 'Account'], ['old_client', 'Old client'], ['later', 'Future follow-up'], ['not_interested', 'Not interested'], ['none', 'No company']],
  seq: SEQS.map(([k, l]) => [k, k ? l : 'Any']),
  phone: [['', 'Any'], ['has', 'Has a phone'], ['none', 'No phone']],
  linkedin: [['', 'Any'], ['has', 'Has LinkedIn'], ['none', 'No LinkedIn']],
  status: [['', 'Any'], ['new', 'New'], ['contacted', 'Contacted'], ['replied', 'Replied'], ['unsubscribed', 'Unsubscribed'], ['bounced', 'Bounced']],
  emailed: [['', 'Any'], ['never', 'Never emailed'], ['7d', 'In the last 7 days'], ['30d', 'More than 30 days ago']],
};
const FILTER_NAME = { stage: 'Company stage', seq: 'Follow-ups', phone: 'Phone', linkedin: 'LinkedIn', status: 'Email status', emailed: 'Last emailed' };
const EMPTY = { name: '', email: '', company: '', title: '', phone: '', linkedin: '', stage: 'cold' };
const empty = (v) => !v || /^(none|n\/?a|-|null)$/i.test(String(v).trim());
export default function ContactsPage() {
  const intern = useIntern(); // HR Intern: look, search, filter and sort only
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [form, setForm] = useState(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('new') === '1' ? EMPTY : null)); // New + → Contact opens the form
  const [seq, setSeq] = useState(''); // running / paused / not in follow-ups
  const [picked, setPicked] = useState(() => new Set()); // selected people (ids)
  const [liAdd, setLiAdd] = useState(null); // { ids, names } -> LinkedIn follow-up dialog
  const [allPicked, setAllPicked] = useState(false); // everyone in the current list, every page
  const [bulkDays, setBulkDays] = useState('');
  const [daysFor, setDaysFor] = useState(null); // { id, value } - the row whose days are being changed
  const [busy, setBusy] = useState(false);
  const [cols, setCols] = useState({}); // heading filters: { stage, phone, linkedin, emailed, col, colv }
  const [sort, setSort] = useState(''); // "name", "-name", "col:<sheet column>" ...
  const [menu, setMenu] = useState(null); // which heading's filter menu is open
  const [colText, setColText] = useState('');

  const load = useCallback(() => {
    api('/api/contacts', { query: { search, status, page, seq, sort, ...cols } }).then(setData).catch((e) => notify(e.message, 'error'));
  }, [search, status, page, seq, sort, cols]);
  // opened from a dashboard link (e.g. /contacts?status=bounced or ?seq=running): start on that list
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const st = q.get('status');
    const sq = q.get('seq');
    if ((st && TABS.includes(st)) || (sq && SEQS.some(([k]) => k === sq))) {
      setTimeout(() => {
        if (st && TABS.includes(st)) setStatus(st);
        if (sq && SEQS.some(([k]) => k === sq)) setSeq(sq);
      }, 0);
    }
  }, []);

  // pause / play / set days - for one person (ids = [id]) or for the selection
  const followUps = async (action, { ids, gapDays } = {}) => {
    const many = !ids;
    const body = many ? (allPicked ? { all: true, search, status, seq, ...cols } : { ids: [...picked] }) : { ids };
    const n = many ? (allPicked ? data.total : picked.size) : 1;
    if (many && n > 1 && action !== 'play' && !window.confirm(action === 'pause' ? `Pause follow-ups for ${n} people?` : gapDays ? `Set ${gapDays} working days between follow-ups for ${n} people?` : `Reset ${n} people to the campaign's default days?`)) return;
    setBusy(true);
    try {
      const r = await api('/api/contacts/followups', { method: 'POST', body: { ...body, action, gapDays } });
      const what = action === 'pause' ? 'paused' : action === 'play' ? 'playing again' : 'updated';
      notify(r.changed ? `${r.changed} ${r.changed === 1 ? 'person' : 'people'} ${what}${r.notRunning ? ` · ${r.notRunning} not in running follow-ups (skipped)` : ''}` : 'Nobody changed - no running follow-ups in the selection', r.changed ? 'success' : 'error');
      setDaysFor(null);
      load();
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id) => {
    const s = new Set(picked);
    s.has(id) ? s.delete(id) : s.add(id);
    setPicked(s);
    setAllPicked(false);
  };
  const pageIds = (data?.items || []).map((c) => c._id);
  const pageAll = pageIds.length > 0 && pageIds.every((id) => picked.has(id));
  const togglePage = () => {
    const s = new Set(picked);
    pageIds.forEach((id) => (pageAll ? s.delete(id) : s.add(id)));
    setPicked(s);
    setAllPicked(false);
  };
  const clearPick = () => { setPicked(new Set()); setAllPicked(false); };
  const pickedCount = allPicked ? data?.total || 0 : picked.size;

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const add = async (e) => {
    e.preventDefault();
    try {
      await api('/api/contacts', { method: 'POST', body: form });
      notify('Contact added');
      setForm(null);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const action = async (c, what) => {
    const who = c.email || c.name;
    const ask = { unsubscribe: `Unsubscribe ${who}? They will never be emailed again.`, delete: `Delete ${who}?` }[what];
    if (ask && !window.confirm(ask)) return;
    try {
      if (what === 'delete') await api(`/api/contacts/${c._id}`, { method: 'DELETE' });
      else await api(`/api/contacts/${c._id}/${what}`, { method: 'POST' });
      notify('Done');
      load();
    } catch (e) {
      notify(e.message, 'error');
    }
  };

  const counts = data?.counts || {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  // every other column found in the uploaded sheets on this page (A to Z)
  const extra = [];
  for (const c of data?.items || []) for (const f of c.fields || []) if (!CORE.test(f.k.trim()) && !extra.includes(f.k)) extra.push(f.k);
  const cellOf = (c, k) => (c.fields || []).find((f) => f.k === k)?.v;
  const colDefs = [...BASE_COLS.filter((d) => !intern || !['followups'].includes(d.k)), ...extra.map((k) => ({ k: sheetKey(k), label: label(k) }))];
  const colPick = useColumns('contacts', colDefs);
  const on = colPick.show;

  // a heading: click the name to sort (A-Z, Z-A, off); the small arrow opens its filter
  const valueOf = (key) => (key === 'seq' ? seq : key === 'status' ? status : cols[key] || '');
  const setFilter = (key, v) => {
    if (key === 'seq') setSeq(v);
    else if (key === 'status') setStatus(v);
    else setCols((c) => { const n = { ...c }; if (v) n[key] = v; else delete n[key]; return n; });
    setPage(1);
    setMenu(null);
  };
  const nextSort = (key) => setSort((s) => (s === key ? `-${key}` : s === `-${key}` ? '' : key));
  const head = ({ title, sortKey, filterKey, sheetCol }) => {
    const on = sort === sortKey || sort === `-${sortKey}`;
    const filtered = filterKey ? Boolean(valueOf(filterKey)) : sheetCol ? cols.col === sheetCol && Boolean(cols.colv) : false;
    const id = filterKey || (sheetCol ? `col:${sheetCol}` : null);
    return (
      <span className="ct-head">
        {sortKey ? (
          <button type="button" className={`ct-sort ${on ? 'on' : ''}`} onClick={() => { nextSort(sortKey); setPage(1); }} title="Sort">
            {title} <i>{sort === sortKey ? '▲' : sort === `-${sortKey}` ? '▼' : '↕'}</i>
          </button>
        ) : <span>{title}</span>}
        {id && (
          <button type="button" className={`ct-filter ${filtered ? 'on' : ''}`} onClick={() => { setMenu(menu === id ? null : id); setColText(sheetCol && cols.col === sheetCol ? cols.colv || '' : ''); }} title="Filter">▾</button>
        )}
        {id && menu === id && (
          <span className="ct-menu" onClick={(e) => e.stopPropagation()}>
            {filterKey ? COL_FILTERS[filterKey].map(([k, l]) => (
              <button type="button" key={k} className={valueOf(filterKey) === k ? 'on' : ''} onClick={() => setFilter(filterKey, k)}>{l}</button>
            )) : (
              <form onSubmit={(e) => { e.preventDefault(); setCols((c) => { const n = { ...c }; if (colText.trim()) Object.assign(n, { col: sheetCol, colv: colText.trim() }); else { delete n.col; delete n.colv; } return n; }); setPage(1); setMenu(null); }}>
                <input autoFocus placeholder={`${title} contains…`} value={colText} onChange={(e) => setColText(e.target.value)} />
                <button className="btn sm">Filter</button>
              </form>
            )}
          </span>
        )}
      </span>
    );
  };
  const activeFilters = [
    ...Object.entries(cols).filter(([k]) => FILTER_NAME[k]).map(([k, v]) => [k, `${FILTER_NAME[k]}: ${COL_FILTERS[k].find(([x]) => x === v)?.[1] || v}`]),
    ...(cols.col && cols.colv ? [['col', `${label(cols.col)} contains "${cols.colv}"`]] : []),
  ];

  return (
    <>
      <style>{ctCss + headCss}</style>
      <div className="page-title">
        <div>
          <h1>Contacts</h1>
          <p>Every person with all their details. Replied, unsubscribed and bounced contacts are never emailed again.</p>
        </div>
        <div className="row">
          <Link href="/import" className="btn ghost"><LuFileSpreadsheet /> {intern ? 'Upload leads' : 'Import file'}</Link>
          {!intern && <button className="btn" onClick={() => setForm(EMPTY)}><LuUserPlus /> Add Contact</button>}
        </div>
      </div>

      {form && (
        <form className="card ct-form" onSubmit={add}>
          {Object.keys(EMPTY).filter((k) => k !== 'stage').map((k) => (
            <label className="field" key={k}>
              {k === 'title' ? 'Designation' : k === 'linkedin' ? 'LinkedIn' : k[0].toUpperCase() + k.slice(1)} {k === 'email' && '*'}
              <input type={k === 'email' ? 'email' : 'text'} required={k === 'email'} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
          <label className="field">
            Pipeline stage
            <select value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
              {Object.entries(STAGE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <div className="row">
            <button className="btn">Save</button>
            <button type="button" className="btn ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="card">
        <div className="tabs">
          {TABS.map((s) => (
            <button key={s} className={status === s ? 'on' : ''} onClick={() => { setStatus(s); setPage(1); clearPick(); }}>
              {s || 'All'} <span className="ct-count">{num(s ? counts[s] : total)}</span>
            </button>
          ))}
        </div>
        <input className="ct-search" placeholder="Search name, email, company, designation, phone or city…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); clearPick(); }} />
        <div className="row fu-filters">
          {SEQS.map(([k, l]) => (
            <button key={k} className={`fu-chip ${seq === k ? 'on' : ''}`} onClick={() => { setSeq(k); setPage(1); clearPick(); }}>
              {l}{k === 'running' && data?.seqCounts ? ` · ${num(data.seqCounts.running)}` : ''}{k === 'paused' && data?.seqCounts ? ` · ${num(data.seqCounts.paused)}` : ''}
            </button>
          ))}
        </div>

        {pickedCount > 0 && (
          <div className="fu-bulk">
            <div className="fu-bulk-who">
              <b>{num(pickedCount)} selected</b>
              {!allPicked && pageAll && data.total > pageIds.length && (
                <button className="link" onClick={() => setAllPicked(true)}>Select all {num(data.total)} in this list</button>
              )}
              {allPicked && <span className="muted small">Everyone in this list (all pages)</span>}
            </div>
            <div className="row fu-bulk-do">
              <label className="fu-days">
                Days between follow-ups
                <input type="number" min="1" max="60" placeholder="e.g. 5" value={bulkDays} onChange={(e) => setBulkDays(e.target.value)} />
              </label>
              <button className="btn sm" disabled={busy || !(bulkDays > 0)} onClick={() => followUps('gap', { gapDays: Number(bulkDays) })}><LuCalendarClock /> Set days</button>
              <button className="btn ghost sm" disabled={busy} onClick={() => followUps('gap', { gapDays: 0 })} title="Back to the campaign's default days">Default days</button>
              <button className="btn ghost sm" disabled={busy} onClick={() => followUps('pause')}><LuPause /> Pause</button>
              <button className="btn ghost sm" disabled={busy} onClick={() => followUps('play')}><LuPlay /> Play</button>
              <button className="btn ghost sm" disabled={allPicked} title={allPicked ? 'Select people on the pages (not "all in this list")' : 'Put them on the LinkedIn board'} onClick={() => setLiAdd({ ids: [...picked], names: [] })}><LuLinkedin /> LinkedIn follow-up</button>
              <button className="btn ghost sm" onClick={clearPick}><LuX /> Clear</button>
            </div>
          </div>
        )}

        {(activeFilters.length > 0 || sort) && (
          <div className="ct-active">
            {activeFilters.map(([k, l]) => (
              <span key={k} className="ct-chip">{l} <button type="button" onClick={() => (k === 'col' ? setCols((c) => { const n = { ...c }; delete n.col; delete n.colv; return n; }) : setFilter(k, ''))} title="Remove"><LuX /></button></span>
            ))}
            {sort && <span className="ct-chip">Sorted by {sort.replace(/^-/, '').replace(/^col:/, '')} {sort.startsWith('-') ? '(Z→A)' : '(A→Z)'} <button type="button" onClick={() => setSort('')} title="Remove"><LuX /></button></span>}
            <button type="button" className="btn ghost sm" onClick={() => { setCols({}); setSort(''); setPage(1); }}>Clear all</button>
          </div>
        )}
        {menu && <div className="ct-menu-shade" onClick={() => setMenu(null)} />}
        {colPick.picker}
        {!data ? (
          <p className="muted">Loading…</p>
        ) : data.items.length === 0 ? (
          <p className="empty">No contacts found. {activeFilters.length ? 'Try removing a filter.' : ''}</p>
        ) : (
          <div className="table-wrap ct-wide">
            <table className="cards">
              <thead>
                <tr>
                  <th className="ct-sticky"><span className="ct-namehead">{!intern && <input type="checkbox" className="ct-check" checked={pageAll} onChange={togglePage} title="Select everyone on this page" />} {head({ title: 'Name', sortKey: 'name' })}</span></th>
                  {on('company') && <th>{head({ title: 'Company', sortKey: 'company', filterKey: 'stage' })}</th>}
                  {on('followups') && <th>{head({ title: 'Follow-ups', filterKey: 'seq' })}</th>}
                  {on('phone') && <th>{head({ title: 'Phone', sortKey: 'phone', filterKey: 'phone' })}</th>}
                  {on('linkedin') && <th>{head({ title: 'LinkedIn', sortKey: 'linkedin', filterKey: 'linkedin' })}</th>}
                  {on('status') && <th>{head({ title: 'Email status', sortKey: 'status', filterKey: 'status' })}</th>}
                  {on('emailed') && <th>{head({ title: 'Last emailed', sortKey: 'emailed', filterKey: 'emailed' })}</th>}
                  {BASE_COLS.slice(7).filter((d) => on(d.k)).map((d) => <th key={d.k}>{d.label}</th>)}
                  {extra.filter((k) => on(sheetKey(k))).map((k) => <th key={k}>{head({ title: label(k), sortKey: `col:${k}`, sheetCol: k })}</th>)}
                  {!intern && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c._id} className={allPicked || picked.has(c._id) ? 'ct-picked' : ''}>
                    <td className="ct-sticky">
                      <div className="ct-namecell">
                      {!intern && <input type="checkbox" className="ct-check" checked={allPicked || picked.has(c._id)} disabled={allPicked} onChange={() => toggle(c._id)} />}
                      <button className="ct-name" disabled={intern} style={intern ? { cursor: 'default' } : undefined} onClick={() => router.push(leadHref(c))}>
                        <b>{c.name || c.email || '—'}</b>
                        {c.title && <small className="ct-title">{c.title}</small>}
                        <small>{c.email || 'no email'}</small>
                      </button>
                      </div>
                    </td>
                    {on('company') && <td data-label="Company">
                      {c.companyId && intern ? (
                        <span className="ct-company">
                          <b>{c.companyId.name}</b>
                          <span className={`stage ${c.companyId.stage}`}>{STAGE[c.companyId.stage]}</span>
                        </span>
                      ) : c.companyId ? (
                        <Link href={leadHref({ companyId: c.companyId })} className="ct-company">
                          <b>{c.companyId.name}</b>
                          <span className={`stage ${c.companyId.stage}`}>{STAGE[c.companyId.stage]}</span>
                        </Link>
                      ) : (c.company || '—')}
                    </td>}
                    {on('followups') && <td data-label="Follow-ups" className="fu-cell">
                      <FollowUp f={c.followUp} />
                      {!intern && <div className="row fu-row">
                        {c.li ? (
                          <Link href="/linkedin" className="ct-li on" title="Open the LinkedIn board"><LuLinkedin /> {LI_NAME[c.li.stage]}{c.li.stage === 'followup' ? ` · ${c.li.followups}` : ''}</Link>
                        ) : (
                          <button type="button" className="btn ghost sm ct-li" onClick={() => setLiAdd({ ids: [c._id], names: [c.name || c.email] })}><LuLinkedin /> LinkedIn follow-up</button>
                        )}
                        {c.followUp?.status === 'active' && (
                          c.followUp.paused
                            ? <button className="btn ghost sm fu-play" disabled={busy} onClick={() => followUps('play', { ids: [c._id] })}><LuPlay /> Play</button>
                            : <button className="btn ghost sm" disabled={busy} onClick={() => followUps('pause', { ids: [c._id] })}><LuPause /> Pause</button>
                        )}
                        {c.followUp?.status === 'active' && c.followUp.sent < c.followUp.total && (
                          daysFor?.id === c._id ? (
                            <span className="fu-inline">
                              <input type="number" min="1" max="60" autoFocus value={daysFor.value} onChange={(e) => setDaysFor({ ...daysFor, value: e.target.value })}
                                onKeyDown={(e) => { if (e.key === 'Enter' && daysFor.value > 0) followUps('gap', { ids: [c._id], gapDays: Number(daysFor.value) }); if (e.key === 'Escape') setDaysFor(null); }} />
                              <button className="btn sm" disabled={busy || !(daysFor.value > 0)} onClick={() => followUps('gap', { ids: [c._id], gapDays: Number(daysFor.value) })}>Save</button>
                              <button className="btn ghost sm" onClick={() => setDaysFor(null)}>Cancel</button>
                            </span>
                          ) : (
                            <button className="btn ghost sm" onClick={() => setDaysFor({ id: c._id, value: c.followUp.gap })}><LuCalendarClock /> Days</button>
                          )
                        )}
                      </div>}
                    </td>}
                    {on('phone') && <td data-label="Phone">{String(c.phone || '').match(/\+?\d[\d\s-]{7,}\d/)?.[0] || '—'}</td>}
                    {on('linkedin') && <td data-label="LinkedIn">{empty(c.linkedin) ? '—' : <Value v={/^https?:/i.test(c.linkedin) ? c.linkedin : `https://${c.linkedin}`} />}</td>}
                    {on('status') && <td data-label="Email status">
                      <span className={`badge ${c.status}`}>{c.status}</span>
                      {c.status === 'bounced' && (
                        <span className="ct-bounce" title={c.bounce?.detail || ''}>
                          <b>{c.bounce?.reason || 'Reason not found yet'}</b>
                          {c.bounce?.detail && <i>{c.bounce.detail}</i>}
                        </span>
                      )}
                    </td>}
                    {on('emailed') && <td data-label="Last emailed">{date(c.lastContactedAt || c.followUp?.lastSentAt)}</td>}
                    {on('leadStatus') && <td data-label="Lead status">{c.leadStatus || '—'}</td>}
                    {on('website') && <td data-label="Website">{empty(c.website) ? '—' : <Value v={/^https?:/i.test(c.website) ? c.website : `https://${c.website}`} />}</td>}
                    {on('industry') && <td data-label="Industry">{c.industry || '—'}</td>}
                    {on('location') && <td data-label="City">{c.location || '—'}</td>}
                    {on('referredBy') && <td data-label="Referred by">{c.referredBy || '—'}</td>}
                    {on('source') && <td data-label="Source">{c.source || c.batch || '—'}</td>}
                    {on('replied') && <td data-label="Replied on">{c.repliedAt ? date(c.repliedAt) : '—'}</td>}
                    {on('leadDate') && <td data-label="Lead date">{c.leadDate ? date(c.leadDate) : '—'}</td>}
                    {on('added') && <td data-label="Added on">{date(c.createdAt)}</td>}
                    {on('notes') && <td data-label="Notes" className="ct-cell" title={c.notes || ''}>{c.notes ? (c.notes.length > 120 ? `${c.notes.slice(0, 120)}…` : c.notes) : '—'}</td>}
                    {extra.filter((k) => on(sheetKey(k))).map((k) => {
                      const v = cellOf(c, k);
                      return <td key={k} data-label={label(k)} className="ct-cell" title={empty(v) ? '' : v}>{empty(v) ? '—' : <Value v={v} />}</td>;
                    })}
                    {!intern && <td data-label="Actions">
                      <div className="row ct-actions">
                        {!['replied', 'unsubscribed'].includes(c.status) && <button className="btn ghost sm" onClick={() => action(c, 'replied')}>Replied</button>}
                        {c.status !== 'unsubscribed' && c.email && <button className="btn ghost sm" onClick={() => action(c, 'unsubscribe')}>Unsubscribe</button>}
                        <button className="btn ghost sm ct-del" onClick={() => action(c, 'delete')}>Delete</button>
                      </div>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.pages > 1 && (
          <div className="row ct-pager">
            <button className="btn ghost sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><LuChevronLeft /> Prev</button>
            <span className="small muted">Page {page} of {data.pages} · {num(data.total)} people</span>
            <button className="btn ghost sm" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next <LuChevronRight /></button>
          </div>
        )}
      </div>
      {liAdd && <LiAdd ids={liAdd.ids} names={liAdd.names} onClose={() => setLiAdd(null)} onDone={() => { clearPick(); load(); }} />}
    </>
  );
}

const headCss = `
.ct-li { display: inline-flex; align-items: center; gap: 4px; }
a.ct-li.on { font-size: 12px; font-weight: 600; color: #0a66c2; background: #e8f3ff; border-radius: 99px; padding: 3px 9px; text-decoration: none; }
.ct-head { position: relative; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.ct-sort { background: none; border: 0; padding: 0; font: inherit; font-weight: inherit; color: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.ct-sort i { font-style: normal; font-size: 10px; color: #94a3b8; }
.ct-sort.on, .ct-sort.on i { color: var(--c-700); }
.ct-filter { background: none; border: 0; padding: 0 3px; font-size: 12px; color: #94a3b8; cursor: pointer; border-radius: 6px; }
.ct-filter:hover { background: #e2e8f0; color: #334155; }
.ct-filter.on { background: var(--c); color: #fff; }
.ct-menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 60; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; box-shadow: 0 14px 34px rgba(30,41,59,.16); padding: 6px; display: flex; flex-direction: column; min-width: 190px; text-transform: none; letter-spacing: 0; }
.ct-menu > button { text-align: left; background: none; border: 0; padding: 7px 10px; border-radius: 8px; font: inherit; font-size: 13px; font-weight: 500; color: #334155; cursor: pointer; }
.ct-menu > button:hover { background: #f1f5f9; }
.ct-menu > button.on { background: var(--c-100); color: var(--c-700); font-weight: 600; }
.ct-menu form { display: flex; gap: 6px; padding: 4px; }
.ct-menu form input { min-width: 160px; font-size: 13px; }
.ct-menu-shade { position: fixed; inset: 0; z-index: 50; }
.ct-active { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 4px 0 10px; }
.ct-chip { display: inline-flex; align-items: center; gap: 4px; background: var(--c-100); color: var(--c-700); border-radius: 99px; padding: 3px 4px 3px 10px; font-size: 12.5px; font-weight: 600; }
.ct-chip button { background: none; border: 0; padding: 2px; color: inherit; cursor: pointer; display: inline-flex; }
`;
