'use client';
import { useEffect, useState, useCallback } from 'react';
import AppShell from '../../components/AppShell';
import Icon from '../../components/Icon';
import { api, when } from '../../lib/api';
import { toast } from '../../lib/toast';

const STATUSES = ['new', 'contacted', 'replied', 'interested', 'customer', 'not_interested'];
const label = (s) => s.replace('_', ' ');

export default function Inbox() {
  const [data, setData] = useState({ rows: [], imapReady: false, count: 0 });
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api('/api/inbox')); } catch {} finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function checkNow() {
    if (!data.imapReady) { window.location.href = '/settings'; return; }
    setChecking(true);
    try {
      await api('/api/jobs/replies', { method: 'POST', body: '{}' });
      const poll = async () => {
        const j = await api('/api/jobs');
        if (j.running) return setTimeout(poll, 1500);
        setChecking(false);
        await load();
        const line = (j.log || []).find((l) => /repl/i.test(l)) || 'Inbox checked.';
        toast.success(line);
      };
      setTimeout(poll, 1500);
    } catch (e) { setChecking(false); toast.error(e.message || 'Could not check replies'); }
  }

  async function setStatus(id, status) {
    try {
      await api('/api/businesses/' + id, { method: 'PATCH', body: JSON.stringify({ status }) });
      setData((d) => ({ ...d, rows: d.rows.map((r) => (r.id === id ? { ...r, status } : r)) }));
    } catch (e) { toast.error(e.message || 'Could not update'); }
  }

  const actions = (
    <button className="btn btn-primary btn-sm" onClick={checkNow} disabled={checking}>
      <Icon name="reply" size={14} /> {checking ? 'Checking…' : 'Check replies now'}
    </button>
  );

  return (
    <AppShell active="inbox" title="Inbox" actions={actions}>
      {!data.imapReady && (
        <div className="notice"><Icon name="mail" /> Connect your inbox (IMAP) under <a href="/settings">Settings</a> and NudgeLab will automatically detect prospects who reply and list them here.</div>
      )}

      {loading ? <div className="muted">Loading…</div> : data.rows.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '44px 20px' }}>
          <div style={{ color: 'var(--dim)', marginBottom: 8 }}><Icon name="inbox" size={34} /></div>
          <h3 style={{ marginBottom: 6 }}>No replies yet</h3>
          <p className="muted" style={{ maxWidth: 420, margin: '0 auto' }}>
            When a prospect emails you back, they show up here — and their follow-ups stop automatically.
            {data.imapReady ? ' Hit “Check replies now” after you’ve sent a batch.' : ''}
          </p>
        </div>
      ) : (
        <>
          <p className="muted" style={{ margin: '0 0 12px' }}>{data.count} {data.count === 1 ? 'prospect has' : 'prospects have'} replied.</p>
          <div style={{ display: 'grid', gap: 10 }}>
            {data.rows.map((r) => {
              const sent = r.last_sent;
              return (
                <div className="panel" key={r.id} style={{ padding: '14px 16px' }}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <b style={{ color: 'var(--white)' }}>{r.name}</b>
                        <span className={'st-tag st-' + r.status}>{label(r.status)}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 13 }}>
                        {r.email}{(r.city || r.state) ? ` · ${[r.city, r.state].filter(Boolean).join(', ')}` : ''}
                      </div>
                    </div>
                    <span className="muted" style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>{when(r.replied_at)}</span>
                  </div>

                  <div style={{ margin: '10px 0', paddingLeft: 12, borderLeft: '2px solid var(--yellow)' }}>
                    <div style={{ color: 'var(--white)' }}>{r.reply_subject || <span className="muted">(no subject)</span>}</div>
                    {sent && <div className="muted" style={{ fontSize: 12.5, marginTop: 3 }}>
                      You sent {sent.step === 2 ? 'a follow-up' : 'the first email'} · {when(sent.sent_at)}
                      {sent.opened_at ? ' · opened' : ''}{sent.clicked_at ? ' · clicked' : ''}
                    </div>}
                  </div>

                  <div className="row" style={{ gap: 8 }}>
                    <a className="btn btn-primary btn-sm" href={`mailto:${r.email}?subject=${encodeURIComponent('Re: ' + (r.reply_subject || ''))}`}>
                      <Icon name="send" size={13} /> Reply
                    </a>
                    <select value={r.status} onChange={(e) => setStatus(r.id, e.target.value)} title="Update status">
                      {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
                    </select>
                    <a className="btn btn-ghost btn-sm" href="/dashboard#leads">View in Leads</a>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </AppShell>
  );
}
