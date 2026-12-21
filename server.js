require('dotenv').config({ quiet: true });
const express = require('express');
const path = require('path');
const { db, stats, optOut, trackOpen, trackClick, trackProviderStatus, upsertBusiness, startSearch, finishSearch, storageInfo } = require('./src/db');
const { normalizeNG, isMobileNG } = require('./src/phone');
const { STATES, findState } = require('./src/locations');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// ---------- Public routes (no password) ----------
const unsubPage = msg => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:Arial;max-width:480px;margin:60px auto;padding:0 20px;text-align:center">
<h2>WasteCore</h2><p>${msg}</p></body>`;

app.get('/unsubscribe', (req, res) => {
  const n = req.query.t ? optOut({ token: String(req.query.t) }) : 0;
  res.send(unsubPage(n ? "You've been unsubscribed. We won't contact you again." : 'This link is invalid or already used.'));
});
// One-click unsubscribe from Gmail/Yahoo (List-Unsubscribe-Post)
app.post('/unsubscribe', (req, res) => {
  if (req.query.t) optOut({ token: String(req.query.t) });
  res.sendStatus(200);
});

// ---------- Tracking ----------
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
app.get('/o/:t.gif', (req, res) => {
  try { trackOpen(req.params.t); } catch (e) { console.error('open track:', e.message); }
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private', Pragma: 'no-cache' }).send(PIXEL);
});
app.get('/c/:t', (req, res) => {
  try { trackClick(req.params.t); } catch (e) { console.error('click track:', e.message); }
  res.redirect(302, process.env.CLICK_DESTINATION || 'https://wastecore.com.ng');
});

// Termii delivery reports (set this URL as the webhook in your Termii dashboard)
app.post('/webhooks/termii', (req, res) => {
  if (process.env.TERMII_WEBHOOK_SECRET && req.query.secret !== process.env.TERMII_WEBHOOK_SECRET) return res.sendStatus(403);
  const b = req.body || {};
  trackProviderStatus(b.message_id || b.id, b.status, b.status_description || b.message);
  res.sendStatus(200);
});

// WhatsApp Cloud API webhook: verification + incoming replies + delivered/read receipts
app.get('/webhooks/whatsapp', (req, res) => {
  if (req.query['hub.verify_token'] === process.env.WA_VERIFY_TOKEN) return res.send(req.query['hub.challenge']);
  res.sendStatus(403);
});
app.post('/webhooks/whatsapp', (req, res) => {
  const values = req.body?.entry?.flatMap(e => e.changes?.map(c => c.value) || []) || [];
  for (const st of values.flatMap(v => v?.statuses || [])) {
    // st.status is sent | delivered | read | failed
    trackProviderStatus(st.id, st.status, st.errors?.[0]?.title);
  }
  const msgs = values.flatMap(v => v?.messages || []);
  for (const m of msgs) {
    const phone = normalizeNG(m.from);
    const text = (m.text?.body || m.button?.text || '').trim().toLowerCase();
    if (/^(stop|unsubscribe|no|remove)/.test(text)) optOut({ phone });
    else db.prepare(`UPDATE businesses SET status = 'replied' WHERE (whatsapp = ? OR phone = ?) AND status IN ('new','contacted')`).run(phone, phone);
  }
  res.sendStatus(200);
});

// ---------- Dashboard (password protected) ----------
app.use((req, res, next) => {
  const pass = process.env.DASHBOARD_PASSWORD;
  if (!pass) return next();
  const [, b64] = (req.headers.authorization || '').split(' ');
  const [, p] = Buffer.from(b64 || '', 'base64').toString().split(':');
  if (p === pass) return next();
  res.set('WWW-Authenticate', 'Basic realm="WasteCore Outreach"').sendStatus(401);
});

// Don't let browsers cache the dashboard itself, so a redeploy always loads the new version.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  },
}));

app.get('/api/stats', (req, res) => res.json(stats()));

app.get('/api/businesses', (req, res) => {
  const { q = '', category = '', status = '', has = '', state = '', city = '', search = '' } = req.query;
  const where = ['1=1'], args = [];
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
  const allowed = ['status', 'notes', 'email', 'phone', 'whatsapp', 'opted_out', 'category', 'state', 'city'];
  const body = { ...req.body };
  if ('phone' in body) {
    const raw = body.phone;
    body.phone = normalizeNG(raw);
    if (raw && !body.phone) return res.status(400).json({ error: 'That phone number does not look Nigerian (need 11 digits, e.g. 0803 123 4567)' });
    if (!('whatsapp' in body)) body.whatsapp = isMobileNG(body.phone) ? body.phone : null;
  } else if ('whatsapp' in body) body.whatsapp = normalizeNG(body.whatsapp);
  if ('email' in body) {
    body.email = String(body.email || '').trim().toLowerCase() || null;
    if (body.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email)) return res.status(400).json({ error: 'That email address does not look right' });
  }
  const sets = Object.keys(body).filter(k => allowed.includes(k));
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  db.prepare(`UPDATE businesses SET ${sets.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...sets.map(k => body[k]), req.params.id);
  res.json({ ok: true, phone: body.phone, email: body.email });
});

