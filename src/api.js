// All backend routes for NudgeLab, as an Express router mounted by the custom Next server.
// Reuses the framework-agnostic modules in src/ unchanged.
const express = require('express');
const D = require('./db');
const { optOut, trackOpen, trackClick, trackProviderStatus, upsertBusiness } = D;
const dbx = require('./dbx');
const { normalizeNG, isMobileNG } = require('./phone');
const { STATES, findState, geocode } = require('./locations');
const P = require('./paystack');
const M = require('./mail');

const verifyRequired = user => M.configured() && process.env.REQUIRE_EMAIL_VERIFICATION !== 'off' && !user.email_verified;
async function emailReceipt(ref) {
  if (!M.configured()) return;
  try {
    const p = await D.paymentByRef(ref), u = p && await D.getUser(p.user_id);
    if (p && u) await M.sendReceipt(u.email, { amount: p.amount, currency: p.currency, days: p.days, until: u.pro_until, reference: p.reference });
  } catch (e) { console.error('receipt:', e.message); }
}

// ---------------- Cookies & sessions ----------------
function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(c => {
    const i = c.indexOf('='); return i < 0 ? null : [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
  }).filter(Boolean));
}
function setSessionCookie(req, res, token) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}
const currentUser = req => D.getSessionUser(parseCookies(req).sid); // returns a Promise

// ---------------- Login brute-force throttle (in-memory) ----------------
const FAILS = new Map();
const WIN = 15 * 60 * 1000, BLOCK = 15 * 60 * 1000;
function blockedSeconds(key) { const e = FAILS.get(key); return e && e.until > Date.now() ? Math.ceil((e.until - Date.now()) / 1000) : 0; }
function noteFail(key, max) {
  let e = FAILS.get(key);
  if (!e || Date.now() - e.first > WIN) e = { count: 0, first: Date.now(), until: 0 };
  e.count++; if (e.count >= max) e.until = Date.now() + BLOCK;
  FAILS.set(key, e);
  if (FAILS.size > 5000) for (const [k, v] of FAILS) if (v.until < Date.now() && Date.now() - v.first > WIN) FAILS.delete(k);
}
const clearFail = key => FAILS.delete(key);

const router = express.Router();

