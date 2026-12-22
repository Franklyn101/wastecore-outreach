require('dotenv').config({ quiet: true });
const express = require('express');
const path = require('path');
const D = require('./src/db');
const { db, optOut, trackOpen, trackClick, trackProviderStatus, upsertBusiness } = D;
const { normalizeNG, isMobileNG } = require('./src/phone');
const { STATES, findState, geocode } = require('./src/locations');

const P = require('./src/paystack');
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } })); // rawBody for webhook signatures
app.use(express.urlencoded({ extended: false }));

// Basic security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'");
  next();
});

// Login brute-force throttle (in-memory): lock a target after too many failures in a window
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
const currentUser = req => D.getSessionUser(parseCookies(req).sid);

// ---------------- Public: tracking, unsubscribe, webhooks ----------------
const page = (title, msg) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:Arial;max-width:480px;margin:60px auto;padding:0 20px;text-align:center">
<h2>${title}</h2><p>${msg}</p></body>`;

app.get('/unsubscribe', (req, res) => {
  const n = req.query.t ? optOut({ token: String(req.query.t) }) : 0;
  res.send(page('Unsubscribe', n ? "You've been unsubscribed. You won't be contacted again." : 'This link is invalid or already used.'));
});
app.post('/unsubscribe', (req, res) => { if (req.query.t) optOut({ token: String(req.query.t) }); res.sendStatus(200); });

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
app.get('/o/:t.gif', (req, res) => {
  try { trackOpen(req.params.t); } catch (e) { console.error('open track:', e.message); }
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private' }).send(PIXEL);
});
app.get('/c/:t', (req, res) => {
  let dest = process.env.CLICK_DESTINATION || '';
  try { const m = trackClick(req.params.t); if (!dest && m) dest = db.prepare('SELECT website FROM businesses b JOIN messages msg ON msg.business_id=b.id WHERE msg.track_token=?').get(req.params.t)?.website || ''; } catch (e) { console.error('click track:', e.message); }
  res.redirect(302, dest || 'https://www.google.com');
});
// Paystack webhook (signed; grants Pro even if the user closed the tab before the redirect)
app.post('/webhooks/paystack', (req, res) => {
  if (!P.validSignature(req.rawBody, req.headers['x-paystack-signature'])) return res.sendStatus(401);
  const ev = req.body || {};
  if (ev.event === 'charge.success' && ev.data?.reference) {
    try { D.completePayment(ev.data.reference); } catch (e) { console.error('paystack webhook:', e.message); }
  }
  res.sendStatus(200);
});

app.post('/webhooks/termii', (req, res) => {
  if (process.env.TERMII_WEBHOOK_SECRET && req.query.secret !== process.env.TERMII_WEBHOOK_SECRET) return res.sendStatus(403);
  const b = req.body || {};
  trackProviderStatus(b.message_id || b.id, b.status, b.status_description || b.message);
  res.sendStatus(200);
});

// ---------------- Auth API (public) ----------------
app.post('/api/signup', (req, res) => {
  try {
    const ip = req.ip;
    if (!D.signupAllowed(ip)) return res.status(429).json({ error: 'Too many accounts have been created from this network. Please upgrade an existing account instead of making a new one.' });
    const { email, password, name } = req.body || {};
    const user = D.createUser({ email, password, name });
    D.recordSignup(ip);
    setSessionCookie(req, res, D.createSession(user.id));
    res.json({ ok: true, user });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/login', (req, res) => {
  const { email, password } = req.body || {};
  const idKey = `id:${req.ip}|${String(email || '').toLowerCase()}`, ipKey = `ip:${req.ip}`;
  const wait = Math.max(blockedSeconds(idKey), blockedSeconds(ipKey));
  if (wait) return res.status(429).json({ error: `Too many attempts. Try again in about ${Math.ceil(wait / 60)} minute(s).` });
  const user = D.verifyLogin(email, password);
  if (!user) { noteFail(idKey, 6); noteFail(ipKey, 30); return res.status(401).json({ error: 'Wrong email or password' }); }
  clearFail(idKey);
  setSessionCookie(req, res, D.createSession(user.id));
  res.json({ ok: true, user });
});
app.post('/api/logout', (req, res) => { D.destroySession(parseCookies(req).sid); clearSessionCookie(res); res.json({ ok: true }); });

// ---------------- Login / signup pages (public) ----------------
const AUTH_PAGE = mode => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${mode === 'signup' ? 'Create account' : 'Log in'} · Outreach</title>
<style>body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#f6f7f8;color:#1b1f22;display:flex;min-height:100vh;align-items:center;justify-content:center}
.box{background:#fff;border:1px solid #e3e6e8;border-radius:14px;padding:28px;width:340px;max-width:92vw}
h1{font-size:20px;margin:0 0 4px}.sub{color:#6b7378;margin:0 0 18px;font-size:14px}
label{display:block;font-size:13px;color:#555;margin:12px 0 4px}input{width:100%;box-sizing:border-box;padding:11px;border:1px solid #d6dadd;border-radius:9px;font:inherit}
button{width:100%;margin-top:18px;padding:12px;border:0;border-radius:10px;background:#1f7a3f;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.alt{text-align:center;margin-top:14px;font-size:14px}a{color:#1f7a3f}.err{color:#b42318;font-size:14px;margin-top:10px;min-height:18px}</style></head>
<body><form class="box" id="f">
<h1>${mode === 'signup' ? 'Create your account' : 'Welcome back'}</h1>
<p class="sub">${mode === 'signup' ? 'Start finding and emailing business leads.' : 'Log in to your outreach dashboard.'}</p>
${mode === 'signup' ? '<label>Your name</label><input name="name" autocomplete="name">' : ''}
<label>Email</label><input name="email" type="email" autocomplete="email" required>
<label>Password</label><input name="password" type="password" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" required ${mode === 'signup' ? 'minlength="8"' : ''}>
<button>${mode === 'signup' ? 'Create account' : 'Log in'}</button>
<div class="err" id="err"></div>
<div class="alt">${mode === 'signup' ? 'Already have an account? <a href="/login">Log in</a>' : "New here? <a href='/signup'>Create an account</a>"}</div>
</form><script>
const f=document.getElementById('f'),err=document.getElementById('err');
f.onsubmit=async e=>{e.preventDefault();err.textContent='';
 const body=Object.fromEntries(new FormData(f));
 const r=await fetch('/api/${mode === 'signup' ? 'signup' : 'login'}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const d=await r.json().catch(()=>({}));
 if(r.ok)location.href='/';else err.textContent=d.error||'Something went wrong';};
</script></body></html>`;
// Public landing page for logged-out visitors; logged-in users fall through to the dashboard
app.get('/', (req, res, next) => {
  if (currentUser(req)) return next();
  res.sendFile(path.join(__dirname, 'public', 'landing.html'));
});
app.get('/login', (req, res) => res.type('html').send(AUTH_PAGE('login')));
app.get('/signup', (req, res) => res.type('html').send(AUTH_PAGE('signup')));

