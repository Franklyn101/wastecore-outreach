'use client';
import { useEffect, useState, useCallback } from 'react';
import AppShell from '../../components/AppShell';
import Icon from '../../components/Icon';
import { api } from '../../lib/api';
import { toast } from '../../lib/toast';

const pct = (a, b) => (b ? Math.round((a * 100) / b) + '%' : '—');
const areaLabel = (a) => (a ? a.replace('|', ' › ') : 'All leads');

export default function Campaigns() {
  const [list, setList] = useState(null);
  const [me, setMe] = useState(null);
  const [cats, setCats] = useState([]);
  const [areaOpts, setAreaOpts] = useState([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', area: '', category: '' });
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => { try { setList(await api('/api/campaigns')); } catch {} }, []);
  useEffect(() => {
    load();
    api('/api/me').then(setMe).catch(() => {});
    api('/api/categories').then(setCats).catch(() => {});
    api('/api/locations').then((loc) => {
      const opts = [];
      const byState = {};
      for (const h of loc.have || []) { if (!h.state) continue; (byState[h.state] ||= []).push(h); }
      for (const [st, rows] of Object.entries(byState)) {
        opts.push([st, `${st} (${rows.reduce((a, r) => a + r.n, 0)})`]);
        for (const r of rows) if (r.city) opts.push([`${st}|${r.city}`, `   ${st} › ${r.city} (${r.n})`]);
      }
      setAreaOpts(opts);
    }).catch(() => {});
  }, [load]);

  async function create(e) {
    e.preventDefault();
    if (!form.name.trim()) return;
    try {
      await api('/api/campaigns', { method: 'POST', body: JSON.stringify(form) });
      setForm({ name: '', area: '', category: '' }); setCreating(false); toast.success('Campaign created'); load();
    } catch (err) { toast.error(err.message || 'Could not create'); }
  }
  async function patch(id, body) { await api('/api/campaigns/' + id, { method: 'PATCH', body: JSON.stringify(body) }); load(); }
  async function remove(c) { if (!(await toast.confirm({ message: `Delete “${c.name}”? Sent history stays on your leads.`, confirmLabel: 'Delete', danger: true }))) return; await api('/api/campaigns/' + c.id, { method: 'DELETE' }); load(); }
  async function rename(c) { const n = await toast.prompt({ message: 'Rename campaign', defaultValue: c.name, confirmLabel: 'Rename' }); if (n && n.trim()) patch(c.id, { name: n.trim() }); }

  async function run(c, step, live) {
    if (live && me && !me.emailReady) { toast.error('Connect your email under Settings first.'); return; }
    if (live && !(await toast.confirm({ message: `Send ${step === 2 ? 'follow-ups' : 'the first email'} for real to “${c.name}”?`, confirmLabel: 'Send for real' }))) return;
    const [state, city] = (c.area || '').split('|');
    try {
      await api('/api/jobs/send', { method: 'POST', body: JSON.stringify({ campaignId: c.id, step, live, state: state || undefined, city: city || undefined, only: c.category ? [c.category] : undefined }) });
      setRunning(true);
      toast.success(live ? 'Sending…' : 'Preview running…');
      const poll = async () => {
        const j = await api('/api/jobs');
        if (j.running) return setTimeout(poll, 1500);
        setRunning(false); load();
        const line = (j.log || []).slice(-1)[0] || 'Done.';
        toast.success(line);
      };
      setTimeout(poll, 1500);
    } catch (err) { setRunning(false); toast.error(err.message || 'Could not start'); }
  }

  const newBtn = <button className="btn btn-primary btn-sm" onClick={() => setCreating((v) => !v)}><Icon name="plus" size={14} /> New campaign</button>;

  return (
    <AppShell active="campaigns" title="Campaigns" actions={newBtn}>
      {creating && (
        <form className="panel" onSubmit={create} style={{ marginBottom: 16 }}>
          <h3 style={{ marginBottom: 10 }}>New campaign</h3>
          <div className="row mb">
            <input placeholder="Campaign name — e.g. Lagos dentists Q1" style={{ flex: 1, minWidth: 220 }} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="row mb">
            <select value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })}>
              <option value="">All areas</option>
              {areaOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="">All categories</option>
              {cats.map((c) => <option key={c} value={c}>{c.replace('_', ' ')}</option>)}
            </select>
            <button className="btn btn-primary btn-sm" type="submit">Create</button>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setCreating(false)}>Cancel</button>
          </div>
          <small className="muted">A campaign targets leads in this area/category and sends your 2-step email sequence. Edit the emails under <a href="/settings" style={{ color: 'var(--yellow)' }}>Settings → Your message</a>.</small>
        </form>
      )}

      {me && !me.emailReady && <div className="notice"><Icon name="mail" /> Connect your sending email under <a href="/settings">Settings</a> to send campaigns. You can create them now and send once email is set up.</div>}

      {list === null ? <div className="muted">Loading…</div> : list.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '44px 20px' }}>
          <div style={{ color: 'var(--dim)', marginBottom: 8 }}><Icon name="send" size={32} /></div>
          <h3 style={{ marginBottom: 6 }}>No campaigns yet</h3>
          <p className="muted" style={{ maxWidth: 420, margin: '0 auto 14px' }}>A campaign is a target audience plus your 2-step email sequence. Create one to start sending in an organized, trackable way.</p>
          <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}><Icon name="plus" size={14} /> New campaign</button>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {list.map((c) => {
            const s = c.stats;
            return (
              <div className="panel" key={c.id} style={{ padding: '16px 18px' }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div className="row" style={{ gap: 8 }}>
                      <b style={{ color: 'var(--white)', fontSize: 15 }}>{c.name}</b>
                      <span className={'st-tag st-' + (c.status === 'active' ? 'interested' : 'replied')}>{c.status}</span>
                    </div>
                    <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                      <Icon name="pin" size={11} /> {areaLabel(c.area)}{c.category ? ` · ${c.category.replace('_', ' ')}` : ''}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn btn-ghost btn-sm" onClick={() => rename(c)}>Rename</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => patch(c.id, { status: c.status === 'active' ? 'paused' : 'active' })}>{c.status === 'active' ? 'Pause' : 'Resume'}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => remove(c)} title="Delete"><Icon name="trash" size={13} /></button>
                  </div>
                </div>

                {/* sequence */}
                <div className="seq">
                  <div className="seq-step"><span className="seq-dot">1</span><div><b>First email</b><div className="muted">sent now</div></div></div>
                  <div className="seq-line" />
                  <div className="seq-step"><span className="seq-dot">2</span><div><b>Follow-up</b><div className="muted">a few days later, if no reply</div></div></div>
                  <a className="muted seq-edit" href="/settings">Edit emails →</a>
                </div>

                {/* stats */}
                <div className="cstats">
                  <div><b>{s.sent}</b><small>sent</small></div>
                  <div><b>{pct(s.opened, s.sent)}</b><small>opened</small></div>
                  <div><b>{pct(s.clicked, s.sent)}</b><small>clicked</small></div>
                  <div><b>{s.replied}</b><small>replied</small></div>
                </div>

                {/* run */}
                <div className="row" style={{ gap: 8, marginTop: 4 }}>
                  <button className="btn btn-ghost btn-sm" disabled={running} onClick={() => run(c, 1, false)}>Preview first email</button>
                  <button className="btn btn-primary btn-sm" disabled={running || c.status !== 'active'} onClick={() => run(c, 1, true)}><Icon name="send" size={13} /> Send first email</button>
                  <button className="btn btn-ghost btn-sm" disabled={running || c.status !== 'active'} onClick={() => run(c, 2, true)}>Send follow-up</button>
                  {running && <span className="st-running">· sending…</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </AppShell>
  );
}