// ---------------- Public: tracking, unsubscribe, webhooks ----------------
const page = (title, msg) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:system-ui,Arial;max-width:480px;margin:60px auto;padding:0 20px;text-align:center;background:#2b2d31;color:#d9dadc">
<h2 style="color:#fff">${title}</h2><p>${msg}</p></body>`;

router.get('/unsubscribe', async (req, res) => {
  const n = req.query.t ? await optOut({ token: String(req.query.t) }) : 0;
  res.send(page('Unsubscribe', n ? "You've been unsubscribed. You won't be contacted again." : 'This link is invalid or already used.'));
});
router.post('/unsubscribe', async (req, res) => { if (req.query.t) await optOut({ token: String(req.query.t) }); res.sendStatus(200); });

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
router.get('/o/:t.gif', async (req, res) => {
  try { await trackOpen(req.params.t); } catch (e) { console.error('open track:', e.message); }
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private' }).send(PIXEL);
});
router.get('/c/:t', async (req, res) => {
  let dest = process.env.CLICK_DESTINATION || '';
  try { const m = await trackClick(req.params.t); if (!dest && m) dest = (await dbx.one('SELECT website FROM businesses b JOIN messages msg ON msg.business_id=b.id WHERE msg.track_token=?', req.params.t))?.website || ''; } catch (e) { console.error('click track:', e.message); }
  res.redirect(302, dest || 'https://www.google.com');
});
router.post('/webhooks/paystack', async (req, res) => {
  if (!P.validSignature(req.rawBody, req.headers['x-paystack-signature'])) return res.sendStatus(401);
  const ev = req.body || {};
  if (ev.event === 'charge.success' && ev.data?.reference) {
    try { if ((await D.completePayment(ev.data.reference))?.granted) await emailReceipt(ev.data.reference); } catch (e) { console.error('paystack webhook:', e.message); }
  }
  res.sendStatus(200);
});
router.post('/webhooks/termii', async (req, res) => {
  if (process.env.TERMII_WEBHOOK_SECRET && req.query.secret !== process.env.TERMII_WEBHOOK_SECRET) return res.sendStatus(403);
  const b = req.body || {};
  await trackProviderStatus(b.message_id || b.id, b.status, b.status_description || b.message);
  res.sendStatus(200);
});
// Email verification link (public) → redirects to the login page
router.get('/verify', async (req, res) => {
  const uid = await D.consumeEmailToken(String(req.query.token || ''), 'verify', 48);
  if (uid) await D.markVerified(uid);
  res.redirect('/login?verified=' + (uid ? '1' : '0'));
});

// ---------------- Auth API (public) ----------------
router.post('/api/signup', async (req, res) => {
  try {
    const ip = req.ip;
    if (!(await D.signupAllowed(ip))) return res.status(429).json({ error: 'Too many accounts have been created from this network. Please upgrade an existing account instead of making a new one.' });
    const { email, password, name } = req.body || {};
    const user = await D.createUser({ email, password, name });
    await D.recordSignup(ip);
    setSessionCookie(req, res, await D.createSession(user.id));
    if (M.configured()) { try { await M.sendVerify(user.email, `${M.baseUrl()}/verify?token=${await D.createEmailToken(user.id, 'verify')}`); } catch (e) { console.error('verify email:', e.message); } }
    res.json({ ok: true, user });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/api/forgot', async (req, res) => {
  const u = await D.userByEmail(req.body?.email);
  if (u && M.configured()) { try { await M.sendReset(u.email, `${M.baseUrl()}/reset?token=${await D.createEmailToken(u.id, 'reset')}`); } catch (e) { console.error('reset email:', e.message); } }
  res.json({ ok: true }); // always generic — never reveal whether an email is registered
});
router.post('/api/reset', async (req, res) => {
  const uid = await D.consumeEmailToken(String(req.body?.token || ''), 'reset', 2);
  if (!uid) return res.status(400).json({ error: 'This link is invalid or has expired. Request a new one.' });
  try { await D.setUserPassword(uid, req.body?.password); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/api/login', async (req, res) => {
  const { email, password } = req.body || {};
  const idKey = `id:${req.ip}|${String(email || '').toLowerCase()}`, ipKey = `ip:${req.ip}`;
  const wait = Math.max(blockedSeconds(idKey), blockedSeconds(ipKey));
  if (wait) return res.status(429).json({ error: `Too many attempts. Try again in about ${Math.ceil(wait / 60)} minute(s).` });
  const user = await D.verifyLogin(email, password);
  if (!user) { noteFail(idKey, 6); noteFail(ipKey, 30); return res.status(401).json({ error: 'Wrong email or password' }); }
  if (user.suspended) return res.status(403).json({ error: 'This account has been suspended. Please contact support.' });
  clearFail(idKey);
  setSessionCookie(req, res, await D.createSession(user.id));
  res.json({ ok: true, user });
});
router.post('/api/logout', async (req, res) => { await D.destroySession(parseCookies(req).sid); clearSessionCookie(res); res.json({ ok: true }); });

// ---------------- Auth gate: protect the API routes below ----------------
// (Page protection for /dashboard, /settings, /admin, /add lives in the custom server.)
router.use(async (req, res, next) => {
  try {
    const user = await currentUser(req);
    if (user) req.user = user;
    if (req.path.startsWith('/api/') && !user) return res.status(401).json({ error: 'Please log in', login: true });
    next();
  } catch (e) { next(e); }
});

router.get('/api/me', async (req, res) => res.json({ user: req.user, quota: await D.quota(req.user.id), emailReady: await D.emailReady(req.user.id), imapReady: await D.imapReady(req.user.id), ai_enabled: require('./ai').configured(), verify_required: verifyRequired(req.user), system_mail: M.configured() }));
// AI: suggest ideal-customer profiles with fit scores from the user's offer/website
router.post('/api/ai/icp', async (req, res) => {
  const ai = require('./ai');
  if (!ai.configured()) return res.status(400).json({ error: 'AI is not enabled on this server yet.' });
  try { res.json({ icps: await ai.suggestICP({ settings: await D.getSettings(req.user.id) }) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// AI: read the user's website and save a short niche profile used for tailoring
router.post('/api/ai/learn-site', async (req, res) => {
  const ai = require('./ai');
  if (!ai.configured()) return res.status(400).json({ error: 'AI is not enabled on this server yet.' });
  const url = String(req.body?.url || (await D.getSettings(req.user.id)).website || '').trim();
  if (!url) return res.status(400).json({ error: 'Add your website address first.' });
  try {
    const summary = await ai.learnSite(url);
    await D.saveSettings(req.user.id, { website: url, site_summary: summary });
    res.json({ summary });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// AI: show what the server is actually configured with + which models the key can access
router.get('/api/ai/diagnose', async (req, res) => {
  const ai = require('./ai');
  if (!ai.configured()) return res.status(400).json({ error: 'AI is not enabled on this server yet.' });
  const out = ai.info();
  try { const models = await ai.listModels(); out.models = models.sort(); out.model_ok = models.includes(out.model); }
  catch (e) { out.error = e.message; }
  res.json(out);
});
router.post('/api/verify/resend', async (req, res) => {
  if (!M.configured()) return res.status(400).json({ error: 'Email verification is not enabled yet.' });
  if (req.user.email_verified) return res.json({ ok: true, already: true });
  try { await M.sendVerify(req.user.email, `${M.baseUrl()}/verify?token=${await D.createEmailToken(req.user.id, 'verify')}`); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
router.delete('/api/me', async (req, res) => { await D.deleteUser(req.user.id); clearSessionCookie(res); res.json({ ok: true }); });
router.get('/api/stats', async (req, res) => res.json(await D.stats(req.user.id)));

// ---------------- Settings ----------------
router.get('/api/settings', async (req, res) => {
  const s = await D.getSettings(req.user.id);
  res.json({ ...s, smtp_pass: s.smtp_pass ? '********' : '', has_pass: !!s.smtp_pass, imap_pass: s.imap_pass ? '********' : '', has_imap_pass: !!s.imap_pass });
});
router.post('/api/settings', async (req, res) => {
  const b = { ...req.body };
  if (b.smtp_pass === '********') delete b.smtp_pass;
  if (b.imap_pass === '********') delete b.imap_pass;
  if (b.email_from && !/^[^@\s]+@[^@\s]+\.[^@\s]+$|<[^@\s]+@[^@\s]+>/.test(b.email_from))
    return res.status(400).json({ error: 'Email "from" should be an address like you@yourdomain.com' });
  await D.saveSettings(req.user.id, b);
  res.json({ ok: true });
});
router.post('/api/settings/test', async (req, res) => {
  try { await require('./senders').verifySmtp(await D.getSmtpConfig(req.user.id)); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/api/settings/test-imap', async (req, res) => {
  const s = await D.getImapConfig(req.user.id);
  if (!(s.imap_host && s.imap_user && s.imap_pass)) return res.status(400).json({ error: 'Fill in your inbox (IMAP) host, username and password first.' });
  const { ImapFlow } = require('imapflow');
  const c = new ImapFlow({ host: s.imap_host, port: Number(s.imap_port) || 993, secure: true, auth: { user: s.imap_user, pass: s.imap_pass }, logger: false, emitLogs: false });
  try { await c.connect(); await c.logout(); res.json({ ok: true }); }
  catch (e) { try { await c.logout(); } catch {} res.status(400).json({ error: e.message }); }
});
router.get('/api/settings/preview', async (req, res) => {
  const s = await D.getSettings(req.user.id);
  res.json({ first: require('./templates').preview(s, 1), follow: require('./templates').preview(s, 2) });
});

// ---------------- Plan / payment ----------------
router.get('/api/plan', async (req, res) => res.json({
  quota: await D.quota(req.user.id), paystack: P.configured(),
  price_ngn: Number(process.env.PRO_PRICE_NGN || 5000), days: P.proDays(),
}));
router.post('/api/pay/init', async (req, res) => {
  if (!P.configured()) return res.status(400).json({ error: 'Payments are not set up yet. Please check back soon.' });
  try {
    const reference = P.newReference();
    const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const tx = await P.initTransaction({
      email: req.user.email, reference, callbackUrl: `${base}/api/pay/callback`,
      metadata: { user_id: req.user.id, days: P.proDays() },
    });
    await D.recordPayment(req.user.id, tx.reference || reference, P.priceKobo(), P.currency(), P.proDays());
    res.json({ ok: true, url: tx.authorization_url });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.get('/api/pay/callback', async (req, res) => {
  const ref = String(req.query.reference || req.query.trxref || '');
  try {
    const tx = await P.verifyTransaction(ref);
    const mine = await D.paymentByRef(ref);
    if (tx.status === 'success' && mine && mine.user_id === req.user.id) {
      if ((await D.completePayment(ref))?.granted) await emailReceipt(ref);
      return res.redirect('/dashboard?upgraded=1');
    }
    res.redirect('/dashboard?upgraded=0');
  } catch (e) { res.redirect('/dashboard?upgraded=0'); }
});
router.post('/api/upgrade', (req, res) => {
  if (P.configured()) return res.json({ ok: true, checkout: true });
  res.json({ ok: true, message: 'Paid plans are coming soon. For now, contact the admin to lift your limits.' });
});

// ---------------- Admin ----------------
const requireAdmin = (req, res, next) => req.user.is_admin ? next() : res.status(403).json({ error: 'Admins only' });
const userExists = async (id) => !!(await dbx.one('SELECT 1 AS x FROM users WHERE id = ?', id));
router.get('/api/admin/overview', requireAdmin, async (req, res) => res.json(await D.adminOverview()));
router.get('/api/admin/users', requireAdmin, async (req, res) => res.json(await D.adminUsers()));
router.get('/api/admin/payments', requireAdmin, async (req, res) => res.json(await D.adminPayments()));
router.post('/api/admin/users/:id/plan', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!(await userExists(id))) return res.status(404).json({ error: 'No such user' });
  if (req.body?.days) { await D.grantPro(id, Number(req.body.days)); await D.logAdmin(req.user.id, req.user.email, 'grant_pro_days', id, `${Number(req.body.days)}d`); }
  else { const plan = req.body?.plan === 'pro' ? 'pro' : 'free'; await D.setPlan(id, plan); await D.logAdmin(req.user.id, req.user.email, 'set_plan', id, plan); }
  res.json({ ok: true });
});
router.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: "You can't delete your own admin account here." });
  const u = await D.getUser(id);
  await D.deleteUser(id);
  await D.logAdmin(req.user.id, req.user.email, 'delete_user', id, u?.email);
  res.json({ ok: true });
});
router.post('/api/admin/plan', requireAdmin, async (req, res) => {
  const u = await dbx.one('SELECT id FROM users WHERE email = ?', String(req.body?.email || '').toLowerCase());
  if (!u) return res.status(404).json({ error: 'No such user' });
  const plan = req.body?.plan === 'pro' ? 'pro' : 'free';
  await D.setPlan(u.id, plan); await D.logAdmin(req.user.id, req.user.email, 'set_plan', u.id, plan);
  res.json({ ok: true });
});
// One user's full detail (for the admin drawer)
router.get('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const d = await D.adminUserDetail(Number(req.params.id));
  if (!d) return res.status(404).json({ error: 'No such user' });
  res.json(d);
});
// Suspend / unsuspend (reversible block)
router.post('/api/admin/users/:id/suspend', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: "You can't suspend your own account." });
  if (!(await userExists(id))) return res.status(404).json({ error: 'No such user' });
  const val = !!req.body?.suspended;
  await D.suspendUser(id, val); await D.logAdmin(req.user.id, req.user.email, val ? 'suspend' : 'unsuspend', id, null);
  res.json({ ok: true });
});
// Set a new password for a user (support)
router.post('/api/admin/users/:id/password', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!(await userExists(id))) return res.status(404).json({ error: 'No such user' });
  try { await D.setUserPassword(id, req.body?.password); await D.logAdmin(req.user.id, req.user.email, 'reset_password', id, null); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// Resend the verification email to a user
router.post('/api/admin/users/:id/resend-verify', requireAdmin, async (req, res) => {
  if (!M.configured()) return res.status(400).json({ error: 'Platform mailer is not configured.' });
  const u = await D.getUser(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'No such user' });
  if (u.email_verified) return res.json({ ok: true, already: true });
  try { await M.sendVerify(u.email, `${M.baseUrl()}/verify?token=${await D.createEmailToken(u.id, 'verify')}`); await D.logAdmin(req.user.id, req.user.email, 'resend_verify', u.id, null); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// Set an exact Pro expiry (empty date = perpetual Pro)
router.post('/api/admin/users/:id/pro-until', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!(await userExists(id))) return res.status(404).json({ error: 'No such user' });
  try { await D.setProUntil(id, req.body?.date || ''); await D.logAdmin(req.user.id, req.user.email, 'set_pro_until', id, req.body?.date || 'perpetual'); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// Config & health (adds live background-job state)
router.get('/api/admin/config', requireAdmin, async (req, res) => res.json({ ...(await D.adminConfig()), job: { running: runningJobCount() > 0, count: runningJobCount(), max: MAX_CONCURRENT_JOBS } }));
router.get('/api/admin/growth', requireAdmin, async (req, res) => res.json(await D.adminGrowth()));
router.get('/api/admin/audit', requireAdmin, async (req, res) => res.json(await D.adminAudit()));
router.get('/api/admin/export/users.csv', requireAdmin, async (req, res) => res.type('text/csv').attachment('nudgelab-users.csv').send(await D.exportUsersCsv()));
router.get('/api/admin/export/payments.csv', requireAdmin, async (req, res) => res.type('text/csv').attachment('nudgelab-payments.csv').send(await D.exportPaymentsCsv()));

// ---------------- Leads ----------------
router.get('/api/businesses', async (req, res) => {
  const { q = '', category = '', status = '', has = '', state = '', city = '', search = '' } = req.query;
  const where = ['b.user_id = ?'], args = [req.user.id];
  if (q) { where.push('(name LIKE ? OR address LIKE ? OR email LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (category) { where.push('category = ?'); args.push(category); }
  if (search) { where.push('b.id IN (SELECT business_id FROM search_results WHERE search_id = ?)'); args.push(Number(search)); }
  if (state) { where.push('state = ?'); args.push(state); }
  if (city) { where.push('city = ?'); args.push(city); }
  if (status === 'opted_out') where.push('opted_out = 1');
  else if (status) { where.push('status = ? AND opted_out = 0'); args.push(status); }
  if (has === 'email') where.push('email IS NOT NULL');
  if (has === 'whatsapp') where.push('whatsapp IS NOT NULL');
  if (has === 'missing') where.push('phone IS NULL AND email IS NULL AND opted_out = 0');
  if (has === 'opened') where.push("EXISTS (SELECT 1 FROM messages m WHERE m.business_id = b.id AND m.opened_at IS NOT NULL)");
  if (has === 'clicked') where.push("EXISTS (SELECT 1 FROM messages m WHERE m.business_id = b.id AND m.clicked_at IS NOT NULL)");
  const whereSql = where.join(' AND ');
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const total = (await dbx.one(`SELECT COUNT(*) n FROM businesses b WHERE ${whereSql}`, args)).n;
  const rows = await dbx.many(`SELECT b.* FROM businesses b WHERE ${whereSql} ORDER BY b.id DESC LIMIT ? OFFSET ?`, [...args, limit, offset]);
  const msgSql = `SELECT channel, step, status, sent_at, delivered_at, opened_at, open_count, clicked_at, click_count, delivery_status
    FROM messages WHERE business_id = ? AND status IN ('sent','failed') ORDER BY id`;
  for (const r of rows) r.messages = await dbx.many(msgSql, r.id);
  res.json({ rows, total, limit, offset });
});
router.patch('/api/businesses/:id', async (req, res) => {
  const own = await dbx.one('SELECT id FROM businesses WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!own) return res.status(404).json({ error: 'Not found' });
  const allowed = ['status', 'notes', 'email', 'phone', 'whatsapp', 'opted_out', 'category', 'state', 'city'];
  const body = { ...req.body };
  if ('phone' in body) {
    const raw = body.phone; body.phone = normalizeNG(raw);
    if (raw && !body.phone) return res.status(400).json({ error: 'That phone number does not look Nigerian (11 digits, e.g. 0803 123 4567)' });
    if (!('whatsapp' in body)) body.whatsapp = isMobileNG(body.phone) ? body.phone : null;
  } else if ('whatsapp' in body) body.whatsapp = normalizeNG(body.whatsapp);
  if ('email' in body) {
    body.email = String(body.email || '').trim().toLowerCase() || null;
    if (body.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email)) return res.status(400).json({ error: 'That email address does not look right' });
  }
  const sets = Object.keys(body).filter(k => allowed.includes(k));
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  await dbx.run(`UPDATE businesses SET ${sets.map(k => `${k} = ?`).join(', ')} WHERE id = ? AND user_id = ?`, [...sets.map(k => body[k]), req.params.id, req.user.id]);
  res.json({ ok: true, phone: body.phone, email: body.email });
});
router.post('/api/businesses', async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Business name is required' });
  const ql = await D.quota(req.user.id);
  if (!ql.pro && ql.leads.left <= 0) return res.status(402).json({ error: `Free plan limit of ${ql.leads.limit} leads reached. Upgrade to add more.`, upgrade: true });
  const phone = normalizeNG(b.phone);
  if (b.phone && !phone) return res.status(400).json({ error: 'That phone number does not look Nigerian (11 digits, e.g. 0803 123 4567)' });
  const email = String(b.email || '').trim().toLowerCase() || null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right' });
  const r = await upsertBusiness({
    name, category: b.category || 'small_business', phone, whatsapp: isMobileNG(phone) ? phone : null,
    email, address: String(b.address || '').trim() || null, website: String(b.website || '').trim() || null,
    state: findState(b.state)?.name || null, city: String(b.city || '').trim() || null,
  }, req.user.id);
  if (b.notes) await dbx.run("UPDATE businesses SET notes = TRIM(IFNULL(notes,'') || ' ' || ?) WHERE id = ? AND user_id = ?", [String(b.notes), r.id, req.user.id]);
  const today = (await dbx.one("SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND date(created_at) = date('now')", req.user.id)).n;
  res.json({ ok: true, id: r.id, inserted: r.inserted, added_today: today });
});
router.post('/api/import', express.text({ type: '*/*', limit: '5mb' }), async (req, res) => {
  const state = findState(req.query.state)?.name, city = req.query.city || null;
  const ql = await D.quota(req.user.id);
  const maxNew = ql.pro ? Infinity : ql.leads.left;
  const sid = await D.startSearch(req.user.id, { source: 'csv', state, city, label: String(req.query.file || 'CSV import').slice(0, 80) });
  try {
    const r = await require('./csv').importCsvText(String(req.body || ''), { state, city, userId: req.user.id, searchId: sid, maxNew });
    await D.finishSearch(sid);
    res.json({ ...r, search_id: sid });
  } catch (e) { await D.finishSearch(sid, { error: e.message }); res.status(400).json({ error: e.message }); }
});
router.get('/api/locations', async (req, res) => res.json({
  default: findState(process.env.DEFAULT_STATE || 'Lagos')?.name,
  states: STATES.map(s => ({ name: s.name, cities: s.cities.map(c => c.name) })),
  have: await dbx.many('SELECT state, city, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY state, city ORDER BY state, city', req.user.id),
}));
router.get('/api/sources', async (req, res) => res.json({
  google: !!process.env.GOOGLE_PLACES_API_KEY,
  google_usage: process.env.GOOGLE_PLACES_API_KEY ? await require('./places').usage() : null,
  osm: true,
}));
router.get('/api/export.csv', async (req, res) => {
  const { search, state, city } = req.query;
  const name = search ? `leads-search-${search}.csv` : state ? `leads-${[state, city].filter(Boolean).join('-').replace(/\s+/g, '-')}.csv` : 'leads.csv';
  res.type('text/csv').attachment(name).send(await require('./csv').exportCsv(req.user.id, { search, state, city }));
});
router.get('/api/searches', async (req, res) => {
  res.json(await dbx.many(`SELECT s.*,
      (SELECT COUNT(*) FROM search_results r JOIN businesses b ON b.id = r.business_id WHERE r.search_id = s.id AND b.phone IS NOT NULL) AS with_phone,
      (SELECT COUNT(*) FROM search_results r JOIN businesses b ON b.id = r.business_id WHERE r.search_id = s.id AND b.email IS NOT NULL) AS with_email
    FROM searches s WHERE s.user_id = ? ORDER BY s.id DESC LIMIT 200`, req.user.id));
});
router.delete('/api/searches/:id', async (req, res) => {
  const own = await dbx.one('SELECT id FROM searches WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!own) return res.status(404).json({ error: 'Not found' });
  await dbx.run('DELETE FROM search_results WHERE search_id = ?', req.params.id);
  await dbx.run('DELETE FROM searches WHERE id = ?', req.params.id);
  res.json({ ok: true });
});
router.get('/api/health', async (req, res) => res.json(await D.storageInfo()));

// ---------------- Background jobs (per-user, bounded global concurrency) ----------------
// Each user gets their own job slot so one user's search no longer blocks everyone.
// Modules log via console.log; we route those lines to the running job's buffer with
// AsyncLocalStorage (installed once) so concurrent jobs keep separate logs.
const { AsyncLocalStorage } = require('node:async_hooks');
const jobLogStore = new AsyncLocalStorage();
const _origConsoleLog = console.log;
console.log = (...a) => { const sink = jobLogStore.getStore(); if (sink) sink(a.map(String).join(' ')); else _origConsoleLog(...a); };

const jobs = new Map(); // userId -> { running, name, userId, log:[], at }
const MAX_CONCURRENT_JOBS = Number(process.env.MAX_CONCURRENT_JOBS || 4);
function runningJobCount() { let n = 0; for (const j of jobs.values()) if (j.running) n++; return n; }
// 'self' = this user already has a job running; 'full' = platform at capacity; true = started
function startJob(name, userId, fn) {
  const existing = jobs.get(userId);
  if (existing && existing.running) return 'self';
  if (runningJobCount() >= MAX_CONCURRENT_JOBS) return 'full';
  if (jobs.size > 500) for (const [uid, j] of jobs) { if (!j.running && Date.now() - (j.at || 0) > 3.6e6) jobs.delete(uid); }
  const job = { running: true, name, userId, log: [`${name} started ${new Date().toLocaleTimeString()}`], at: Date.now() };
  jobs.set(userId, job);
  const log = (...a) => { job.log.push(a.map(String).join(' ')); if (job.log.length > 2000) job.log.shift(); };
  jobLogStore.run(log, () => {
    Promise.resolve(fn(log))
      .then(r => log('Done', JSON.stringify(r)))
      .catch(e => log('Error:', e.message))
      .finally(() => { job.running = false; job.at = Date.now(); });
  });
  return true;
}
async function findRun(userId, source, b, runner) {
  let resolved, histState, histCity;
  if (b.place && String(b.place).trim()) {
    const geo = await geocode(b.place);
    if (!geo) throw new Error(`Couldn't find "${b.place}". Try "City, Country", e.g. "Accra, Ghana".`);
    resolved = { box: geo.box, cc: geo.cc, placeLabel: geo.name, storeState: geo.country, storeCity: geo.name };
    histState = geo.country; histCity = geo.name;
  } else {
    resolved = { state: b.state, city: b.city };
    histState = findState(b.state)?.name || b.state; histCity = b.city;
  }
  const only = b.only?.length ? b.only : undefined;
  const ql = await D.quota(userId);
  const maxNew = ql.pro ? Infinity : ql.leads.left;
  const sid = await D.startSearch(userId, { source, state: histState, city: histCity, categories: b.only });
  if (maxNew <= 0) { await D.finishSearch(sid); return { quota_reached: true, inserted: 0, search_id: sid, note: 'Free lead limit reached — upgrade to find more.' }; }
  try { const r = await runner({ ...resolved, only, userId, searchId: sid, maxNew }); await D.finishSearch(sid); return { ...r, search_id: sid }; }
  catch (e) { await D.finishSearch(sid, { error: e.message }); throw e; }
}
router.post('/api/jobs/:name', (req, res) => {
  const { name } = req.params, b = req.body || {}, userId = req.user.id;
  if (name === 'send' && b.live === true && verifyRequired(req.user)) return res.status(403).json({ error: 'Please confirm your email before sending.', verify: true });
  const fns = {
    discover: () => findRun(userId, 'google', b, args => require('./places').discover(args)),
    osm: () => findRun(userId, 'osm', b, args => require('./osm').discoverOSM(args)),
    enrich: () => require('./enrich').enrichAll({ userId, limit: Number(b.limit) || 500 }),
    send: log => require('./campaign').run({
      userId, step: Number(b.step) || 1, limit: b.limit ? Number(b.limit) : undefined,
      categories: b.only?.length ? b.only : undefined, state: b.state || undefined, city: b.city || undefined,
      dryRun: b.live !== true, log,
    }),
    replies: log => require('./replies').checkReplies({ userId, days: Number(b.days) || 30, log }),
  };
  if (!fns[name]) return res.status(404).json({ error: 'unknown job' });
  const r = startJob(name, userId, fns[name]);
  if (r === 'self') return res.status(409).json({ error: `Your "${name}" is still running — wait for it to finish.` });
  if (r === 'full') return res.status(409).json({ error: 'The server is handling several searches right now — try again in a few seconds.' });
  res.json({ ok: true });
});
router.get('/api/jobs', (req, res) => {
  const j = jobs.get(req.user.id);
  res.json(j ? { running: j.running, name: j.name, log: j.log } : { running: false, name: null, log: [] });
});
router.get('/api/categories', (req, res) => res.json(Object.keys(require('./categories'))));

module.exports = { router, currentUser };