// Quick add (used by /add.html on your phone)
app.post('/api/businesses', (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Business name is required' });
  const phone = normalizeNG(b.phone);
  if (b.phone && !phone) return res.status(400).json({ error: 'That phone number does not look Nigerian (need 11 digits, e.g. 0803 123 4567)' });
  const email = String(b.email || '').trim().toLowerCase() || null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right' });
  const r = upsertBusiness({
    name, category: b.category || 'small_business', phone, whatsapp: isMobileNG(phone) ? phone : null,
    email, address: String(b.address || '').trim() || null, website: String(b.website || '').trim() || null,
    state: findState(b.state)?.name || null, city: String(b.city || '').trim() || null,
  });
  if (b.notes) db.prepare("UPDATE businesses SET notes = TRIM(IFNULL(notes,'') || ' ' || ?) WHERE id = ?").run(String(b.notes), r.id);
  const today = db.prepare("SELECT COUNT(*) n FROM businesses WHERE date(created_at) = date('now')").get().n;
  res.json({ ok: true, id: r.id, inserted: r.inserted, added_today: today });
});

app.post('/api/import', express.text({ type: '*/*', limit: '5mb' }), (req, res) => {
  const state = findState(req.query.state)?.name, city = req.query.city || null;
  const sid = startSearch({ source: 'csv', state, city, label: String(req.query.file || 'CSV import').slice(0, 80) });
  try {
    const r = require('./src/csv').importCsvText(String(req.body || ''), { state, city });
    finishSearch(sid);
    res.json({ ...r, search_id: sid });
  } catch (e) { finishSearch(sid, { error: e.message }); res.status(400).json({ error: e.message }); }
});

app.get('/api/locations', (req, res) => res.json({
  default: findState(process.env.DEFAULT_STATE || 'Bayelsa')?.name,
  states: STATES.map(s => ({ name: s.name, cities: s.cities.map(c => c.name) })),
  have: db.prepare('SELECT state, city, COUNT(*) n FROM businesses GROUP BY state, city ORDER BY state, city').all(),
}));

app.get('/api/sources', (req, res) => res.json({
  google: !!process.env.GOOGLE_PLACES_API_KEY,
  google_usage: process.env.GOOGLE_PLACES_API_KEY ? require('./src/places').usage() : null,
  osm: true,
}));

app.get('/api/export.csv', (req, res) => {
  const { search, state, city } = req.query;
  const name = search ? `wastecore-search-${search}.csv` : state ? `wastecore-${[state, city].filter(Boolean).join('-').replace(/\s+/g, '-')}.csv` : 'wastecore-leads.csv';
  res.type('text/csv').attachment(name).send(require('./src/csv').exportCsv({ search, state, city }));
});

app.get('/api/searches', (req, res) => {
  res.json(db.prepare(`SELECT s.*,
      (SELECT COUNT(*) FROM search_results r JOIN businesses b ON b.id = r.business_id WHERE r.search_id = s.id AND b.phone IS NOT NULL) AS with_phone,
      (SELECT COUNT(*) FROM search_results r JOIN businesses b ON b.id = r.business_id WHERE r.search_id = s.id AND b.email IS NOT NULL) AS with_email
    FROM searches s ORDER BY s.id DESC LIMIT 200`).all());
});
// Removes the search from history only — the businesses stay in your leads
app.delete('/api/searches/:id', (req, res) => {
  db.prepare('DELETE FROM search_results WHERE search_id = ?').run(req.params.id);
  db.prepare('DELETE FROM searches WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/health', (req, res) => res.json(storageInfo()));

// Background jobs: one at a time, log streamed by polling
let job = { running: false, name: null, log: [] };
const startJob = (name, fn) => {
  if (job.running) return false;
  job = { running: true, name, log: [`▶ ${name} started ${new Date().toLocaleTimeString()}`] };
  const log = (...a) => { job.log.push(a.join(' ')); if (job.log.length > 2000) job.log.shift(); };
  const origLog = console.log; console.log = log;
  fn(log)
    .then(r => log('✔ done', JSON.stringify(r)))
    .catch(e => log('✖ error:', e.message))
    .finally(() => { console.log = origLog; job.running = false; });
  return true;
};

// Run a search and save it (with its results) to the search history
async function recorded(source, b, fn) {
  const sid = startSearch({ source, state: findState(b.state)?.name || b.state, city: b.city, categories: b.only });
  try { const r = await fn(); finishSearch(sid); return { ...r, search_id: sid }; }
  catch (e) { finishSearch(sid, { error: e.message }); throw e; }
}

app.post('/api/jobs/:name', (req, res) => {
  const { name } = req.params;
  const b = req.body || {};
  const fns = {
    discover: () => recorded('google', b, () => require('./src/places').discover({ only: b.only?.length ? b.only : undefined, state: b.state, city: b.city })),
    osm: () => recorded('osm', b, () => require('./src/osm').discoverOSM({ only: b.only?.length ? b.only : undefined, state: b.state, city: b.city })),
    enrich: () => require('./src/enrich').enrichAll({ limit: Number(b.limit) || 500 }),
    send: log => require('./src/campaign').run({
      channel: b.channel, step: Number(b.step) || 1, limit: b.limit ? Number(b.limit) : undefined,
      categories: b.only?.length ? b.only : undefined, state: b.state || undefined, city: b.city || undefined,
      dryRun: b.live !== true, log,
    }),
  };
  if (!fns[name]) return res.status(404).json({ error: 'unknown job' });
  if (!startJob(name, fns[name])) return res.status(409).json({ error: `"${job.name}" is still running` });
  res.json({ ok: true });
});
app.get('/api/jobs', (req, res) => res.json(job));

app.get('/api/channels', (req, res) => res.json(require('./src/campaign').enabledChannels()));
app.get('/api/categories', (req, res) => res.json(Object.keys(require('./src/categories'))));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`WasteCore Outreach dashboard → http://localhost:${PORT}`));
