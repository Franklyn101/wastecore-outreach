'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import TopBar from '../../components/TopBar';
import Icon from '../../components/Icon';
import { api, when } from '../../lib/api';
import { toast } from '../../lib/toast';

const STATUSES = ['new', 'contacted', 'replied', 'interested', 'customer', 'not_interested'];
const SRC = { osm: 'OpenStreetMap', google: 'Google', csv: 'CSV import' };
const ICON = { email: 'mail', whatsapp: 'chat', sms: 'phone' };
const ls = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

function MsgBadge({ m }) {
  const tags = [];
  if (m.status === 'failed') tags.push(<i className="f" key="f" title={m.delivery_status || ''}>failed</i>);
  else {
    if (m.delivered_at) tags.push(<i className="d" key="d" title={when(m.delivered_at)}>delivered</i>);
    if (m.opened_at) tags.push(<i className="o" key="o" title={'first ' + when(m.opened_at)}>{m.channel === 'whatsapp' ? 'read' : 'opened'}{m.open_count > 1 ? ' ×' + m.open_count : ''}</i>);
    if (m.clicked_at) tags.push(<i className="c" key="c" title={'first ' + when(m.clicked_at)}>clicked{m.click_count > 1 ? ' ×' + m.click_count : ''}</i>);
  }
  return <span className="ev" title={'sent ' + when(m.sent_at)}><Icon name={ICON[m.channel]} size={13} /> {m.step === 2 ? 'follow-up' : 'sent'}{tags}</span>;
}

