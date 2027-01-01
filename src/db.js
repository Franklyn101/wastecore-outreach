// Data layer. All functions are async and go through dbx (SQLite today, Postgres when
// DATABASE_URL is set). Schema creation and one-time migrations run in init(), which
// server.js awaits before accepting traffic.
const crypto = require('crypto');
const dbx = require('./dbx');

// ---------------- Password + session helpers ----------------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function checkPassword(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, hash] = stored.split('$');
  const test = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(test, 'hex'));
}

// ---- Encryption for secrets at rest (SMTP/IMAP passwords) ----
let KEYS = []; // populated by init()
function encryptSecret(plain) {
  if (plain == null || plain === '') return plain;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEYS[0], iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `enc:v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}
function decryptSecret(stored) {
  if (!stored || !String(stored).startsWith('enc:v1:')) return stored; // legacy plaintext or empty
  const [, , ivb, tagb, ctb] = String(stored).split(':');
  for (const key of KEYS) {
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivb, 'base64'));
      d.setAuthTag(Buffer.from(tagb, 'base64'));
      return Buffer.concat([d.update(Buffer.from(ctb, 'base64')), d.final()]).toString('utf8');
    } catch { /* try next key */ }
  }
  return ''; // undecryptable (e.g. key changed) — treat as not set
}

const DEFAULT_SUBJECT = 'A quick note for {{name}}';
const DEFAULT_BODY = `Hello {{name}} team,

{{offer}}

Would it be alright to send a bit more information, or arrange a quick call? You can reach me on {{contact}}.

Best regards,
{{sender_name}}
{{website}}`;
const DEFAULT_FOLLOW_SUBJECT = 'Re: A quick note for {{name}}';
const DEFAULT_FOLLOW_BODY = `Hello {{name}} team,

Just following up on my last message in case it was missed. If this could be useful for {{name}}, reply here or reach me on {{contact}}.

Best regards,
{{sender_name}}
{{website}}`;

// Emails listed in ADMIN_EMAILS (comma-separated) are always treated as admins.
const ADMIN_EMAILS = new Set((process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
const isAdminEmail = (email) => ADMIN_EMAILS.has(String(email || '').trim().toLowerCase());

// ---------------- Users ----------------
async function createUser({ email, password, name, plan, is_admin }) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address');
  if (String(password || '').length < 8) throw new Error('Password must be at least 8 characters');
  if (await dbx.one('SELECT 1 AS x FROM users WHERE email = ?', email)) throw new Error('That email is already registered — try logging in');
  const admin = is_admin || isAdminEmail(email) ? 1 : 0;
  const r = await dbx.one(`INSERT INTO users (email, password_hash, name, plan, is_admin) VALUES (?, ?, ?, ?, ?) RETURNING id`,
    [email, hashPassword(password), name || null, plan || 'free', admin]);
  const id = Number(r.id);
  await dbx.run(`INSERT INTO user_settings (user_id, sender_name, subject_tpl, body_tpl, follow_subject_tpl, follow_body_tpl, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
    [id, name || null, DEFAULT_SUBJECT, DEFAULT_BODY, DEFAULT_FOLLOW_SUBJECT, DEFAULT_FOLLOW_BODY]);
  return getUser(id);
}
async function verifyLogin(email, password) {
  const u = await dbx.one('SELECT * FROM users WHERE email = ?', String(email || '').trim().toLowerCase());
  if (!u || !checkPassword(password, u.password_hash)) return null;
  if (isAdminEmail(u.email) && !u.is_admin) { await dbx.run('UPDATE users SET is_admin = 1 WHERE id = ?', u.id); u.is_admin = 1; }
  return publicUser(u);
}
function isProNow(u) {
  if (!u || u.plan !== 'pro') return false;
  return !u.pro_until || isoStr(u.pro_until) > nowStr();
}
const publicUser = (u) => u && { id: u.id, email: u.email, name: u.name, plan: u.plan, pro_until: u.pro_until, pro: isProNow(u), is_admin: !!u.is_admin, email_verified: !!u.email_verified, suspended: !!u.suspended, created_at: u.created_at };
const getUser = async (id) => publicUser(await dbx.one('SELECT * FROM users WHERE id = ?', id));
const setPlan = (id, plan) => dbx.run('UPDATE users SET plan = ?, pro_until = NULL WHERE id = ?', [plan === 'pro' ? 'pro' : 'free', id]);

async function grantPro(id, days) {
  const u = await dbx.one('SELECT pro_until FROM users WHERE id = ?', id);
  const now = new Date();
  const base = u?.pro_until && isoStr(u.pro_until) > nowStr() ? new Date(isoStr(u.pro_until).replace(' ', 'T') + 'Z') : now;
  const until = new Date(base.getTime() + days * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  await dbx.run("UPDATE users SET plan = 'pro', pro_until = ? WHERE id = ?", [until, id]);
  return until;
}
const recordPayment = (userId, reference, amount, currency, days) =>
  dbx.run('INSERT INTO payments (user_id, reference, amount, currency, days) VALUES (?, ?, ?, ?, ?)', [userId, reference, amount, currency, days]);
const paymentByRef = (ref) => dbx.one('SELECT * FROM payments WHERE reference = ?', ref);
async function completePayment(ref) {
  const p = await paymentByRef(ref);
  if (!p) return null;
  if (p.status === 'success') return { granted: false, userId: p.user_id };
  await dbx.run("UPDATE payments SET status = 'success', paid_at = datetime('now') WHERE id = ?", p.id);
  const until = await grantPro(p.user_id, p.days || 30);
  return { granted: true, userId: p.user_id, until };
}

async function createSession(userId) {
  const t = crypto.randomBytes(24).toString('base64url');
  await dbx.run('INSERT INTO sessions (token, user_id) VALUES (?, ?)', [t, userId]);
  return t;
}
async function getSessionUser(token) {
  if (!token) return null;
  const s = await dbx.one('SELECT user_id FROM sessions WHERE token = ?', token);
  if (!s) return null;
  await dbx.run("UPDATE sessions SET last_seen = datetime('now') WHERE token = ?", token);
  const u = await getUser(s.user_id);
  return u && u.suspended ? null : u;
}
const destroySession = (token) => token ? dbx.run('DELETE FROM sessions WHERE token = ?', token) : null;
const deleteUser = (id) => dbx.run('DELETE FROM users WHERE id = ?', id); // cascades

// ---- Email verification + password reset tokens ----
async function createEmailToken(userId, kind) {
  const t = crypto.randomBytes(24).toString('base64url');
  await dbx.run('INSERT INTO email_tokens (token, user_id, kind) VALUES (?, ?, ?)', [t, userId, kind]);
  return t;
}
async function consumeEmailToken(token, kind, maxHours) {
  const row = await dbx.one("SELECT token, user_id FROM email_tokens WHERE token = ? AND kind = ? AND used = 0 AND created_at > datetime('now', ?)",
    [token, kind, `-${maxHours} hours`]);
  if (!row) return null;
  await dbx.run('UPDATE email_tokens SET used = 1 WHERE token = ?', token);
  return row.user_id;
}
const markVerified = (id) => dbx.run("UPDATE users SET email_verified = 1, verified_at = datetime('now') WHERE id = ?", id);
async function setUserPassword(id, password) {
  if (String(password || '').length < 8) throw new Error('Password must be at least 8 characters');
  await dbx.run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(password), id]);
  await dbx.run('DELETE FROM sessions WHERE user_id = ?', id); // log out everywhere after a reset
}
const userByEmail = async (email) => getUser((await dbx.one('SELECT id FROM users WHERE email = ?', String(email || '').trim().toLowerCase()))?.id);

