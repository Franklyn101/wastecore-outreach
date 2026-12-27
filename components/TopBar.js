'use client';
import { useEffect, useState } from 'react';
import Logo from './Logo';
import Icon from './Icon';
import { api } from '../lib/api';

// Shared app header. `active` highlights the current page.
export default function TopBar({ active }) {
  const [me, setMe] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { api('/api/me').then(setMe).catch(() => {}); }, []);

  async function logout() {
    try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch {}
    window.location.href = '/login';
  }
  const cls = (k) => 'navlink' + (active === k ? ' active' : '');
  const close = () => setOpen(false);

  return (
    <header className="topbar">
      <div className="wrap">
        <a className="brand" href="/dashboard"><Logo size={28} />NudgeLab</a>
        <button className="navtoggle" aria-label="Menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name={open ? 'x' : 'menu'} size={20} />
        </button>
        {open && <div className="navscrim" onClick={close} />}
        <nav className={'navlinks' + (open ? ' open' : '')}>
          <a className={cls('dashboard')} href="/dashboard" onClick={close}>Dashboard</a>
          <a className={cls('add')} href="/add" onClick={close}><Icon name="plus" /> Quick add</a>
          <a className={cls('settings')} href="/settings" onClick={close}><Icon name="settings" /> Settings</a>
          {me?.user?.is_admin && <a className={cls('admin')} href="/admin" onClick={close}><Icon name="admin" /> Admin</a>}
          {me?.user?.email && <span className="navlink email">{me.user.email}</span>}
          <a className="navlink" href="#" onClick={(e) => { e.preventDefault(); close(); logout(); }}><Icon name="logout" /> Log out</a>
        </nav>
      </div>
    </header>
  );
}
