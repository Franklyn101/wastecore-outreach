'use client';
import { useEffect, useState } from 'react';
import Logo from './Logo';
import Icon from './Icon';
import { api } from '../lib/api';

// Persistent left-sidebar app shell. Each page renders its content as children.
// `active` highlights the current section; `title`/`actions` fill the page header.
const NAV = [
  { key: 'dashboard', label: 'Leads', icon: 'leads', href: '/dashboard' },
  { key: 'campaigns', label: 'Campaigns', icon: 'send', href: '/campaigns' },
  { key: 'inbox', label: 'Inbox', icon: 'inbox', href: '/inbox' },
  { key: 'analytics', label: 'Analytics', icon: 'analytics', href: '/analytics' },
  { key: 'settings', label: 'Settings', icon: 'settings', href: '/settings' },
];

export default function AppShell({ active, title, actions, children }) {
  const [me, setMe] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { api('/api/me').then(setMe).catch(() => {}); }, []);
  const close = () => setOpen(false);

  async function logout() {
    try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch {}
    window.location.href = '/login';
  }
  const link = (n) => (
    <a key={n.key} className={'side-link' + (active === n.key ? ' active' : '')} href={n.href} onClick={close}>
      <Icon name={n.icon} size={18} /> {n.label}
    </a>
  );

  return (
    <div className="shell">
      {open && <div className="navscrim" onClick={close} />}
      <aside className={'side' + (open ? ' open' : '')}>
        <a className="brand" href="/dashboard"><Logo size={26} />NudgeLab</a>
        <a className="side-cta" href="/add" onClick={close}><Icon name="plus" size={16} /> Quick add lead</a>
        <nav className="side-nav">
          {NAV.map(link)}
          {me?.user?.is_admin && link({ key: 'admin', label: 'Admin', icon: 'admin', href: '/admin' })}
        </nav>
        <div className="side-foot">
          {me?.user?.email && <span className="side-email" title={me.user.email}>{me.user.email}</span>}
          <a className="side-link" href="#" onClick={(e) => { e.preventDefault(); logout(); }}><Icon name="logout" size={18} /> Log out</a>
        </div>
      </aside>
      <div className="shell-main">
        <header className="shell-top">
          <button className="navtoggle" aria-label="Menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <Icon name={open ? 'x' : 'menu'} size={20} />
          </button>
          <h1 className="page-title">{title}</h1>
          <div className="page-actions">{actions}</div>
        </header>
        <div className="shell-body">{children}</div>
      </div>
    </div>
  );
}