// ---------------- Auth gate ----------------
app.use((req, res, next) => {
  const user = currentUser(req);
  if (user) { req.user = user; return next(); }
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Please log in', login: true });
  res.redirect('/login');
});

// From here on, req.user is set and every query is scoped to req.user.id
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => { if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache, must-revalidate'); },
}));

app.get('/api/me', (req, res) => res.json({ user: req.user, quota: D.quota(req.user.id), emailReady: D.emailReady(req.user.id) }));
// Delete my account and everything in it
app.delete('/api/me', (req, res) => {
  D.deleteUser(req.user.id);
  clearSessionCookie(res);
  res.json({ ok: true });
});
app.get('/api/stats', (req, res) => res.json(D.stats(req.user.id)));

// ---------------- Settings ----------------
app.get('/api/settings', (req, res) => {
  const s = D.getSettings(req.user.id);
  res.json({ ...s, smtp_pass: s.smtp_pass ? '********' : '', has_pass: !!s.smtp_pass });
});
app.post('/api/settings', (req, res) => {
  const b = { ...req.body };
  if (b.smtp_pass === '********') delete b.smtp_pass; // unchanged placeholder
  if (b.email_from && !/^[^@\s]+@[^@\s]+\.[^@\s]+$|<[^@\s]+@[^@\s]+>/.test(b.email_from))
    return res.status(400).json({ error: 'Email "from" should be an address like you@yourdomain.com' });
  D.saveSettings(req.user.id, b);
  res.json({ ok: true });
});
app.post('/api/settings/test', async (req, res) => {
  try { await require('./src/senders').verifySmtp(D.getSmtpConfig(req.user.id)); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/settings/preview', (req, res) => {
  const s = D.getSettings(req.user.id);
  res.json({ first: require('./src/templates').preview(s, 1), follow: require('./src/templates').preview(s, 2) });
});

// ---------------- Upgrade (payment comes later) ----------------
// What the upgrade costs / whether checkout is live
app.get('/api/plan', (req, res) => res.json({
  quota: D.quota(req.user.id),
  paystack: P.configured(),
  price_ngn: Number(process.env.PRO_PRICE_NGN || 5000),
  days: P.proDays(),
}));

// Start Paystack checkout → returns a URL to redirect the user to
app.post('/api/pay/init', async (req, res) => {
  if (!P.configured()) return res.status(400).json({ error: 'Payments are not set up yet. Please check back soon.' });
  try {
    const reference = P.newReference();
    const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const tx = await P.initTransaction({
      email: req.user.email, reference, callbackUrl: `${base}/api/pay/callback`,
      metadata: { user_id: req.user.id, days: P.proDays() },
    });
    D.recordPayment(req.user.id, tx.reference || reference, P.priceKobo(), P.currency(), P.proDays());
    res.json({ ok: true, url: tx.authorization_url });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Paystack redirects the user's browser here after paying
app.get('/api/pay/callback', async (req, res) => {
  const ref = String(req.query.reference || req.query.trxref || '');
  try {
    const tx = await P.verifyTransaction(ref);
    const mine = D.paymentByRef(ref);
    if (tx.status === 'success' && mine && mine.user_id === req.user.id) {
      D.completePayment(ref);
      return res.redirect('/?upgraded=1');
    }
    res.redirect('/?upgraded=0');
  } catch (e) { res.redirect('/?upgraded=0'); }
});

// Admin: lift interest / fallback
app.post('/api/upgrade', (req, res) => {
  if (P.configured()) return res.json({ ok: true, checkout: true });
  res.json({ ok: true, message: 'Paid plans are coming soon. For now, contact the admin to lift your limits.' });
});
// ---------------- Admin ----------------
const requireAdmin = (req, res, next) => req.user.is_admin ? next() : res.status(403).json({ error: 'Admins only' });

app.get('/api/admin/overview', requireAdmin, (req, res) => res.json(D.adminOverview()));
app.get('/api/admin/users', requireAdmin, (req, res) => res.json(D.adminUsers()));
app.get('/api/admin/payments', requireAdmin, (req, res) => res.json(D.adminPayments()));

// Set a user's plan: {plan:'pro'|'free'} perpetual, or {days:N} to grant time-limited Pro
app.post('/api/admin/users/:id/plan', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) return res.status(404).json({ error: 'No such user' });
  if (req.body?.days) D.grantPro(id, Number(req.body.days));
  else D.setPlan(id, req.body?.plan === 'pro' ? 'pro' : 'free');
  res.json({ ok: true });
});
app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: "You can't delete your own admin account here." });
  D.deleteUser(id);
  res.json({ ok: true });
});
// Back-compat: set plan by email
app.post('/api/admin/plan', requireAdmin, (req, res) => {
  const u = db.prepare('SELECT id FROM users WHERE email = ?').get(String(req.body?.email || '').toLowerCase());
  if (!u) return res.status(404).json({ error: 'No such user' });
  D.setPlan(u.id, req.body?.plan === 'pro' ? 'pro' : 'free');
  res.json({ ok: true });
});