// ---- Anti-abuse: cap free signups per IP over a window ----
const ACCOUNTS_PER_IP = Number(process.env.FREE_ACCOUNTS_PER_IP || 20);
const ACCOUNT_WINDOW_DAYS = Number(process.env.FREE_ACCOUNT_WINDOW_DAYS || 30);
const verificationEnforced = () => !!(process.env.PLATFORM_SMTP_HOST && process.env.PLATFORM_SMTP_USER) && process.env.REQUIRE_EMAIL_VERIFICATION !== 'off';
const recordSignup = (ip) => dbx.run('INSERT INTO signup_log (ip) VALUES (?)', ip || 'unknown');
const signupsFromIp = async (ip) => (await dbx.one("SELECT COUNT(*) n FROM signup_log WHERE ip = ? AND at > datetime('now', ?)", [ip || 'unknown', `-${ACCOUNT_WINDOW_DAYS} days`])).n;
async function signupAllowed(ip) {
  if (verificationEnforced()) return true;
  if (!ip || ip === 'unknown') return true;
  return (await signupsFromIp(ip)) < ACCOUNTS_PER_IP;
}

// ---- Login brute-force throttle (DB-backed so it works across instances) ----
const LOGIN_WIN_MS = 15 * 60 * 1000, LOGIN_BLOCK_MS = 15 * 60 * 1000;
const tsStr = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
async function loginBlockedSeconds(key) {
  const r = await dbx.one('SELECT until FROM login_attempts WHERE key = ?', key);
  if (!r?.until) return 0;
  const ms = toDate(r.until).getTime() - Date.now();
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
}
async function noteLoginFail(key, max) {
  const now = Date.now();
  const r = await dbx.one('SELECT count, first_at FROM login_attempts WHERE key = ?', key);
  let count, first;
  if (!r || now - toDate(r.first_at).getTime() > LOGIN_WIN_MS) { count = 1; first = now; }
  else { count = r.count + 1; first = toDate(r.first_at).getTime(); }
  const until = count >= max ? now + LOGIN_BLOCK_MS : null;
  await dbx.run(`INSERT INTO login_attempts (key, count, first_at, until) VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET count = excluded.count, first_at = excluded.first_at, until = excluded.until`,
    [key, count, tsStr(first), until ? tsStr(until) : null]);
  if (Math.random() < 0.02) await dbx.run('DELETE FROM login_attempts WHERE (until IS NULL OR until < ?) AND first_at < ?', [tsStr(now), tsStr(now - LOGIN_WIN_MS)]);
}
const clearLoginFail = (key) => dbx.run('DELETE FROM login_attempts WHERE key = ?', key);

// ---------------- Settings ----------------
async function getSettings(userId) {
  return (await dbx.one('SELECT * FROM user_settings WHERE user_id = ?', userId)) || { user_id: userId };
}
const SETTINGS_FIELDS = ['sender_name', 'reply_to', 'contact', 'website', 'offer', 'booking_url',
  'smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'email_from',
  'imap_host', 'imap_port', 'imap_user', 'imap_pass',
  'ai_personalize', 'ai_instructions', 'site_summary',
  'subject_tpl', 'body_tpl', 'follow_subject_tpl', 'follow_body_tpl'];
const SETTINGS_SECRETS = ['smtp_pass', 'imap_pass'];
async function saveSettings(userId, s) {
  const cur = await getSettings(userId);
  const merged = { ...cur };
  for (const f of SETTINGS_FIELDS) if (f in s) merged[f] = s[f];
  for (const pw of SETTINGS_SECRETS) if (merged[pw] && !String(merged[pw]).startsWith('enc:v1:')) merged[pw] = encryptSecret(merged[pw]);
  const cols = SETTINGS_FIELDS.join(', ');
  const vals = SETTINGS_FIELDS.map((f) => '@' + f).join(', ');
  const upd = SETTINGS_FIELDS.map((f) => `${f}=@${f}`).join(', ');
  await dbx.run(`INSERT INTO user_settings (user_id, ${cols}, updated_at)
      VALUES (@user_id, ${vals}, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET ${upd}, updated_at=datetime('now')`,
    { user_id: userId, ...Object.fromEntries(SETTINGS_FIELDS.map((f) => [f, merged[f] ?? null])) });
  return getSettings(userId);
}
async function emailReady(userId) {
  const s = await getSettings(userId);
  return !!(s.smtp_host && s.smtp_user && s.smtp_pass && s.email_from);
}
async function imapReady(userId) {
  const s = await getSettings(userId);
  return !!(s.imap_host && s.imap_user && s.imap_pass);
}
async function getSmtpConfig(userId) {
  const s = await getSettings(userId);
  return { ...s, smtp_pass: decryptSecret(s.smtp_pass) };
}
async function getImapConfig(userId) {
  const s = await getSettings(userId);
  return { ...s, imap_pass: decryptSecret(s.imap_pass) };
}
// Record a reply: capture subject + when it arrived, and promote new/contacted -> replied
// (manual statuses like interested/customer/not_interested are preserved).
const markReplied = (userId, businessId, reply = {}) =>
  dbx.run("UPDATE businesses SET status='replied', replied_at=?, reply_subject=? WHERE id=? AND user_id=? AND status IN ('new','contacted')",
    [reply.at || new Date().toISOString().replace('T', ' ').slice(0, 19), reply.subject || null, businessId, userId]);

