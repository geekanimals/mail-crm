'use client';
// System health: every bug of every Geek software in one list (Bounty, Geek CRM, more later) — software admin only.
// Comes from the shared Issues feed (backend /api/health). Tap an issue to see everything: what, where, when, how often.
import { useCallback, useEffect, useState } from 'react';
import { api, notify } from '@/lib/api';

const PROJECT = { bounty: 'Bounty', crm: 'Geek CRM', website: 'Geek website', gbtg: 'Give Back To Gurugram' };
const pName = (p) => PROJECT[p] || String(p || '').replace(/_/g, ' ');
const KIND = {
  sheet_refused: 'Google Sheet change not saved', sheet_error: 'Sheet sync', app_error: 'App screen', function_error: 'Background',
  function_failed: 'Background call', cron_failed: 'Scheduled job', shot_read_failed: 'Screenshot reader', ext_error: 'Server / app',
};
const when = (t) => (t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const LABEL = { campaign: 'Campaign', sheet: 'Sheet', creator: 'Creator', column: 'Column', was: 'Value in Bounty', typed: 'What was typed', page: 'Page',
  route: 'API call', who: 'Who', role: 'Role', status: 'Status', browser: 'Browser', server: 'Server', job: 'Job', times: 'Times', kind: 'Kind', link: 'Link' };
const show = (v) => (v == null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));

