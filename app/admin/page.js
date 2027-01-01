'use client';
import { useEffect, useState, useCallback } from 'react';
import AppShell from '../../components/AppShell';
import Icon from '../../components/Icon';
import { api, when } from '../../lib/api';
import { toast } from '../../lib/toast';

const Pill = ({ kind, children }) => (
  <span className="tag" style={kind === 'pro' ? { background: 'rgba(255,201,60,.18)', color: 'var(--yellow)', borderColor: 'rgba(255,201,60,.4)' }
    : kind === 'bad' ? { background: 'rgba(255,107,97,.16)', color: 'var(--red)', borderColor: 'rgba(255,107,97,.4)' } : {}}>{children}</span>
);
const Dot = ({ ok, children }) => (
  <span className="tag" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
    <span style={{ width: 8, height: 8, borderRadius: 8, background: ok ? 'var(--ok)' : 'var(--red)' }} />{children}
  </span>
);
const kb = (n) => n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e3).toFixed(0) + ' KB';

function Bars({ data, label, fmt = (v) => v }) {
  const max = Math.max(1, ...data.map((d) => d.n));
  return (
    <div>
      <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>{label}</div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 70 }}>
        {data.length ? data.map((d, i) => (
          <div key={i} title={`${d.d}: ${fmt(d.n)}`} style={{ flex: 1, minWidth: 4, height: Math.max(2, (d.n / max) * 70), background: 'var(--yellow)', opacity: 0.55 + 0.45 * (d.n / max), borderRadius: 2 }} />
        )) : <span className="muted" style={{ fontSize: 12 }}>No data yet</span>}
      </div>
    </div>
  );
}

