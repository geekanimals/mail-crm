'use client';
// Work-from-home check-in / check-out (employee portal): live location, the laptop, a selfie, today's plan and the
// end-of-day report. Nothing is blocked: what cannot be checked is flagged for HR, and the employee can explain a flag.
import { useCallback, useEffect, useRef, useState } from 'react';
import { LuActivity, LuBell, LuCamera, LuCoffee, LuMapPin, LuPause, LuPlay, LuRefreshCw } from 'react-icons/lu';
import { API_URL, api, getToken, notify } from '@/lib/api';
import { reportProblem } from '@/components/ReportErrors';
import { uploadFile } from '@/lib/hr';

/** this laptop / browser: an id kept in the browser (registered on the first check-in) */
export function device() {
  let id = '';
  try {
    id = localStorage.getItem('geek_device') || '';
    if (!/^[a-z0-9-]{8,64}$/i.test(id)) {
      id = (crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`).toLowerCase();
      localStorage.setItem('geek_device', id);
    }
  } catch {
    /* private window: no id */
  }
  const ua = navigator.userAgent || '';
  const os = /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android phone' : /iPhone|iPad/.test(ua) ? 'iPhone / iPad' : /Linux/.test(ua) ? 'Linux' : 'Computer';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return { id, label: `${os} · ${br}` };
}

/** live location -> { loc: { lat, lng, acc } } or { error } */
const askOnce = (opts) =>
  new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ loc: { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0) } }),
      (e) => resolve({ code: e.code }),
      opts
    );
  });

// a blocked camera / location / activity check is not a software bug: HR's portal gets a note with how to fix it,
// and the note closes by itself once it works again on this computer (told once per 30 min per kind)
function setupProblem(kind, detail) {
  try {
    const k = `geek-setup-${kind}`;
    const last = Number(localStorage.getItem(k) || 0);
    if (Date.now() - last < 30 * 60000) return;
    localStorage.setItem(k, String(Date.now()));
  } catch {
    /* private mode */
  }
  api('/api/me/blocked', { method: 'POST', body: { kind, detail } }).catch(() => {});
}
function setupOk(kind) {
  try {
    const k = `geek-setup-${kind}`;
    if (!localStorage.getItem(k)) return; // nothing was told for this one
    localStorage.removeItem(k);
  } catch {
    return;
  }
  api('/api/me/blocked', { method: 'POST', body: { kind, ok: true } }).catch(() => {});
}
// location switched off for the browser in the computer's own settings (Chrome then refuses without asking)
const OS_LOCATION = 'If you clicked Allow and still see this, location is switched off for Chrome on this computer — Windows: Settings › Privacy & security › Location (turn on, and "Let desktop apps access your location"); Mac: System Settings › Privacy & Security › Location Services › Google Chrome on';

export async function liveLocation() {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return { error: 'this browser has no location' };
  let perm = '';
  try {
    perm = (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch {
    /* not supported */
  }
  if (perm === 'denied') {
    setupProblem('location', 'blocked for the site in Chrome');
    return { error: 'location is blocked for this site — click the icon at the left of the address bar, set Location to Allow, then Try again' };
  }
  // precise first; laptops without GPS can be slow, so then a quicker Wi-Fi based one
  let r = await askOnce({ enableHighAccuracy: true, timeout: perm === 'prompt' ? 60000 : 15000, maximumAge: 0 });
  if (r.code === 3 || r.code === 2) r = await askOnce({ enableHighAccuracy: false, timeout: 20000, maximumAge: 120000 });
  if (r.loc) {
    setupOk('location');
    return r;
  }
  const out = (e, why) => (setupProblem('location', why), { error: e });
  if (r.code === 1) {
    let now = perm;
    try {
      now = (await navigator.permissions.query({ name: 'geolocation' })).state;
    } catch {
      /* not supported */
    }
    if (now === 'denied') return out('location was blocked — click the icon at the left of the address bar, set Location to Allow, then Try again', 'blocked for the site in Chrome');
    // still "ask" after a refusal: the popup was closed, or the computer itself has location off for Chrome
    return out(`location was not allowed. Click Try again and choose Allow on the popup. ${OS_LOCATION}`, 'refused without a choice — popup closed, or location off for Chrome in the computer settings');
  }
  if (perm === 'prompt') return out('the browser is waiting for you to allow location — click Allow on its popup (or the icon at the left of the address bar)', 'Chrome is still waiting for Allow');
  return out(r.code === 3 ? `location took too long. ${OS_LOCATION}` : 'location not available', r.code === 3 ? 'took too long (location services off?)' : 'not available');
}

function LocationLine({ state, onRetry }) {
  if (!state) return <p className="wp-line"><LuMapPin /> Getting your live location… if the browser asks, click <b>Allow</b>.</p>;
  if (state.error) return <p className="wp-line bad"><LuMapPin /> No location: {state.error}. <button type="button" className="em-link" onClick={onRetry}>Try again</button> · You can still go on — HR will see it.</p>;
  return <p className="wp-line ok"><LuMapPin /> Live location taken (within about {state.loc.acc || '?'} m) <button type="button" className="em-link" onClick={onRetry}><LuRefreshCw /> again</button></p>;
}

// face check for selfies: a small face-detection model served from our own site (/face), loaded once on first use
let faceLib = null;
function loadFace() {
  if (!faceLib) {
    faceLib = (async () => {
      const fa = await new Function('u', 'return import(u)')('/face/face-api.esm.js'); // a plain browser module, not bundled
      await fa.nets.tinyFaceDetector.loadFromUri('/face');
      return fa;
    })().catch((e) => {
      faceLib = null;
      throw e;
    });
  }
  return faceLib;
}
/** true: a face is in the picture · false: none · null: the check could not run (the photo is then accepted) */
async function hasFace(canvas) {
  try {
    const fa = await loadFace();
    const found = await fa.detectAllFaces(canvas, new fa.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.45 }));
    return found.length > 0;
  } catch (e) {
    reportProblem('work-tracking', `Face check could not run: ${e?.message || e}`, { step: 'face check' });
    return null;
  }
}

/** webcam selfie -> uploaded file id (onChange(id, { noFace }) — noFace: sent anyway after the face check failed twice) */
function Selfie({ value, onChange }) {
  const video = useRef(null);
  const [on, setOn] = useState(false);
  const [err, setErr] = useState('');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [noFaceTries, setNoFaceTries] = useState(0);
  const lastShot = useRef(null);
  const stream = useRef(null);
  const stop = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setOn(false);
  };
  useEffect(() => stop, []);
  const start = async () => {
    setErr('');
    setStarting(true);
    loadFace().catch(() => {}); // get the face check ready while the camera starts
    try {
      // a camera that another app or tab is holding never answers: give up after 12 seconds with a clear message
      stream.current = await Promise.race([
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640 }, audio: false }),
        new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('busy'), { name: 'Timeout' })), 12000)),
      ]);
      setStarting(false);
      setOn(true);
      setupOk('camera');
      setTimeout(() => {
        if (video.current) {
          video.current.srcObject = stream.current;
          video.current.play().catch(() => {});
        }
      }, 50);
    } catch (e) {
      setStarting(false);
      const dismissed = e?.name === 'NotAllowedError' && /dismiss/i.test(e?.message || '');
      const known = ['Timeout', 'NotReadableError', 'NotFoundError', 'NotAllowedError', 'SecurityError'].includes(e?.name);
      // the person's own camera settings → HR's note (closes itself when the camera works); anything else is a software problem
      if (dismissed) {
        /* they just closed the question — nothing to tell anyone, the message below says what to do */
      } else if (known) setupProblem('camera', e?.name === 'Timeout' || e?.name === 'NotReadableError' ? 'camera busy — another app is using it' : e?.name === 'NotFoundError' ? 'no camera found' : 'camera blocked for the site');
      else reportProblem('work-tracking', `Camera problem: ${e?.name || 'error'}${e?.message ? ` — ${e.message}` : ''}`, { step: 'open camera' });
      setErr(
        dismissed
          ? 'You closed the camera question — click Open camera again and choose Allow.'
          : e?.name === 'Timeout' || e?.name === 'NotReadableError'
            ? 'The camera is busy — close other apps or tabs using it (Zoom, Meet, FaceTime…), then try again.'
            : e?.name === 'NotFoundError'
              ? 'No camera found on this computer.'
              : 'The camera is blocked — click the icon at the left of the address bar, set Camera to Allow, then try again.'
      );
    }
  };
  const snap = async () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    setErr('');
    setBusy(true);
    const c = document.createElement('canvas');
    const w = 480;
    c.width = w;
    c.height = Math.round((v.videoHeight / v.videoWidth) * w);
    const g = c.getContext('2d');
    g.drawImage(v, 0, 0, c.width, c.height);
    // a blank / one-colour frame (camera still starting, covered, or a bad frame) is not a selfie
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    let sq = 0;
    let n = 0;
    for (let i = 0; i < px.length; i += 4 * 37) {
      const y = 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2];
      sum += y;
      sq += y * y;
      n++;
    }
    const mean = sum / n;
    if (Math.sqrt(Math.max(0, sq / n - mean * mean)) < 12 || mean < 25) {
      setBusy(false);
      setErr("The photo didn't come out (blank or one colour) — look at the camera and take it again.");
      reportProblem('work-tracking', 'Camera problem: blank / one-colour selfie frame (refused, asked to take again)', { step: 'take photo', brightness: Math.round(mean) });
      return;
    }
    // a face has to be in it (an empty chair, the ceiling or a hand is not a selfie)
    const face = await hasFace(c);
    if (face === false) {
      setBusy(false);
      lastShot.current = c;
      setNoFaceTries((n) => n + 1);
      setErr('No face found in the photo — sit in front of the camera, face it in good light, and take it again.');
      return;
    }
    await sendShot(c, false);
  };
  // upload the photo (noFace: sent anyway after the face check failed twice — HR gets a flag and looks at it)
  const sendShot = async (c, noFace) => {
    setBusy(true);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
    stop();
    try {
      const up = await uploadFile(new File([blob], `selfie-${Date.now()}.jpg`, { type: 'image/jpeg' }));
      setPreview(URL.createObjectURL(blob));
      setErr('');
      setNoFaceTries(0);
      onChange(up.id, { noFace });
    } catch (e) {
      setErr(e.message);
      reportProblem('work-tracking', `Selfie upload failed: ${e.message}`, { step: 'upload selfie' });
    }
    setBusy(false);
  };
  return (
    <div className="wp-selfie">
      {preview && value ? <img src={preview} alt="Selfie" /> : on ? <video ref={video} playsInline muted /> : <div className="wp-noface"><LuCamera /></div>}
      <div>
        {on ? <button type="button" className="pt-btn solid" disabled={busy} onClick={snap}>Take photo</button>
          : <button type="button" className="pt-btn" disabled={busy || starting} onClick={start}>{starting ? 'Starting camera…' : value ? 'Take again' : 'Open camera'}</button>}
        {busy && <small className="pt-muted"> Saving…</small>}
        {err && <p className="wp-line bad">{err}</p>}
        {on && noFaceTries >= 2 && lastShot.current && !busy && (
          <button type="button" className="em-link wp-anyway" onClick={() => sendShot(lastShot.current, true)}>The face is in the photo — send it anyway (HR checks it)</button>
        )}
        {!value && !on && !err && <p className="pt-muted">A selfie is needed with every check-in.</p>}
      </div>
    </div>
  );
}

/** the check-in form: usual place or another place, today's tasks, selfie, live location */
const dayShort = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const carryText = (carry) => carry.map((x) => x.text).join('\n');
/** "2 unfinished tasks from Fri, 1 Jan are added below — remove any you don't need" */
function CarryNote({ carry }) {
  if (!carry?.length) return null;
  const days = [...new Set(carry.map((x) => x.from))];
  return <small className="wp-carry">{carry.length} unfinished task{carry.length > 1 ? 's' : ''} from {days.length === 1 ? dayShort(days[0]) : 'earlier days'} {carry.length > 1 ? 'are' : 'is'} added below — remove any you don&apos;t need.</small>;
}

export function CheckIn({ workPlace, onDone, onCancel, carry = [] }) {
  const [usual, setUsual] = useState(workPlace?.lat ? true : null);
  const [place, setPlace] = useState('');
  const [reason, setReason] = useState('');
  const [plan, setPlan] = useState(() => carryText(carry));
  const [selfie, setSelfie] = useState('');
  const [noFace, setNoFace] = useState(false);
  const [where, setWhere] = useState(null);
  const [busy, setBusy] = useState(false);
  const locate = () => {
    setWhere(null);
    liveLocation().then(setWhere);
  };
  useEffect(locate, []);
  const send = async (e) => {
    e.preventDefault();
    if (usual === null) return notify('Choose where you are working from today', 'error');
    setBusy(true);
    try {
      const d = device();
      await api('/api/me/check-in', { method: 'POST', body: { usual, place, reason, plan, selfie, noFace, loc: where?.loc || null, locError: where?.error || '', device: d.id, deviceLabel: d.label } });
      notify('Checked in ✓');
      window.dispatchEvent(new Event('geek-attendance'));
      onDone();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <form className="wp-in" onSubmit={send}>
      <div className="wp-in-head"><b>Check in</b><button type="button" className="wp-x" onClick={onCancel} aria-label="Cancel">×</button></div>
      <div className="wp-step">
        <span className="wp-n">1</span>
        <div>
          <b>Where are you working from today?</b>
          {workPlace?.label && <small>Usual: {workPlace.label}{workPlace.status !== 'approved' ? ' (waiting for HR approval)' : ''}</small>}
          <div className="em-row">
            <button type="button" className={`pt-btn ${usual === true ? 'solid' : ''}`} onClick={() => setUsual(true)}>Usual location</button>
            <button type="button" className={`pt-btn ${usual === false ? 'solid' : ''}`} onClick={() => setUsual(false)}>Another place</button>
          </div>
          {usual === false && (
            <div className="wp-two">
              <label>Where are you today?<input required value={place} onChange={(e) => setPlace(e.target.value)} placeholder="e.g. Café, Indiranagar" /></label>
              <label>Why?<input required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. power cut at home" /></label>
            </div>
          )}
        </div>
      </div>
      <div className="wp-step">
        <span className="wp-n">2</span>
        <div>
          <b>Today&apos;s tasks</b>
          <small>One per line. You can also add them within 1 hour after check-in.</small>
          <CarryNote carry={carry} />
          <textarea rows={Math.min(12, Math.max(4, plan.split('\n').length + 1))} value={plan} onChange={(e) => setPlan(e.target.value)} placeholder={'1. …\n2. …\n3. …'} />
        </div>
      </div>
      <div className="wp-step">
        <span className="wp-n">3</span>
        <div>
          <b>Selfie</b>
          <Selfie value={selfie} onChange={(id, m) => (setSelfie(id), setNoFace(!!m?.noFace))} />
        </div>
      </div>
      <div className="wp-in-foot">
        <LocationLine state={where} onRetry={locate} />
        <div className="em-row">
          <button className="pt-btn solid" disabled={busy || !where}>{busy ? 'Checking in…' : 'Check in'}</button>
          <button type="button" className="pt-btn" onClick={onCancel}>Cancel</button>
        </div>
        <small>Your live location, internet, laptop and selfie are saved with the check-in, as the work-from-home policy says. Location is checked only between check-in and check-out.</small>
      </div>
    </form>
  );
}

/** the check-out form: end-of-day report + live location */
export function CheckOut({ again, onDone, onCancel, report: before = '', plan = '', items = [] }) {
  const [report, setReport] = useState(before);
  // each of today's tasks: Done / Not done (with a reason) — all must be marked to check out
  const [marks, setMarks] = useState(() => items.map((x) => ({ done: x.done ?? null, note: x.note || '' })));
  const mark = (i, v) => setMarks((m) => m.map((x, j) => (j === i ? { ...x, ...v } : x)));
  const unmarked = marks.filter((x) => x.done !== true && x.done !== false).length;
  const [where, setWhere] = useState(null);
  const [busy, setBusy] = useState(false);
  const locate = () => {
    setWhere(null);
    liveLocation().then(setWhere);
  };
  useEffect(locate, []);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const d = device();
      await api('/api/me/check-out', { method: 'POST', body: { report, items: marks, loc: where?.loc || null, locError: where?.error || '', device: d.id, deviceLabel: d.label } });
      notify('Checked out ✓');
      window.dispatchEvent(new Event('geek-attendance'));
      onDone();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <form className="wp-in" onSubmit={send}>
      <div className="wp-in-head"><b>{again ? 'Check out again (updates the time)' : 'Check out'}</b><button type="button" className="wp-x" onClick={onCancel} aria-label="Cancel">×</button></div>
      {items.length > 0 && (
        <div className="wp-step">
          <span className="wp-n">1</span>
          <div>
            <b>Mark today&apos;s tasks</b>
            <small>Done or Not done for each one{unmarked ? ` · ${unmarked} left to mark` : ' · all marked'}</small>
            <ul className="wp-marks">
              {items.map((x, i) => (
                <li key={i} className={marks[i].done === true ? 'is-done' : marks[i].done === false ? 'is-not' : ''}>
                  <span className="wp-mark-text">{x.text}</span>
                  <span className="wp-seg">
                    <button type="button" className={marks[i].done === true ? 'on' : ''} onClick={() => mark(i, { done: true, note: '' })}>Done</button>
                    <button type="button" className={marks[i].done === false ? 'on not' : ''} onClick={() => mark(i, { done: false })}>Not done</button>
                  </span>
                  {marks[i].done === false && <input className="wp-mark-why" value={marks[i].note} maxLength={300} onChange={(e) => mark(i, { note: e.target.value })} placeholder="Why not done? (optional)" />}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="wp-step">
        <span className="wp-n">{items.length ? 2 : 1}</span>
        <div>
          <b>What did you get done today?</b>
          <small>Tasks finished, links, and what is still pending.</small>
          {plan && !items.length && <div className="wp-planref"><span>Your tasks for today</span><p>{plan}</p></div>}
          <textarea required rows={5} value={report} onChange={(e) => setReport(e.target.value)} placeholder={'Done: …\nPending: …'} />
        </div>
      </div>
      <div className="wp-in-foot">
        <LocationLine state={where} onRetry={locate} />
        <div className="em-row">
          <button className="pt-btn solid" disabled={busy || !where || unmarked > 0} title={unmarked ? "Mark each of today's tasks first" : ''}>{busy ? 'Checking out…' : 'Check out'}</button>
          <button type="button" className="pt-btn" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </form>
  );
}

/** the usual work location: saved once by the employee, approved by HR */
export function WorkPlace({ place, onSaved }) {
  const [open, setOpen] = useState(false);
  const [label] = useState(place?.label || '');
  const [where, setWhere] = useState(null);
  const [busy, setBusy] = useState(false);
  const [addr, setAddr] = useState('');
  const locate = () => {
    setWhere(null);
    setAddr('');
    setTyping(false);
    setFound(null);
    setPick(null);
    liveLocation().then((w) => {
      setWhere(w);
      if (!w.loc) return;
      api('/api/me/address', { method: 'POST', body: { loc: w.loc } })
        .then(async (r) => {
          if (r.address) return setAddr(r.address);
          // the server could not find it: ask a free address service from the browser
          const j = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${w.loc.lat}&longitude=${w.loc.lng}&localityLanguage=en`).then((x) => x.json());
          setAddr([...new Set([j.locality, j.city, j.principalSubdivision, j.postcode].filter(Boolean))].join(', ') || `${w.loc.lat.toFixed(5)}, ${w.loc.lng.toFixed(5)}`);
        })
        .catch(() => setAddr(`${w.loc.lat.toFixed(5)}, ${w.loc.lng.toFixed(5)}`));
    });
  };
  // a computer without GPS guesses its place from the network (often km away): then the address can be typed and picked on the map
  const rough = where && (!where.loc || (where.loc.acc || 0) > 500);
  const [typing, setTyping] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [pick, setPick] = useState(null);
  const [finding, setFinding] = useState(false);
  const typedOn = typing || rough;
  const find = async () => {
    setFound(null);
    setPick(null);
    try {
      setFinding(true);
      const r = await api('/api/me/find-address', { method: 'POST', body: { q } });
      setFound(r.results || []);
      if (r.results?.length === 1) setPick(r.results[0]);
    } catch (err) {
      notify(err.message, 'error');
    }
    setFinding(false);
  };
  const save = async (e) => {
    e.preventDefault();
    if (typedOn && pick) {
      setBusy(true);
      try {
        await api('/api/me/work-place', { method: 'PUT', body: { typed: true, label: q.trim() || pick.label, loc: { lat: pick.lat, lng: pick.lng, acc: 0 }, liveAcc: where?.loc?.acc || null } });
        notify('Saved — HR will approve it');
        setOpen(false);
        onSaved();
      } catch (err) {
        notify(err.message, 'error');
      }
      setBusy(false);
      return;
    }
    if (!where?.loc) return notify('Allow location first', 'error');
    setBusy(true);
    try {
      await api('/api/me/work-place', { method: 'PUT', body: { label: addr || label, loc: where.loc } });
      notify('Saved — HR will approve it');
      setOpen(false);
      onSaved();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  if (place?.status === 'approved' && !open) return null;
  return (
    <section className="pt-card wp-place">
      <div className="em-row em-between">
        <div>
          <h2><LuMapPin /> Your usual work location</h2>
          <p className="pt-muted">
            {!place?.lat ? 'Save it once from where you usually work (home). Check-ins are compared with it.'
              : place.status === 'approved' ? `Approved: ${place.label}` : `Saved: ${place.label} — waiting for HR approval.`}
          </p>
        </div>
        {!open && <button className="pt-btn solid" onClick={() => (setOpen(true), locate())}>{place?.lat ? 'Change' : 'Save it now'}</button>}
      </div>
      {open && (
        <form className="em-form" onSubmit={save}>
          <div className="em-wide"><LocationLine state={where} onRetry={locate} /></div>
          {where?.loc && !typedOn && (
            <div className="em-wide wp-addr">
              <span>Address from your live location</span>
              <b>{addr || 'Finding the address…'}</b>
              <a href={`https://www.google.com/maps?q=${where.loc.lat},${where.loc.lng}`} target="_blank" rel="noreferrer">See it on the map</a>
            </div>
          )}
          {rough && (
            <p className="wp-line bad em-wide">
              {where.loc ? `This computer could only find your place roughly (about ${(where.loc.acc / 1000).toFixed(where.loc.acc >= 10000 ? 0 : 1)} km off) — it has no GPS.` : 'Your live location could not be found.'} Type your full address below instead.
            </p>
          )}
          {typedOn && (
            <div className="em-wide wp-typed">
              <label>Your full address (house / building, area, city, PIN code)
                <div className="em-row">
                  <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), find())} placeholder="e.g. B-12, Kidwai Nagar East, New Delhi 110023" />
                  <button type="button" className="pt-btn" disabled={finding || q.trim().length < 5} onClick={find}>{finding ? 'Searching…' : 'Find on map'}</button>
                </div>
              </label>
              {found && !found.length && <p className="wp-line bad">Not found on the map — check the area name and PIN code, or type a nearby landmark (e.g. a school or market).</p>}
              {found?.length > 0 && (
                <div className="wp-found">
                  <small>{found.some((r) => r.near) ? 'The exact house / flat number is not on the map — pick the nearest match. Your address is saved exactly as you typed it.' : 'Pick the right one:'}</small>
                  {found.map((r, i) => (
                    <label key={i} className={pick === r ? 'on' : ''}>
                      <input type="radio" name="wp-pick" checked={pick === r} onChange={() => setPick(r)} />
                      <span>{r.label}</span>
                      <a href={`https://www.google.com/maps?q=${r.lat},${r.lng}`} target="_blank" rel="noreferrer">map</a>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
          {!rough && where?.loc && !typing && <button type="button" className="em-link em-wide wp-typelink" onClick={() => setTyping(true)}>Wrong place? Type the address instead</button>}
          {!typedOn && <p className="pt-muted em-wide">Save this only while you are at that place — your live location now is what gets saved.</p>}
          {typedOn && <p className="pt-muted em-wide">HR sees that the address was typed and checks it before approving.</p>}
          <div className="em-row em-wide"><button className="pt-btn solid" disabled={busy || (typedOn ? !pick : !where?.loc)}>Save</button><button type="button" className="pt-btn" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      )}
    </section>
  );
}

/** today's tasks, with Edit until check-out (HR sees when they were edited) */
export function PlanBox({ plan, items = [], editedAt, canEdit, onSaved }) {
  const [list, setList] = useState(items);
  const tickIt = async (i, done) => {
    const before = list;
    setList((l) => l.map((x, j) => (j === i ? { ...x, done } : x)));
    try {
      const r = await api('/api/me/plan/tick', { method: 'POST', body: { i, done } });
      setList(r.planItems);
    } catch (err) {
      setList(before);
      notify(err.message, 'error');
    }
  };
  const doneCount = list.filter((x) => x.done === true).length;
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState(plan);
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/me/plan', { method: 'POST', body: { plan: text } });
      notify("Today's tasks updated");
      setEdit(false);
      onSaved();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  if (edit) {
    return (
      <form className="wp-plan" onSubmit={save}>
        <b>Edit today&apos;s tasks</b>
        <textarea required rows={Math.min(12, Math.max(4, text.split('\n').length + 1))} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="em-row">
          <button className="pt-btn solid" disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="pt-btn" onClick={() => (setEdit(false), setText(plan))}>Cancel</button>
        </div>
      </form>
    );
  }
  return (
    <div className="em-plan wp-planbox">
      <div className="em-row em-between">
        <b>Today&apos;s tasks{list.length ? <small> · {doneCount} of {list.length} done</small> : null}{editedAt ? <small> · edited {new Date(editedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</small> : null}</b>
        {canEdit && <button type="button" className="pt-btn sm" onClick={() => (setText(plan), setEdit(true))}>Edit</button>}
      </div>
      {list.length ? (
        <ul className="wp-ticks">
          {list.map((x, i) => (
            <li key={i} className={x.done === true ? 'is-done' : x.done === false ? 'is-not' : ''}>
              <label>
                <input type="checkbox" checked={x.done === true} disabled={!canEdit} onChange={(e) => tickIt(i, e.target.checked ? true : null)} />
                <span>{x.text}{x.from && <em className="wp-from">from {dayShort(x.from)}</em>}</span>
              </label>
              {x.done === false && <small>Not done{x.note ? ` — ${x.note}` : ''}</small>}
            </li>
          ))}
        </ul>
      ) : <p>{plan}</p>}
    </div>
  );
}

/** today's tasks, when they were not written at check-in: allowed within 1 hour (later is saved too, HR sees it was late) */
export function AddPlan({ by, onSaved, carry = [] }) {
  const [plan, setPlan] = useState(() => carryText(carry));
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);
  const left = Math.round((new Date(by).getTime() - Date.now()) / 60000);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/me/plan', { method: 'POST', body: { plan } });
      notify("Today's tasks saved");
      onSaved();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <form className="wp-plan" onSubmit={save}>
      <b>Add today&apos;s tasks</b>
      <small className={left <= 0 ? 'late' : ''}>{left > 0 ? `${left} min left (within 1 hour of check-in)` : 'The 1 hour is over — add them now; HR sees they were late'}</small>
      <CarryNote carry={carry} />
      <textarea required rows={Math.min(12, Math.max(3, plan.split('\n').length + 1))} value={plan} onChange={(e) => setPlan(e.target.value)} placeholder={'1. …\n2. …\n3. …'} />
      <button className="pt-btn solid" disabled={busy || !plan.trim()}>{busy ? 'Saving…' : 'Save tasks'}</button>
    </form>
  );
}

/** checked out by mistake: ask HR to start the day again (the check-out is removed when they approve) */
export function ResumeAsk({ request, onDone }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (request?.status === 'pending' && request.resume) return <p className="wp-resume wait">Asked HR to start your day again — tracking starts as soon as they approve.</p>;
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/me/attendance/resume', { method: 'POST', body: { note } });
      notify('Sent to HR');
      setOpen(false);
      onDone();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return open ? (
    <form className="wp-resume em-row" onSubmit={send}>
      <input required value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why? e.g. pressed check-out by mistake, still working" />
      <button className="pt-btn solid" disabled={busy}>Send to HR</button>
      <button type="button" className="pt-btn" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  ) : (
    <p className="wp-resume"><button className="em-link" onClick={() => setOpen(true)}>Checked out by mistake? Ask HR to start again</button></p>
  );
}

const FLAG_STATUS = { open: 'Explain', explained: 'Explained — waiting for HR', accepted: 'Accepted by HR', rejected: 'Not accepted by HR' };
/** today's flags, with a box to explain each */
export function MyFlags({ attendanceId, flags, day, request, onChanged }) {
  const [open, setOpen] = useState('');
  const [why, setWhy] = useState('');
  const [fix, setFix] = useState(null); // late check-in by mistake: { checkIn, note }
  const askFix = async (e) => {
    e.preventDefault();
    try {
      await api('/api/me/attendance/request', { method: 'POST', body: { day, checkIn: fix.checkIn, note: fix.note, kind: 'late' } });
      notify('Sent to HR — the time is fixed when they approve');
      setFix(null);
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  if (!flags?.length) return null;
  const send = async (f) => {
    try {
      await api(`/api/me/attendance/${attendanceId}/flags/${f._id}`, { method: 'POST', body: { why } });
      notify('Sent to HR');
      setOpen('');
      setWhy('');
      onChanged();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  // needs-action first (open), then waiting for HR, then decided — newest first inside each
  const order = { open: 0, explained: 1, rejected: 2, accepted: 3 };
  const list = [...flags].sort((x, y) => (order[x.status] ?? 9) - (order[y.status] ?? 9) || new Date(y.at) - new Date(x.at));
  const toExplain = flags.filter((f) => f.status === 'open').length;
  return (
    <div className="wp-flagbox">
      <div className="wp-flaghead">
        <b>Flags ({flags.length})</b>
        <small>{toExplain ? `${toExplain} to explain` : 'Nothing to explain'}</small>
      </div>
      <div className="wp-flags">
      {list.map((f) => (
        <div key={f._id} className={`wp-flag ${f.status}`}>
          <span>{f.text}</span>
          <span className="wp-flagact">
            {f.code === 'late' && ['open', 'explained'].includes(f.status) && !fix && (request?.status === 'pending' && request.kind !== 'resume'
              ? <small>Time fix asked — waiting for HR</small>
              : <button className="em-link" onClick={() => setFix({ checkIn: '', note: '' })}>Checked in late by mistake? Ask HR to fix the time</button>)}
            {f.status === 'open' ? <button className="em-link" onClick={() => (setOpen(f._id), setWhy(''))}>Explain</button> : <small>{FLAG_STATUS[f.status]}</small>}
          </span>
          {f.code === 'late' && fix && (
            <form className="em-row wp-fixform" onSubmit={askFix}>
              <label>Real start time<input type="time" required value={fix.checkIn} onChange={(e) => setFix({ ...fix, checkIn: e.target.value })} /></label>
              <input required value={fix.note} onChange={(e) => setFix({ ...fix, note: e.target.value })} placeholder="What happened? e.g. started at 9:55, forgot to check in" />
              <button className="pt-btn solid">Send to HR</button>
              <button type="button" className="pt-btn" onClick={() => setFix(null)}>Cancel</button>
            </form>
          )}
          {open === f._id && (
            <div className="em-row">
              <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why did this happen?" />
              <button className="pt-btn solid" disabled={!why.trim()} onClick={() => send(f)}>Send</button>
            </div>
          )}
        </div>
      ))}
      </div>
    </div>
  );
}

/* ---------------- during the day: activity reports, breaks, moves, "show your face" checks ---------------- */
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

/** the system's idle state (Chrome / Edge, after the employee allows it once): 'active' | 'idle' | 'locked' | null */
function useIdle(threshold) {
  const [state, setState] = useState(null);
  const [allowed, setAllowed] = useState(false);
  const det = useRef(null);
  const start = useCallback(async () => {
    if (!('IdleDetector' in window) || det.current) return;
    try {
      const d = new window.IdleDetector();
      d.addEventListener('change', () => setState(d.screenState === 'locked' ? 'locked' : d.userState === 'idle' ? 'idle' : 'active'));
      await d.start({ threshold: Math.max(60000, threshold * 60000) });
      det.current = d;
      setAllowed(true);
      setupOk('activity');
      setState('active');
    } catch {
      /* not allowed */
    }
  }, [threshold]);
  useEffect(() => {
    if (!('IdleDetector' in window)) return;
    navigator.permissions?.query({ name: 'idle-detection' }).then((p) => p.state === 'granted' && start()).catch(() => {});
  }, [start]);
  const ask = async () => {
    try {
      if ((await window.IdleDetector.requestPermission()) === 'granted') start();
      else {
        notify('Activity check was blocked — click the icon at the left of the address bar, set “Your device use” to Allow, then refresh the page', 'error');
        setupProblem('activity', 'blocked in Chrome');
      }
    } catch {
      notify('This browser cannot check activity — use Google Chrome', 'error');
      setupProblem('browser', navigator.userAgent.slice(0, 120));
    }
  };
  return { state, allowed, supported: typeof window !== 'undefined' && 'IdleDetector' in window, ask };
}

// one sound player for the page, started from a click (browsers block sound a page starts on its own)
let soundCtx = null;
function unlockSound() {
  try {
    soundCtx = soundCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (soundCtx.state === 'suspended') soundCtx.resume();
  } catch {
    /* no sound */
  }
}
// Chrome never pauses or throws away a tab that is playing sound (the same rule that keeps music playing in a background
// tab). The tracking tab plays one nobody can hear: 30 Hz at -54 dB, below what laptop speakers or ears pick up, but
// above Chrome's "silent" line, so Chrome treats the tab as playing and keeps it running during Meet, Sheets, Gmail.
let keepNode = null;
let keepWatch = null;
function startKeepAlive(onChange) {
  try {
    const ctx = soundCtx || new (window.AudioContext || window.webkitAudioContext)();
    soundCtx = ctx;
    if (onChange && keepWatch !== onChange) {
      if (keepWatch) ctx.removeEventListener?.('statechange', keepWatch);
      keepWatch = onChange;
      ctx.addEventListener?.('statechange', onChange);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (!keepNode) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = 30;
      g.gain.value = 0.002;
      o.connect(g).connect(ctx.destination);
      o.start();
      keepNode = { o, g };
    }
  } catch {
    /* no sound in this browser */
  }
}
function stopKeepAlive() {
  try {
    keepNode?.o.stop();
    keepNode?.o.disconnect();
    keepNode?.g.disconnect();
  } catch {
    /* already stopped */
  }
  keepNode = null;
}
const keptAlive = () => Boolean(keepNode && soundCtx?.state === 'running');

export function beep(times = 3, loud = false) {
  try {
    const ctx = soundCtx || new (window.AudioContext || window.webkitAudioContext)();
    soundCtx = ctx;
    if (ctx.state === 'suspended') ctx.resume();
    for (let i = 0; i < times; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = loud ? 'square' : 'sine';
      o.frequency.value = loud ? (i % 2 ? 1320 : 990) : 880;
      g.gain.value = loud ? 0.9 : 0.25;
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.45);
      o.stop(ctx.currentTime + i * 0.45 + 0.32);
    }
  } catch {
    /* no sound */
  }
}

const mmss = (sec) => {
  const s = Math.abs(Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** minutes worked today (pauses not counted), counted on live from the server's number; stops while paused */
function WorkedToday({ t }) {
  const [, tick] = useState(0);
  const running = !t.checkedOut && t.breakKind !== 'pause';
  useEffect(() => {
    if (!running) return undefined;
    const iv = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(iv);
  }, [running]);
  const base = t.workedMins || 0;
  const since = t.workedAt ? new Date(t.workedAt).getTime() : 0;
  // eslint-disable-next-line react-hooks/purity -- a live clock: the current time is the point
  const mins = base + (running && since ? Math.max(0, Math.floor((Date.now() - since) / 60000)) : 0);
  return <span className="wp-worked" title="Time worked today (pauses not counted)">Worked today <b>{Math.floor(mins / 60)}h {String(mins % 60).padStart(2, '0')}m</b></span>;
}

/** break time: while a break is open, a live countdown of what is left today ("Break left 12:34");
 *  5 min before the end it beeps loudly (and shows a notification); past the limit it beeps loudly every minute until the break ends */
function BreakUsed({ t, big = false, quiet = false }) {
  const [, tick] = useState(0);
  const base = t.breakUsedSec ?? t.breakUsed * 60;
  // the server's seconds, and when they came — counted on from there
  const since = useRef({ at: Date.now(), used: base, key: '' });
  const key = `${base}|${t.onBreak}`;
  if (since.current.key !== key) since.current = { at: Date.now(), used: base, key };
  const real = t.onBreak && t.breakKind !== 'travel' && t.breakKind !== 'pause'; // a pause is not break time
  useEffect(() => {
    if (!real) return undefined;
    const iv = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(iv);
  }, [real]);
  const usedSec = since.current.used + (real ? (Date.now() - since.current.at) / 1000 : 0);
  const used = Math.floor(usedSec / 60);
  const leftSec = t.breakMax * 60 - usedSec;
  const over = used - t.breakMax;
  const lastBeep = useRef(0);
  const warned = useRef(false);
  const told = useRef(false);
  useEffect(() => {
    if (!real || quiet) return; // only the tracking tab beeps (no double beeps from the portal and the CRM together)
    const note = (title, body) => {
      try {
        if (Notification?.permission === 'granted') new Notification(title, { body, requireInteraction: true });
      } catch {
        /* no notifications */
      }
    };
    // 5 minutes left: one loud warning
    if (leftSec > 0 && leftSec <= 300 && !warned.current) {
      warned.current = true;
      beep(6, true);
      note('Geek: 5 minutes of break left', `Your break ends in ${mmss(leftSec)}. Please get back to work on time.`);
    }
    // over the limit: loud beeps every minute
    if (leftSec <= 0 && Date.now() - lastBeep.current >= 60000) {
      lastBeep.current = Date.now();
      beep(8, true);
      if (!told.current) {
        told.current = true;
        note('Geek: break time is over', `Your break today is ${used} min — the limit is ${t.breakMax} min. End the break and get back to work.`);
      }
    }
  });
  const cls = leftSec <= 0 ? 'over' : leftSec <= 300 ? 'near' : '';
  if (real) {
    return (
      <span className={`wp-brktimer ${big ? 'big' : ''} ${cls}`} role="timer" aria-live="off">
        <span>{leftSec > 0 ? 'Break left' : 'Break over by'}</span>
        <b>{mmss(leftSec)}</b>
        <small>{leftSec > 0 ? '' : 'HR is told · '}{used} of {t.breakMax} min used today</small>
      </span>
    );
  }
  return (
    <small className={`wp-brkused ${over > 0 ? 'over' : over > -5 ? 'near' : ''}`}>
      Break used <b>{used}</b> of {t.breakMax} min{over > 0 ? ` — ${over} min over, HR is told` : ''}
    </small>
  );
}

function alertMe(title, body) {
  try {
    if (Notification?.permission === 'granted') new Notification(title, { body, requireInteraction: true });
  } catch {
    /* no notifications */
  }
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    o.frequency.value = 880;
    o.connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.4);
  } catch {
    /* no sound */
  }
}

/** a "show your face" check: selfie + live location, within a few minutes */
function PresenceCheck({ check, answerIn, onDone }) {
  const [selfie, setSelfie] = useState('');
  const [noFace, setNoFace] = useState(false);
  const [busy, setBusy] = useState(false);
  const left = Math.max(0, Math.round((new Date(check.ask).getTime() + answerIn * 60000 - Date.now()) / 1000));
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  // time over: close a few seconds later (the next look at the server no longer shows this check)
  useEffect(() => {
    if (left > 0 || busy) return undefined;
    const t = setTimeout(onDone, 8000);
    return () => clearTimeout(t);
  }, [left === 0, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    setBusy(true);
    const where = await liveLocation();
    try {
      await api('/api/me/presence', { method: 'POST', body: { check: check._id, selfie, noFace, loc: where.loc || null } });
      notify('Thanks ✓');
      onDone();
    } catch (e) {
      notify(e.message, 'error');
    }
    setBusy(false);
  };
  return (
    <div className="wp-modal">
      <div className="pt-card">
        <h2><LuCamera /> Show your face</h2>
        <p className="pt-muted">{check.by === 'manager' ? 'Your manager asked for a quick check.' : check.by === 'auto' ? (check.why === 'back' ? 'Welcome back — a quick check.' : 'You seemed away for a while — a quick check.') : 'A random check.'} Take a selfie — {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left.</p>
        <Selfie value={selfie} onChange={(id, m) => (setSelfie(id), setNoFace(!!m?.noFace))} />
        {left === 0 && !busy && <p className="wp-line bad">The time to answer is over — HR will see it as missed.</p>}
        <div className="em-row" style={{ marginTop: 14 }}><button className="pt-btn solid" disabled={!selfie || busy || left === 0} onClick={send}>{busy ? 'Sending…' : 'Send'}</button></div>
      </div>
    </div>
  );
}

/** Chrome paused / threw away this tab while it was in the background: the time could not count — the one-time fix */
function PausedFix({ info, onClose }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText('chrome://settings/performance');
      setCopied(true);
    } catch {
      /* no clipboard */
    }
  };
  return (
    <div className="wp-modal">
      <div className="pt-card wp-paused">
        <h2>Chrome paused your portal{info.mins ? ` for ${info.mins} min` : ''}</h2>
        <p className="pt-muted">It was in the background, so Chrome put it to sleep to save memory or battery — that time can’t count as work. Fix it once (2 minutes):</p>
        <ol>
          <li>Paste <b>chrome://settings/performance</b> in the address bar and press Enter <button type="button" className="em-link" onClick={copy}>{copied ? 'Copied ✓' : 'Copy'}</button></li>
          <li>Under <b>Always keep these sites active</b>, click <b>Add</b>, type <b>crm.geekcreativeagency.com</b>, click Add</li>
          <li>If <b>Energy Saver</b> is on, turn it off</li>
        </ol>
        <div className="em-row" style={{ marginTop: 6 }}><button className="pt-btn solid" onClick={onClose}>Done</button></div>
      </div>
    </div>
  );
}

/** after a long time away: was it a break, or work away from the laptop? */
function AwayAsk({ from, to, onDone }) {
  const [kind, setKind] = useState('break');
  const [note, setNote] = useState('');
  const mins = Math.round((to - from) / 60000);
  const send = async () => {
    try {
      await api('/api/me/away', { method: 'POST', body: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), kind, note } });
      onDone();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  return (
    <div className="wp-modal">
      <div className="pt-card">
        <h2>You were away {fmtMin(mins)}</h2>
        <p className="pt-muted">What was it? (HR sees your answer)</p>
        <div className="em-row">
          <button className={`pt-btn ${kind === 'break' ? 'solid' : ''}`} onClick={() => setKind('break')}>A break</button>
          <button className={`pt-btn ${kind === 'work' ? 'solid' : ''}`} onClick={() => setKind('work')}>Work away from the laptop</button>
        </div>
        {kind === 'work' && <input style={{ marginTop: 12, width: '100%' }} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. call with a client, meeting" />}
        <div className="em-row" style={{ marginTop: 14 }}><button className="pt-btn solid" disabled={kind === 'work' && !note.trim()} onClick={send}>Save</button></div>
      </div>
    </div>
  );
}

/** moving to another place: the travel is a break; at the new place its live location becomes today's work location */
function MoveForm({ travelling, onDone, onCancel }) {
  const [place, setPlace] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // two ways: the place is found from the live location (on open, or "Detect again"), or typed by hand
  const [found, setFound] = useState({ state: 'idle', text: '' }); // idle | looking | ok | fail
  const typed = useRef(false);
  const detect = useCallback(async (force = false) => {
    setFound({ state: 'looking', text: '' });
    const where = await liveLocation();
    if (!where.loc) return setFound({ state: 'fail', text: where.error || 'Location not available — type the place instead' });
    let address = '';
    try {
      address = (await api('/api/me/address', { method: 'POST', body: { loc: where.loc } })).address || '';
    } catch {
      /* no address: the point is still used */
    }
    const label = address || `${where.loc.lat.toFixed(5)}, ${where.loc.lng.toFixed(5)}`;
    if (force || !typed.current) setPlace(label.slice(0, 200));
    setFound({ state: 'ok', text: `${label}${where.loc.acc ? ` (within about ${where.loc.acc > 1000 ? `${(where.loc.acc / 1000).toFixed(1)} km` : `${where.loc.acc} m`})` : ''}` });
  }, []);
  useEffect(() => {
    detect();
  }, [detect]);
  const arrive = async (e) => {
    e.preventDefault();
    setBusy(true);
    const where = await liveLocation();
    try {
      await api('/api/me/move', { method: 'POST', body: { phase: 'arrive', place, reason, loc: where.loc || null } });
      notify('New work location saved');
      onDone();
    } catch (err) {
      notify(err.message, 'error');
    }
    setBusy(false);
  };
  return (
    <form className="pt-card em-form wp-form" onSubmit={arrive}>
      <h2 className="em-wide"><LuMapPin /> {travelling ? 'Reached the new place?' : 'Change work location'}</h2>
      {!travelling && <p className="pt-muted em-wide">Leaving now? Press “I’m leaving” — the travel time counts as a break. When you reach, fill this in.</p>}
      <label>New place
        <input required value={place} onChange={(e) => { typed.current = true; setPlace(e.target.value); }} placeholder={found.state === 'looking' ? 'Finding your location…' : 'e.g. Co-working, Koramangala'} />
        <span className="wp-found">
          {found.state === 'looking' ? 'Finding your location…' : found.state === 'ok' ? <>📍 Found from your location — change it if needed.</> : found.state === 'fail' ? found.text : ''}
          {found.state !== 'looking' && <button type="button" className="wp-linkbtn" onClick={() => detect(true)}>{found.state === 'ok' ? 'Detect again' : 'Use my current location'}</button>}
        </span>
      </label>
      <label>Why did you move?<input required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. internet down at home" /></label>
      <div className="em-row em-wide">
        <button className="pt-btn solid" disabled={busy}>{busy ? 'Saving…' : 'I’m at the new place'}</button>
        {!travelling && <button type="button" className="pt-btn" onClick={async () => { await api('/api/me/move', { method: 'POST', body: { phase: 'start' } }).catch((e) => notify(e.message, 'error')); onDone(); }}>I’m leaving now</button>}
        <button type="button" className="pt-btn" onClick={onCancel}>Close</button>
      </div>
    </form>
  );
}

/**
 * runs on every portal page while checked in: reports activity every few minutes (and the live location every 15),
 * shows the "show your face" checks, asks about long time away, breaks and moves
 */
// the portal version: the server compares it, so HR sees "old portal — refresh needed" for a tab left open over an update
const PORTAL_V = '2026-12-31';
export function Tracker({ compact = false }) {
  const [t, setT] = useState(null);
  const [moving, setMoving] = useState(false);
  const [awayAsk, setAwayAsk] = useState(null);
  const idle = useIdle(10); // 'idle' after 10 minutes without keyboard / mouse anywhere on the computer (reading or a call is not idle)
  const idleSince = useRef(null);
  const lastLoc = useRef(0);
  const alerted = useRef('');
  const live = t?.checkedIn && !t.checkedOut;
  // one tab reports for all the open Geek tabs (portal, CRM, Insights): it holds a browser lock the others wait for.
  // Chrome does not freeze a background tab whose lock another tab is waiting for (Energy Saver), and if that tab is
  // closed or thrown away the next open tab gets the lock and reports at once.
  const [leader, setLeader] = useState(() => typeof navigator === 'undefined' || !navigator.locks);
  useEffect(() => {
    if (!navigator.locks) return undefined;
    let release = null;
    let gone = false;
    const ctl = new AbortController();
    navigator.locks
      .request('geek-tracker', { signal: ctl.signal }, () => new Promise((res) => {
        if (gone) return res();
        release = res;
        setLeader(true);
      }))
      .catch(() => {});
    return () => {
      gone = true;
      ctl.abort();
      release?.();
      setLeader(false);
    };
  }, []);
  const tracking = live && leader;
  // the tracking tab keeps itself running (see startKeepAlive); Chrome needs one click in the tab before any sound
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    if (!tracking) {
      stopKeepAlive();
      setAwake(false);
      return undefined;
    }
    const sync = () => setAwake(keptAlive());
    const go = () => {
      startKeepAlive(sync);
      setTimeout(sync, 150);
    };
    go();
    window.addEventListener('pointerdown', go, true);
    window.addEventListener('keydown', go, true);
    return () => {
      window.removeEventListener('pointerdown', go, true);
      window.removeEventListener('keydown', go, true);
      stopKeepAlive();
    };
  }, [tracking]);
  const wake = tracking && !awake && <button className="pt-btn solid" onClick={() => startKeepAlive()}>Keep tracking on</button>;
  // why the portal goes quiet: noticed here, sent with the next report (HR sees "No internet 10:39–10:52" instead of "portal closed")
  const silence = useRef({ tick: Date.now(), vis: 'visible', offSince: null, queue: [] });
  const idleNow = useRef(null);
  // Chrome put this tab to sleep in the background (Memory / Energy Saver): show the one-time fix
  const [paused, setPaused] = useState(null);
  const discarded = useRef(typeof document !== 'undefined' && !!document.wasDiscarded);
  const load = useCallback(
    () =>
      api('/api/me/tracking')
        .then((n) => {
          // the day started again after a check-out (HR approved): tell the page so the Today card refreshes
          setT((old) => {
            if (old?.checkedOut && n.checkedIn && !n.checkedOut) window.dispatchEvent(new Event('geek-day-changed'));
            return n;
          });
        })
        .catch(() => {}),
    []
  );
  useEffect(() => {
    load();
    const on = () => load();
    window.addEventListener('geek-attendance', on);
    return () => window.removeEventListener('geek-attendance', on);
  }, [load]);
  const ping = useCallback(async () => {
    if (!live) return;
    const wantLoc = Date.now() - lastLoc.current > (t.rule.locEvery || 15) * 60000;
    let where = {};
    if (wantLoc) {
      where = await liveLocation();
      lastLoc.current = Date.now();
    }
    try {
      silence.current.check?.(); // a pause that just ended goes with this report
      const gaps = silence.current.queue.slice();
      const wasThrown = discarded.current;
      const r = await api('/api/me/ping', { method: 'POST', body: { state: idle.state || 'unknown', wantLoc, loc: where.loc || null, locError: where.error || '', gaps, discarded: wasThrown, client: { tab: compact ? 'crm' : 'portal', sound: keptAlive(), visible: document.visibilityState === 'visible', v: PORTAL_V } } });
      silence.current.queue = silence.current.queue.filter((g) => !gaps.includes(g));
      if (wasThrown) discarded.current = false;
      setT(r);
    } catch {
      /* offline: the next report counts */
    }
  }, [live, t?.rule?.locEvery, idle.state, compact]);
  // every few minutes, and right away on check-in and when the idle state changes
  const lastPing = useRef(0);
  const pingNow = useRef(ping);
  pingNow.current = ping;
  useEffect(() => {
    if (!tracking) return undefined;
    const go = () => ((lastPing.current = Date.now()), pingNow.current());
    go();
    const iv = setInterval(go, (t.rule.ping || 5) * 60000);
    // the browser paused this tab (in the background, laptop asleep, no internet): report the moment it is back
    const wake = () => {
      if (document.visibilityState !== 'hidden' && Date.now() - lastPing.current > 90000) go();
    };
    const wakeSoon = () => setTimeout(wake, 300); // back online: first note the "No internet" stretch, then report it
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wakeSoon);
    window.addEventListener('pageshow', wake);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wakeSoon);
      window.removeEventListener('pageshow', wake);
    };
  }, [tracking, idle.state]); // eslint-disable-line react-hooks/exhaustive-deps
  idleNow.current = idle.state;
  // the click that starts tracking is told at once (HR's "not clicked" note goes away straight away)
  useEffect(() => {
    if (tracking && awake) pingNow.current();
  }, [tracking, awake]);
  // a clock that jumps = this page was not running: laptop asleep, screen locked, a background tab Chrome paused, or no internet
  useEffect(() => {
    if (!tracking) return undefined;
    try {
      localStorage.setItem('geek_tracking', '1'); // signing out says goodbye (lib/api)
    } catch {
      /* private mode */
    }
    const s = silence.current;
    s.tick = Date.now();
    s.vis = document.visibilityState;
    const push = (from, to, why) => {
      if (to - from >= 60000) s.queue.push({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), why });
      if (s.queue.length > 20) s.queue.shift();
    };
    const chromePaused = (mins, detail) => {
      setPaused({ mins });
      setupProblem('sleep', detail);
      try {
        localStorage.setItem('geek-paused-at', String(Date.now()));
      } catch {
        /* private mode */
      }
    };
    if (discarded.current) chromePaused(null, 'Chrome threw the sleeping tab away and loaded it again');
    const tick = () => {
      const now = Date.now();
      if (now - s.tick > 120000 && !s.offSince) { // while offline, "No internet" covers it (sent when it is back)
        const why = !navigator.onLine ? 'offline' : idleNow.current === 'locked' ? 'locked' : s.vis === 'hidden' ? 'background' : 'asleep';
        push(s.tick, now, why);
        if (why === 'background') chromePaused(Math.round((now - s.tick) / 60000), `paused ${Math.round((now - s.tick) / 60000)} min in the background`);
      }
      // no pause for 3 hours after the fix: HR's note closes by itself
      try {
        const at = Number(localStorage.getItem('geek-paused-at') || 0);
        if (at && now - at > 3 * 3600000) {
          localStorage.removeItem('geek-paused-at');
          setupOk('sleep');
        }
      } catch {
        /* private mode */
      }
      s.tick = now;
      s.vis = document.visibilityState;
    };
    s.check = tick;
    const iv = setInterval(tick, 15000);
    const vis = () => tick();
    const off = () => (s.offSince = s.offSince || Date.now());
    const on = () => {
      if (s.offSince) push(s.offSince, Date.now(), 'offline');
      s.offSince = null;
      s.tick = Date.now(); // that stretch is told once, as "No internet"
    };
    // the tab is closing: say goodbye (a keepalive request still goes out while the page closes)
    const bye = (e) => {
      if (e.persisted) return; // only going into the back/forward cache: it can come back
      try {
        fetch(API_URL + '/api/me/bye', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` }, body: '{"why":"closed"}' });
      } catch {
        /* nothing to do */
      }
    };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    window.addEventListener('pagehide', bye);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('offline', off);
      window.removeEventListener('online', on);
      window.removeEventListener('pagehide', bye);
    };
  }, [tracking]);
  // not checked in yet: look again now and then (a "show your face" check from the manager also comes this way)
  useEffect(() => {
    if (live) return undefined;
    const iv = setInterval(load, 60000);
    return () => clearInterval(iv);
  }, [live, load]);
  // time away: when they come back after the limit, ask what it was
  useEffect(() => {
    if (!live || t?.onBreak) return;
    if (idle.state === 'idle' || idle.state === 'locked') {
      if (!idleSince.current) idleSince.current = Date.now() - 3 * 60000;
    } else if (idle.state === 'active' && idleSince.current) {
      const from = idleSince.current;
      idleSince.current = null;
      if (Date.now() - from >= (t.rule.idleAsk || 15) * 60000) setAwayAsk({ from, to: Date.now() });
    }
  }, [idle.state, live, t?.onBreak, t?.rule?.idleAsk]);
  // a browser that cannot report activity (not Chrome / Edge): tell the software team once
  useEffect(() => {
    if (live && !idle.supported) setupProblem('browser', navigator.userAgent.slice(0, 120));
  }, [live, idle.supported]);
  // a check to answer: alert once
  useEffect(() => {
    if (leader && t?.check && alerted.current !== t.check._id) {
      alerted.current = t.check._id;
      alertMe('Geek: show your face', 'Open the portal and take a quick selfie.');
    }
  }, [t?.check, leader]);
  // a check can come between reports: look every minute while one may be due. A tab that is not the tracking one and is
  // on screen reports itself when nothing came for longer than the report gap (the tracking tab is paused somewhere)
  const lastPingAt = t?.lastPingAt;
  useEffect(() => {
    if (!live) return undefined;
    const look = () => {
      load();
      const gap = ((t?.rule?.ping || 5) + 2) * 60000;
      if (!leader && document.visibilityState === 'visible' && (!lastPingAt || Date.now() - new Date(lastPingAt).getTime() > gap)) pingNow.current();
    };
    const iv = setInterval(look, 60000);
    const vis = () => document.visibilityState === 'visible' && look();
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [live, load, leader, lastPingAt, t?.rule?.ping]);
  if (!t || !t.checkedIn || t.checkedOut) return null;
  const brk = async (action) => {
    if (action === 'start') unlockSound(); // the click lets the portal beep later, even from a background tab
    try {
      setT(await api('/api/me/break', { method: 'POST', body: { action } }));
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  // Pause / Resume (employees only, twice a day): work time and tracking stop until Resume
  const onPause = t.onBreak && t.breakKind === 'pause';
  const pausesLeft = Math.max(0, (t.pausesMax || 0) - (t.pausesUsed || 0));
  const pause = async (action) => {
    try {
      setT(await api('/api/me/pause', { method: 'POST', body: { action } }));
      notify(action === 'pause' ? 'Paused — work time stopped' : 'Work started again');
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const pauseBtn = t.canPause && (onPause
    ? <button className="pt-btn solid" onClick={() => pause('resume')}><LuPlay /> Resume work</button>
    : !t.onBreak && (pausesLeft > 0
      ? <button className="pt-btn" onClick={() => pause('pause')} title={`You can pause ${t.pausesMax} times a day`}><LuPause /> Pause work ({pausesLeft} left)</button>
      : <span className="wp-worked" title="Pause can be used twice a day">Pauses used {t.pausesUsed} of {t.pausesMax}</span>));
  const label = (long) => (onPause ? 'Paused — work time stopped' : t.onBreak ? (t.breakKind === 'travel' ? (long ? 'Moving to a new place' : 'Moving') : 'On a break') : 'Work tracking on');
  const fix = paused && <PausedFix info={paused} onClose={() => setPaused(null)} />;
  // the click can't be missed: until the tab keeps itself running, the portal asks for it over the whole page
  const startCover = !compact && tracking && !awake && (
    <div className="wp-start" role="dialog" aria-modal="true" onClick={() => startKeepAlive()}>
      <div className="wp-start-card">
        <b>Click to start work tracking</b>
        <p>One click keeps tracking running while you work in other tabs (Meet, Sheets, Gmail). A small speaker icon shows on this tab — there is no sound. Please do not mute this tab.</p>
        <button className="pt-btn solid" onClick={() => startKeepAlive()}>Start tracking</button>
      </div>
    </div>
  );
  const modals = (
    <>
      {startCover}
      {fix}
      {t.check && <PresenceCheck check={t.check} answerIn={t.rule.answerIn} onDone={load} />}
      {!t.check && awayAsk && <AwayAsk {...awayAsk} onDone={() => (setAwayAsk(null), load())} />}
    </>
  );
  // inside the CRM / Insights: a small strip in the corner (same tracking, breaks and checks as the portal)
  if (compact) {
    return (
      <div className="wp-crm">
        <style>{wpCss + crmCss}</style>
        <div className={`wp-float ${t.onBreak ? 'brk' : ''}`}>
          <span className="wp-dot" />
          <b>{label(false)}</b>
          <WorkedToday t={t} />
          {t.breakMax > 0 && !onPause && <BreakUsed t={t} quiet={!leader} />}
          {wake}
          {idle.supported && !idle.allowed && <button className="pt-btn solid" onClick={idle.ask}><LuActivity /> Allow activity check</button>}
          {pauseBtn}
          {!onPause && (t.onBreak && t.breakKind !== 'travel' ? <button className="pt-btn" onClick={() => brk('end')}>End break</button>
            : !t.onBreak && <button className="pt-btn" onClick={() => brk('start')}><LuCoffee /> Break</button>)}
        </div>
        {modals}
      </div>
    );
  }
  return (
    <>
      <div className={`wp-bar ${t.onBreak ? 'brk' : ''}`}>
        <span className="wp-dot" />
        <b>{label(true)}</b>
        <small>{onPause ? 'Press Resume work when you start again.' : 'Keep this portal open in a tab while you work.'}</small>
        <WorkedToday t={t} />
        {t.breakMax > 0 && !onPause && <BreakUsed t={t} big quiet={!leader} />}
        {wake && <small className="wp-warn">Click once anywhere on this page so tracking keeps running while you work in other tabs (Meet, Sheets, Gmail).</small>}
        <div className="em-row">
          {wake}
          {idle.supported && !idle.allowed && <button className="pt-btn solid" onClick={idle.ask}><LuActivity /> Allow activity check</button>}
          {typeof Notification !== 'undefined' && Notification.permission === 'default' && <button className="pt-btn" onClick={() => Notification.requestPermission().then(() => setT({ ...t }))}><LuBell /> Allow alerts</button>}
          {pauseBtn}
          {!onPause && (t.onBreak && t.breakKind !== 'travel' ? <button className="pt-btn" onClick={() => brk('end')}>End break</button>
            : !t.onBreak && <button className="pt-btn" onClick={() => brk('start')}><LuCoffee /> Start break</button>)}
          {!moving && !onPause && <button className="pt-btn" onClick={() => setMoving(true)}><LuMapPin /> {t.breakKind === 'travel' ? 'Reached new place' : 'Change location'}</button>}
        </div>
        {!idle.supported && <small className="wp-warn">This browser cannot check activity — please use Google Chrome for work.</small>}
      </div>
      {moving && <MoveForm travelling={t.breakKind === 'travel'} onDone={() => (setMoving(false), load())} onCancel={() => setMoving(false)} />}
      {modals}
    </>
  );
}

// the portal's card / button look, for the corner strip and its pop-ups inside the CRM and Insights (scoped there)
const crmCss = `
.wp-crm .em-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.wp-crm .pt-btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid rgba(50,193,223,.3); background: #fff; color: #0b87a5; padding: 7px 12px; border-radius: 12px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.wp-crm .pt-btn.solid { background: linear-gradient(150deg, #4fcde7, #1aa9c8); color: #fff; border-color: transparent; }
.wp-crm .pt-btn:disabled { opacity: .55; cursor: default; }
.wp-crm .pt-muted { color: #64748b; font-size: 14px; }
.wp-crm .pt-card { border: 1px solid rgba(255,255,255,.9); border-radius: 20px; padding: 22px; display: flex; flex-direction: column; gap: 10px; }
.wp-crm .pt-card h2 { font-size: 17px; }
body:has(.wp-float) { padding-bottom: 76px; } /* the page can scroll clear of the corner strip */
.wp-float { position: fixed; right: 20px; bottom: 20px; z-index: 150; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; max-width: calc(100vw - 40px);
  padding: 9px 10px 9px 16px; border-radius: 16px; background: rgba(255,255,255,.92); border: 1px solid rgba(16,185,129,.3); box-shadow: 0 12px 32px rgba(15,40,50,.14); font-size: 13px; color: #0f172a; }
.wp-float.brk { border-color: rgba(245,158,11,.4); background: rgba(255,251,235,.95); }
.wp-float.brk .wp-dot { background: #f59e0b; box-shadow: 0 0 0 4px rgba(245,158,11,.2); }
.wp-float .wp-brkused { background: rgba(15,23,42,.05); }
.wp-float .wp-brktimer { flex-direction: row; align-items: baseline; gap: 6px; padding: 4px 12px; }
.wp-float .wp-brktimer b { font-size: 16px; }
@media (max-width: 700px) { .wp-float { left: 12px; right: 12px; bottom: 12px; } }
`;

export const wpCss = `
.wp-plan { display: grid; gap: 8px; margin: 14px 0 0; padding: 14px; border-radius: 14px; background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.12); }
.wp-plan small { color: #f5c08a; } .wp-plan small.late { color: #fca5a5; }
.wp-plan textarea { width: 100%; border-radius: 10px; padding: 10px 12px; font: inherit; }
.wp-plan .pt-btn { justify-self: start; }
.wp-planbox p { white-space: pre-wrap; margin: 6px 0 0; }
.wp-planbox small { font-weight: 400; opacity: .7; }
.wp-planbox .pt-btn.sm { padding: 5px 12px; font-size: 13px; }
.wp-typed { display: grid; gap: 10px; }
.wp-typed label { display: grid; gap: 6px; }
.wp-typed .em-row input { flex: 1; min-width: 220px; }
.wp-found { display: grid; gap: 6px; }
.wp-found label { display: grid !important; grid-template-columns: auto 1fr auto; gap: 10px; align-items: center; padding: 10px 12px; border-radius: 12px; border: 1px solid rgba(120,90,60,.16); background: rgba(255,255,255,.6); cursor: pointer; font-size: 13px; }
.wp-found label.on { border-color: #c27c4f; background: rgba(194,124,79,.08); }
.wp-found label span { min-width: 0; font-weight: 500; }
.wp-found label input { margin: 0; }
.wp-typelink { justify-self: start; font-size: 13px; }
.wp-paused ol { margin: 4px 0 0 18px; display: grid; gap: 8px; font-size: 14px; }
.wp-anyway { display: block; margin-top: 8px; font-size: 13px; text-align: left; }
.wp-addr { display: grid; gap: 4px; padding: 12px 14px; border-radius: 12px; background: rgba(16,185,129,.08); border: 1px solid rgba(16,185,129,.2); }
.wp-addr span { font-size: 12px; color: #6b7280; } .wp-addr a { font-size: 13px; }
.wp-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding: 12px 18px; margin-bottom: 18px; border-radius: 16px; background: rgba(16,185,129,.12); border: 1px solid rgba(16,185,129,.25); }
.wp-bar.brk { background: rgba(245,158,11,.14); border-color: rgba(245,158,11,.3); }
.wp-bar small { color: #6b7280; }
.wp-bar .em-row { margin-left: auto; }
.wp-carry { display: block; margin: 2px 0 6px; color: #d97706; font-size: 12.5px; }
.wp-from { font-style: normal; font-size: 11.5px; margin-left: 8px; padding: 1px 7px; border-radius: 99px; background: rgba(217,119,6,.16); color: #f59e0b; text-decoration: none; display: inline-block; }
.wp-ticks, .wp-marks { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
.wp-ticks li label { display: flex; gap: 10px; align-items: flex-start; cursor: pointer; line-height: 1.45; }
.wp-ticks li input { width: 17px; height: 17px; margin-top: 2px; accent-color: #10b981; flex: none; }
.wp-ticks li.is-done span { text-decoration: line-through; opacity: .6; }
.wp-ticks li small { display: block; margin-left: 27px; color: #dc2626; font-size: 12px; }
.wp-marks li { display: grid; grid-template-columns: 1fr auto; gap: 8px 12px; align-items: center; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,.35); }
.wp-marks li.is-done { border-color: rgba(16,185,129,.5); }
.wp-marks li.is-not { border-color: rgba(220,38,38,.45); }
.wp-mark-text { line-height: 1.45; }
.wp-seg { display: inline-flex; border-radius: 9px; overflow: hidden; border: 1px solid rgba(148,163,184,.45); }
.wp-seg button { border: 0; background: transparent; color: inherit; padding: 6px 12px; font: inherit; font-size: 13px; cursor: pointer; }
.wp-seg button.on { background: #10b981; color: #fff; }
.wp-seg button.on.not { background: #dc2626; }
.wp-mark-why { grid-column: 1 / -1; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(148,163,184,.45); background: transparent; color: inherit; font: inherit; font-size: 13px; }
.wp-dot { width: 10px; height: 10px; border-radius: 50%; background: #10b981; box-shadow: 0 0 0 4px rgba(16,185,129,.2); }
.wp-worked { font-size: 13px; color: inherit; opacity: .85; white-space: nowrap; }
.wp-worked b { font-weight: 700; }
.wp-bar.brk .wp-dot { background: #f59e0b; box-shadow: 0 0 0 4px rgba(245,158,11,.2); }
.wp-warn { width: 100%; color: #b45309 !important; }
.wp-brkused { padding: 3px 10px; border-radius: 999px; background: rgba(255,255,255,.55); color: #44403c !important; }
.wp-brkused.near { background: rgba(245,158,11,.18); color: #92400e !important; }
.wp-brkused.over { background: rgba(220,38,38,.14); color: #b91c1c !important; font-weight: 600; }
.wp-found { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 12.5px; color: #64748b; margin-top: 4px; font-weight: 400; }
.wp-linkbtn { background: none; border: 0; padding: 0; font: inherit; font-size: 12.5px; color: #b45309; font-weight: 600; cursor: pointer; text-decoration: underline; }
.wp-start { position: fixed; inset: 0; z-index: 400; background: rgba(15,23,42,.45); backdrop-filter: blur(4px); display: grid; place-items: center; padding: 20px; cursor: pointer; }
.wp-start-card { background: #fff; border-radius: 22px; padding: 28px 30px; max-width: 440px; display: flex; flex-direction: column; gap: 12px; box-shadow: 0 30px 80px rgba(15,23,42,.25); cursor: default; }
.wp-start-card b { font-size: 20px; color: #1c1917; }
.wp-start-card p { margin: 0; color: #57534e; font-size: 14px; line-height: 1.55; }
.wp-start-card .pt-btn { align-self: flex-start; padding: 10px 18px; font-size: 14px; }
.wp-brktimer { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 1px; padding: 6px 14px; border-radius: 12px; background: rgba(255,255,255,.7); color: #1c1917 !important; font-size: 13px; line-height: 1.25; }
.wp-brktimer b { font-variant-numeric: tabular-nums; font-size: 18px; letter-spacing: .5px; }
.wp-brktimer small { font-size: 11px; opacity: .7; }
.wp-brktimer.big { padding: 10px 18px; }
.wp-brktimer.big b { font-size: 28px; }
.wp-brktimer.near { background: #fef3c7; color: #92400e !important; }
.wp-brktimer.over { background: #fee2e2; color: #b91c1c !important; animation: wp-blink 1s steps(2) infinite; }
@keyframes wp-blink { 50% { box-shadow: 0 0 0 3px rgba(220,38,38,.35); } }
.wp-modal { position: fixed; inset: 0; z-index: 200; display: grid; place-items: center; padding: 20px; background: rgba(20,14,10,.45); }
.wp-modal .pt-card { width: min(460px, 100%); background: #fffaf6 !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important; box-shadow: 0 24px 60px rgba(20,14,10,.25); }
.wp-modal .pt-card .pt-muted { color: #57534e; }
.wp-modal h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 6px; }

.wp-form h2, .wp-place h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; }
.wp-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 6px 0 0; font-size: 13px; }
.wp-line.ok { color: #0f766e; } .wp-line.bad { color: #b91c1c; }
.wp-selfie { display: flex; gap: 16px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
.wp-selfie img, .wp-selfie video, .wp-noface { width: 180px; height: 135px; border-radius: 14px; object-fit: cover; background: rgba(0,0,0,.06); }
.wp-noface { display: grid; place-items: center; font-size: 28px; color: #9a8f86; }
.wp-place { margin-bottom: 18px; }
.em-plan { white-space: pre-wrap; margin: 12px 0 0; font-size: 13.5px; line-height: 1.5; }
.wp-form { margin-bottom: 18px; }
.wp-in { display: flex; flex-direction: column; gap: 18px; margin-top: 6px; padding: 20px 22px; border-radius: 18px; background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.1); }
.wp-in-head { display: flex; justify-content: space-between; align-items: center; }
.wp-in-head b { font-size: 17px; }
.wp-x { border: 0; background: rgba(255,255,255,.08); color: inherit; width: 30px; height: 30px; border-radius: 50%; font-size: 18px; cursor: pointer; }
.wp-step { display: grid; grid-template-columns: 30px 1fr; gap: 14px; }
.wp-step > div { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.wp-step b { font-size: 14.5px; }
.wp-step small, .wp-in-foot small { color: #b5aaa0; font-size: 12.5px; line-height: 1.5; }
.wp-n { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; font-size: 13px; font-weight: 700; background: linear-gradient(150deg, #e2a273, #c27b4d); color: #fff; }
.wp-in textarea, .wp-in input:not([type=checkbox]):not([type=radio]) { width: 100%; box-sizing: border-box; border-radius: 12px; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.07); color: #f4ede6; padding: 11px 13px; font: inherit; font-size: 14px; line-height: 1.5; resize: vertical; }
.wp-in textarea::placeholder, .wp-in input::placeholder { color: #8c8077; }
.wp-in textarea:focus, .wp-in input:focus { outline: 2px solid rgba(226,162,115,.55); border-color: transparent; }
.wp-two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.wp-two label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: #d8cec5; }
.wp-in-foot { display: flex; flex-direction: column; gap: 12px; padding-top: 14px; border-top: 1px solid rgba(255,255,255,.08); }
.wp-planref { border-radius: 12px; background: rgba(255,255,255,.04); border: 1px dashed rgba(255,255,255,.14); padding: 10px 13px; }
.wp-planref span { font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: #b5aaa0; }
.wp-planref p { margin: 4px 0 0; white-space: pre-wrap; font-size: 13.5px; color: #eadfd5; }
@media (max-width: 700px) { .wp-two { grid-template-columns: 1fr; } .wp-in { padding: 16px; } }
body.emp-theme .em-today textarea { border-radius: 12px; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.07); color: #f4ede6; padding: 11px 13px; font: inherit; font-size: 14px; }
body.emp-theme .em-today textarea::placeholder { color: #8c8077; }
body.emp-theme .em-today .wp-selfie img, body.emp-theme .em-today .wp-selfie video, body.emp-theme .em-today .wp-noface { background: rgba(255,255,255,.07); }
.wp-flagact { display: inline-flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.wp-fixform { width: 100%; align-items: flex-end; } .wp-fixform label { display: grid; gap: 4px; font-size: 12px; } .wp-fixform input { min-width: 0; }
.wp-fixform input:not([type=time]) { flex: 1; min-width: 220px; }
.wp-resume { margin: 12px 0 0; font-size: 13.5px; } .wp-resume.wait { color: #f5c08a; } .wp-resume input { flex: 1; min-width: 240px; }
.wp-flagbox { margin-top: 16px; border-radius: 14px; border: 1px solid rgba(255,255,255,.1); background: rgba(0,0,0,.12); }
.wp-flaghead { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-bottom: 1px solid rgba(255,255,255,.08); font-size: 13px; }
.wp-flaghead small { opacity: .7; }
.wp-flags { display: grid; gap: 8px; padding: 10px; max-height: 232px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.wp-flag { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; padding: 10px 14px; border-radius: 12px; background: rgba(239,68,68,.14); font-size: 13px; }
.wp-flag.explained { background: rgba(245,158,11,.16); } .wp-flag.accepted { background: rgba(16,185,129,.14); } .wp-flag.rejected { background: rgba(239,68,68,.2); }
.wp-flag .em-row { width: 100%; } .wp-flag input { flex: 1; min-width: 180px; }
`;
