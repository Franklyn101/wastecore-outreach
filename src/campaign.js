// Sends cold emails in slow, capped batches so each user's sending domain stays healthy.
// Email only, through the user's own SMTP. (WhatsApp/SMS DMs are a planned later add-on.)
const { logMessage, sentToday, shortToken, getSettings, getSmtpConfig, quota } = require('./db');
const dbx = require('./dbx');
const templates = require('./templates');
const { sendEmail } = require('./senders');

const DAILY_LIMIT = () => Number(process.env.DAILY_LIMIT_EMAIL || 40);   // deliverability safety cap per user per day
const DELAY = () => Number(process.env.DELAY_SECONDS_EMAIL || 90);
const FOLLOWUP_DAYS = () => Number(process.env.FOLLOWUP_AFTER_DAYS || 4);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jitter = s => (s * (0.7 + Math.random() * 0.6)) * 1000;
const baseUrl = () => (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
const unsubUrl = b => `${baseUrl()}/unsubscribe?t=${b.unsub_token}`;
const trackOn = () => process.env.TRACKING !== 'off';

async function queue(userId, { step, categories, limit, state, city }) {
  const catFilter = categories?.length ? `AND b.category IN (${categories.map(() => '?').join(',')})` : '';
  const locFilter = (state ? 'AND b.state = ? ' : '') + (city ? 'AND b.city = ? ' : '');
  const locArgs = [state, city].filter(Boolean);
  const stepFilter = step === 1
    ? `AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.business_id = b.id AND m.channel='email' AND m.status='sent')`
    : `AND b.status='contacted'
       AND EXISTS (SELECT 1 FROM messages m WHERE m.business_id=b.id AND m.channel='email' AND m.step=1 AND m.status='sent' AND m.sent_at <= datetime('now', ?))
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.business_id=b.id AND m.channel='email' AND m.step=2 AND m.status='sent')`;
  const args = step === 1 ? [] : [`-${FOLLOWUP_DAYS()} days`];
  return dbx.many(`SELECT b.* FROM businesses b
    WHERE b.user_id = ? AND b.email IS NOT NULL AND b.opted_out = 0 AND b.status IN ('new','contacted')
      ${stepFilter} ${catFilter} ${locFilter}
    ORDER BY b.rating DESC NULLS LAST, b.id LIMIT ?`, [userId, ...args, ...(categories || []), ...locArgs, limit]);
}

async function run({ userId, step = 1, limit, categories, state, city, campaignId = null, dryRun = true, log = console.log }) {
  // Decrypted config for actually sending; templates read the same object for sender name/offer/etc.
  const settings = dryRun ? await getSettings(userId) : await getSmtpConfig(userId);
  const q = await quota(userId);

  if (!dryRun && !q.pro && q.emails.left <= 0) {
    log(`You've used all ${q.emails.limit} free emails. Upgrade to keep sending.`);
    return { sent: 0, failed: 0, quota_reached: true };
  }
  const dailyLeft = Math.max(0, DAILY_LIMIT() - await sentToday(userId, 'email'));
  // cap by: requested limit, daily safety cap, and remaining free-plan allowance
  let max = Math.min(limit ?? dailyLeft, dailyLeft);
  if (!q.pro) max = Math.min(max, q.emails.left);

  if (!dryRun && max <= 0) {
    log(`Daily sending limit reached (${DAILY_LIMIT()}/day). Try again tomorrow.`);
    return { sent: 0, failed: 0 };
  }
  const rows = await queue(userId, { step, categories, state, city, limit: dryRun ? (limit ?? 5) : max });
  const where = city ? ` in ${city}, ${state}` : state ? ` in ${state}` : '';
  log(`${dryRun ? '[PREVIEW] ' : ''}Email step ${step}${where}: ${rows.length} to ${dryRun ? 'preview' : 'send'}${dryRun ? '' : ` (${dailyLeft} left today${q.pro ? '' : `, ${q.emails.left} on your plan`})`}`);

  // Optional AI per-lead personalization (only when enabled and a key is configured)
  const ai = require('./ai');
  const aiOn = !!settings.ai_personalize && ai.configured();
  if (aiOn) log('AI personalization is on — writing a tailored opener per lead.');

  let sent = 0, failed = 0;
  for (const [i, b] of rows.entries()) {
    try {
      const t = shortToken();
      const url = unsubUrl(b);
      const pixelUrl = trackOn() && t ? `${baseUrl()}/o/${t}.gif` : undefined;
      const clickUrl = trackOn() && t ? `${baseUrl()}/c/${t}` : undefined;
      let aiLine = '';
      if (aiOn) { try { aiLine = await ai.personalizeLine({ business: b, settings }); } catch (e) { log(`  (AI opener skipped for ${b.name}: ${e.message})`); } }
      const m = templates.email(b, settings, { step, unsubUrl: url, clickUrl, pixelUrl, aiLine });
      if (dryRun) { log(`\n--- ${b.name}${b.city ? ` (${b.city})` : ''} → ${b.email}\nSubject: ${m.subject}\n\n${m.text}`); continue; }
      const id = await sendEmail(settings, { to: b.email, ...m, unsubUrl: url });
      await logMessage({ user_id: userId, business_id: b.id, channel: 'email', step, to_address: b.email, status: 'sent', provider_id: id, track_token: t, campaign_id: campaignId });
      sent++;
      log(`  Sent: ${b.name} -> ${b.email}`);
    } catch (e) {
      failed++;
      if (!dryRun) await logMessage({ user_id: userId, business_id: b.id, channel: 'email', step, to_address: b.email, status: 'failed', error: e.message, campaign_id: campaignId });
      log(`  Failed: ${b.name}: ${e.message}`);
      if (/not set up|SMTP|auth|login|credential/i.test(e.message)) { log('Fix your email settings, then run again.'); break; }
      if (/limit|quota|rate|blocked|spam/i.test(e.message)) { log('Your email provider is pushing back — stopping this run.'); break; }
    }
    if (!dryRun && i < rows.length - 1) await sleep(jitter(DELAY()));
  }
  return { sent, failed, queued: rows.length };
}

module.exports = { run, queue };
