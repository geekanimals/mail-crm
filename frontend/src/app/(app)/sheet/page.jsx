'use client';
// The team's Google Sheet ("Geek CRM Leads") inside the CRM: All Leads > website Lead > Opportunity > Accounts.
// It opens only for Google accounts the sheet is shared with (active employees with a CRM login, kept by its script).
import { useEffect, useState } from 'react';
import { LuCircleCheck, LuExternalLink, LuSheet, LuTriangleAlert } from 'react-icons/lu';
import { api, date } from '@/lib/api';

const TABS = ['All Leads', 'website Lead', 'Opportunity', 'Accounts'];

export default function TeamSheet() {
  const [s, setS] = useState(null);
  useEffect(() => {
    api('/api/sheet-sync').then(setS).catch(() => setS({ url: '' }));
  }, []);
  if (!s) return <p className="muted">Loading…</p>;
  const last = s.last || {};
  const embed = s.url ? s.url.replace(/\/edit.*$/, '/edit?rm=minimal') : '';
  return (
    <div className="ts">
      <style>{css}</style>
      <div className="ts-head">
        <div>
          <h1>Team Sheet</h1>
          <p className="muted small">
            All leads, website leads, opportunities and accounts. An edited row goes to the CRM within seconds; everything syncs both
            ways every 5 minutes. A cell the CRM does not take turns red and keeps what was typed. Only employees with a CRM login can
            open it — sign in to Google with your work email.
          </p>
          <Health last={last} />
        </div>
        {s.url && <a className="btn" href={s.url} target="_blank" rel="noreferrer"><LuExternalLink /> Open in Google Sheets</a>}
      </div>
      {!s.url ? (
        <div className="card ts-empty">
          <LuSheet />
          <p>The team sheet is not connected yet. It links itself after its script runs once (Geek CRM &gt; Set up in the sheet), or add the link on the Pipeline page.</p>
        </div>
      ) : (
        <>
          <div className="ts-tabs muted small">{TABS.map((t) => <span key={t}>{t}{last[t]?.changed ? ` · ${last[t].changed} changed last time` : ''}</span>)}</div>
          <iframe className="ts-frame" src={embed} title="Team Google Sheet" />
        </>
      )}
    </div>
  );
}

/** is the sheet's script still running, and is anything waiting in its "Not saved" tab */
function Health({ last }) {
  const seen = last.seenAt ? new Date(last.seenAt) : null;
  const mins = seen ? Math.round((Date.now() - seen.getTime()) / 60000) : null;
  const late = mins === null || mins > 15;
  const ago = mins === null ? 'never' : mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${date(seen)}, ${seen.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
  return (
    <div className="ts-health">
      <span className={late ? 'bad' : 'good'}>
        {late ? <LuTriangleAlert /> : <LuCircleCheck />} Last synced {ago}
        {late ? ' — the sync looks stopped: open the sheet and use Geek CRM > Set up' : ''}
      </span>
      {last.notSaved > 0 && (
        <span className="bad">
          <LuTriangleAlert /> {last.notSaved} {last.notSaved === 1 ? 'change' : 'changes'} not saved — red cells, listed in the sheet's "Not saved" tab
        </span>
      )}
    </div>
  );
}

const css = `
.ts-health { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 12px; }
.ts-health span { display: inline-flex; align-items: center; gap: 8px; border-radius: 999px; padding: 6px 14px; font-size: 13px; font-weight: 500; }
.ts-health .good { background: rgba(16,185,129,.1); color: #047857; }
.ts-health .bad { background: rgba(239,68,68,.1); color: #b91c1c; }
.ts { display: flex; flex-direction: column; gap: 16px; }
.ts-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; flex-wrap: wrap; }
.ts-head h1 { margin: 0 0 6px; }
.ts-head p { margin: 0; max-width: 820px; line-height: 1.55; }
.ts-tabs { display: flex; gap: 8px; flex-wrap: wrap; }
.ts-tabs span { background: rgba(255,255,255,.7); border: 1px solid rgba(148,163,184,.25); border-radius: 999px; padding: 5px 12px; }
.ts-frame { width: 100%; height: calc(100vh - 230px); min-height: 520px; border: 1px solid rgba(148,163,184,.3); border-radius: 16px; background: #fff; }
.ts-empty { display: flex; gap: 14px; align-items: center; padding: 24px; }
.ts-empty svg { font-size: 28px; flex-shrink: 0; }
`;