// ---------------- Quotas (free tier) ----------------
const FREE_LEADS = Number(process.env.FREE_LEADS || 50);
const FREE_EMAILS = Number(process.env.FREE_EMAILS || 50);
const leadCount = async (userId) => (await dbx.one('SELECT COUNT(*) n FROM businesses WHERE user_id = ?', userId)).n;
const emailSentCount = async (userId) => (await dbx.one("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel='email' AND status='sent'", userId)).n;
async function quota(userId) {
  const u = await getUser(userId);
  const pro = !!(u?.pro || u?.is_admin);
  const leadsUsed = await leadCount(userId), emailsUsed = await emailSentCount(userId);
  return {
    plan: pro ? 'pro' : 'free', pro, pro_until: u?.pro_until || null,
    leads: { used: leadsUsed, limit: pro ? null : FREE_LEADS, left: pro ? null : Math.max(0, FREE_LEADS - leadsUsed) },
    emails: { used: emailsUsed, limit: pro ? null : FREE_EMAILS, left: pro ? null : Math.max(0, FREE_EMAILS - emailsUsed) },
  };
}

// ---------------- Search history ----------------
async function startSearch(userId, { source, state, city, categories, label }) {
  const r = await dbx.one('INSERT INTO searches (user_id, source, state, city, categories, label) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    [userId, source, state || null, city || null, (categories || []).join(','), label || null]);
  return Number(r.id);
}
async function finishSearch(id, { error } = {}) {
  const c = await dbx.one('SELECT COUNT(*) found, SUM(is_new) inserted FROM search_results WHERE search_id = ?', id);
  await dbx.run(`UPDATE searches SET status = ?, error = ?, found = ?, inserted = ?, finished_at = datetime('now') WHERE id = ?`,
    [error ? 'failed' : 'done', error || null, c.found || 0, c.inserted || 0, id]);
}

const token = () => crypto.randomBytes(12).toString('hex');
const shortToken = () => crypto.randomBytes(5).toString('base64url');

// ---------------- Campaigns ----------------
const getCampaign = (userId, id) => dbx.one('SELECT * FROM campaigns WHERE id = ? AND user_id = ?', [id, userId]);
async function createCampaign(userId, { name, area, category } = {}) {
  const r = await dbx.one('INSERT INTO campaigns (user_id, name, area, category) VALUES (?, ?, ?, ?) RETURNING id',
    [userId, String(name || 'Untitled campaign').slice(0, 120), area || null, category || null]);
  return getCampaign(userId, Number(r.id));
}
async function listCampaigns(userId) {
  const rows = await dbx.many('SELECT * FROM campaigns WHERE user_id = ? ORDER BY id DESC', userId);
  for (const c of rows) {
    const m = await dbx.one(`SELECT
        SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
        SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked
      FROM messages WHERE campaign_id = ?`, c.id);
    const rep = await dbx.one('SELECT COUNT(DISTINCT b.id) AS n FROM messages msg JOIN businesses b ON b.id = msg.business_id WHERE msg.campaign_id = ? AND b.replied_at IS NOT NULL', c.id);
    c.stats = { sent: m?.sent || 0, opened: m?.opened || 0, clicked: m?.clicked || 0, replied: rep?.n || 0 };
  }
  return rows;
}
async function updateCampaign(userId, id, fields = {}) {
  const allowed = ['name', 'status', 'area', 'category'];
  const sets = Object.keys(fields).filter((k) => allowed.includes(k));
  if (!sets.length) return;
  await dbx.run(`UPDATE campaigns SET ${sets.map((k) => k + ' = ?').join(', ')} WHERE id = ? AND user_id = ?`, [...sets.map((k) => fields[k]), id, userId]);
}
const deleteCampaign = (userId, id) => dbx.run('DELETE FROM campaigns WHERE id = ? AND user_id = ?', [id, userId]);

// ---------------- Businesses ----------------
async function upsertBusiness(b, userId, searchId) {
  const ns = b.place_id ? `u${userId}|${b.place_id}` : null;
  const existing = ns
    ? await dbx.one('SELECT id FROM businesses WHERE place_id = ?', ns)
    : await dbx.one("SELECT id FROM businesses WHERE user_id = ? AND name = ? AND IFNULL(phone,'') = IFNULL(?, '') AND IFNULL(state,'') = IFNULL(?, '')",
        [userId, b.name, b.phone ?? null, b.state ?? null]);
  let id, inserted;
  if (existing) {
    await dbx.run(`UPDATE businesses SET
        phone = COALESCE(phone, @phone), whatsapp = COALESCE(whatsapp, @whatsapp),
        website = COALESCE(website, @website), email = COALESCE(email, @email),
        address = COALESCE(address, @address), rating = COALESCE(@rating, rating),
        state = COALESCE(state, @state), city = COALESCE(city, @city)
      WHERE id = @id`, { ...nullify(b), id: existing.id });
    id = existing.id; inserted = false;
  } else {
    const r = await dbx.one(`INSERT INTO businesses
        (user_id, place_id, name, category, address, phone, whatsapp, website, email, rating, state, city, unsub_token)
        VALUES (@user_id, @place_id, @name, @category, @address, @phone, @whatsapp, @website, @email, @rating, @state, @city, @unsub_token)
        RETURNING id`, { ...nullify(b), place_id: ns, user_id: userId, unsub_token: token() });
    id = Number(r.id); inserted = true;
  }
  if (searchId) await dbx.run('INSERT INTO search_results (search_id, business_id, is_new) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [searchId, id, inserted ? 1 : 0]);
  return { id, inserted };
}
function nullify(b) {
  const keys = ['name', 'category', 'address', 'phone', 'whatsapp', 'website', 'email', 'rating', 'state', 'city'];
  return Object.fromEntries(keys.map((k) => [k, b[k] ?? null]));
}

async function optOut({ id, token: t, email, phone, userId }) {
  if (t) return (await dbx.run('UPDATE businesses SET opted_out = 1 WHERE unsub_token = ?', t)).changes;
  if (id) return (await dbx.run('UPDATE businesses SET opted_out = 1 WHERE id = ? AND user_id = ?', [id, userId])).changes;
  if (email) return (await dbx.run('UPDATE businesses SET opted_out = 1 WHERE lower(email) = lower(?) AND user_id = ?', [email, userId])).changes;
  if (phone) return (await dbx.run('UPDATE businesses SET opted_out = 1 WHERE (phone = ? OR whatsapp = ?) AND user_id = ?', [phone, phone, userId])).changes;
  return 0;
}

const sentToday = async (userId, channel) =>
  (await dbx.one("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel = ? AND status = 'sent' AND date(sent_at) = date('now')", [userId, channel])).n;
async function logMessage(m) {
  await dbx.run(`INSERT INTO messages (user_id, business_id, channel, step, to_address, status, provider_id, error, track_token, campaign_id)
    VALUES (@user_id, @business_id, @channel, @step, @to_address, @status, @provider_id, @error, @track_token, @campaign_id)`,
    { provider_id: null, error: null, step: 1, track_token: null, campaign_id: null, ...m });
  if (m.status === 'sent') await dbx.run("UPDATE businesses SET status = 'contacted' WHERE id = ? AND status = 'new'", m.business_id);
}

// ---------------- Tracking ----------------
const BOT_OPEN_SECONDS = Number(process.env.IGNORE_OPENS_WITHIN_SECONDS || 20);
const toDate = (v) => (v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + (String(v).endsWith('Z') ? '' : 'Z')));
async function trackOpen(t) {
  const m = await dbx.one('SELECT id, sent_at FROM messages WHERE track_token = ?', t);
  if (!m) return;
  const ageSec = (Date.now() - toDate(m.sent_at).getTime()) / 1000;
  if (ageSec < BOT_OPEN_SECONDS) return; // ignore prefetch/scanner opens right after send
  await dbx.run("UPDATE messages SET open_count = open_count + 1, opened_at = COALESCE(opened_at, datetime('now')) WHERE id = ?", m.id);
}
async function trackClick(t) {
  const m = await dbx.one('SELECT id, business_id, channel FROM messages WHERE track_token = ?', t);
  if (!m) return null;
  const alsoOpen = m.channel === 'email' ? ", opened_at = COALESCE(opened_at, datetime('now')), open_count = MAX(open_count, 1)" : '';
  await dbx.run(`UPDATE messages SET click_count = click_count + 1, clicked_at = COALESCE(clicked_at, datetime('now'))${alsoOpen} WHERE id = ?`, m.id);
  return m;
}
async function trackProviderStatus(providerId, status, error) {
  if (!providerId) return;
  const s = String(status || '').toLowerCase();
  const sets = ['delivery_status = @status'];
  if (/deliver|read/.test(s)) sets.push("delivered_at = COALESCE(delivered_at, datetime('now'))");
  if (s === 'read') sets.push("opened_at = COALESCE(opened_at, datetime('now'))", 'open_count = MAX(open_count, 1)');
  if (/fail|reject|expired|dnd|undeliver/.test(s)) sets.push("status = 'failed'", 'error = COALESCE(@error, error)');
  await dbx.run(`UPDATE messages SET ${sets.join(', ')} WHERE provider_id = @id`, { id: providerId, status: s, error: error || null });
}

async function engagement(userId) {
  // Portable SUM(CASE ...) works on both SQLite and Postgres (SQLite's SUM(bool) does not on PG).
  return dbx.many(`SELECT channel,
      SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
      SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked
    FROM messages WHERE user_id = ? AND status IN ('sent','failed') GROUP BY channel`, userId);
}
async function stats(userId) {
  const one = async (sql) => (await dbx.one(sql, userId)).n;
  const [businesses, with_email, with_phone, opted_out, by_state, by_category, by_status, sent, engage, qt, st_email, st_wa, st_sms] = await Promise.all([
    one('SELECT COUNT(*) n FROM businesses WHERE user_id = ?'),
    one("SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND email IS NOT NULL"),
    one("SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND phone IS NOT NULL"),
    one('SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND opted_out = 1'),
    dbx.many('SELECT state, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY state ORDER BY n DESC', userId),
    dbx.many('SELECT category, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY category ORDER BY n DESC', userId),
    dbx.many('SELECT status, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY status', userId),
    dbx.many("SELECT channel, step, COUNT(*) n FROM messages WHERE user_id = ? AND status='sent' GROUP BY channel, step", userId),
    engagement(userId),
    quota(userId),
    sentToday(userId, 'email'), sentToday(userId, 'whatsapp'), sentToday(userId, 'sms'),
  ]);
  return {
    businesses, with_email, with_phone, opted_out, by_state, by_category, by_status, sent,
    sent_today: { email: st_email, whatsapp: st_wa, sms: st_sms },
    engagement: engage, quota: qt,
  };
}

// ---------------- Admin ----------------
const nowStr = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
// Postgres returns timestamps as Date objects; normalize to the 'YYYY-MM-DD HH:MM:SS' string we compare against.
const isoStr = (v) => (v instanceof Date ? v.toISOString().replace('T', ' ').slice(0, 19) : String(v));
async function adminOverview() {
  const n = async (sql, p) => (await dbx.one(sql, p)).n;
  const [users, pro_users, leads, emails_sent, signups_7d, paid_count, revenue_kobo] = await Promise.all([
    n('SELECT COUNT(*) n FROM users'),
    n("SELECT COUNT(*) n FROM users WHERE plan='pro' AND (pro_until IS NULL OR pro_until > ?)", nowStr()),
    n('SELECT COUNT(*) n FROM businesses'),
    n("SELECT COUNT(*) n FROM messages WHERE channel='email' AND status='sent'"),
    n("SELECT COUNT(*) n FROM users WHERE created_at > datetime('now','-7 days')"),
    n("SELECT COUNT(*) n FROM payments WHERE status='success'"),
    n("SELECT IFNULL(SUM(amount),0) n FROM payments WHERE status='success'"),
  ]);
  return { users, pro_users, leads, emails_sent, signups_7d, paid_count, revenue_kobo };
}
async function adminUsers() {
  // Grouped aggregates joined once (avoids per-user correlated subqueries that scale as users × rows).
  const rows = await dbx.many(`SELECT u.id, u.email, u.name, u.plan, u.pro_until, u.is_admin, u.suspended, u.email_verified, u.created_at,
      IFNULL(b.leads, 0) AS leads, IFNULL(m.emails, 0) AS emails, m.last_send
    FROM users u
    LEFT JOIN (SELECT user_id, COUNT(*) AS leads FROM businesses GROUP BY user_id) b ON b.user_id = u.id
    LEFT JOIN (SELECT user_id, SUM(CASE WHEN channel='email' AND status='sent' THEN 1 ELSE 0 END) AS emails, MAX(sent_at) AS last_send FROM messages GROUP BY user_id) m ON m.user_id = u.id
    ORDER BY u.id DESC`);
  return rows.map((u) => ({ ...u, is_admin: !!u.is_admin, suspended: !!u.suspended, email_verified: !!u.email_verified, pro: isProNow(u) }));
}
const adminPayments = () => dbx.many(`SELECT p.id, p.reference, p.amount, p.currency, p.days, p.status, p.created_at, p.paid_at, u.email
    FROM payments p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT 100`);
async function adminUserDetail(id) {
  const u = await dbx.one('SELECT * FROM users WHERE id = ?', id);
  if (!u) return null;
  const n = async (sql) => (await dbx.one(sql, id)).n;
  const [s, leads, with_email, searches, emails_sent, opened, clicked, opted_out, last, payments] = await Promise.all([
    getSettings(id),
    n('SELECT COUNT(*) n FROM businesses WHERE user_id = ?'),
    n('SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND email IS NOT NULL'),
    n('SELECT COUNT(*) n FROM searches WHERE user_id = ?'),
    n("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel='email' AND status='sent'"),
    n('SELECT COUNT(*) n FROM messages WHERE user_id = ? AND opened_at IS NOT NULL'),
    n('SELECT COUNT(*) n FROM messages WHERE user_id = ? AND clicked_at IS NOT NULL'),
    n('SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND opted_out = 1'),
    dbx.one('SELECT MAX(sent_at) m FROM messages WHERE user_id = ?', id),
    dbx.many('SELECT reference, amount, currency, days, status, created_at FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 20', id),
  ]);
  return {
    user: publicUser(u),
    counts: { leads, with_email, searches, emails_sent, opened, clicked, opted_out },
    email_ready: await emailReady(id),
    from: s.email_from || null,
    last_send: last.m,
    payments,
  };
}
async function suspendUser(id, val) {
  await dbx.run('UPDATE users SET suspended = ? WHERE id = ?', [val ? 1 : 0, id]);
  if (val) await dbx.run('DELETE FROM sessions WHERE user_id = ?', id);
}
async function setProUntil(id, date) {
  if (!date) return dbx.run("UPDATE users SET plan='pro', pro_until=NULL WHERE id=?", id);
  if (isNaN(new Date(date))) throw new Error('Invalid date');
  const iso = new Date(date).toISOString().replace('T', ' ').slice(0, 19);
  await dbx.run("UPDATE users SET plan='pro', pro_until=? WHERE id=?", [iso, id]);
}
async function storageInfo() {
  if (dbx.backend === 'pg') return { persistent: true, problem: null, file: 'postgres', volume: null, backend: 'pg' };
  const file = dbx.raw().prepare('PRAGMA database_list').all().find((d) => d.name === 'main')?.file || '';
  const onRailway = !!(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
  const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH || '';
  const persistent = !onRailway || (!!volume && file.startsWith(volume));
  let problem = null;
  if (onRailway && !volume) problem = 'No Railway Volume is attached. All accounts and leads are wiped every time the app redeploys or restarts.';
  else if (onRailway && !persistent) problem = `A Volume is attached at ${volume}, but the database is saved at ${file}. Set DB_PATH=${volume.replace(/\/$/, '')}/outreach.db in Railway Variables.`;
  return { persistent, problem, file, volume: volume || null, backend: 'sqlite' };
}
async function adminConfig() {
  const st = await storageInfo();
  let db_bytes = 0;
  if (dbx.backend === 'pg') { try { db_bytes = Number((await dbx.one('SELECT pg_database_size(current_database()) AS n')).n); } catch {} }
  else { try { db_bytes = require('fs').statSync(st.file).size; } catch {} }
  const [users, suspended, verified] = await Promise.all([
    dbx.one('SELECT COUNT(*) n FROM users'),
    dbx.one('SELECT COUNT(*) n FROM users WHERE suspended=1'),
    dbx.one('SELECT COUNT(*) n FROM users WHERE email_verified=1'),
  ]);
  return {
    storage: st, db_bytes,
    mailer: !!(process.env.PLATFORM_SMTP_HOST && process.env.PLATFORM_SMTP_USER),
    paystack: !!process.env.PAYSTACK_SECRET_KEY,
    google: !!process.env.GOOGLE_PLACES_API_KEY,
    require_verification: process.env.REQUIRE_EMAIL_VERIFICATION !== 'off',
    public_url: process.env.PUBLIC_URL || null,
    counts: { users: users.n, suspended: suspended.n, verified: verified.n },
  };
}
async function adminGrowth() {
  const [signups, revenue, users, pro] = await Promise.all([
    dbx.many("SELECT date(created_at) d, COUNT(*) n FROM users WHERE created_at > datetime('now','-14 days') GROUP BY date(created_at) ORDER BY d"),
    dbx.many("SELECT date(created_at) d, IFNULL(SUM(amount),0) n FROM payments WHERE status='success' AND created_at > datetime('now','-30 days') GROUP BY date(created_at) ORDER BY d"),
    dbx.one('SELECT COUNT(*) n FROM users'),
    dbx.one("SELECT COUNT(*) n FROM users WHERE plan='pro' AND (pro_until IS NULL OR pro_until > ?)", nowStr()),
  ]);
  return { signups, revenue, users: users.n, pro: pro.n };
}
async function logAdmin(adminId, adminEmail, action, targetId, detail) {
  try { await dbx.run('INSERT INTO admin_actions (admin_id, admin_email, action, target_id, detail) VALUES (?,?,?,?,?)', [adminId, adminEmail, action, targetId || null, detail || null]); }
  catch (e) { console.error('audit:', e.message); }
}
const adminAudit = () => dbx.many('SELECT * FROM admin_actions ORDER BY id DESC LIMIT 100');

// CSV exports
const csvCell = (v) => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const toCsv = (head, rows) => [head.join(','), ...rows.map((r) => head.map((h) => csvCell(r[h])).join(','))].join('\n');
const exportUsersCsv = async () => toCsv(['id', 'email', 'name', 'plan', 'pro', 'pro_until', 'is_admin', 'suspended', 'email_verified', 'leads', 'emails', 'last_send', 'created_at'], await adminUsers());
const exportPaymentsCsv = async () => toCsv(['id', 'email', 'reference', 'amount', 'currency', 'days', 'status', 'created_at', 'paid_at'],
  await dbx.many('SELECT p.id, u.email, p.reference, p.amount, p.currency, p.days, p.status, p.created_at, p.paid_at FROM payments p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC'));

// ================= Schema + bootstrap (runs in init) =================
const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  name TEXT, plan TEXT DEFAULT 'free', pro_until TEXT, is_admin INTEGER DEFAULT 0,
  email_verified INTEGER DEFAULT 0, verified_at TEXT, suspended INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS email_tokens (
  token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, kind TEXT,
  used INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  reference TEXT UNIQUE, amount INTEGER, currency TEXT, days INTEGER, status TEXT DEFAULT 'pending',
  created_at TEXT DEFAULT (datetime('now')), paid_at TEXT);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')), last_seen TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sender_name TEXT, reply_to TEXT, contact TEXT, website TEXT, offer TEXT, booking_url TEXT,
  smtp_host TEXT, smtp_port INTEGER DEFAULT 587, smtp_user TEXT, smtp_pass TEXT, email_from TEXT,
  imap_host TEXT, imap_port INTEGER DEFAULT 993, imap_user TEXT, imap_pass TEXT,
  ai_personalize INTEGER DEFAULT 0, ai_instructions TEXT, site_summary TEXT,
  subject_tpl TEXT, body_tpl TEXT, follow_subject_tpl TEXT, follow_body_tpl TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  place_id TEXT UNIQUE, name TEXT NOT NULL, category TEXT, address TEXT, phone TEXT, whatsapp TEXT,
  website TEXT, email TEXT, rating REAL, state TEXT, city TEXT, status TEXT DEFAULT 'new',
  opted_out INTEGER DEFAULT 0, unsub_token TEXT, notes TEXT, enriched_at TEXT, replied_at TEXT, reply_subject TEXT,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE, channel TEXT, step INTEGER DEFAULT 1,
  to_address TEXT, status TEXT, provider_id TEXT, error TEXT, track_token TEXT, delivered_at TEXT,
  opened_at TEXT, open_count INTEGER DEFAULT 0, clicked_at TEXT, click_count INTEGER DEFAULT 0,
  delivery_status TEXT, campaign_id INTEGER, sent_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  source TEXT, state TEXT, city TEXT, categories TEXT, label TEXT, found INTEGER DEFAULT 0,
  inserted INTEGER DEFAULT 0, status TEXT DEFAULT 'running', error TEXT,
  started_at TEXT DEFAULT (datetime('now')), finished_at TEXT);
CREATE TABLE IF NOT EXISTS search_results (
  search_id INTEGER REFERENCES searches(id) ON DELETE CASCADE,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE, is_new INTEGER DEFAULT 0,
  PRIMARY KEY (search_id, business_id));
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, status TEXT DEFAULT 'active', area TEXT, category TEXT,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', datetime('now'));
CREATE TABLE IF NOT EXISTS google_done2 (user_id INTEGER, text TEXT, found INTEGER, done_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (user_id, text));
CREATE TABLE IF NOT EXISTS signup_log (ip TEXT, at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS admin_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, admin_email TEXT, action TEXT,
  target_id INTEGER, detail TEXT, at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS job_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL, args TEXT, status TEXT DEFAULT 'queued', log TEXT DEFAULT '', result TEXT,
  instance_id TEXT, created_at TEXT DEFAULT (datetime('now')), started_at TEXT, finished_at TEXT, locked_at TEXT);
CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, count INTEGER DEFAULT 0, first_at TEXT, until TEXT);
CREATE INDEX IF NOT EXISTS idx_signup_ip ON signup_log(ip, at);
CREATE INDEX IF NOT EXISTS idx_msg_biz ON messages(business_id, channel);
CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_token ON messages(track_token);
CREATE INDEX IF NOT EXISTS idx_msg_provider ON messages(provider_id);
CREATE INDEX IF NOT EXISTS idx_biz_user ON businesses(user_id, state, city);
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_user_active ON job_queue(user_id) WHERE status IN ('queued','running');
CREATE INDEX IF NOT EXISTS idx_job_claim ON job_queue(status, id);
`;

// Postgres schema — equivalent tables. Flags kept as INTEGER (0/1) to match the code.
// now() replaces datetime('now'); BIGSERIAL replaces AUTOINCREMENT.
const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  name TEXT, plan TEXT DEFAULT 'free', pro_until TEXT, is_admin INTEGER DEFAULT 0,
  email_verified INTEGER DEFAULT 0, verified_at TEXT, suspended INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS email_tokens (
  token TEXT PRIMARY KEY, user_id BIGINT REFERENCES users(id) ON DELETE CASCADE, kind TEXT,
  used INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS payments (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  reference TEXT UNIQUE, amount BIGINT, currency TEXT, days INTEGER, status TEXT DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT now(), paid_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(), last_seen TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS user_settings (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sender_name TEXT, reply_to TEXT, contact TEXT, website TEXT, offer TEXT, booking_url TEXT,
  smtp_host TEXT, smtp_port INTEGER DEFAULT 587, smtp_user TEXT, smtp_pass TEXT, email_from TEXT,
  imap_host TEXT, imap_port INTEGER DEFAULT 993, imap_user TEXT, imap_pass TEXT,
  ai_personalize INTEGER DEFAULT 0, ai_instructions TEXT, site_summary TEXT,
  subject_tpl TEXT, body_tpl TEXT, follow_subject_tpl TEXT, follow_body_tpl TEXT, updated_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS businesses (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  place_id TEXT UNIQUE, name TEXT NOT NULL, category TEXT, address TEXT, phone TEXT, whatsapp TEXT,
  website TEXT, email TEXT, rating REAL, state TEXT, city TEXT, status TEXT DEFAULT 'new',
  opted_out INTEGER DEFAULT 0, unsub_token TEXT, notes TEXT, enriched_at TIMESTAMPTZ, replied_at TIMESTAMPTZ, reply_subject TEXT,
  created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  business_id BIGINT REFERENCES businesses(id) ON DELETE CASCADE, channel TEXT, step INTEGER DEFAULT 1,
  to_address TEXT, status TEXT, provider_id TEXT, error TEXT, track_token TEXT, delivered_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ, open_count INTEGER DEFAULT 0, clicked_at TIMESTAMPTZ, click_count INTEGER DEFAULT 0,
  delivery_status TEXT, campaign_id BIGINT, sent_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS searches (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  source TEXT, state TEXT, city TEXT, categories TEXT, label TEXT, found INTEGER DEFAULT 0,
  inserted INTEGER DEFAULT 0, status TEXT DEFAULT 'running', error TEXT,
  started_at TIMESTAMPTZ DEFAULT now(), finished_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS search_results (
  search_id BIGINT REFERENCES searches(id) ON DELETE CASCADE,
  business_id BIGINT REFERENCES businesses(id) ON DELETE CASCADE, is_new INTEGER DEFAULT 0,
  PRIMARY KEY (search_id, business_id));
CREATE TABLE IF NOT EXISTS campaigns (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, status TEXT DEFAULT 'active', area TEXT, category TEXT,
  created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO meta (key, value) VALUES ('created_at', now()) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS google_done2 (user_id BIGINT, text TEXT, found INTEGER, done_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (user_id, text));
CREATE TABLE IF NOT EXISTS signup_log (ip TEXT, at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS admin_actions (
  id BIGSERIAL PRIMARY KEY, admin_id BIGINT, admin_email TEXT, action TEXT,
  target_id BIGINT, detail TEXT, at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS job_queue (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL, args TEXT, status TEXT DEFAULT 'queued', log TEXT DEFAULT '', result TEXT,
  instance_id TEXT, created_at TIMESTAMPTZ DEFAULT now(), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, locked_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, count INTEGER DEFAULT 0, first_at TIMESTAMPTZ, until TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS idx_signup_ip ON signup_log(ip, at);
CREATE INDEX IF NOT EXISTS idx_msg_biz ON messages(business_id, channel);
CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_token ON messages(track_token);
CREATE INDEX IF NOT EXISTS idx_msg_provider ON messages(provider_id);
CREATE INDEX IF NOT EXISTS idx_biz_user ON businesses(user_id, state, city);
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_user_active ON job_queue(user_id) WHERE status IN ('queued','running');
CREATE INDEX IF NOT EXISTS idx_job_claim ON job_queue(status, id);
`;

