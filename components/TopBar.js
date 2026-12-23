'use client';
import { useEffect, useState } from 'react';
import Logo from './Logo';
import Icon from './Icon';
import { api } from '../lib/api';

// Shared app header. `active` highlights the current page.
export default function TopBar({ active }) {
  const [me, setMe] = useState(null);
  useEffect(() => { api('/api/me').then(setMe).catch(() => {}); }, []);

  async function logout() {
    try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch {}
    window.location.href = '/login';
  }
  const cls = (k) => 'navlink' + (active === k ? ' active' : '');

  return (
    <header className="topbar">
      <div className="wrap">
        <a className="brand" href="/dashboard"><Logo size={28} />NudgeLab</a>
        <nav className="navlinks">
          <a className={cls('dashboard')} href="/dashboard">Dashboard</a>
          <a className={cls('add')} href="/add"><Icon name="plus" /> Quick add</a>
          <a className={cls('settings')} href="/settings"><Icon name="settings" /> Settings</a>
          {me?.user?.is_admin && <a className={cls('admin')} href="/admin"><Icon name="admin" /> Admin</a>}
          {me?.user?.email && <span className="navlink email">{me.user.email}</span>}
          <a className="navlink" href="#" onClick={(e) => { e.preventDefault(); logout(); }}><Icon name="logout" /> Log out</a>
        </nav>
      </div>
    </header>
  );
}
