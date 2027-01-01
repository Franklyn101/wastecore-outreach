'use client';
import { useEffect, useState } from 'react';
import AppShell from '../../components/AppShell';
import Icon from '../../components/Icon';
import { api } from '../../lib/api';

const when = (s) => (s ? new Date(String(s).replace(' ', 'T') + (String(s).endsWith('Z') ? '' : 'Z')).toLocaleDateString() : '');
const pct = (a, b) => (b ? Math.round((a * 100) / b) + '%' : '—');

export default function Analytics() {
  const [stats, setStats] = useState(null);
  const [plan, setPlan] = useState(null);
  const [health, setHealth] = useState(null);
  useEffect(() => {
    api('/api/stats').then(setStats).catch(() => {});
    api('/api/plan').then(setPlan).catch(() => {});
    api('/api/health').then(setHealth).catch(() => {});
  }, []);

  const sent = (ch) => (stats?.sent || []).filter((x) => x.channel === ch).reduce((a, x) => a + x.n, 0);
  const st = (k) => (stats?.by_status?.find((x) => x.status === k) || {}).n || 0;
  const q = stats?.quota;
  const cards = stats ? [
    ['Businesses', stats.businesses], ['With email', stats.with_email], ['With phone', stats.with_phone],
    ['Emails sent', sent('email'), `${stats.sent_today.email} today`],
    ['Replied / interested', st('replied') + st('interested')],
    ['Customers', st('customer')], ['Opted out', stats.opted_out],
  ] : [];
  const email = (stats?.engagement || []).find((r) => r.channel === 'email');
  const byState = (stats?.by_state || []).filter((r) => r.state).slice(0, 8);
  const maxState = Math.max(1, ...byState.map((r) => r.n));

  // simple funnel from the email row
  const funnel = email ? [
    ['Sent', email.sent, email.sent],
    ['Opened', email.opened, email.sent],
    ['Clicked', email.clicked, email.sent],
    ['Replied', st('replied') + st('interested'), email.sent],
    ['Customers', st('customer'), email.sent],
  ] : [];

  return (
    <AppShell active="analytics" title="Analytics">
      {!stats && <div className="muted">Loading…</div>}

      {q && (
        <div className={'notice' + (!q.pro && (q.leads.left <= 10 || q.emails.left <= 5) ? ' warn' : '')}>
          <div className="quota">
            {q.pro
              ? <span><Icon name="star" /> <b>Pro plan</b> — unlimited leads and emails{q.pro_until ? ` · until ${when(q.pro_until)}` : ''}</span>
              : <>
                  <span>Free plan · <b>{q.leads.used}/{q.leads.limit}</b> leads ({q.leads.left} left)</span>
                  <span><b>{q.emails.used}/{q.emails.limit}</b> emails sent ({q.emails.left} left)</span>
                </>}
          </div>
        </div>
      )}

      <div className="cards">
        {cards.map(([l, v, sub]) => <div className="card" key={l}><small>{l}</small><b>{v}</b>{sub && <small>{sub}</small>}</div>)}
      </div>

      {health && !health.persistent && (
        <div className="banner"><span className="t"><Icon name="warn" /> Your leads are not being saved permanently</span>{health.problem}</div>
      )}

      <div className="panels" style={{ marginTop: 18 }}>
        <div className="panel">
          <h3>Email funnel</h3>
          {email && email.sent ? (
            <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
              {funnel.map(([label, val, base]) => (
                <div key={label}>
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                    <span>{label}</span><span className="muted">{val} <small>({pct(val, base)})</small></span>
                  </div>
                  <div style={{ height: 8, background: 'var(--ink-3)', borderRadius: 5, overflow: 'hidden' }}>
                    <div style={{ width: pct(val, base), height: '100%', background: 'var(--yellow)' }} />
                  </div>
                </div>
              ))}
            </div>
          ) : <p className="muted" style={{ marginTop: 10 }}>Nothing sent yet — your funnel shows up here once you send your first emails.</p>}
        </div>

        <div className="panel">
          <h3>Leads by area</h3>
          {byState.length ? (
            <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
              {byState.map((r) => (
                <div key={r.state}>
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                    <span>{r.state}</span><span className="muted">{r.n}</span>
                  </div>
                  <div style={{ height: 8, background: 'var(--ink-3)', borderRadius: 5, overflow: 'hidden' }}>
                    <div style={{ width: Math.round((r.n * 100) / maxState) + '%', height: '100%', background: 'var(--silver)' }} />
                  </div>
                </div>
              ))}
            </div>
          ) : <p className="muted" style={{ marginTop: 10 }}>No leads yet. Find some on the Leads page to see where they cluster.</p>}
        </div>
      </div>
    </AppShell>
  );
}
