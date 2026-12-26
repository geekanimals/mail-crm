'use client';
// page errors in the CRM / portal → the Issues feed (System health), through our own backend (logged-in pages only)
import { useEffect } from 'react';
import { API_URL, getToken } from '@/lib/api';

const NOISE = /ResizeObserver loop|Script error\.?$|extension:|ChunkLoadError|Loading chunk|AbortError|NEXT_REDIRECT|NEXT_NOT_FOUND/i;
const sent = new Map();
function send(message, stack) {
  const tok = getToken();
  if (!tok || !message || NOISE.test(message)) return;
  if (Date.now() - (sent.get(message) || 0) < 600000) return;
  sent.set(message, Date.now());
  fetch(`${API_URL}/api/health/report`, {
    method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ message: String(message).slice(0, 1500), stack: String(stack || '').slice(0, 1500), page: location.pathname + location.search }),
  }).catch(() => {});
}

export default function ReportErrors() {
  useEffect(() => {
    const onErr = (e) => send(e?.error?.message || e?.message, e?.error?.stack || e?.filename);
    const onRej = (e) => { const r = e?.reason; const m = r?.message || (typeof r === 'string' ? r : ''); if (!/backend is not reachable|failed to fetch/i.test(m)) send(m, r?.stack); };
    window.addEventListener('error', onErr);
    window.addEventListener('unhandledrejection', onRej);
    return () => { window.removeEventListener('error', onErr); window.removeEventListener('unhandledrejection', onRej); };
  }, []);
  return null;
}