// SQLite-only column back-fill for databases created before newer columns existed.
async function ensureColsSqlite() {
  const raw = dbx.raw();
  const tableExists = (t) => !!raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  const hasCol = (t, c) => raw.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  const ensure = (table, cols) => { if (!tableExists(table)) return; for (const [c, type] of cols) if (!hasCol(table, c)) raw.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${type}`); };
  ensure('businesses', [['user_id', 'INTEGER'], ['state', 'TEXT'], ['city', 'TEXT'], ['replied_at', 'TEXT'], ['reply_subject', 'TEXT']]);
  ensure('messages', [['user_id', 'INTEGER'], ['track_token', 'TEXT'], ['delivered_at', 'TEXT'], ['opened_at', 'TEXT'],
    ['open_count', 'INTEGER DEFAULT 0'], ['clicked_at', 'TEXT'], ['click_count', 'INTEGER DEFAULT 0'], ['delivery_status', 'TEXT'], ['campaign_id', 'INTEGER']]);
  ensure('searches', [['user_id', 'INTEGER']]);
  ensure('users', [['pro_until', 'TEXT'], ['email_verified', 'INTEGER DEFAULT 0'], ['verified_at', 'TEXT'], ['suspended', 'INTEGER DEFAULT 0']]);
  ensure('user_settings', [['booking_url', 'TEXT'], ['imap_host', 'TEXT'], ['imap_port', 'INTEGER DEFAULT 993'], ['imap_user', 'TEXT'],
    ['imap_pass', 'TEXT'], ['ai_personalize', 'INTEGER DEFAULT 0'], ['ai_instructions', 'TEXT'], ['site_summary', 'TEXT']]);
}

async function loadKeys() {
  const keys = [];
  if (process.env.SECRET_KEY) keys.push(crypto.createHash('sha256').update(process.env.SECRET_KEY).digest());
  let mk = (await dbx.one("SELECT value FROM meta WHERE key='enc_key'"))?.value;
  if (!mk) { mk = crypto.randomBytes(32).toString('hex'); await dbx.run("INSERT INTO meta (key,value) VALUES ('enc_key',?) ON CONFLICT DO NOTHING", mk); }
  keys.push(crypto.createHash('sha256').update(mk).digest());
  if (!process.env.SECRET_KEY) console.warn('Warning: SECRET_KEY not set — SMTP passwords are encrypted with a key stored in the database. Set SECRET_KEY in the environment for real protection.');
  return keys;
}

// Legacy pre-accounts migration (SQLite only; Postgres starts fresh).
async function migrateLegacy() {
  if (dbx.backend !== 'sqlite') return;
  const raw = dbx.raw();
  if (raw.prepare("SELECT value FROM meta WHERE key='accounts_migrated'").get()) return;
  const tableExists = (t) => !!raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  const hasCol = (t, c) => raw.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  const legacy = tableExists('businesses') && !raw.prepare('SELECT 1 FROM users LIMIT 1').get()
    && raw.prepare('SELECT COUNT(*) n FROM businesses').get().n > 0
    && raw.prepare('SELECT COUNT(*) n FROM businesses WHERE user_id IS NULL').get().n > 0;
  if (legacy) {
    const email = (process.env.OWNER_EMAIL || 'owner@wastecore.local').toLowerCase();
    const pw = process.env.OWNER_PASSWORD || crypto.randomBytes(9).toString('base64url');
    const owner = await createUser({ email, password: pw, name: 'Owner', plan: 'pro', is_admin: 1 });
    raw.prepare('UPDATE businesses SET user_id = ? WHERE user_id IS NULL').run(owner.id);
    if (hasCol('messages', 'user_id')) raw.prepare('UPDATE messages SET user_id = ? WHERE user_id IS NULL').run(owner.id);
    if (hasCol('searches', 'user_id')) raw.prepare('UPDATE searches SET user_id = ? WHERE user_id IS NULL').run(owner.id);
    raw.prepare("UPDATE businesses SET place_id = 'u' || user_id || '|' || place_id WHERE place_id IS NOT NULL AND place_id NOT LIKE 'u%|%'").run();
    console.log(`Migrated existing data to owner account ${email}${process.env.OWNER_PASSWORD ? '' : ` (temp password: ${pw})`}`);
  }
  raw.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('accounts_migrated', datetime('now'))").run();
}

async function ensureOwner() {
  const email = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
  const pw = String(process.env.OWNER_PASSWORD || '');
  if (!email || !pw) return;
  try {
    const u = await dbx.one('SELECT id, is_admin FROM users WHERE email = ?', email);
    if (u) { if (!u.is_admin) await dbx.run('UPDATE users SET is_admin = 1 WHERE id = ?', u.id); }
    else { await createUser({ email, password: pw, name: 'Owner', plan: 'pro', is_admin: 1 }); console.log('Owner admin account ready:', email); }
  } catch (e) { console.error('ensureOwner:', e.message); }
}

// Postgres can't add columns via CREATE TABLE IF NOT EXISTS, so back-fill new columns on
// existing tables with ADD COLUMN IF NOT EXISTS (keep this list in sync with schema changes).
async function ensureColsPg() {
  const alters = [
    'ALTER TABLE businesses ADD COLUMN IF NOT EXISTS reply_subject TEXT',
    'ALTER TABLE messages ADD COLUMN IF NOT EXISTS campaign_id BIGINT',
  ];
  for (const a of alters) { try { await dbx.exec(a); } catch (e) { console.error('pg alter:', e.message); } }
}

// Create tables/indexes for the active backend (used by init and the migration script).
async function ensureSchema() {
  await dbx.exec(dbx.backend === 'pg' ? PG_SCHEMA : SQLITE_SCHEMA);
  if (dbx.backend === 'sqlite') await ensureColsSqlite();
  else await ensureColsPg();
}

let ready = null;
async function init() {
  if (ready) return ready;
  ready = (async () => {
    await dbx.init();
    await ensureSchema();
    KEYS = await loadKeys();
    await migrateLegacy();
    // Encrypt any SMTP passwords stored as plaintext before encryption existed
    for (const r of await dbx.many("SELECT user_id, smtp_pass FROM user_settings WHERE smtp_pass IS NOT NULL AND smtp_pass <> '' AND smtp_pass NOT LIKE 'enc:v1:%'"))
      await dbx.run('UPDATE user_settings SET smtp_pass = ? WHERE user_id = ?', [encryptSecret(r.smtp_pass), r.user_id]);
    // Promote any accounts whose email is in ADMIN_EMAILS
    if (ADMIN_EMAILS.size) {
      const q = [...ADMIN_EMAILS].map(() => '?').join(',');
      try { await dbx.run(`UPDATE users SET is_admin = 1 WHERE lower(email) IN (${q})`, [...ADMIN_EMAILS]); } catch (e) { console.error('admin promote:', e.message); }
    }
    await ensureOwner();
    await dbx.run("UPDATE searches SET status='failed', error='App restarted', finished_at=datetime('now') WHERE status='running'");
  })();
  return ready;
}

module.exports = {
  init, ensureSchema, PG_SCHEMA, SQLITE_SCHEMA, dbx, token, shortToken,
  createUser, verifyLogin, getUser, userByEmail, setPlan, createSession, getSessionUser, destroySession, deleteUser,
  createEmailToken, consumeEmailToken, markVerified, setUserPassword,
  recordSignup, signupAllowed, loginBlockedSeconds, noteLoginFail, clearLoginFail,
  grantPro, recordPayment, paymentByRef, completePayment,
  getSettings, saveSettings, getSmtpConfig, getImapConfig, emailReady, imapReady, markReplied, quota, FREE_LEADS, FREE_EMAILS,
  startSearch, finishSearch, upsertBusiness, optOut, sentToday, logMessage, stats,
  createCampaign, getCampaign, listCampaigns, updateCampaign, deleteCampaign,
  trackOpen, trackClick, trackProviderStatus, storageInfo,
  adminOverview, adminUsers, adminPayments, adminUserDetail, suspendUser, setProUntil,
  adminConfig, adminGrowth, logAdmin, adminAudit, exportUsersCsv, exportPaymentsCsv,
  DEFAULT_SUBJECT, DEFAULT_BODY, DEFAULT_FOLLOW_SUBJECT, DEFAULT_FOLLOW_BODY,
};