export default function SystemHealth({ audience = 'dev' }) {
  const hr = audience === 'hr';
  const [status, setStatus] = useState('open');
  const [project, setProject] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(50);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(0);
  const [hist, setHist] = useState({}); // issue id → every time it happened

  const load = useCallback(() => {
    api('/api/health', { query: { status, project, q, limit, ...(hr ? { audience: 'hr' } : {}) } })
      .then((d) => { setData(d); setErr(''); })
      .catch((e) => setErr(e.message));
  }, [status, project, q, limit, hr]);
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 60000);
    return () => clearInterval(t);
  }, [load]);

  const fix = async (id) => {
    setBusy(id);
    try {
      await api(`/api/health/${id}/resolve`, { method: 'POST', body: hr ? { audience: 'hr' } : {} });
      notify('Marked as fixed ✓');
      load();
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(0);
  };

  const items = data?.items || [];
  const projects = Object.entries(data?.projects || {});
  return (
    <section className="pt-card sh">
      <div className="em-row em-between">
        <div>
          <h2>{hr ? 'Data issues' : 'System health'}</h2>
          <p className="pt-muted">{hr ? 'Team Sheet rows the CRM could not save because of what was typed (e.g. a wrong GST number). Fix the row in the sheet — it closes by itself once it saves.' : 'Every bug in every Geek software — what broke, where, when and how many times.'}</p>
        </div>
        <span className={`sh-total ${data?.open ? 'bad' : ''}`}>{data ? (data.open ? `${data.open} open` : 'All good ✓') : '…'}</span>
      </div>

      <div className="sh-tiles">
        <button className={!project ? 'on' : ''} onClick={() => { setProject(''); setLimit(50); }}><b>{data?.open ?? '…'}</b><span>{hr ? 'All' : 'All software'}</span></button>
        {projects.map(([p, n]) => (
          <button key={p} className={project === p ? 'on' : ''} onClick={() => { setProject(p); setLimit(50); }}><b>{n}</b><span>{pName(p)}</span></button>
        ))}
      </div>

      <div className="em-row sh-bar">
        <div className="em-tabs">
          {[['open', 'Open'], ['resolved', 'Fixed'], ['all', 'All']].map(([k, l]) => (
            <button key={k} className={status === k ? 'on' : ''} onClick={() => { setStatus(k); setLimit(50); }}>{l}</button>
          ))}
        </div>
        <input className="em-grow" placeholder="Search bugs…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {err ? <p className="sh-err">{err}</p> : !data ? <p className="pt-muted">Loading…</p> : items.length === 0 ? (
        <p className="sh-ok">{status === 'open' ? 'Nothing open — every software is fine ✓' : 'Nothing here.'}</p>
      ) : (
        <div className="em-col">
          {items.map((a) => {
            const isOpen = open === a.id;
            const details = Object.entries(a.details || {}).filter(([, v]) => v != null && v !== '');
            return (
              <div key={a.id} className={`sh-item ${a.resolved_at ? 'done' : ''}`}>
                <button className="sh-head" onClick={() => {
                  setOpen(isOpen ? null : a.id);
                  if (!isOpen && !hist[a.id]) api(`/api/health/${a.id}/history`, hr ? { query: { audience: 'hr' } } : undefined).then((h) => setHist((x) => ({ ...x, [a.id]: h || [] }))).catch(() => {});
                }} aria-expanded={isOpen}>
                  <div className="sh-title">
                    <b>{a.title}</b>
                    <div className="sh-chips">
                      <span className={`sh-chip p-${a.project}`}>{pName(a.project)}</span>
                      <span className="sh-chip">{KIND[a.kind] || a.kind}</span>
                      {a.campaign && <span className="sh-chip camp">{a.campaign}</span>}
                      {a.hits > 1 && <span className="sh-chip hits">{a.hits}×</span>}
                      {a.resolved_at && <span className="sh-chip ok">Fixed</span>}
                    </div>
                  </div>
                  <span className="sh-when">{when(a.last_at)}</span>
                </button>
                {!isOpen && a.body && <p className="sh-body one">{a.body.split('\n')[0]}</p>}
                {isOpen && (
                  <div className="sh-more">
                    <p className="sh-body">{a.body || '—'}</p>
                    <dl className="em-dl">
                      {details.map(([k, v]) => (
                        <div key={k} className="em-pair"><dt>{LABEL[k] || k.replace(/_/g, ' ')}</dt><dd>{show(v)}</dd></div>
                      ))}
                      <div className="em-pair"><dt>Source</dt><dd>{show(a.source)}</dd></div>
                      <div className="em-pair"><dt>First seen</dt><dd>{when(a.first_at)}</dd></div>
                      <div className="em-pair"><dt>Last seen</dt><dd>{when(a.last_at)}</dd></div>
                      <div className="em-pair"><dt>Times</dt><dd>{a.hits}</dd></div>
                      {a.resolved_at && <div className="em-pair"><dt>Fixed</dt><dd>{when(a.resolved_at)}{a.resolved_note ? ` — ${a.resolved_note}` : ''}</dd></div>}
                    </dl>
                    <div className="sh-hist">
                      <b>Every time it happened ({a.hits})</b>
                      {!hist[a.id] ? <p className="pt-muted">Loading…</p> : hist[a.id].map((h, i) => {
                        const d = Object.entries(h.details || {}).filter(([k, v]) => v != null && v !== '' && !['at', 'browser', 'server'].includes(k));
                        return (
                          <div key={i} className="sh-hrow">
                            <span>{when(h.at)}</span>
                            <span>{d.length ? d.map(([k, v]) => `${LABEL[k] || k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') : (h.body || '').split('\n')[0]}</span>
                          </div>
                        );
                      })}
                    </div>
                    {!a.resolved_at && (
                      <div className="em-row"><button className="pt-btn solid" disabled={busy === a.id} onClick={() => fix(a.id)}>{busy === a.id ? '…' : '✓ Mark as fixed'}</button></div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {items.length >= limit && limit < 200 && (
            <div className="em-row" style={{ justifyContent: 'center' }}><button className="pt-btn" onClick={() => setLimit((l) => Math.min(200, l + 50))}>Load more</button></div>
          )}
        </div>
      )}
      <style>{css}</style>
    </section>
  );
}

const css = `
.sh { display: flex; flex-direction: column; gap: 18px; }
/* the same look on the CRM (admin) side, where the portal styles are not loaded */
.sh.pt-card { background: rgba(255,255,255,.85); border: 1px solid rgba(148,163,184,.2); border-radius: 22px; padding: 24px; }
.sh h2 { font-size: 20px; margin: 0 0 4px; }
.sh .pt-muted { color: #64748b; font-size: 13.5px; }
.sh .em-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.sh .em-between { justify-content: space-between; }
.sh .em-col { display: flex; flex-direction: column; gap: 10px; }
.sh .em-grow { flex: 1; min-width: 180px; font: inherit; font-size: 14px; padding: 9px 11px; border-radius: 11px; border: 1px solid rgba(148,163,184,.35); background: #fff; }
.sh .em-tabs { display: flex; gap: 4px; padding: 4px; border-radius: 14px; background: rgba(255,255,255,.7); border: 1px solid rgba(50,193,223,.18); }
.sh .em-tabs button { background: none; border: 0; border-radius: 11px; padding: 8px 13px; font: inherit; font-size: 14px; font-weight: 600; color: #64748b; cursor: pointer; }
.sh .em-tabs button.on { background: #fff; color: #0b87a5; box-shadow: 0 2px 10px rgba(50,193,223,.18); }
.sh .em-dl { display: grid; grid-template-columns: 170px 1fr; gap: 8px 12px; font-size: 14px; margin: 0; }
.sh .em-pair { display: contents; }
.sh .em-dl dt { color: #64748b; }
.sh .em-dl dd { margin: 0; white-space: pre-wrap; word-break: break-word; }
.sh .pt-btn { border: 1px solid rgba(148,163,184,.35); background: #fff; border-radius: 11px; padding: 9px 15px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
.sh .pt-btn.solid { background: linear-gradient(150deg, #4fcde7, #1aa9c8); color: #fff; border-color: transparent; }
@media (max-width: 700px) { .sh .em-dl { grid-template-columns: 1fr; } }
.sh-total { font-size: 13px; font-weight: 700; padding: 6px 12px; border-radius: 99px; background: #dcfce7; color: #15803d; white-space: nowrap; }
.sh-total.bad { background: #ffe4e6; color: #be123c; }
.sh-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
.sh-tiles button { text-align: left; padding: 14px 16px; border-radius: 16px; background: #fff; border: 1px solid rgba(148,163,184,.25); cursor: pointer; font: inherit; color: inherit; display: flex; flex-direction: column; gap: 2px; }
.sh-tiles button.on { border-color: #1aa9c8; box-shadow: 0 0 0 3px rgba(26,169,200,.12); }
.sh-tiles b { font-size: 24px; color: #0b87a5; }
.sh-tiles span { font-size: 12.5px; color: #64748b; }
.sh-bar { gap: 12px; }
.sh-item { background: #fff; border: 1px solid rgba(148,163,184,.22); border-radius: 16px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.sh-item.done { opacity: .75; }
.sh-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; background: none; border: 0; padding: 0; font: inherit; color: inherit; text-align: left; cursor: pointer; width: 100%; }
.sh-title { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.sh-title b { font-size: 14.5px; line-height: 1.35; word-break: break-word; }
.sh-when { font-size: 12px; color: #64748b; white-space: nowrap; }
.sh-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.sh-chip { font-size: 11.5px; font-weight: 700; padding: 3px 9px; border-radius: 99px; background: #f1f5f9; color: #475569; }
.sh-chip.p-bounty { background: #eeebff; color: #4b3fc4; }
.sh-chip.p-crm { background: #e0f7fc; color: #0b87a5; }
.sh-chip.camp { background: #fef3c7; color: #92400e; }
.sh-chip.hits { background: #fff1d6; color: #8a5a00; }
.sh-chip.ok { background: #dcfce7; color: #15803d; }
.sh-body { margin: 0; font-size: 13px; color: #be123c; white-space: pre-wrap; word-break: break-word; line-height: 1.5; }
.sh-body.one { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sh-more { display: flex; flex-direction: column; gap: 14px; padding-top: 6px; border-top: 1px solid rgba(148,163,184,.15); }
.sh-ok { color: #15803d; font-weight: 700; }
.sh-hist { display: flex; flex-direction: column; gap: 6px; background: #f8fafc; border-radius: 14px; padding: 12px 14px; max-height: 320px; overflow-y: auto; }
.sh-hist b { font-size: 13px; margin-bottom: 4px; }
.sh-hrow { display: grid; grid-template-columns: 150px 1fr; gap: 10px; font-size: 12.5px; color: #334155; padding: 4px 0; border-bottom: 1px solid rgba(148,163,184,.15); }
.sh-hrow span:first-child { color: #64748b; white-space: nowrap; }
.sh-hrow span:last-child { word-break: break-word; }
.sh-err { color: #be123c; }
`;