export default function AdminPage() {
  const [o, setO] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [growth, setGrowth] = useState(null);
  const [users, setUsers] = useState([]);
  const [pays, setPays] = useState([]);
  const [audit, setAudit] = useState([]);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(null); // detail drawer data
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [ov, cf, gr, us, ps, au] = await Promise.all([
        api('/api/admin/overview'), api('/api/admin/config'), api('/api/admin/growth'),
        api('/api/admin/users'), api('/api/admin/payments'), api('/api/admin/audit'),
      ]);
      setO(ov); setCfg(cf); setGrowth(gr); setUsers(us); setPays(ps); setAudit(au);
    } catch (e) { if (/admins only/i.test(e.message)) window.location.href = '/dashboard'; }
  }, []);
  useEffect(() => { loadAll(); }, [loadAll]);

  const openUser = async (id) => { setSel({ loading: true }); try { setSel(await api('/api/admin/users/' + id)); } catch (e) { toast.error(e.message); setSel(null); } };
  const act = async (fn) => { setBusy(true); try { await fn(); } catch (e) { toast.error(e.message); } setBusy(false); };
  const refreshUser = async (id) => { await loadAll(); try { setSel(await api('/api/admin/users/' + id)); } catch {} };

  const doSuspend = (u) => act(async () => { await api(`/api/admin/users/${u.id}/suspend`, { method: 'POST', body: JSON.stringify({ suspended: !u.suspended }) }); refreshUser(u.id); });
  const doPlan = (u, plan) => act(async () => { await api(`/api/admin/users/${u.id}/plan`, { method: 'POST', body: JSON.stringify({ plan }) }); refreshUser(u.id); });
  const doGrant = (u) => act(async () => { await api(`/api/admin/users/${u.id}/plan`, { method: 'POST', body: JSON.stringify({ days: 30 }) }); refreshUser(u.id); });
  const doProUntil = (u, date) => act(async () => { await api(`/api/admin/users/${u.id}/pro-until`, { method: 'POST', body: JSON.stringify({ date }) }); refreshUser(u.id); });
  const doResend = (u) => act(async () => { const d = await api(`/api/admin/users/${u.id}/resend-verify`, { method: 'POST', body: '{}' }); toast.success(d.already ? 'Already verified.' : 'Verification email sent.'); });
  const doReset = (u) => act(async () => {
    const pw = await toast.prompt({ message: `New password for ${u.email} (min 8 chars):`, placeholder: 'New password', confirmLabel: 'Set password' }); if (!pw) return;
    await api(`/api/admin/users/${u.id}/password`, { method: 'POST', body: JSON.stringify({ password: pw }) }); toast.success('Password updated.');
  });
  const doDelete = (u) => act(async () => {
    if (!(await toast.confirm({ message: `Delete ${u.email} and ALL their data? This cannot be undone.`, confirmLabel: 'Delete user', danger: true }))) return;
    await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); setSel(null); loadAll();
  });

  const cards = o ? [
    ['Users', o.users], ['Pro users', o.pro_users], ['Signups (7d)', o.signups_7d],
    ['Leads', o.leads], ['Emails sent', o.emails_sent], ['Paid', o.paid_count],
    ['Revenue', '₦' + (o.revenue_kobo / 100).toLocaleString()],
  ] : [];
  const filtered = users.filter((u) => !q || (u.email + ' ' + (u.name || '')).toLowerCase().includes(q.toLowerCase()));
  const conv = growth && growth.users ? Math.round(growth.pro * 100 / growth.users) : 0;

  return (
    <AppShell active="admin" title="Admin">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2><Icon name="admin" size={20} /> Admin</h2>
          <div className="row">
            <a className="btn btn-ghost btn-sm" href="/api/admin/export/users.csv">Export users</a>
            <a className="btn btn-ghost btn-sm" href="/api/admin/export/payments.csv">Export payments</a>
          </div>
        </div>

        {/* Config & health */}
        {cfg && (
          <div className="panel" style={{ margin: '14px 0 18px' }}>
            <h3>Platform health</h3>
            <div className="row" style={{ gap: 8 }}>
              <Dot ok={cfg.storage.persistent}>{cfg.storage.persistent ? 'Storage persistent' : 'NO volume — data not saved'}</Dot>
              <span className="tag">DB {kb(cfg.db_bytes)}</span>
              <Dot ok={cfg.mailer}>Mailer {cfg.mailer ? 'on' : 'off'}</Dot>
              <Dot ok={cfg.paystack}>Paystack {cfg.paystack ? 'on' : 'off'}</Dot>
              <Dot ok={cfg.google}>Google {cfg.google ? 'on' : 'off'}</Dot>
              <span className="tag">Verify {cfg.require_verification ? 'required' : 'off'}</span>
              <Dot ok={!cfg.job.running}>{cfg.job.running ? `Jobs running: ${cfg.job.count}/${cfg.job.max}` : 'No jobs running'}</Dot>
              <span className="tag">{cfg.counts.suspended} suspended</span>
              <span className="tag">{cfg.counts.verified}/{cfg.counts.users} verified</span>
            </div>
            {!cfg.storage.persistent && <div className="banner" style={{ marginTop: 12, marginBottom: 0 }}>{cfg.storage.problem}</div>}
          </div>
        )}

        {/* Overview + growth */}
        <div className="cards">{cards.map(([l, v]) => <div className="card" key={l}><small>{l}</small><b>{v}</b></div>)}</div>
        {growth && (
          <div className="panels">
            <div className="panel"><Bars data={growth.signups} label="Signups · last 14 days" /></div>
            <div className="panel">
              <Bars data={growth.revenue} label="Revenue · last 30 days (₦)" fmt={(v) => '₦' + (v / 100).toLocaleString()} />
              <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>Free → Pro conversion: <b style={{ color: 'var(--white)' }}>{conv}%</b> ({growth.pro} of {growth.users})</div>
            </div>
          </div>
        )}

        {/* Users */}
        <div className="row" style={{ justifyContent: 'space-between', margin: '8px 0 10px' }}>
          <h3>Users</h3>
          <input placeholder="Search email or name" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240 }} />
        </div>
        <div className="tablewrap">
          <table className="data">
            <thead><tr><th>#</th><th>Email / name</th><th>Plan</th><th>Leads</th><th>Emails</th><th>Last send</th><th>Joined</th><th></th></tr></thead>
            <tbody>
              {filtered.length ? filtered.map((u) => (
                <tr key={u.id} style={u.suspended ? { opacity: 0.55 } : undefined}>
                  <td>{u.id}</td>
                  <td><b>{u.email}</b>{u.is_admin && <> <Pill kind="pro">admin</Pill></>}{u.suspended && <> <Pill kind="bad">suspended</Pill></>}{!u.email_verified && <> <Pill>unverified</Pill></>}<br /><small>{u.name || ''}</small></td>
                  <td>{u.pro ? <Pill kind="pro">pro</Pill> : <Pill>free</Pill>}<br /><small>{u.pro_until ? 'until ' + when(u.pro_until) : (u.pro ? 'perpetual' : '')}</small></td>
                  <td>{u.leads}</td><td>{u.emails}</td><td><small>{when(u.last_send) || '—'}</small></td><td><small>{when(u.created_at) || '—'}</small></td>
                  <td><button className="btn btn-ghost btn-sm" onClick={() => openUser(u.id)}>Manage</button></td>
                </tr>
              )) : <tr><td colSpan={8}><small>No users match.</small></td></tr>}
            </tbody>
          </table>
        </div>

        {/* Payments */}
        <h3 style={{ margin: '22px 0 10px' }}>Recent payments</h3>
        <div className="tablewrap">
          <table className="data">
            <thead><tr><th>When</th><th>User</th><th>Amount</th><th>Days</th><th>Status</th><th>Reference</th></tr></thead>
            <tbody>
              {pays.length ? pays.map((p, i) => (
                <tr key={i}><td><small>{when(p.created_at)}</small></td><td>{p.email || '—'}</td>
                  <td>{p.currency || ''} {(p.amount / 100).toLocaleString()}</td><td>{p.days}</td>
                  <td>{p.status === 'success' ? <Pill kind="pro">paid</Pill> : <Pill>{p.status}</Pill>}</td><td><small>{p.reference}</small></td></tr>
              )) : <tr><td colSpan={6}><small>No payments yet.</small></td></tr>}
            </tbody>
          </table>
        </div>

        {/* Audit log */}
        <details className="hist" style={{ marginTop: 18 }}>
          <summary>Admin audit log <small className="muted" style={{ fontWeight: 400 }}>— last 100 actions</small></summary>
          <div className="tablewrap" style={{ maxHeight: 300, border: 0 }}>
            <table className="data">
              <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead>
              <tbody>
                {audit.length ? audit.map((a) => (
                  <tr key={a.id}><td><small>{when(a.at)}</small></td><td><small>{a.admin_email}</small></td><td><span className="tag">{a.action}</span></td><td>{a.target_id || '—'}</td><td><small>{a.detail || ''}</small></td></tr>
                )) : <tr><td colSpan={5}><small>No actions logged yet.</small></td></tr>}
              </tbody>
            </table>
          </div>
        </details>
      {/* Detail drawer */}
      {sel && (
        <div onClick={() => setSel(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.55)', zIndex: 50, display: 'flex', justifyContent: 'flex-end' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: 460, maxWidth: '94vw', height: '100%', overflow: 'auto', background: 'var(--ink-2)', borderLeft: '1px solid var(--line)', padding: 22 }}>
            {sel.loading ? <p className="muted">Loading…</p> : (() => {
              const u = sel.user, c = sel.counts;
              return (
                <>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <h3 style={{ fontSize: 17 }}>{u.email}</h3>
                    <button className="btn btn-ghost btn-sm" onClick={() => setSel(null)}><Icon name="x" /></button>
                  </div>
                  <div className="row" style={{ gap: 6, margin: '4px 0 14px' }}>
                    {u.is_admin && <Pill kind="pro">admin</Pill>}
                    {u.pro ? <Pill kind="pro">pro{u.pro_until ? ' · until ' + when(u.pro_until) : ' · perpetual'}</Pill> : <Pill>free</Pill>}
                    {u.suspended && <Pill kind="bad">suspended</Pill>}
                    <Pill>{u.email_verified ? 'verified' : 'unverified'}</Pill>
                  </div>
                  <div className="muted" style={{ fontSize: 13 }}>{u.name || '(no name)'} · joined {when(u.created_at)}</div>
                  <div className="muted" style={{ fontSize: 13, marginBottom: 14 }}>Email setup: {sel.email_ready ? `ready (${sel.from})` : 'not configured'} · last send {when(sel.last_send) || '—'}</div>

                  <div className="cards" style={{ gridTemplateColumns: 'repeat(3,1fr)', gap: 8 }}>
                    {[['Leads', c.leads], ['With email', c.with_email], ['Searches', c.searches], ['Emails', c.emails_sent], ['Opened', c.opened], ['Clicked', c.clicked]].map(([l, v]) => (
                      <div className="card" key={l} style={{ padding: '10px 12px' }}><small>{l}</small><b style={{ fontSize: 19 }}>{v}</b></div>
                    ))}
                  </div>

                  <h4 style={{ margin: '18px 0 8px', fontSize: 14 }}>Actions</h4>
                  <div className="row" style={{ gap: 8 }}>
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doSuspend(u)} style={u.suspended ? {} : { color: 'var(--red)', borderColor: 'rgba(255,107,97,.5)' }}>{u.suspended ? 'Unsuspend' : 'Suspend'}</button>
                    {u.pro ? <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doPlan(u, 'free')}>Make free</button>
                      : <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doPlan(u, 'pro')}>Make pro</button>}
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doGrant(u)}>+30 days</button>
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doReset(u)}>Reset password</button>
                    {!u.email_verified && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doResend(u)}>Resend verify</button>}
                  </div>
                  <div className="row" style={{ gap: 8, marginTop: 10 }}>
                    <label className="muted" style={{ fontSize: 13 }}>Pro until</label>
                    <input type="date" defaultValue={u.pro_until ? u.pro_until.slice(0, 10) : ''} id="proUntil" style={{ padding: '5px 8px' }} />
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doProUntil(u, document.getElementById('proUntil').value)}>Set</button>
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => doProUntil(u, '')}>Perpetual</button>
                  </div>

                  <h4 style={{ margin: '18px 0 8px', fontSize: 14 }}>Payments</h4>
                  {sel.payments.length ? (
                    <table className="data" style={{ fontSize: 12 }}>
                      <tbody>{sel.payments.map((p, i) => (
                        <tr key={i}><td>{when(p.created_at)}</td><td>{p.currency} {(p.amount / 100).toLocaleString()}</td><td>{p.days}d</td><td>{p.status}</td></tr>
                      ))}</tbody>
                    </table>
                  ) : <p className="muted" style={{ fontSize: 13 }}>No payments.</p>}

                  <hr style={{ border: 0, borderTop: '1px solid var(--line)', margin: '18px 0' }} />
                  <button className="btn btn-ghost btn-sm" disabled={busy} style={{ color: 'var(--red)', borderColor: 'rgba(255,107,97,.5)' }} onClick={() => doDelete(u)}>Delete user &amp; all data</button>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </AppShell>
  );
}
