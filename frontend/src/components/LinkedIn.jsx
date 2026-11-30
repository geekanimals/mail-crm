'use client';
// LinkedIn follow-ups: the buttons on a card (board, today list, person page), the "update" dialog, adding people
// (also old LinkedIn conversations, put straight on their stage) and the LinkedIn part of a person's page.
// The message is sent by a person on LinkedIn; here it is copied, the profile opened, and the step marked.
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { LuCircleX, LuCopy, LuEllipsis, LuExternalLink, LuLinkedin, LuMessageSquare, LuReply, LuRotateCcw, LuSend, LuStickyNote, LuUserCheck, LuUserPlus } from 'react-icons/lu';
import { api, notify } from '@/lib/api';

export const LI_STAGES = [['todo', 'To do'], ['request_sent', 'Connection sent'], ['connected', 'Connected'], ['message_sent', 'Message sent'], ['followup', 'Follow-up'], ['replied', 'Replied'], ['closed', 'Closed']];
export const LI_NAME = Object.fromEntries(LI_STAGES);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const liDay = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
export const liWhen = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

/** the main button for where the card is now */
function mainStep(c) {
  if (c.stage === 'todo') return ['request_sent', 'Connection sent', LuSend];
  if (c.stage === 'request_sent') return ['accepted', 'Accepted', LuUserCheck];
  if (c.stage === 'connected') return ['message_sent', 'Message sent', LuMessageSquare];
  if (c.stage === 'message_sent') return ['followup_sent', 'Follow-up 1 sent', LuSend];
  if (c.stage === 'followup') return c.next?.startsWith('Close it') ? ['closed', 'Close (no reply)', LuCircleX] : ['followup_sent', `Follow-up ${c.followups + 1} sent`, LuSend];
  if (c.stage === 'closed') return ['reopened', 'Open again', LuRotateCcw];
  return null;
}

export async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    notify('Message copied. Paste it on LinkedIn.');
  } catch {
    notify('Could not copy. Select the text and copy it.', 'error');
  }
}