// ---------------- Leads ----------------
app.get('/api/businesses', (req, res) => {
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
  const rows = db.prepare(`SELECT b.* FROM businesses b WHERE ${where.join(' AND ')} ORDER BY b.id DESC LIMIT 2000`).all(...args);
  const msgStmt = db.prepare(`SELECT channel, step, status, sent_at, delivered_at, opened_at, open_count, clicked_at, click_count, delivery_status
    FROM messages WHERE business_id = ? AND status IN ('sent','failed') ORDER BY id`);
  for (const r of rows) r.messages = msgStmt.all(r.id);
  res.json(rows);
});

app.patch('/api/businesses/:id', (req, res) => {
  const own = db.prepare('SELECT id FROM businesses WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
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
  db.prepare(`UPDATE businesses SET ${sets.map(k => `${k} = ?`).join(', ')} WHERE id = ? AND user_id = ?`).run(...sets.map(k => body[k]), req.params.id, req.user.id);
  res.json({ ok: true, phone: body.phone, email: body.email });
});

// Quick add
app.post('/api/businesses', (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Business name is required' });
  const ql = D.quota(req.user.id);
  if (!ql.pro && ql.leads.left <= 0) return res.status(402).json({ error: `Free plan limit of ${ql.leads.limit} leads reached. Upgrade to add more.`, upgrade: true });
  const phone = normalizeNG(b.phone);
  if (b.phone && !phone) return res.status(400).json({ error: 'That phone number does not look Nigerian (11 digits, e.g. 0803 123 4567)' });
  const email = String(b.email || '').trim().toLowerCase() || null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right' });
  const r = upsertBusiness({
    name, category: b.category || 'small_business', phone, whatsapp: isMobileNG(phone) ? phone : null,
    email, address: String(b.address || '').trim() || null, website: String(b.website || '').trim() || null,
    state: findState(b.state)?.name || null, city: String(b.city || '').trim() || null,
  }, req.user.id);
  if (b.notes) db.prepare("UPDATE businesses SET notes = TRIM(IFNULL(notes,'') || ' ' || ?) WHERE id = ? AND user_id = ?").run(String(b.notes), r.id, req.user.id);
  const today = db.prepare("SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND date(created_at) = date('now')").get(req.user.id).n;
  res.json({ ok: true, id: r.id, inserted: r.inserted, added_today: today });
});

app.post('/api/import', express.text({ type: '*/*', limit: '5mb' }), (req, res) => {
  const state = findState(req.query.state)?.name, city = req.query.city || null;
  const ql = D.quota(req.user.id);
  const maxNew = ql.pro ? Infinity : ql.leads.left;
  const sid = D.startSearch(req.user.id, { source: 'csv', state, city, label: String(req.query.file || 'CSV import').slice(0, 80) });
  try {
    const r = require('./src/csv').importCsvText(String(req.body || ''), { state, city, userId: req.user.id, searchId: sid, maxNew });
    D.finishSearch(sid);
    res.json({ ...r, search_id: sid });
  } catch (e) { D.finishSearch(sid, { error: e.message }); res.status(400).json({ error: e.message }); }
});

app.get('/api/locations', (req, res) => res.json({
  default: findState(process.env.DEFAULT_STATE || 'Lagos')?.name,
  states: STATES.map(s => ({ name: s.name, cities: s.cities.map(c => c.name) })),
  have: db.prepare('SELECT state, city, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY state, city ORDER BY state, city').all(req.user.id),
}));

app.get('/api/sources', (req, res) => res.json({
  google: !!process.env.GOOGLE_PLACES_API_KEY,
  google_usage: process.env.GOOGLE_PLACES_API_KEY ? require('./src/places').usage() : null,
  osm: true,
}));

app.get('/api/export.csv', (req, res) => {
  const { search, state, city } = req.query;
  const name = search ? `leads-search-${search}.csv` : state ? `leads-${[state, city].filter(Boolean).join('-').replace(/\s+/g, '-')}.csv` : 'leads.csv';
  res.type('text/csv').attachment(name).send(require('./src/csv').exportCsv(req.user.id, { search, state, city }));
});

app.get('/api/searches', (req, res) => {
  res.json(db.prepare(`SELECT s.*,
      (SELECT COUNT(*) FROM search_results r JOIN businesses b ON b.id = r.business_id WHERE r.search_id = s.id AND b.phone IS NOT NULL) AS with_phone,
      (SELECT COUNT(*) FROM search_results r JOIN businesses b ON b.id = r.business_id WHERE r.search_id = s.id AND b.email IS NOT NULL) AS with_email
    FROM searches s WHERE s.user_id = ? ORDER BY s.id DESC LIMIT 200`).all(req.user.id));
});
app.delete('/api/searches/:id', (req, res) => {
  const own = db.prepare('SELECT id FROM searches WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!own) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM search_results WHERE search_id = ?').run(req.params.id);
  db.prepare('DELETE FROM searches WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/health', (req, res) => res.json(D.storageInfo()));

// ---------------- Background jobs (one at a time across the platform) ----------------
let job = { running: false, name: null, userId: null, log: [] };
function startJob(name, userId, fn) {
  if (job.running) return false;
  job = { running: true, name, userId, log: [`▶ ${name} started ${new Date().toLocaleTimeString()}`] };
  const log = (...a) => { job.log.push(a.join(' ')); if (job.log.length > 2000) job.log.shift(); };
  const origLog = console.log; console.log = log;
  fn(log).then(r => log('✔ done', JSON.stringify(r))).catch(e => log('✖ error:', e.message))
    .finally(() => { console.log = origLog; job.running = false; });
  return true;
}
async function findRun(userId, source, b, runner) {
  // Resolve where to search: a typed place (anywhere in the world) or a Nigerian state/city preset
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
  const ql = D.quota(userId);
  const maxNew = ql.pro ? Infinity : ql.leads.left;
  const sid = D.startSearch(userId, { source, state: histState, city: histCity, categories: b.only });
  if (maxNew <= 0) { D.finishSearch(sid); return { quota_reached: true, inserted: 0, search_id: sid, note: 'Free lead limit reached — upgrade to find more.' }; }
  try { const r = await runner({ ...resolved, only, userId, searchId: sid, maxNew }); D.finishSearch(sid); return { ...r, search_id: sid }; }
  catch (e) { D.finishSearch(sid, { error: e.message }); throw e; }
}
app.post('/api/jobs/:name', (req, res) => {
  const { name } = req.params, b = req.body || {}, userId = req.user.id;
  const fns = {
    discover: () => findRun(userId, 'google', b, args => require('./src/places').discover(args)),
    osm: () => findRun(userId, 'osm', b, args => require('./src/osm').discoverOSM(args)),
    enrich: () => require('./src/enrich').enrichAll({ userId, limit: Number(b.limit) || 500 }),
    send: log => require('./src/campaign').run({
      userId, step: Number(b.step) || 1, limit: b.limit ? Number(b.limit) : undefined,
      categories: b.only?.length ? b.only : undefined, state: b.state || undefined, city: b.city || undefined,
      dryRun: b.live !== true, log,
    }),
  };
  if (!fns[name]) return res.status(404).json({ error: 'unknown job' });
  if (!startJob(name, userId, fns[name])) {
    return res.status(409).json({ error: job.userId === userId ? `"${job.name}" is still running` : 'The server is busy with another search — try again in a moment.' });
  }
  res.json({ ok: true });
});
app.get('/api/jobs', (req, res) => res.json(job.userId === req.user.id ? job : { running: false, name: null, log: [] }));

app.get('/api/categories', (req, res) => res.json(Object.keys(require('./src/categories'))));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Outreach app → http://localhost:${PORT}`));
