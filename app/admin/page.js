'use client';
import { useEffect, useState, useCallback } from 'react';
import TopBar from '../../components/TopBar';
import { api, when } from '../../lib/api';

const Pill = ({ kind, children }) => (
  <span className="tag" style={kind === 'pro'
    ? { background: 'rgba(255,201,60,.18)', color: 'var(--yellow)', borderColor: 'rgba(255,201,60,.4)' }
    : {}}>{children}</span>
);

export default function AdminPage() {
  const [o, setO] = useState(null);
  const [users, setUsers] = useState([]);
  const [pays, setPays] = useState([]);

  const loadAll = useCallback(async () => {
    try {
      const [ov, us, ps] = await Promise.all([
        api('/api/admin/overview'), api('/api/admin/users'), api('/api/admin/payments'),
      ]);
      setO(ov); setUsers(us); setPays(ps);
    } catch (e) { if (/not admin/i.test(e.message)) window.location.href = '/dashboard'; }
  }, []);
  useEffect(() => { loadAll(); }, [loadAll]);

  const setPlan = async (id, plan) => { await api(`/api/admin/users/${id}/plan`, { method: 'POST', body: JSON.stringify({ plan }) }); loadAll(); };
  const grant = async (id) => { await api(`/api/admin/users/${id}/plan`, { method: 'POST', body: JSON.stringify({ days: 30 }) }); loadAll(); };
  const delUser = async (id, email) => {
    if (!confirm(`Delete ${email} and all their data? This cannot be undone.`)) return;
    await api(`/api/admin/users/${id}`, { method: 'DELETE' }); loadAll();
  };

  const cards = o ? [
    ['Users', o.users], ['Pro users', o.pro_users], ['Signups (7d)', o.signups_7d],
    ['Leads', o.leads], ['Emails sent', o.emails_sent],
    ['Paid payments', o.paid_count], ['Revenue', '₦' + (o.revenue_kobo / 100).toLocaleString()],
  ] : [];

  return (
    <>
      <TopBar active="admin" />
      <main className="wrap" style={{ padding: '24px' }}>
        <h2 style={{ marginBottom: 12 }}>🛠 Admin</h2>
        <div className="cards">
          {cards.map(([l, v]) => <div className="card" key={l}><small>{l}</small><b>{v}</b></div>)}
        </div>

        <h3 style={{ margin: '22px 0 10px' }}>Users</h3>
        <div className="tablewrap">
          <table className="data">
            <thead><tr><th>#</th><th>Email / name</th><th>Plan</th><th>Leads</th><th>Emails</th><th>Last send</th><th>Joined</th><th>Actions</th></tr></thead>
            <tbody>
              {users.length ? users.map((u) => (
                <tr key={u.id}>
                  <td>{u.id}</td>
                  <td><b>{u.email}</b>{u.is_admin && <> <Pill kind="pro">admin</Pill></>}<br /><small>{u.name || ''}</small></td>
                  <td>{u.pro ? <Pill kind="pro">pro</Pill> : <Pill>free</Pill>}<br /><small>{u.pro_until ? 'until ' + when(u.pro_until) : (u.pro ? 'perpetual' : '')}</small></td>
                  <td>{u.leads}</td><td>{u.emails}</td><td><small>{when(u.last_send) || '—'}</small></td><td><small>{when(u.created_at) || '—'}</small></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {u.pro
                      ? <button className="btn btn-ghost btn-sm" onClick={() => setPlan(u.id, 'free')}>Make free</button>
                      : <button className="btn btn-ghost btn-sm" onClick={() => setPlan(u.id, 'pro')}>Make pro</button>}
                    {' '}<button className="btn btn-ghost btn-sm" onClick={() => grant(u.id)}>+30d</button>
                    {!u.is_admin && <> <button className="btn btn-ghost btn-sm" style={{ color: 'var(--red)', borderColor: 'rgba(255,107,97,.5)' }} onClick={() => delUser(u.id, u.email)}>Delete</button></>}
                  </td>
                </tr>
              )) : <tr><td colSpan={8}><small>No users yet.</small></td></tr>}
            </tbody>
          </table>
        </div>

        <h3 style={{ margin: '22px 0 10px' }}>Recent payments</h3>
        <div className="tablewrap">
          <table className="data">
            <thead><tr><th>When</th><th>User</th><th>Amount</th><th>Days</th><th>Status</th><th>Reference</th></tr></thead>
            <tbody>
              {pays.length ? pays.map((p, i) => (
                <tr key={i}>
                  <td><small>{when(p.created_at)}</small></td><td>{p.email || '—'}</td>
                  <td>{p.currency || ''} {(p.amount / 100).toLocaleString()}</td><td>{p.days}</td>
                  <td>{p.status === 'success' ? <Pill kind="pro">paid</Pill> : <Pill>{p.status}</Pill>}</td>
                  <td><small>{p.reference}</small></td>
                </tr>
              )) : <tr><td colSpan={6}><small>No payments yet.</small></td></tr>}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}
