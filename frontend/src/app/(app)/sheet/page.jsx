'use client';
// The team's Google Sheet ("Geek CRM Leads") inside the CRM: All Leads > Opportunity > Accounts > Estimates > Invoice.
// It opens only for Google accounts the sheet is shared with (active employees with a CRM login, kept by its script).
import { useEffect, useState } from 'react';
import { LuExternalLink, LuSheet } from 'react-icons/lu';
import { api, date } from '@/lib/api';

const TABS = ['All Leads', 'Opportunity', 'Accounts', 'Estimates', 'Invoice'];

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
            Leads, opportunities, accounts, estimates and invoices. Edits sync with the CRM every 5 minutes, both ways (the latest edit wins).
            Only employees with a CRM login can open it — sign in to Google with your work email.
            {last.at ? ` Last sync ${date(last.at)}, ${new Date(last.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}.` : ''}
          </p>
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

const css = `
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
