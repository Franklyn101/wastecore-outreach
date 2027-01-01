'use client';
import { useEffect, useState } from 'react';
import AppShell from '../../components/AppShell';
import Icon from '../../components/Icon';
import { api } from '../../lib/api';
import { toast } from '../../lib/toast';

const Ph = ({ children }) => <span style={{ background: 'var(--ink-3)', border: '1px solid var(--line)', borderRadius: 6, padding: '1px 6px', fontFamily: 'ui-monospace,monospace', fontSize: 12 }}>{children}</span>;
const STATUS_WORD = { pass: 'OK', warn: 'Needs attention', fail: 'Missing', unknown: 'Unknown' };

export default function SettingsPage() {
  const [s, setS] = useState({});
  const [saveMsg, setSaveMsg] = useState({ text: '', cls: '' });
  const [testMsg, setTestMsg] = useState({ text: '', cls: '' });
  const [imapMsg, setImapMsg] = useState({ text: '', cls: '' });
  const [preview, setPreview] = useState(null);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [learnBusy, setLearnBusy] = useState(false);
  const [deliv, setDeliv] = useState(null);
  const [delivBusy, setDelivBusy] = useState(false);

  useEffect(() => { api('/api/settings').then(setS).catch(() => {}); }, []);
  useEffect(() => { api('/api/me').then(d => setAiEnabled(!!d.ai_enabled)).catch(() => {}); }, []);
  const loadDeliv = () => { setDelivBusy(true); api('/api/deliverability').then(setDeliv).catch(() => {}).finally(() => setDelivBusy(false)); };
  useEffect(() => { loadDeliv(); }, []);
  const set = (k) => (e) => setS({ ...s, [k]: e.target.value });
  const field = (k, props = {}) => <input value={s[k] || ''} onChange={set(k)} style={{ width: '100%' }} {...props} />;

  const persist = () => api('/api/settings', { method: 'POST', body: JSON.stringify(s) });

  async function save(e) {
    if (e) e.preventDefault();
    setSaveMsg({ text: 'Saving…', cls: '' });
    try { await persist(); setSaveMsg({ text: 'Saved', cls: 'ok' }); }
    catch (err) { setSaveMsg({ text: err.message, cls: 'err' }); }
  }
  async function testSmtp() {
    setTestMsg({ text: 'Saving & testing…', cls: '' });
    try { await persist(); await api('/api/settings/test', { method: 'POST', body: '{}' }); setTestMsg({ text: 'Connected — your email is ready', cls: 'ok' }); }
    catch (err) { setTestMsg({ text: 'Failed: ' + err.message, cls: 'err' }); }
  }
  async function learnSite() {
    if (!s.website) { toast.error('Add your website address first.'); return; }
    setLearnBusy(true);
    try { await persist(); const d = await api('/api/ai/learn-site', { method: 'POST', body: '{}' }); setS((x) => ({ ...x, site_summary: d.summary })); toast.success('Learned your niche from your website.'); }
    catch (e) { toast.error(e.message); }
    setLearnBusy(false);
  }
  async function testAi() {
    try {
      const d = await api('/api/ai/diagnose');
      if (d.error) { toast.error(`AI error: ${d.error}`); return; }
      if (d.model_ok) { toast.success(`AI ready — using ${d.model}`); return; }
      const sample = (d.models || []).slice(0, 8).join(', ');
      toast.error(`Model "${d.model}" isn't available to your key. Set AI_MODEL to one of: ${sample}${d.models && d.models.length > 8 ? '…' : ''}`, 12000);
    } catch (e) { toast.error(e.message); }
  }
  async function testImap() {
    setImapMsg({ text: 'Saving & testing…', cls: '' });
    try { await persist(); await api('/api/settings/test-imap', { method: 'POST', body: '{}' }); setImapMsg({ text: 'Connected — reply detection is ready', cls: 'ok' }); }
    catch (err) { setImapMsg({ text: 'Failed: ' + err.message, cls: 'err' }); }
  }
  async function loadPreview() {
    try { await persist(); const p = await api('/api/settings/preview'); setPreview(p); }
    catch (err) { setTestMsg({ text: err.message, cls: 'err' }); }
  }
  async function delAccount() {
    if (!(await toast.confirm({ message: 'Delete your account and all your leads and data permanently? This cannot be undone.', confirmLabel: 'Delete account', danger: true }))) return;
    if (!(await toast.confirm({ message: 'Last chance — really delete everything?', confirmLabel: 'Yes, delete everything', danger: true }))) return;
    try { await api('/api/me', { method: 'DELETE' }); toast.success('Your account has been deleted.'); window.location.href = '/signup'; }
    catch (e) { toast.error('Could not delete: ' + e.message); }
  }

  return (
    <AppShell active="settings" title="Settings">
      <div style={{ maxWidth: 780 }}>
        <form onSubmit={save}>
          <div className="panel" style={{ marginBottom: 18 }}>
            <h2 style={{ fontSize: 16 }}>Your identity</h2>
            <p className="muted" style={{ fontSize: 13, marginTop: 4 }}>These fill the placeholders in your message. <Ph>{'{{sender_name}}'}</Ph> <Ph>{'{{contact}}'}</Ph> <Ph>{'{{website}}'}</Ph> <Ph>{'{{offer}}'}</Ph></p>
            <div className="row" style={{ gap: 12 }}>
              <div style={{ flex: 1 }}><label className="field">Your name / company</label>{field('sender_name', { placeholder: 'e.g. Jane, Acme Cleaning' })}</div>
              <div style={{ flex: 1 }}><label className="field">Contact (phone / WhatsApp)</label>{field('contact', { placeholder: 'e.g. 0803 123 4567' })}</div>
            </div>
            <label className="field">Website (optional)</label>{field('website', { placeholder: 'e.g. wastecore.com.ng' })}
            {aiEnabled && (
              <>
                <p style={{ marginTop: 8 }}><button type="button" className="btn btn-ghost btn-sm" disabled={learnBusy} onClick={learnSite}><Icon name="sparkles" /> {learnBusy ? 'Reading your site…' : 'Learn my niche from my website'}</button> <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>Reads your site so AI emails and target suggestions fit what you do.</span></p>
                <label className="field">What your business does <span className="muted" style={{ fontWeight: 400 }}>(used by AI — auto-filled from your site, editable)</span></label>
                <textarea value={s.site_summary || ''} onChange={set('site_summary')} placeholder="Click “Learn my niche” above, or write a short description of what you sell and who you sell to." style={{ width: '100%', minHeight: 72, resize: 'vertical' }} />
              </>
            )}
            <label className="field">One line about what you offer</label>{field('offer', { placeholder: 'e.g. We provide scheduled waste collection for businesses in your area.' })}
            <label className="field">Booking link (optional)</label>{field('booking_url', { placeholder: 'e.g. https://cal.com/you/15min' })}
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>If set, your emails get a &quot;Book a quick call&quot; button, and you can use the <Ph>{'{{booking}}'}</Ph> placeholder in your message.</div>
          </div>

          <div className="panel" style={{ marginBottom: 18 }}>
            <h2 style={{ fontSize: 16 }}>Your email account (SMTP)</h2>
            <p className="muted" style={{ fontSize: 13, marginTop: 4 }}>Emails send from your own account. Get these from your email provider (Brevo, Zoho, Gmail app password, Outlook, etc.). We never show your password back.</p>
            <div className="row" style={{ gap: 12 }}>
              <div style={{ flex: 1 }}><label className="field">SMTP host</label>{field('smtp_host', { placeholder: 'smtp-relay.brevo.com' })}</div>
              <div style={{ maxWidth: 120 }}><label className="field">Port</label>{field('smtp_port', { type: 'number', placeholder: '587' })}</div>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <div style={{ flex: 1 }}><label className="field">SMTP username</label>{field('smtp_user', { autoComplete: 'off', placeholder: 'your login' })}</div>
              <div style={{ flex: 1 }}><label className="field">SMTP password / key</label>{field('smtp_pass', { type: 'password', autoComplete: 'new-password', placeholder: '••••••••' })}</div>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <div style={{ flex: 1 }}><label className="field">From address</label>{field('email_from', { placeholder: 'you@yourdomain.com' })}</div>
              <div style={{ flex: 1 }}><label className="field">Reply-to (optional)</label>{field('reply_to', { placeholder: 'where replies should go' })}</div>
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>Send cold email from a subdomain or a dedicated address, not your main inbox, and set up SPF/DKIM so it doesn&apos;t go to spam.</div>
            <p style={{ marginTop: 12 }}><button type="button" className="btn btn-ghost btn-sm" onClick={testSmtp}>Test connection</button> <span className={testMsg.cls} style={{ fontWeight: 600, marginLeft: 8 }}>{testMsg.text}</span></p>
          </div>

          <div className="panel" style={{ marginBottom: 18 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ fontSize: 16 }}>Deliverability{deliv?.domain && <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}> — {deliv.domain}</span>}</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={loadDeliv} disabled={delivBusy}>{delivBusy ? 'Checking…' : 'Re-check'}</button>
            </div>
            <p className="muted" style={{ fontSize: 13, marginTop: 4 }}>These DNS records decide whether your cold emails reach the inbox or land in spam.</p>
            {!deliv ? <p className="muted">Checking…</p> : !deliv.configured ? (
              <p className="muted" style={{ marginTop: 8 }}>Add your sending email under “Your email account” above and Save, then re-check.</p>
            ) : deliv.error ? (
              <p className="err" style={{ marginTop: 8 }}>Couldn’t run the check: {deliv.error}</p>
            ) : (
              <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
                {[['SPF', deliv.checks.spf], ['DKIM', deliv.checks.dkim], ['DMARC', deliv.checks.dmarc], ['MX (can receive replies)', deliv.checks.mx]].map(([lbl, c]) => (
                  <div key={lbl} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                    <span className={'dot dot-' + c.status} />
                    <div style={{ minWidth: 0 }}>
                      <b style={{ color: 'var(--white)' }}>{lbl}</b> <span className="muted" style={{ fontSize: 12 }}>· {STATUS_WORD[c.status]}</span>
                      <div className="muted" style={{ fontSize: 12.5 }}>{c.note}</div>
                      {c.record && <div style={{ fontFamily: 'ui-monospace,monospace', fontSize: 11.5, color: 'var(--dim)', wordBreak: 'break-all', marginTop: 2 }}>{c.record}</div>}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 18, marginTop: 14, flexWrap: 'wrap', fontSize: 13 }}>
              <span><span className={'dot dot-' + (deliv?.emailReady ? 'pass' : 'fail')} style={{ marginRight: 6 }} /> Sending (SMTP) {deliv?.emailReady ? 'ready' : 'not set up'}</span>
              <span><span className={'dot dot-' + (deliv?.imapReady ? 'pass' : 'warn')} style={{ marginRight: 6 }} /> Reply detection (IMAP) {deliv?.imapReady ? 'ready' : 'optional — off'}</span>
            </div>
          </div>

          <div className="panel" style={{ marginBottom: 18 }}>
            <h2 style={{ fontSize: 16 }}>Reply detection (IMAP inbox) <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>— optional</span></h2>
            <p className="muted" style={{ fontSize: 13, marginTop: 4 }}>Connect the inbox your cold emails are sent from. NudgeLab checks it for replies and automatically marks those leads as <b>replied</b> and stops following up. Same account as your SMTP, but the IMAP (incoming) server — e.g. imap.gmail.com, imap-mail.outlook.com, imap.zoho.com.</p>
            <div className="row" style={{ gap: 12 }}>
              <div style={{ flex: 1 }}><label className="field">IMAP host</label>{field('imap_host', { placeholder: 'imap.gmail.com' })}</div>
              <div style={{ maxWidth: 120 }}><label className="field">Port</label>{field('imap_port', { type: 'number', placeholder: '993' })}</div>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <div style={{ flex: 1 }}><label className="field">IMAP username</label>{field('imap_user', { autoComplete: 'off', placeholder: 'usually your email address' })}</div>
              <div style={{ flex: 1 }}><label className="field">IMAP password / app password</label>{field('imap_pass', { type: 'password', autoComplete: 'new-password', placeholder: '••••••••' })}</div>
            </div>
            <p style={{ marginTop: 12 }}><button type="button" className="btn btn-ghost btn-sm" onClick={testImap}>Test connection</button> <span className={imapMsg.cls} style={{ fontWeight: 600, marginLeft: 8 }}>{imapMsg.text}</span></p>
          </div>

          <div className="panel" style={{ marginBottom: 18 }}>
            <h2 style={{ fontSize: 16 }}>Your message</h2>
            <p className="muted" style={{ fontSize: 13, marginTop: 4 }}>Placeholders: <Ph>{'{{name}}'}</Ph> business name · <Ph>{'{{city}}'}</Ph> · <Ph>{'{{offer}}'}</Ph> · <Ph>{'{{sender_name}}'}</Ph> · <Ph>{'{{contact}}'}</Ph> · <Ph>{'{{website}}'}</Ph>. An unsubscribe link is added automatically.</p>
            <label className="field">Subject</label>{field('subject_tpl')}
            <label className="field">Body</label><textarea value={s.body_tpl || ''} onChange={set('body_tpl')} style={{ width: '100%', minHeight: 150, resize: 'vertical' }} />
            <h2 style={{ fontSize: 16, marginTop: 18 }}>Follow-up (sent a few days later if no reply)</h2>
            <label className="field">Subject</label>{field('follow_subject_tpl')}
            <label className="field">Body</label><textarea value={s.follow_body_tpl || ''} onChange={set('follow_body_tpl')} style={{ width: '100%', minHeight: 150, resize: 'vertical' }} />
            <p style={{ marginTop: 10 }}><button type="button" className="btn btn-ghost btn-sm" onClick={loadPreview}>Preview</button></p>
            {preview && (
              <pre style={{ background: 'var(--ink-3)', border: '1px solid var(--line)', borderRadius: 8, padding: 10, whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>
                <b>Subject:</b> {preview.first.subject}{'\n\n'}{preview.first.text}
              </pre>
            )}
          </div>

          {aiEnabled && (
            <div className="panel" style={{ marginBottom: 18 }}>
              <h2 style={{ fontSize: 16 }}>AI personalization <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>— optional</span></h2>
              <p className="muted" style={{ fontSize: 13, marginTop: 4 }}>When on, NudgeLab writes a short tailored opening line for each lead (from its name, type, location and your offer) and adds it to the top of your email. Use the <Ph>{'{{ai}}'}</Ph> placeholder to control exactly where it goes.</p>
              <label className="row" style={{ gap: 8, marginTop: 6 }}>
                <input type="checkbox" checked={!!s.ai_personalize} onChange={(e) => setS({ ...s, ai_personalize: e.target.checked ? 1 : 0 })} />
                <span>Write a personalized opener for each lead</span>
              </label>
              <label className="field">Extra guidance for the AI (optional)</label>
              <input value={s.ai_instructions || ''} onChange={set('ai_instructions')} placeholder="e.g. keep it very casual; mention we're local to Bayelsa" style={{ width: '100%' }} />
              <p style={{ marginTop: 12 }}><button type="button" className="btn btn-ghost btn-sm" onClick={testAi}>Test AI connection</button> <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>Checks your key and shows which models it can use.</span></p>
            </div>
          )}

          <div className="row" style={{ position: 'sticky', bottom: 0, background: 'var(--ink)', padding: '14px 0' }}>
            <button type="submit" className="btn btn-primary">Save settings</button>
            <span className={saveMsg.cls} style={{ fontWeight: 600 }}>{saveMsg.text}</span>
          </div>
        </form>

        <div className="panel" style={{ borderColor: 'rgba(255,107,97,.4)' }}>
          <h2 style={{ fontSize: 16, color: 'var(--red)' }}>Delete account</h2>
          <p className="muted" style={{ fontSize: 13, marginTop: 4 }}>Permanently deletes your account, all your leads, searches, messages and settings. This cannot be undone.</p>
          <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--red)', borderColor: 'var(--red)' }} onClick={delAccount}>Delete my account</button>
        </div>
      </div>
    </AppShell>
  );
}
