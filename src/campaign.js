// Sends messages in slow, capped batches so your domain, WhatsApp number and sender ID stay healthy.
const { db, logMessage, sentToday, shortToken } = require('./db');
const templates = require('./templates');
const { sendEmail, sendWhatsApp, sendSms } = require('./senders');

const LIMITS = {
  email: () => Number(process.env.DAILY_LIMIT_EMAIL || 40),
  whatsapp: () => Number(process.env.DAILY_LIMIT_WHATSAPP || 30),
  sms: () => Number(process.env.DAILY_LIMIT_SMS || 100),
};
const DELAY = {
  email: () => Number(process.env.DELAY_SECONDS_EMAIL || 90),
  whatsapp: () => Number(process.env.DELAY_SECONDS_WHATSAPP || 60),
  sms: () => Number(process.env.DELAY_SECONDS_SMS || 5),
};
const FOLLOWUP_DAYS = () => Number(process.env.FOLLOWUP_AFTER_DAYS || 4);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jitter = s => (s * (0.7 + Math.random() * 0.6)) * 1000;

const baseUrl = () => (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
const unsubUrl = b => `${baseUrl()}/unsubscribe?t=${b.unsub_token}`;
const trackOn = () => process.env.TRACKING !== 'off';
const enabledChannels = () => (process.env.CHANNELS || 'email,sms').split(',').map(c => c.trim()).filter(Boolean);

// Who is due a message on this channel?
function queue(channel, { step, categories, limit, state, city }) {
  const addr = { email: 'email', whatsapp: 'whatsapp', sms: 'phone' }[channel];
  const catFilter = categories?.length ? `AND b.category IN (${categories.map(() => '?').join(',')})` : '';
  const locFilter = (state ? 'AND b.state = ? ' : '') + (city ? 'AND b.city = ? ' : '');
  const locArgs = [state, city].filter(Boolean);
  const stepFilter = step === 1
    ? `AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.business_id = b.id AND m.channel = ? AND m.status = 'sent')`
    : `AND b.status = 'contacted'
       AND EXISTS (SELECT 1 FROM messages m WHERE m.business_id = b.id AND m.channel = ? AND m.step = 1
                   AND m.status = 'sent' AND m.sent_at <= datetime('now', ?))
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.business_id = b.id AND m.channel = ? AND m.step = 2 AND m.status = 'sent')`;
  const args = step === 1 ? [channel] : [channel, `-${FOLLOWUP_DAYS()} days`, channel];
  return db.prepare(`SELECT b.* FROM businesses b
    WHERE b.${addr} IS NOT NULL AND b.opted_out = 0
      AND b.status IN ('new', 'contacted')
      ${stepFilter} ${catFilter} ${locFilter}
    ORDER BY b.rating DESC NULLS LAST, b.id
    LIMIT ?`).all(...args, ...(categories || []), ...locArgs, limit);
}

async function sendOne(channel, b, step, dryRun, t) {
  const clickUrl = trackOn() && t ? `${baseUrl()}/c/${t}` : undefined;
  if (channel === 'email') {
    const url = unsubUrl(b);
    const pixelUrl = trackOn() && t ? `${baseUrl()}/o/${t}.gif` : undefined;
    const m = templates.email(b, { step, unsubUrl: url, clickUrl, pixelUrl });
    if (dryRun) return { to: b.email, preview: `${m.subject}\n\n${m.text}${clickUrl ? `\n[tracked button → ${clickUrl}]\n[open pixel → ${pixelUrl}]` : ''}` };
    return { to: b.email, id: await sendEmail({ to: b.email, ...m, unsubUrl: url }) };
  }
  if (channel === 'whatsapp') {
    const params = templates.whatsappParams(b);
    if (dryRun) return { to: b.whatsapp, preview: `[template ${process.env.WA_TEMPLATE_NAME || '(not set)'}] params: ${params.join(' | ')}` };
    return { to: b.whatsapp, id: await sendWhatsApp({ to: b.whatsapp, params }) };
  }
  if (channel === 'sms') {
    const text = templates.sms(b, { clickUrl: process.env.SMS_INCLUDE_LINK === 'off' ? undefined : clickUrl });
    if (dryRun) return { to: b.phone, preview: text };
    return { to: b.phone, id: await sendSms({ to: b.phone, text }) };
  }
  throw new Error('Unknown channel ' + channel);
}

async function run({ channel, step = 1, limit, categories, state, city, dryRun = true, log = console.log }) {
  if (!enabledChannels().includes(channel)) throw new Error(`${channel} is switched off. Add it to CHANNELS in .env to use it.`);
  if (step === 2 && channel !== 'email') throw new Error('Follow-ups are email-only (repeat WhatsApp/SMS to strangers gets you blocked).');
  const remaining = Math.max(0, LIMITS[channel]() - sentToday(channel));
  const max = Math.min(limit ?? remaining, remaining);
  if (!dryRun && max === 0) { log(`Daily ${channel} limit reached (${LIMITS[channel]()}). Try again tomorrow.`); return { sent: 0, failed: 0 }; }
  const rows = queue(channel, { step, categories, state, city, limit: dryRun ? (limit ?? 5) : max });
  const where = city ? ` in ${city}, ${state}` : state ? ` in ${state}` : ' (all states)';
  log(`${dryRun ? '[DRY RUN] ' : ''}${channel} step ${step}${where}: ${rows.length} to send (${remaining} left today)`);

  let sent = 0, failed = 0;
  for (const [i, b] of rows.entries()) {
    try {
      const t = shortToken();
      const r = await sendOne(channel, b, step, dryRun, t);
      if (dryRun) {
        log(`\n--- ${b.name} (${b.category}) → ${r.to}\n${r.preview}`);
        continue;
      }
      logMessage({ business_id: b.id, channel, step, to_address: r.to, status: 'sent', provider_id: r.id, track_token: t });
      sent++;
      log(`  ✓ ${b.name} → ${r.to}`);
    } catch (e) {
      failed++;
      if (!dryRun) logMessage({ business_id: b.id, channel, step, to_address: b.email || b.phone, status: 'failed', error: e.message });
      log(`  ✗ ${b.name}: ${e.message}`);
      if (/in \.env/.test(e.message)) { log('Fix your .env settings, then run again.'); break; }
      if (/limit|quota|rate|blocked|spam/i.test(e.message)) { log('Provider is pushing back — stopping this run.'); break; }
    }
    if (!dryRun && i < rows.length - 1) await sleep(jitter(DELAY[channel]()));
  }
  return { sent, failed, queued: rows.length };
}

module.exports = { run, queue, enabledChannels };
