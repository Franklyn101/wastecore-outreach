'use client';
import { useState, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import Logo from './Logo';

const COPY = {
  login:  { title: 'Welcome back',        sub: 'Log in to your dashboard.',                 btn: 'Log in',          action: '/api/login' },
  signup: { title: 'Create your account', sub: 'Start finding and emailing business leads.', btn: 'Create account',  action: '/api/signup' },
  forgot: { title: 'Reset your password', sub: "Enter your email and we'll send a reset link.", btn: 'Send reset link', action: '/api/forgot' },
  reset:  { title: 'Set a new password',  sub: 'Choose a new password for your account.',    btn: 'Save new password', action: '/api/reset' },
};

export default function AuthForm({ mode }) {
  const c = COPY[mode];
  const params = useSearchParams();
  const [form, setForm] = useState({});
  const [msg, setMsg] = useState({ text: '', ok: false });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (mode === 'login') {
      if (params.get('verified') === '1') setMsg({ text: 'Email confirmed — you can log in.', ok: true });
      else if (params.get('verified') === '0') setMsg({ text: 'That confirmation link was invalid or expired.', ok: false });
    }
  }, [mode, params]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setMsg({ text: '', ok: false });
    setBusy(true);
    const body = { ...form };
    if (mode === 'reset') body.token = params.get('token') || '';
    try {
      const r = await fetch(c.action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ text: d.error || 'Something went wrong', ok: false }); setBusy(false); return; }
      if (mode === 'login' || mode === 'signup') { window.location.href = '/dashboard'; return; }
      if (mode === 'forgot') { setMsg({ text: 'If that email is registered, a reset link is on its way.', ok: true }); setDone(true); }
      if (mode === 'reset') { setMsg({ text: 'Password saved. Redirecting to log in…', ok: true }); setDone(true); setTimeout(() => (window.location.href = '/login'), 1200); }
    } catch (err) {
      setMsg({ text: 'Network error — please try again.', ok: false });
    }
    setBusy(false);
  }

  return (
    <div className="auth">
      <form className="box" onSubmit={submit}>
        <a href="/" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7, textDecoration: 'none', marginBottom: 20 }}>
          <Logo size={56} />
          <span className="brand" style={{ fontSize: 22 }}>NudgeLab</span>
        </a>
        <h1 style={{ textAlign: 'center' }}>{c.title}</h1>
        <p className="sub" style={{ textAlign: 'center' }}>{c.sub}</p>

        {mode === 'signup' && (
          <>
            <label className="field">Your name</label>
            <input name="name" autoComplete="name" value={form.name || ''} onChange={set('name')} />
          </>
        )}
        {mode !== 'reset' && (
          <>
            <label className="field">Email</label>
            <input name="email" type="email" autoComplete="email" required value={form.email || ''} onChange={set('email')} />
          </>
        )}
        {(mode === 'login' || mode === 'signup' || mode === 'reset') && (
          <>
            <label className="field">{mode === 'reset' ? 'New password' : 'Password'}</label>
            <input
              name="password" type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required minLength={mode === 'login' ? undefined : 8}
              value={form.password || ''} onChange={set('password')}
            />
          </>
        )}

        <button className="btn btn-primary" disabled={busy || done}>{c.btn}</button>
        {msg.text && <div className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.text}</div>}

        {mode === 'login' && (
          <div className="alt rowlinks"><a href="/signup">Create account</a><a href="/forgot">Forgot password?</a></div>
        )}
        {mode === 'signup' && <div className="alt">Already have an account? <a href="/login">Log in</a></div>}
        {(mode === 'forgot' || mode === 'reset') && <div className="alt"><a href="/login">Back to log in</a></div>}
      </form>
    </div>
  );
}