/** the buttons of one card; onDone(card) gets the updated card */
export function LiActions({ c, onDone, onMore, compact = false }) {
  const [busy, setBusy] = useState(false);
  const run = async (type, extra = {}) => {
    setBusy(true);
    try {
      const r = await api(`/api/linkedin/${c._id}/step`, { method: 'POST', body: { type, ...extra } });
      notify(type === 'replied' ? 'Marked as replied. Their email follow-ups are stopped.' : 'Updated');
      onDone?.(r);
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  const m = mainStep(c);
  const Icon = m?.[2];
  const main = m && <button type="button" className="btn sm li-main" disabled={busy} onClick={() => (m[0] === 'closed' ? run('closed', { reason: 'No reply after the follow-ups' }) : run(m[0]))}><Icon /> {m[1]}</button>;
  // board card: the main step as one wide button, the rest as small icon buttons (names on hover)
  if (compact)
    return (
      <div className="li-acts compact">
        {main}
        <div className="li-icons">
          {c.contact.linkedin
            ? <a className="li-ic" href={c.contact.linkedin} target="_blank" rel="noopener noreferrer" title="Open their LinkedIn profile"><LuLinkedin /></a>
            : <button type="button" className="li-ic warn" onClick={() => onMore?.('profile')} title="No profile link yet: add it"><LuLinkedin /></button>}
          {c.message && <button type="button" className="li-ic" onClick={() => copyText(c.message)} title={`Copy the message:\n\n${c.message}`}><LuCopy /></button>}
          {!['replied', 'closed'].includes(c.stage) && <button type="button" className="li-ic ok" disabled={busy} onClick={() => run('replied')} title="They replied (stops their email follow-ups)"><LuReply /></button>}
          <button type="button" className="li-ic" onClick={() => onMore?.('more')} title="Note, their reply, put on a stage, close, remove"><LuEllipsis /></button>
        </div>
      </div>
    );
  return (
    <div className="li-acts">
      {c.contact.linkedin ? (
        <a className="btn ghost sm" href={c.contact.linkedin} target="_blank" rel="noopener noreferrer" title="Open their LinkedIn profile"><LuLinkedin /> Profile</a>
      ) : (
        <button type="button" className="btn ghost sm li-noprofile" onClick={() => onMore?.('profile')} title="No profile link yet">Add profile link</button>
      )}
      {c.message && <button type="button" className="btn ghost sm" onClick={() => copyText(c.message)} title={c.message}><LuCopy /> Copy message</button>}
      {main}
      {!['replied', 'closed'].includes(c.stage) && <button type="button" className="btn ghost sm li-replied" disabled={busy} onClick={() => run('replied')}><LuReply /> Replied</button>}
      <button type="button" className="btn ghost sm" onClick={() => onMore?.('more')}>More…</button>
    </div>
  );
}

function Modal({ children, onClose }) {
  return createPortal(
    <div className="li-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <style>{liCss}</style>
      <div className="li-modal" onClick={(e) => e.stopPropagation()}>{children}</div>
    </div>,
    document.body
  );
}

/** note / reply text / move to a stage (old conversations) / close / remove / profile link */
export function LiMore({ c, mode = 'more', onClose, onDone, onRemoved }) {
  const [tab, setTab] = useState(mode === 'profile' ? 'profile' : 'note');
  const [note, setNote] = useState('');
  const [stage, setStage] = useState(c.stage);
  const [fu, setFu] = useState(String(Math.max(1, c.followups || 1)));
  const [at, setAt] = useState(today());
  const [reason, setReason] = useState('Not interested');
  const [profile, setProfile] = useState(c.contact.linkedin || '');
  const [busy, setBusy] = useState(false);
  const go = async (fn, msg) => {
    setBusy(true);
    try {
      const r = await fn();
      notify(msg);
      onDone?.(r);
      onClose();
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  const stepCall = (body) => api(`/api/linkedin/${c._id}/step`, { method: 'POST', body });
  const TABS = [['note', 'Note / their reply'], ['move', 'Put on a stage'], ['close', 'Close'], ['profile', 'Profile link'], ['remove', 'Remove']];
  return (
    <Modal onClose={onClose}>
      <h3>{c.contact.name}{c.company?.name ? ` · ${c.company.name}` : ''}</h3>
      <p className="muted small">Now: <b>{LI_NAME[c.stage]}</b>{c.stage === 'followup' ? ` (${c.followups} sent)` : ''}{c.next ? ` · next: ${c.next}${c.nextAt ? ` (${liDay(c.nextAt)})` : ''}` : ''}</p>
      <div className="li-tabs">{TABS.map(([k, l]) => <button key={k} type="button" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>

      {tab === 'note' && (
        <div className="li-form">
          <label className="field">What happened / what they wrote<textarea rows={5} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Asked for our rate card. Call on Friday." /></label>
          <div className="row">
            <button type="button" className="btn sm" disabled={busy || !note.trim()} onClick={() => go(() => stepCall({ type: 'note', note }), 'Note saved')}><LuStickyNote /> Save note</button>
            {!['replied', 'closed'].includes(c.stage) && <button type="button" className="btn ghost sm" disabled={busy || !note.trim()} onClick={() => go(() => stepCall({ type: 'replied', note }), 'Marked as replied. Their email follow-ups are stopped.')}><LuReply /> Save as their reply</button>}
          </div>
        </div>
      )}
      {tab === 'move' && (
        <div className="li-form">
          <p className="muted small">For a LinkedIn conversation that is already going on: choose where it is and when the last step happened. The next date is worked out from that day.</p>
          <div className="li-grid">
            <label className="field">Stage<select value={stage} onChange={(e) => setStage(e.target.value)}>{LI_STAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            {stage === 'followup' && <label className="field">Follow-ups sent<input type="number" min={1} max={10} value={fu} onChange={(e) => setFu(e.target.value)} /></label>}
            <label className="field">Last step on<input type="date" max={today()} value={at} onChange={(e) => setAt(e.target.value)} /></label>
          </div>
          <label className="field">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          {stage === 'replied' && <p className="small li-warn">Replied stops this person’s email follow-ups.</p>}
          <button type="button" className="btn sm" disabled={busy} onClick={() => go(() => stepCall({ type: 'moved', stage, followups: Number(fu), at: `${at}T12:00:00+05:30`, note, reason: stage === 'closed' ? note : '' }), 'Updated')}>Save</button>
        </div>
      )}
      {tab === 'close' && (
        <div className="li-form">
          <label className="field">Why<select value={reason} onChange={(e) => setReason(e.target.value)}>{['Not interested', 'No reply after the follow-ups', 'Wrong person', 'Request not accepted', 'Talking on email / phone now', 'Other'].map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button type="button" className="btn sm" disabled={busy} onClick={() => go(() => stepCall({ type: 'closed', reason, note }), 'Closed')}><LuCircleX /> Close</button>
        </div>
      )}
      {tab === 'profile' && (
        <div className="li-form">
          <label className="field">Their LinkedIn profile link<input value={profile} onChange={(e) => setProfile(e.target.value)} placeholder="https://www.linkedin.com/in/…" /></label>
          <button type="button" className="btn sm" disabled={busy} onClick={() => go(async () => { await api(`/api/linkedin/contact/${c.contact._id}/profile`, { method: 'PUT', body: { linkedin: profile } }); return { ...c, contact: { ...c.contact, linkedin: profile ? (/^https?:/i.test(profile) ? profile : `https://${profile}`) : '' } }; }, 'Saved')}>Save</button>
        </div>
      )}
      {tab === 'remove' && (
        <div className="li-form">
          <p className="small">Takes {c.contact.name} off the LinkedIn board. The LinkedIn history of this person is deleted. The contact itself stays.</p>
          <button type="button" className="btn sm li-danger" disabled={busy} onClick={() => go(async () => { await api(`/api/linkedin/${c._id}`, { method: 'DELETE' }); onRemoved?.(c); return null; }, 'Removed from LinkedIn follow-ups')}>Remove from the board</button>
        </div>
      )}
      <div className="row li-foot"><button type="button" className="btn ghost sm" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

/** add people to LinkedIn follow-ups (from Contacts or a person's page); old conversations go straight to their stage */
/** put people on the LinkedIn board, or (lead given) change where one person is now; a note says what happened */
export function LiAdd({ ids, names = [], lead = null, startStage, needLink = false, update = false, onClose, onDone }) {
  const [stage, setStage] = useState(startStage || lead?.stage || 'todo');
  const [fu, setFu] = useState(String(lead?.followups || 1));
  const [at, setAt] = useState(today());
  const [note, setNote] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      if (needLink && link.trim()) await api(`/api/linkedin/contact/${ids[0]}/profile`, { method: 'PUT', body: { linkedin: link.trim() } });
      const when = stage === 'todo' ? undefined : `${at}T12:00:00+05:30`;
      if (lead) {
        if (stage !== lead.stage || stage === 'followup') await api('/api/linkedin/bulk-move', { method: 'POST', body: { ids: [lead._id], stage, followups: Number(fu), at: when, note } });
        else if (note.trim()) await api(`/api/linkedin/${lead._id}/step`, { method: 'POST', body: { type: 'note', note } });
        notify(`Saved: ${LI_STAGES.find(([k]) => k === stage)?.[1]}`);
        onDone?.({});
      } else {
        const r = await api('/api/linkedin/add', { method: 'POST', body: { ids, stage, followups: Number(fu), at: when, note } });
        notify(r.added ? `Added ${r.added} to LinkedIn follow-ups${r.already ? ` (${r.already} already there)` : ''}` : 'Already in LinkedIn follow-ups');
        onDone?.(r);
      }
      onClose();
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  const who = ids.length === 1 ? names[0] || '1 person' : `${ids.length} people`;
  return (
    <Modal onClose={onClose}>
      <h3><LuLinkedin /> {lead || update ? 'Update LinkedIn status' : 'LinkedIn follow-up'}</h3>
      <p className="muted small">{lead || update ? `What happened with ${who} on LinkedIn? Choose where it is now${lead ? '' : ' (they go on the LinkedIn board)'}.` : `${who} go on the LinkedIn board. Already talking to them on LinkedIn? Choose where it is now and when the last step happened.`}</p>
      <div className="li-form">
        {needLink && <label className="field">Their LinkedIn profile link<input value={link} onChange={(e) => setLink(e.target.value)} placeholder="linkedin.com/in/…" /></label>}
        <div className="li-grid">
          <label className="field">Where is it now?<select value={stage} onChange={(e) => setStage(e.target.value)}>{LI_STAGES.map(([k, l]) => <option key={k} value={k}>{k === 'todo' ? 'Nothing sent yet (To do)' : l}</option>)}</select></label>
          {stage === 'followup' && <label className="field">Follow-ups sent<input type="number" min={1} max={10} value={fu} onChange={(e) => setFu(e.target.value)} /></label>}
          {stage !== 'todo' && <label className="field">When did it happen?<input type="date" max={today()} value={at} onChange={(e) => setAt(e.target.value)} /></label>}
        </div>
        <label className="field">What happened? (optional)<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Accepted, asked for the rate card" /></label>
        {stage === 'replied' && <p className="small li-warn">Replied stops their email follow-ups.</p>}
        <div className="row">
          <button type="button" className="btn sm" disabled={busy} onClick={save}><LuUserPlus /> {lead || update ? 'Save' : 'Add'}</button>
          <button type="button" className="btn ghost sm" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Modal>
  );
}

/** the LinkedIn part of a person's page */
export function LiPerson({ contactId, name, onChanged }) {
  const [d, setD] = useState(null);
  const [more, setMore] = useState(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => api(`/api/linkedin/contact/${contactId}`).then(setD).catch((e) => notify(e.message, 'error')), [contactId]);
  useEffect(() => {
    load();
  }, [load]);
  if (!d) return <p className="muted small">Loading…</p>;
  const done = () => {
    load();
    onChanged?.();
  };
  const c = d.lead;
  return (
    <div className="li-person">
      <style>{liCss}</style>
      {!c ? (
        <>
          <p className="muted small">{name || 'This person'} is not in LinkedIn follow-ups.</p>
          <button type="button" className="btn sm" onClick={() => setAdding(true)}><LuLinkedin /> LinkedIn follow-up</button>
        </>
      ) : (
        <>
          <div className="li-status">
            <span className={`li-chip s-${c.stage}`}>{LI_NAME[c.stage]}{c.stage === 'followup' ? ` · ${c.followups} sent` : ''}</span>
            {c.next && <span className={c.overdue ? 'li-late' : c.due ? 'li-due' : 'muted'}>Next: {c.next}{c.nextAt ? ` · ${liDay(c.nextAt)}` : ''}</span>}
            {c.closedReason && <span className="muted">· {c.closedReason}</span>}
          </div>
          {c.message && <pre className="li-msg">{c.message}</pre>}
          <LiActions c={c} onDone={done} onMore={(m) => setMore(m)} />
          <h4>LinkedIn history</h4>
          <ul className="li-hist">
            {c.history.map((h, i) => (
              <li key={i}><b>{h.text}</b> <small>{liWhen(h.at)}{h.by ? ` · ${h.by}` : ''}</small>{h.note && <p>{h.note}</p>}</li>
            ))}
          </ul>
        </>
      )}
      {more && c && <LiMore c={c} mode={more} onClose={() => setMore(null)} onDone={done} onRemoved={done} />}
      {adding && <LiAdd ids={[contactId]} names={[name]} onClose={() => setAdding(false)} onDone={done} />}
    </div>
  );
}

const TEMPLATE_NAMES = [['request', 'Connection request note'], ['message', 'First message (after they accept)'], ['followup1', 'Follow-up 1'], ['followup2', 'Follow-up 2'], ['followup3', 'Follow-up 3']];

/** gaps between the steps and the ready messages (LinkedIn page and Settings page) */
export function LiSettings() {
  const [s, setS] = useState(null);
  useEffect(() => {
    api('/api/linkedin/settings').then((r) => setS({ ...r, days: r.followupDays.join(', ') })).catch((e) => notify(e.message, 'error'));
  }, []);
  if (!s) return <p className="muted">Loading…</p>;
  const save = async () => {
    try {
      const days = s.days.split(/[,\s]+/).map(Number).filter((x) => x > 0);
      const r = await api('/api/linkedin/settings', { method: 'PUT', body: { checkAcceptDays: s.checkAcceptDays, messageAfterDays: s.messageAfterDays, followupDays: days, templates: s.templates } });
      setS({ ...r, days: r.followupDays.join(', ') });
      notify('Saved');
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const names = [...TEMPLATE_NAMES, ...s.followupDays.slice(3).map((_, i) => [`followup${i + 4}`, `Follow-up ${i + 4}`])];
  return (
    <div className="card li-settings">
      <style>{liCss}</style>
      <h3>Days between the steps</h3>
      <div className="li-grid">
        <label className="field">Check if the request was accepted after (days)<input type="number" min={1} max={60} value={s.checkAcceptDays} onChange={(e) => setS({ ...s, checkAcceptDays: e.target.value })} /></label>
        <label className="field">First message after they accept (days)<input type="number" min={0} max={30} value={s.messageAfterDays} onChange={(e) => setS({ ...s, messageAfterDays: e.target.value })} /></label>
        <label className="field">Follow-ups after (days, one per follow-up)<input value={s.days} onChange={(e) => setS({ ...s, days: e.target.value })} placeholder="4, 7, 10" /></label>
      </div>
      <p className="muted small">“4, 7, 10” = follow-up 1 four days after the first message, follow-up 2 seven days after that, follow-up 3 ten days after that. After the last one the card asks you to close it.</p>
      <h3>Ready messages</h3>
      <p className="muted small">Words in curly brackets are filled in: {'{first_name}'}, {'{name}'}, {'{company}'}.</p>
      {names.map(([k, l]) => (
        <label key={k} className="field">{l}<textarea rows={3} value={s.templates[k] || ''} onChange={(e) => setS({ ...s, templates: { ...s.templates, [k]: e.target.value } })} /></label>
      ))}
      <div className="row"><button type="button" className="btn sm" onClick={save}>Save</button></div>
    </div>
  );
}


export const liCss = `
.li-acts { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.li-acts .btn { display: inline-flex; align-items: center; gap: 5px; text-decoration: none; }
.li-acts.compact { flex-direction: column; align-items: stretch; gap: 8px; }
.li-acts.compact .li-main { justify-content: center; width: 100%; padding: 7px 10px; font-size: 12.5px; }
.li-icons { display: flex; gap: 6px; }
.li-ic { flex: 1; height: 30px; display: grid; place-items: center; border-radius: 9px; border: 1px solid rgba(148,163,184,.35); background: #fff; color: #334155; cursor: pointer; font-size: 15px; text-decoration: none; }
.li-ic:hover { background: #f1f5f9; }
.li-ic.warn { color: #b45309; border-color: #fcd34d; background: #fffbeb; }
.li-ic.ok { color: #15803d; }
.li-ic:disabled { opacity: .5; cursor: default; }
.li-noprofile { color: #b45309 !important; border-color: #fcd34d !important; }
.li-replied { color: #15803d !important; }
.li-overlay { position: fixed; inset: 0; background: rgba(14,42,51,.35); backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); z-index: 80; display: flex; align-items: flex-start; justify-content: center; padding: 40px 12px; overflow-y: auto; }
.li-modal { background: #fff; border-radius: 20px; padding: 20px; width: 560px; max-width: 100%; box-shadow: 0 20px 60px rgba(30,41,99,.25); display: flex; flex-direction: column; gap: 10px; color: #0e2a33; }
.li-modal h3 { margin: 0; font-size: 18px; display: flex; align-items: center; gap: 8px; }
.li-modal p { margin: 0; }
.li-tabs { display: flex; gap: 4px; flex-wrap: wrap; background: #f1f5f9; padding: 4px; border-radius: 12px; }
.li-tabs button { border: 0; background: none; padding: 6px 10px; border-radius: 9px; font: inherit; font-size: 13px; cursor: pointer; color: #475569; }
.li-tabs button.on { background: #fff; color: #0e2a33; font-weight: 600; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
.li-form { display: flex; flex-direction: column; gap: 10px; }
.li-form textarea { font-family: inherit; line-height: 1.5; }
.li-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
.li-warn { color: #b45309; }
.li-danger { background: #dc2626 !important; border-color: #dc2626 !important; }
.li-foot { justify-content: flex-end; }
.li-person { display: flex; flex-direction: column; gap: 10px; }
.li-person h4 { margin: 8px 0 0; font-size: 14px; }
.li-status { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 13px; }
.li-chip { border-radius: 99px; padding: 3px 10px; font-size: 12px; font-weight: 600; background: #e0f2fe; color: #075985; }
.li-chip.s-todo { background: #f1f5f9; color: #334155; } .li-chip.s-request_sent { background: #ede9fe; color: #5b21b6; } .li-chip.s-connected { background: #dbeafe; color: #1e40af; }
.li-chip.s-message_sent { background: #e0f2fe; color: #075985; } .li-chip.s-followup { background: #fef3c7; color: #92400e; } .li-chip.s-replied { background: #dcfce7; color: #166534; } .li-chip.s-closed { background: #f3f4f6; color: #6b7280; }
.li-due { color: #b45309; font-weight: 600; } .li-late { color: #dc2626; font-weight: 600; }
.li-msg { white-space: pre-wrap; font-family: inherit; font-size: 13px; line-height: 1.5; background: #f8fafc; border: 1px solid rgba(148,163,184,.3); border-radius: 12px; padding: 10px 12px; margin: 0; color: #334155; }
.li-hist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.li-hist li { border-left: 3px solid #bae6fd; padding: 2px 0 2px 10px; font-size: 13px; }
.li-hist small { color: #64748b; }
.li-hist p { margin: 3px 0 0; white-space: pre-wrap; color: #334155; }
.li-settings { display: flex; flex-direction: column; gap: 10px; }
.li-settings h3 { margin: 6px 0 0; font-size: 15px; }
.li-settings textarea { font-family: inherit; line-height: 1.5; }
.li-name { background: none; border: 0; padding: 0; text-align: left; cursor: pointer; font: inherit; display: flex; flex-direction: column; gap: 2px; color: #0e2a33; }
.li-name small { color: #64748b; font-size: 12px; }
`;
