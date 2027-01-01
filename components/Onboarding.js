'use client';
import { useEffect, useState } from 'react';
import Icon from './Icon';
import { api } from '../lib/api';

// First-run activation checklist. Leads with the outcome of each step, auto-detects
// completion, and disappears once the user is set up (or they dismiss it).
export default function Onboarding({ onFind, onSend }) {
  const [o, setO] = useState(null);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    if (typeof window !== 'undefined' && localStorage.getItem('nl_onboarded') === '1') return;
    setHidden(false);
    api('/api/onboarding').then(setO).catch(() => {});
  }, []);

  if (hidden || !o) return null;
  const steps = [
    { key: 'email', done: o.email, title: 'Connect your email so you can send', desc: 'Add your sending address, then check your deliverability (SPF/DKIM/DMARC) on the same page.', cta: 'Set up email', go: () => (window.location.href = '/settings') },
    { key: 'leads', done: o.leads, title: 'Add your first leads', desc: 'Search a place and category, import a CSV, or add one by hand.', cta: 'Find businesses', go: onFind },
    { key: 'message', done: o.message, title: 'Say what you’re offering', desc: 'One sharp sentence about what you do — it goes into every email.', cta: 'Write your offer', go: () => (window.location.href = '/settings') },
    { key: 'sent', done: o.sent, title: 'Send your first emails', desc: 'Preview first, then send for real. Only leads with an email are contacted.', cta: 'Send', go: onSend },
  ];
  const done = steps.filter((s) => s.done).length;
  const allDone = done === steps.length;

  const dismiss = () => { localStorage.setItem('nl_onboarded', '1'); setHidden(true); };

  return (
    <div className="onb">
      <div className="onb-head">
        <div>
          <h3>{allDone ? 'You’re all set 🎉' : 'Get set up'}</h3>
          <span className="muted">{allDone ? 'Your account is ready to run outreach.' : `${done} of ${steps.length} done — takes a few minutes.`}</span>
        </div>
        <button className="onb-x" onClick={dismiss} aria-label="Dismiss"><Icon name="x" size={16} /></button>
      </div>
      <div className="onb-steps">
        {steps.map((s) => (
          <div className={'onb-step' + (s.done ? ' done' : '')} key={s.key}>
            <span className="onb-check">{s.done ? <Icon name="check" size={14} /> : null}</span>
            <div className="onb-body">
              <b>{s.title}</b>
              <div className="muted">{s.desc}</div>
            </div>
            {!s.done && s.go && <button className="btn btn-primary btn-sm" onClick={s.go}>{s.cta}</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
