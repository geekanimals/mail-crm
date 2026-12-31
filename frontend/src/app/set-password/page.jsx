'use client';
// "Set your own password" – the link in the access email a new joinee gets (one use, 7 days).
// They can also skip this and use "Continue with Google" with the same email on the login page.
import { useEffect, useState } from 'react';
import { LuCheck, LuEye, LuEyeOff } from 'react-icons/lu';
import { api } from '@/lib/api';

const LOGO = process.env.NEXT_PUBLIC_LOGO_URL || '/fav.png';

export default function SetPassword() {
  const [token, setToken] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get('t') || '');
  }, []);
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (pw.length < 8) return setError('Use at least 8 characters.');
    if (pw !== again) return setError('The two passwords are not the same.');
    setBusy(true);
    try {
      const r = await api('/api/public/onboarding/set-password', { method: 'POST', body: { token, password: pw } });
      setDone(r.email);
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };
  return (
    <div className="sp">
      <style>{css}</style>
      <form className="sp-card" onSubmit={submit}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={LOGO} alt="Geek" className="sp-logo" />
        {done ? (
          <>
            <div className="sp-ok"><LuCheck /></div>
            <h1>Password set</h1>
            <p>You can now sign in with <b>{done}</b> and your new password.</p>
            <a className="sp-btn" href="/login">Go to sign in</a>
          </>
        ) : !token ? (
          <>
            <h1>Link not complete</h1>
            <p>Open the link from your access email again, or use <b>Continue with Google</b> on the sign-in page.</p>
            <a className="sp-btn" href="/login">Go to sign in</a>
          </>
        ) : (
          <>
            <h1>Set your password</h1>
            <p>For the Geek Employee Portal. You can also skip this and use <b>Continue with Google</b> with your work email.</p>
            {error && <div className="sp-err">{error}</div>}
            <label>New password
              <span className="sp-pw"><input type={show ? 'text' : 'password'} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required /><button type="button" onClick={() => setShow(!show)} aria-label="Show password">{show ? <LuEyeOff /> : <LuEye />}</button></span>
            </label>
            <label>Type it again<input type={show ? 'text' : 'password'} value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required /></label>
            <button className="sp-btn" disabled={busy}>{busy ? 'Saving…' : 'Set password'}</button>
            <a className="sp-alt" href="/login">Use Continue with Google instead</a>
          </>
        )}
      </form>
    </div>
  );
}

const css = `
.sp { min-height: 100vh; display: grid; place-items: center; padding: 24px; background: linear-gradient(135deg, #e0f7fb 0%, #f8fafc 55%, #eef2ff 100%); font-family: Inter, system-ui, -apple-system, Segoe UI, sans-serif; color: #0f172a; }
.sp-card { width: 100%; max-width: 420px; background: #fff; border-radius: 24px; padding: 36px 32px; box-shadow: 0 20px 50px rgba(15,23,42,.08); display: flex; flex-direction: column; gap: 14px; text-align: left; }
.sp-logo { width: 48px; height: 48px; object-fit: contain; }
.sp h1 { margin: 6px 0 0; font-size: 24px; }
.sp p { margin: 0; color: #475569; line-height: 1.55; font-size: 14.5px; }
.sp label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: #475569; }
.sp input { font: inherit; font-size: 15px; padding: 11px 13px; border-radius: 12px; border: 1px solid rgba(148,163,184,.45); outline: none; width: 100%; box-sizing: border-box; }
.sp input:focus { border-color: #32c1df; box-shadow: 0 0 0 3px rgba(50,193,223,.18); }
.sp-pw { position: relative; display: block; }
.sp-pw button { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); border: 0; background: none; color: #64748b; cursor: pointer; font-size: 17px; padding: 6px; }
.sp-btn { margin-top: 4px; border: 0; border-radius: 12px; padding: 12px 16px; background: #0b87a5; color: #fff; font: inherit; font-weight: 600; font-size: 15px; cursor: pointer; text-align: center; text-decoration: none; }
.sp-btn:disabled { opacity: .6; }
.sp-alt { text-align: center; font-size: 13.5px; color: #0b87a5; text-decoration: none; }
.sp-err { background: #fef2f2; color: #b91c1c; border-radius: 10px; padding: 9px 12px; font-size: 13.5px; }
.sp-ok { width: 52px; height: 52px; border-radius: 99px; background: #dcfce7; color: #15803d; display: grid; place-items: center; font-size: 26px; }
`;