export default function Dashboard() {
  const [me, setMe] = useState(null);
  const [plan, setPlan] = useState(null);
  const [stats, setStats] = useState(null);
  const [quota, setQuota] = useState(null);
  const [health, setHealth] = useState(null);
  const [cats, setCats] = useState([]);
  const [sources, setSources] = useState(null);
  const [loc, setLoc] = useState({ states: [], have: [], default: '' });
  const [hist, setHist] = useState([]);
  const [active, setActive] = useState(null);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const rowsRef = useRef([]);
  const [log, setLog] = useState('Idle.');
  const [running, setRunning] = useState(false);

  // find panel
  const [place, setPlace] = useState('');
  const [fstate, setFstate] = useState('');
  const [fcity, setFcity] = useState('');
  const [selCats, setSelCats] = useState(() => new Set());
  // send panel
  const [sarea, setSarea] = useState('');
  const [step, setStep] = useState('1');
  const [slimit, setSlimit] = useState('');
  const [live, setLive] = useState(false);
  // filters
  const [icps, setIcps] = useState(null);
  const [icpBusy, setIcpBusy] = useState(false);
  const [q, setQ] = useState('');
  const [farea, setFarea] = useState('');
  const [fcat, setFcat] = useState('');
  const [fstatus, setFstatus] = useState('');
  const [fhas, setFhas] = useState('');

  const activeRef = useRef(null); activeRef.current = active;
  const lastRunning = useRef(false);
  const fileRef = useRef(null);
  const qTimer = useRef(null);

  const loadStats = useCallback(async () => {
    const s = await api('/api/stats'); setStats(s); setQuota(s.quota);
  }, []);
  const loadMe = useCallback(async () => {
    const d = await api('/api/me'); setMe(d); setQuota(d.quota);
    try { setPlan(await api('/api/plan')); } catch {}
  }, []);
  const loadCats = useCallback(async () => { setCats(await api('/api/categories')); }, []);
  const loadSources = useCallback(async () => { try { setSources(await api('/api/sources')); } catch {} }, []);
  const loadHealth = useCallback(async () => { try { setHealth(await api('/api/health')); } catch {} }, []);

  const loadLocations = useCallback(async () => {
    const d = await api('/api/locations'); setLoc(d);
    const saved = ls.get('wc_loc', {});
    setFstate((cur) => cur || saved.state || d.default || 'Bayelsa');
    setFcity((cur) => cur || saved.city || '');
    return d;
  }, []);

  const loadHistory = useCallback(async () => { const h = await api('/api/searches'); setHist(h); return h; }, []);

  const PAGE = 200;
  const load = useCallback(async (keep = false) => {
    const [st = '', ci = ''] = (farea || '').split('|');
    const want = keep ? Math.min(Math.max(rowsRef.current.length, PAGE), 500) : PAGE;
    const p = new URLSearchParams({ q, category: fcat, status: fstatus, has: fhas, state: st, city: ci, search: activeRef.current || '', limit: String(want), offset: '0' });
    ls.set('wc_filters', { q, area: farea, cat: fcat, status: fstatus, has: fhas, active: activeRef.current });
    const r = await api('/api/businesses?' + p);
    setRows(r.rows || []); setTotal(r.total || 0);
  }, [q, farea, fcat, fstatus, fhas]);
  const loadMore = useCallback(async () => {
    const [st = '', ci = ''] = (farea || '').split('|');
    const p = new URLSearchParams({ q, category: fcat, status: fstatus, has: fhas, state: st, city: ci, search: activeRef.current || '', limit: String(PAGE), offset: String(rowsRef.current.length) });
    const r = await api('/api/businesses?' + p);
    setRows((prev) => [...prev, ...(r.rows || [])]); setTotal(r.total || 0);
  }, [q, farea, fcat, fstatus, fhas]);
  useEffect(() => { rowsRef.current = rows; }, [rows]);

  // initial load
  useEffect(() => {
    (async () => {
      await loadMe(); loadHealth(); await loadCats(); loadSources();
      await loadLocations(); const h = await loadHistory();
      const f = ls.get('wc_filters', {});
      setQ(f.q || ''); setFcat(f.cat || ''); setFstatus(f.status || ''); setFhas(f.has || '');
      if (f.area) setFarea(f.area);
      if (h.some((x) => x.id === f.active)) setActive(f.active);
      loadStats();
    })();
    // returning from Paystack
    const u = new URLSearchParams(window.location.search).get('upgraded');
    if (u === '1') { setTimeout(() => toast.success('Payment received — you are now on Pro. Thank you!'), 300); window.history.replaceState({}, '', '/dashboard'); }
    else if (u === '0') { setTimeout(() => toast.error('Payment was not completed. If you were charged, it will apply shortly.'), 300); window.history.replaceState({}, '', '/dashboard'); }
  }, [loadMe, loadHealth, loadCats, loadSources, loadLocations, loadHistory, loadStats]);

  // reload table when filters/active change
  useEffect(() => { load(); }, [load, active]);

  // periodic refresh
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') { loadStats(); load(true); } }, 30000);
    return () => clearInterval(t);
  }, [loadStats, load]);

  // poll job status
  const poll = useCallback(async () => {
    const j = await api('/api/jobs');
    setLog(j.log?.join('\n') || 'Idle.');
    setRunning(!!j.running);
    if (j.running) { lastRunning.current = true; if (/^(osm|discover)$/.test(j.name)) loadHistory(); setTimeout(poll, 1500); }
    else {
      loadLocations(); loadStats(); loadSources();
      const h = await loadHistory();
      if (/^(osm|discover)$/.test(j.name || '') && lastRunning.current && h[0]?.status === 'done') openSearch(h[0].id);
      else load();
      lastRunning.current = false;
    }
  }, [loadHistory, loadLocations, loadStats, loadSources, load]);
  useEffect(() => { poll(); /* eslint-disable-next-line */ }, []);

  function openSearch(id) {
    setActive(id); setFarea(''); setFcat(''); setFstatus(''); setFhas(''); setQ('');
    setTimeout(() => document.getElementById('leads')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }
  async function removeSearch(id) {
    if (!confirm('Remove this search from history? The businesses it found stay in your leads.')) return;
    await api('/api/searches/' + id, { method: 'DELETE' });
    if (active === id) setActive(null);
    loadHistory().then(load);
  }

  const toggleCat = (c) => setSelCats((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n; });
  function findLoc() {
    if (place.trim()) return { place: place.trim() };
    const l = { state: fstate, city: fcity }; ls.set('wc_loc', l); return l;
  }
  async function job(name, body) {
    try { await api('/api/jobs/' + name, { method: 'POST', body: JSON.stringify(body) }); poll(); }
    catch (e) { toast.error(e.message); }
  }
  function send() {
    if (live && me && !me.emailReady) { toast.error('Add your email details under Settings before sending.'); window.location.href = '/settings'; return; }
    if (live && !confirm('Send real emails now?')) return;
    const [st = '', ci = ''] = (sarea || '').split('|');
    if (live && !st && !confirm('This will email businesses in ALL areas. Continue?')) return;
    job('send', { state: st, city: ci, step, limit: slimit || undefined, only: [...selCats], live });
  }
  async function patch(id, body) { await api('/api/businesses/' + id, { method: 'PATCH', body: JSON.stringify(body) }); loadStats(); }
  async function saveContact(id, field, value, el) {
    const v = (value || '').trim(); if (!v) return;
    try { await api('/api/businesses/' + id, { method: 'PATCH', body: JSON.stringify({ [field]: v }) }); load(true); loadStats(); }
    catch (e) { if (el) el.style.borderColor = 'var(--red)'; toast.error(e.message); }
  }
  async function importCsv(file) {
    if (!file) return;
    try {
      const r = await api('/api/import?' + new URLSearchParams({ state: fstate, city: fcity || '', file: file.name }),
        { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await file.text() });
      toast.success(`Imported ${r.rows} rows, ${r.inserted} new businesses. Rows without a state were put in ${fstate}${fcity ? ', ' + fcity : ''}.`);
      loadLocations(); loadStats(); loadHistory().then(() => openSearch(r.search_id));
    } catch (e) { toast.error('Import failed: ' + e.message); }
  }
  async function upgrade() {
    try { const d = await api('/api/pay/init', { method: 'POST', body: '{}' }); if (d.url) window.location.href = d.url; }
    catch (e) { toast.error(/not set up/i.test(e.message) ? e.message : 'Could not start checkout: ' + e.message); }
  }
  async function suggestICP() {
    setIcpBusy(true);
    try { const d = await api('/api/ai/icp', { method: 'POST', body: '{}' }); setIcps(d.icps || []); }
    catch (e) { toast.error(e.message); }
    setIcpBusy(false);
  }
  function applyIcp(i) {
    setPlace(i.query || '');
    setSelCats(new Set(i.categories || []));
  }
  async function resendVerify() {
    try { const d = await api('/api/verify/resend', { method: 'POST', body: '{}' }); toast.success(d.already ? 'Your email is already confirmed.' : 'Confirmation email sent — check your inbox.'); }
    catch (e) { toast.error(e.message); }
  }
  const onQ = (v) => { setQ(v); clearTimeout(qTimer.current); qTimer.current = setTimeout(load, 300); };

  // derived: area options (states/cities that already have leads)
  const areaOpts = [];
  const byState = {};
  for (const h of loc.have || []) { if (!h.state) continue; (byState[h.state] ||= []).push(h); }
  for (const [st, list] of Object.entries(byState)) {
    areaOpts.push([st, `${st} (${list.reduce((a, r) => a + r.n, 0)})`]);
    for (const r of list) if (r.city) areaOpts.push([`${st}|${r.city}`, `   ${st} › ${r.city} (${r.n})`]);
  }
  const cities = loc.states.find((s) => s.name === fstate)?.cities || [];

  // stat cards
  const sent = (ch) => (stats?.sent || []).filter((x) => x.channel === ch).reduce((a, x) => a + x.n, 0);
  const st = (k) => (stats?.by_status?.find((x) => x.status === k) || {}).n || 0;
  const cards = stats ? [
    ['Businesses', stats.businesses], ['With email', stats.with_email], ['With phone', stats.with_phone],
    ['Emails sent', sent('email'), `${stats.sent_today.email} today`],
    ['Replied / interested', st('replied') + st('interested')],
    ['Customers', st('customer')], ['Opted out', stats.opted_out],
  ] : [];
  const emailRows = (stats?.engagement || []).filter((r) => r.channel === 'email');
  const activeHist = hist.find((x) => x.id === active);

  const gbtn = (() => {
    if (!sources) return { disabled: true, label: 'Search Google Places', title: '' };
    if (!sources.google) return { disabled: true, label: 'Search Google Places', title: 'Add GOOGLE_PLACES_API_KEY in Railway to enable' };
    const u = sources.google_usage;
    if (u?.daily_limit) return { disabled: u.left_today <= 0, label: `Search Google Places (${u.left_today} left today)`, title: `${u.used_today} of ${u.daily_limit} used today` };
    return { disabled: false, label: 'Search Google Places', title: '' };
  })();

  return (
    <>
      <TopBar active="dashboard" />
      <main className="wrap" style={{ padding: '20px 24px' }}>
        {/* notices */}
        {me?.verify_required && <div className="notice warn"><Icon name="warn" /> Please confirm your email to start sending. Check your inbox, or <a href="#" onClick={(e) => { e.preventDefault(); resendVerify(); }}>resend the link</a>.</div>}
        {me && !me.emailReady && <div className="notice"><Icon name="mail" /> Email isn&apos;t set up yet — <a href="/settings">add your email details</a> so you can send. You can still find and collect leads now.</div>}
        {quota?.pro && <div className="notice"><div className="quota"><span><Icon name="star" /> <b>Pro plan</b> — unlimited leads and emails{quota.pro_until ? ` · until ${when(quota.pro_until)}` : ''}</span></div></div>}
        {quota && !quota.pro && (
          <div className={'notice' + (quota.leads.left <= 10 || quota.emails.left <= 5 ? ' warn' : '')}>
            <div className="quota">
              <span>Free plan · <b>{quota.leads.used}/{quota.leads.limit}</b> leads{quota.leads.left <= 0 ? ' (full)' : ` (${quota.leads.left} left)`}</span>
              <span><b>{quota.emails.used}/{quota.emails.limit}</b> emails sent{quota.emails.left <= 0 ? ' (used up)' : ` (${quota.emails.left} left)`}</span>
              <button className="btn btn-primary btn-sm" onClick={upgrade}>Upgrade{plan?.price_ngn ? ` (₦${Number(plan.price_ngn).toLocaleString()}/mo)` : ''}</button>
            </div>
          </div>
        )}

        {/* stat cards */}
        <div className="cards">
          {cards.map(([l, v, sub]) => <div className="card" key={l}><small>{l}</small><b>{v}</b>{sub && <small>{sub}</small>}</div>)}
        </div>

        {/* storage banner */}
        {health && !health.persistent && (
          <div className="banner"><span className="t"><Icon name="warn" /> Your leads are not being saved permanently</span>{health.problem}
            <br /><small>Fix: in Railway, attach a Volume at <code>/data</code>, then add <code>DB_PATH=/data/outreach.db</code>.</small></div>
        )}

        {/* engagement */}
        <div className="tablewrap" style={{ marginBottom: 18 }}>
          <table className="data">
            <thead><tr><th>Channel</th><th>Sent</th><th>Delivered</th><th>Opened / read</th><th>Clicked</th></tr></thead>
            <tbody>
              {emailRows.length ? emailRows.map((r) => {
                const pct = (a, b) => (b ? Math.round(a * 100 / b) + '%' : '—');
                return <tr key={r.channel}><td><Icon name="mail" size={13} /> Email</td><td>{r.sent}</td><td><small>n/a</small></td>
                  <td>{r.opened} <small>({pct(r.opened, r.sent)})</small></td><td>{r.clicked} <small>({pct(r.clicked, r.sent)})</small></td></tr>;
              }) : <tr><td colSpan={5}><small>Nothing sent yet.</small></td></tr>}
            </tbody>
          </table>
        </div>

        {/* find + send / activity */}
        <div className="panels">
          <div className="panel">
            <h3>1 · Find businesses</h3>
            {me?.ai_enabled && (
              <div style={{ marginBottom: 10 }}>
                <button className="btn btn-ghost btn-sm" disabled={icpBusy} onClick={suggestICP}><Icon name="sparkles" /> {icpBusy ? 'Thinking…' : 'Suggest who to target (AI)'}</button>
                {icps && (icps.length ? (
                  <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
                    {icps.map((i, n) => (
                      <div key={n} style={{ background: 'var(--ink-3)', border: '1px solid var(--line)', borderRadius: 10, padding: '10px 12px' }}>
                        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                          <b style={{ color: 'var(--white)' }}>{i.label}</b>
                          <span className="tag" style={{ background: 'rgba(255,201,60,.16)', color: 'var(--yellow)', borderColor: 'rgba(255,201,60,.4)' }}>{i.fit}% fit</span>
                        </div>
                        {i.why && <div className="muted" style={{ fontSize: 12.5, margin: '4px 0 8px' }}>{i.why}</div>}
                        <button className="btn btn-primary btn-sm" onClick={() => applyIcp(i)}>Use this {i.query ? `· ${i.query}` : ''}</button>
                      </div>
                    ))}
                  </div>
                ) : <div className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>No suggestions — add your offer under Settings and try again.</div>)}
              </div>
            )}
            <div className="row mb">
              <input placeholder="Search any location — e.g. Accra, Ghana" style={{ flex: 1, minWidth: 220 }} value={place} onChange={(e) => setPlace(e.target.value)} />
            </div>
            <div className="row mb" style={{ opacity: place.trim() ? 0.4 : 1 }}>
              <small className="muted">or pick in Nigeria:</small>
              <select value={fstate} onChange={(e) => { setFstate(e.target.value); setFcity(''); }}>
                {loc.states.map((s) => <option key={s.name}>{s.name}</option>)}
              </select>
              <select value={fcity} onChange={(e) => setFcity(e.target.value)}>
                <option value="">Whole state</option>
                {cities.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div className="row mb chips">
              {cats.map((c) => (
                <label key={c}><input type="checkbox" checked={selCats.has(c)} onChange={() => toggleCat(c)} /> {c.replace('_', ' ')}</label>
              ))}
            </div>
            <div className="row mb">
              <button className="btn btn-primary btn-sm" onClick={() => job('osm', { only: [...selCats], ...findLoc() })}>Search OpenStreetMap</button>
              <button className="btn btn-ghost btn-sm" disabled={gbtn.disabled} title={gbtn.title} onClick={() => job('discover', { only: [...selCats], ...findLoc() })}>{gbtn.label}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => job('enrich', {})}>Find emails on websites</button>
              <a className="btn btn-ghost btn-sm" href={'/api/export.csv?' + new URLSearchParams(active ? { search: active } : { state: fstate, city: fcity })}>Export CSV</a>
            </div>
            <div className="row">
              <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={(e) => { importCsv(e.target.files[0]); e.target.value = ''; }} />
              <button className="btn btn-ghost btn-sm" onClick={() => fileRef.current?.click()}>Import CSV</button>
              <small className="muted">Columns: name, category, state, city, phone, email, website, address</small>
            </div>

            <h3 className="mt">2 · Send cold emails</h3>
            <div className="row mb">
              <select value={sarea} onChange={(e) => setSarea(e.target.value)} title="Which businesses to email">
                <option value="">All areas</option>
                {areaOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <select value={step} onChange={(e) => setStep(e.target.value)}>
                <option value="1">First email</option><option value="2">Follow-up</option>
              </select>
              <input type="number" placeholder="Limit" style={{ width: 90 }} value={slimit} onChange={(e) => setSlimit(e.target.value)} />
              <label className="row" style={{ gap: 5 }}><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> <span className="err" style={{ fontWeight: 600 }}>Send for real</span></label>
              <button className="btn btn-primary btn-sm" onClick={send}>Run</button>
            </div>
            <small className="muted">Unticked = preview only. Only businesses with an email are contacted. Edit your message under <a href="/settings" style={{ color: 'var(--yellow)' }}>Settings</a>.</small>
            <h3 className="mt">3 · Check for replies</h3>
            <div className="row">
              <button className="btn btn-ghost btn-sm" onClick={() => (me?.imapReady ? job('replies', {}) : (window.location.href = "/settings"))}><Icon name="reply" /> Check replies now</button>
              <small className="muted">{me?.imapReady ? 'Scans your inbox and marks leads who replied — follow-ups to them stop automatically.' : 'Add your inbox (IMAP) under Settings to auto-detect replies.'}</small>
            </div>
          </div>

          <div className="panel">
            <h3>Activity {running && <span className="st-running">· running…</span>}</h3>
            <pre className="log">{log}</pre>
          </div>
        </div>

        {/* search history */}
        <details className="hist" open>
          <summary>Search history <small className="muted" style={{ fontWeight: 400 }}>— every search and import is saved here</small></summary>
          <div className="tablewrap" style={{ maxHeight: 300, border: 0 }}>
            <table className="data">
              <thead><tr><th>When</th><th>Source</th><th>Area</th><th>Types</th><th>Businesses</th><th>Phone / email</th><th></th></tr></thead>
              <tbody>
                {hist.length ? hist.map((h) => (
                  <tr key={h.id}>
                    <td><small>{when(h.started_at)}</small></td>
                    <td>{SRC[h.source] || h.source}{h.label && h.source === 'csv' && <><br /><small>{h.label}</small></>}</td>
                    <td>{[h.city, h.state].filter(Boolean).join(', ') || '—'}</td>
                    <td><small>{(h.categories || '').replace(/,/g, ', ') || 'all'}</small></td>
                    <td className={'st-' + h.status}>{h.status === 'running' ? 'running…' : h.status === 'failed' ? 'failed' : <>{h.found} <small>({h.inserted} new)</small></>}</td>
                    <td><small>{h.with_phone} / {h.with_email}</small></td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {!!h.found && <><button className="btn btn-ghost btn-sm" onClick={() => openSearch(h.id)}>View</button> <a className="btn btn-ghost btn-sm" href={`/api/export.csv?search=${h.id}`}>CSV</a> </>}
                      <button className="btn btn-ghost btn-sm" title="Remove from history" onClick={() => removeSearch(h.id)}><Icon name="x" size={13} /></button>
                    </td>
                  </tr>
                )) : <tr><td colSpan={7}><small>No searches yet. Pick a state and click Search.</small></td></tr>}
              </tbody>
            </table>
          </div>
        </details>

        {/* leads filters */}
        <div className="row mb" id="leads">
          {active && <span className="chip-active">Showing: {activeHist ? `${SRC[activeHist.source]} · ${[activeHist.city, activeHist.state].filter(Boolean).join(', ')} · ${when(activeHist.started_at)}` : 'search #' + active}<button onClick={() => setActive(null)} title="Show all leads"><Icon name="x" size={13} /></button></span>}
          <input placeholder="Search name, address, email" value={q} onChange={(e) => onQ(e.target.value)} />
          <select value={farea} onChange={(e) => setFarea(e.target.value)}>
            <option value="">All areas</option>
            {areaOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select value={fcat} onChange={(e) => setFcat(e.target.value)}>
            <option value="">All categories</option>
            {cats.map((c) => <option key={c} value={c}>{c.replace('_', ' ')}</option>)}
          </select>
          <select value={fstatus} onChange={(e) => setFstatus(e.target.value)}>
            <option value="">Any status</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}<option value="opted_out">opted out</option>
          </select>
          <select value={fhas} onChange={(e) => setFhas(e.target.value)}>
            <option value="">Any contact</option><option value="email">Has email</option><option value="whatsapp">Has WhatsApp</option>
            <option value="missing">Missing contact</option><option value="opened">Opened / read</option><option value="clicked">Clicked link</option>
          </select>
          <span className="muted">{total > rows.length ? `${rows.length} of ${total} shown` : `${rows.length} shown`}</span>
        </div>

        {/* leads table */}
        <div className="tablewrap">
          <table className="data">
            <thead><tr><th>Business</th><th>Category</th><th>Contact</th><th>Messages &amp; tracking</th><th>Status</th><th>Notes</th></tr></thead>
            <tbody>
              {rows.map((b) => {
                const findQ = encodeURIComponent(`${b.name} ${b.city || b.state || ''} Nigeria phone number`);
                return (
                  <tr key={b.id}>
                    <td><b>{b.name}</b>{b.address && <><br /><small>{b.address}</small></>}{b.state && <><br /><small><Icon name="pin" size={11} /> {[b.city, b.state].filter(Boolean).join(', ')}</small></>}{b.website && <><br /><small><a href={b.website} target="_blank" rel="noreferrer" style={{ color: 'var(--yellow)' }}>website</a></small></>}</td>
                    <td><span className="tag">{b.category}</span></td>
                    <td>
                      {b.phone ? <>{b.phone}{b.whatsapp && <small> (mobile)</small>}</> : <input className="input ci" placeholder="Phone" defaultValue="" onBlur={(e) => saveContact(b.id, 'phone', e.target.value, e.target)} />}
                      <br />
                      {b.email ? b.email : <input className="input ci" placeholder="Email" defaultValue="" onBlur={(e) => saveContact(b.id, 'email', e.target.value, e.target)} />}
                      {(!b.phone || !b.email) && <><br /><a className="find" href={`https://www.google.com/search?q=${findQ}`} target="_blank" rel="noreferrer"><Icon name="search" size={12} /> Find</a></>}
                    </td>
                    <td>{(b.messages || []).length ? b.messages.map((m, i) => <div key={i}><MsgBadge m={m} /></div>) : <small>—</small>}</td>
                    <td>{b.opted_out ? <span className="opt">opted out</span> : (
                      <>
                        <select value={b.status} onChange={(e) => patch(b.id, { status: e.target.value }).then(load)}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
                        <br /><a href="#" className="opt" onClick={(e) => { e.preventDefault(); if (confirm(`Opt out ${b.name}?`)) patch(b.id, { opted_out: 1 }).then(load); }}>opt out</a>
                      </>
                    )}</td>
                    <td><input className="input" defaultValue={b.notes || ''} onBlur={(e) => patch(b.id, { notes: e.target.value })} style={{ width: 160 }} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {rows.length < total && (
          <div style={{ textAlign: 'center', marginTop: 12 }}>
            <button className="btn ghost" onClick={loadMore}>Load more ({total - rows.length} left)</button>
          </div>
        )}
      </main>
    </>
  );
}
