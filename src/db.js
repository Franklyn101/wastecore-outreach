// Node's built-in SQLite (Node 22.13+): no native module to compile, so it can't break on deploy.
const emit = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w?.message ?? w).includes('SQLite') ? undefined : emit.call(process, w, ...a));
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const dbFile = process.env.DB_PATH || path.join(__dirname, '..', 'outreach.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');

// node:sqlite rejects named parameters the SQL doesn't use; drop unused keys so callers can pass whole objects.
const rawPrepare = db.prepare.bind(db);
db.prepare = sql => {
  const stmt = rawPrepare(sql);
  const used = new Set([...sql.matchAll(/[@:$](\w+)/g)].map(m => m[1]));
  const fix = args => {
    const a = args[0];
    if (args.length === 1 && a && typeof a === 'object' && !Array.isArray(a)) {
      return [Object.fromEntries(Object.entries(a).filter(([k]) => used.has(k)))];
    }
    return args;
  };
  return {
    run: (...a) => stmt.run(...fix(a)),
    get: (...a) => stmt.get(...fix(a)),
    all: (...a) => stmt.all(...fix(a)),
  };
};

const hasCol = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
const tableExists = t => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);

// Bring an older database's columns up to date before anything references them.
const ensureCols = (table, cols) => { if (!tableExists(table)) return; for (const [c, type] of cols) if (!hasCol(table, c)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${type}`); };
ensureCols('businesses', [['user_id', 'INTEGER'], ['state', 'TEXT'], ['city', 'TEXT']]);
ensureCols('messages', [['user_id', 'INTEGER'], ['track_token', 'TEXT'], ['delivered_at', 'TEXT'], ['opened_at', 'TEXT'],
  ['open_count', 'INTEGER DEFAULT 0'], ['clicked_at', 'TEXT'], ['click_count', 'INTEGER DEFAULT 0'], ['delivery_status', 'TEXT']]);
ensureCols('searches', [['user_id', 'INTEGER']]);

// ---------------- Base tables ----------------
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name          TEXT,
  plan          TEXT DEFAULT 'free',   -- free | pro
  pro_until     TEXT,                  -- NULL = perpetual (admin) or not pro; else pro expires at this time
  is_admin      INTEGER DEFAULT 0,
  email_verified INTEGER DEFAULT 0,
  verified_at   TEXT,
  created_at    TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS email_tokens (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT,           -- verify | reset
  used       INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  reference  TEXT UNIQUE,
  amount     INTEGER,     -- in kobo
  currency   TEXT,
  days       INTEGER,
  status     TEXT DEFAULT 'pending',  -- pending | success
  created_at TEXT DEFAULT (datetime('now')),
  paid_at    TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  last_seen  TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_settings (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sender_name   TEXT,
  reply_to      TEXT,
  contact       TEXT,          -- phone / WhatsApp the user wants shown
  website       TEXT,
  offer         TEXT,          -- one-line description of what they sell
  smtp_host     TEXT,
  smtp_port     INTEGER DEFAULT 587,
  smtp_user     TEXT,
  smtp_pass     TEXT,
  email_from    TEXT,
  subject_tpl   TEXT,
  body_tpl      TEXT,
  follow_subject_tpl TEXT,
  follow_body_tpl    TEXT,
  updated_at    TEXT
);
CREATE TABLE IF NOT EXISTS businesses (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER REFERENCES users(id) ON DELETE CASCADE,
  place_id      TEXT UNIQUE,   -- stored namespaced per user: "u<id>|<rawid>"
  name          TEXT NOT NULL,
  category      TEXT,
  address       TEXT,
  phone         TEXT,
  whatsapp      TEXT,
  website       TEXT,
  email         TEXT,
  rating        REAL,
  state         TEXT,
  city          TEXT,
  status        TEXT DEFAULT 'new',
  opted_out     INTEGER DEFAULT 0,
  unsub_token   TEXT,
  notes         TEXT,
  enriched_at   TEXT,
  created_at    TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
  business_id  INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  channel      TEXT,
  step         INTEGER DEFAULT 1,
  to_address   TEXT,
  status       TEXT,
  provider_id  TEXT,
  error        TEXT,
  track_token  TEXT,
  delivered_at TEXT,
  opened_at    TEXT,
  open_count   INTEGER DEFAULT 0,
  clicked_at   TEXT,
  click_count  INTEGER DEFAULT 0,
  delivery_status TEXT,
  sent_at      TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS searches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
  source      TEXT, state TEXT, city TEXT, categories TEXT, label TEXT,
  found INTEGER DEFAULT 0, inserted INTEGER DEFAULT 0,
  status TEXT DEFAULT 'running', error TEXT,
  started_at TEXT DEFAULT (datetime('now')), finished_at TEXT
);
CREATE TABLE IF NOT EXISTS search_results (
  search_id   INTEGER REFERENCES searches(id) ON DELETE CASCADE,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  is_new      INTEGER DEFAULT 0,
  PRIMARY KEY (search_id, business_id)
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', datetime('now'));
-- Persists across account deletion, so deleting + re-registering can't dodge the per-IP cap
CREATE TABLE IF NOT EXISTS signup_log (ip TEXT, at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_signup_ip ON signup_log(ip, at);
CREATE INDEX IF NOT EXISTS idx_msg_biz ON messages(business_id, channel);
CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_token ON messages(track_token);
CREATE INDEX IF NOT EXISTS idx_msg_provider ON messages(provider_id);
CREATE INDEX IF NOT EXISTS idx_biz_user ON businesses(user_id, state, city);
`);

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

// ---- Encryption for secrets at rest (SMTP passwords) ----
// Key comes from SECRET_KEY env (recommended, kept outside the DB). If unset, a key is
// generated and stored in the DB so the app still works — but set SECRET_KEY in production
// so a leaked database file can't decrypt anyone's email password.
function encKeys() {
  const keys = [];
  if (process.env.SECRET_KEY) keys.push(crypto.createHash('sha256').update(process.env.SECRET_KEY).digest());
  let mk = db.prepare("SELECT value FROM meta WHERE key='enc_key'").get()?.value;
  if (!mk) { mk = crypto.randomBytes(32).toString('hex'); db.prepare("INSERT OR IGNORE INTO meta (key,value) VALUES ('enc_key',?)").run(mk); }
  keys.push(crypto.createHash('sha256').update(mk).digest());
  if (!process.env.SECRET_KEY) console.warn('Warning: SECRET_KEY not set — SMTP passwords are encrypted with a key stored in the database. Set SECRET_KEY in the environment for real protection.');
  return keys;
}
const KEYS = encKeys();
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
const ADMIN_EMAILS = new Set((process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
const isAdminEmail = email => ADMIN_EMAILS.has(String(email || '').trim().toLowerCase());

function createUser({ email, password, name, plan, is_admin }) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address');
  if (String(password || '').length < 8) throw new Error('Password must be at least 8 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new Error('That email is already registered — try logging in');
  const admin = is_admin || isAdminEmail(email) ? 1 : 0;
  const r = db.prepare('INSERT INTO users (email, password_hash, name, plan, is_admin) VALUES (?, ?, ?, ?, ?)')
    .run(email, hashPassword(password), name || null, plan || 'free', admin);
  const id = Number(r.lastInsertRowid);
  db.prepare(`INSERT INTO user_settings (user_id, sender_name, subject_tpl, body_tpl, follow_subject_tpl, follow_body_tpl, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`)
    .run(id, name || null, DEFAULT_SUBJECT, DEFAULT_BODY, DEFAULT_FOLLOW_SUBJECT, DEFAULT_FOLLOW_BODY);
  return getUser(id);
}
function verifyLogin(email, password) {
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim().toLowerCase());
  if (!u || !checkPassword(password, u.password_hash)) return null;
  // Promote to admin if listed in ADMIN_EMAILS (covers accounts created before the flag was set)
  if (isAdminEmail(u.email) && !u.is_admin) { db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(u.id); u.is_admin = 1; }
  return publicUser(u);
}
function isProNow(u) {
  if (!u || u.plan !== 'pro') return false;
  return !u.pro_until || u.pro_until > new Date().toISOString().replace('T', ' ').slice(0, 19);
}
const publicUser = u => u && { id: u.id, email: u.email, name: u.name, plan: u.plan, pro_until: u.pro_until, pro: isProNow(u), is_admin: !!u.is_admin, email_verified: !!u.email_verified, suspended: !!u.suspended, created_at: u.created_at };
const getUser = id => publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
// Admin perpetual Pro (no expiry); set plan 'free' clears it
const setPlan = (id, plan) => db.prepare('UPDATE users SET plan = ?, pro_until = NULL WHERE id = ?').run(plan === 'pro' ? 'pro' : 'free', id);

// Grant `days` of Pro from a payment, stacking on any time left
function grantPro(id, days) {
  const u = db.prepare('SELECT pro_until FROM users WHERE id = ?').get(id);
  const now = new Date();
  const base = u?.pro_until && u.pro_until > now.toISOString().replace('T', ' ').slice(0, 19) ? new Date(u.pro_until.replace(' ', 'T') + 'Z') : now;
  const until = new Date(base.getTime() + days * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  db.prepare("UPDATE users SET plan = 'pro', pro_until = ? WHERE id = ?").run(until, id);
  return until;
}
const recordPayment = (userId, reference, amount, currency, days) =>
  db.prepare('INSERT INTO payments (user_id, reference, amount, currency, days) VALUES (?, ?, ?, ?, ?)').run(userId, reference, amount, currency, days);
const paymentByRef = ref => db.prepare('SELECT * FROM payments WHERE reference = ?').get(ref);
// Mark a payment successful and grant Pro, once (idempotent). Returns {granted, userId, until} or null.
function completePayment(ref) {
  const p = paymentByRef(ref);
  if (!p) return null;
  if (p.status === 'success') return { granted: false, userId: p.user_id };
  db.prepare("UPDATE payments SET status = 'success', paid_at = datetime('now') WHERE id = ?").run(p.id);
  const until = grantPro(p.user_id, p.days || 30);
  return { granted: true, userId: p.user_id, until };
}

function createSession(userId) {
  const t = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(t, userId);
  return t;
}
function getSessionUser(token) {
  if (!token) return null;
  const s = db.prepare('SELECT user_id FROM sessions WHERE token = ?').get(token);
  if (!s) return null;
  db.prepare("UPDATE sessions SET last_seen = datetime('now') WHERE token = ?").run(token);
  const u = getUser(s.user_id);
  return u && u.suspended ? null : u; // suspended accounts can't use an existing session
}
const destroySession = token => token && db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
function deleteUser(id) { db.prepare('DELETE FROM users WHERE id = ?').run(id); } // cascades to leads, messages, searches, settings, sessions

// ---- Email verification + password reset tokens ----
function createEmailToken(userId, kind) {
  const t = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO email_tokens (token, user_id, kind) VALUES (?, ?, ?)').run(t, userId, kind);
  return t;
}
// Returns user_id if the token is valid, unused and within maxHours; marks it used.
function consumeEmailToken(token, kind, maxHours) {
  const row = db.prepare("SELECT token, user_id FROM email_tokens WHERE token = ? AND kind = ? AND used = 0 AND created_at > datetime('now', ?)")
    .get(token, kind, `-${maxHours} hours`);
  if (!row) return null;
  db.prepare('UPDATE email_tokens SET used = 1 WHERE token = ?').run(token);
  return row.user_id;
}
const markVerified = id => db.prepare("UPDATE users SET email_verified = 1, verified_at = datetime('now') WHERE id = ?").run(id);
function setUserPassword(id, password) {
  if (String(password || '').length < 8) throw new Error('Password must be at least 8 characters');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // log out everywhere after a reset
}
const userByEmail = email => getUser(db.prepare('SELECT id FROM users WHERE email = ?').get(String(email || '').trim().toLowerCase())?.id);

// ---- Anti-abuse: cap free signups per IP over a window ----
const ACCOUNTS_PER_IP = Number(process.env.FREE_ACCOUNTS_PER_IP || 20);
const ACCOUNT_WINDOW_DAYS = Number(process.env.FREE_ACCOUNT_WINDOW_DAYS || 30);
// Email verification (when configured) is the real abuse control; don't also cap
// by IP, which wrongly blocks the many legitimate users behind one NAT/carrier IP.
const verificationEnforced = () => !!(process.env.PLATFORM_SMTP_HOST && process.env.PLATFORM_SMTP_USER) && process.env.REQUIRE_EMAIL_VERIFICATION !== 'off';
const recordSignup = ip => db.prepare('INSERT INTO signup_log (ip) VALUES (?)').run(ip || 'unknown');
const signupsFromIp = ip => db.prepare("SELECT COUNT(*) n FROM signup_log WHERE ip = ? AND at > datetime('now', ?)").get(ip || 'unknown', `-${ACCOUNT_WINDOW_DAYS} days`).n;
function signupAllowed(ip) {
  if (verificationEnforced()) return true; // verification gates abuse; don't block shared IPs
  return !ip || ip === 'unknown' ? true : signupsFromIp(ip) < ACCOUNTS_PER_IP;
}

// ---------------- Settings ----------------
function getSettings(userId) {
  return db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId) || { user_id: userId };
}
const SETTINGS_FIELDS = ['sender_name', 'reply_to', 'contact', 'website', 'offer', 'booking_url',
  'smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'email_from',
  'imap_host', 'imap_port', 'imap_user', 'imap_pass',
  'ai_personalize', 'ai_instructions', 'site_summary',
  'subject_tpl', 'body_tpl', 'follow_subject_tpl', 'follow_body_tpl'];
const SETTINGS_SECRETS = ['smtp_pass', 'imap_pass'];
function saveSettings(userId, s) {
  const cur = getSettings(userId);
  const merged = { ...cur };
  for (const f of SETTINGS_FIELDS) if (f in s) merged[f] = s[f];
  // Encrypt secrets before storing (unless already an encrypted blob carried over)
  for (const pw of SETTINGS_SECRETS) if (merged[pw] && !String(merged[pw]).startsWith('enc:v1:')) merged[pw] = encryptSecret(merged[pw]);
  const cols = SETTINGS_FIELDS.join(', ');
  const vals = SETTINGS_FIELDS.map(f => '@' + f).join(', ');
  const upd = SETTINGS_FIELDS.map(f => `${f}=@${f}`).join(', ');
  db.prepare(`INSERT INTO user_settings (user_id, ${cols}, updated_at)
      VALUES (@user_id, ${vals}, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET ${upd}, updated_at=datetime('now')`)
    .run({ user_id: userId, ...Object.fromEntries(SETTINGS_FIELDS.map(f => [f, merged[f] ?? null])) });
  return getSettings(userId);
}
// Does the user have enough set up to actually send email?
function emailReady(userId) {
  const s = getSettings(userId);
  return !!(s.smtp_host && s.smtp_user && s.smtp_pass && s.email_from);
}
// Does the user have IMAP (inbox) set up for reply detection?
function imapReady(userId) {
  const s = getSettings(userId);
  return !!(s.imap_host && s.imap_user && s.imap_pass);
}
// Settings with the SMTP password decrypted — only for sending/verifying, never sent to the browser
function getSmtpConfig(userId) {
  const s = getSettings(userId);
  return { ...s, smtp_pass: decryptSecret(s.smtp_pass) };
}
// Settings with the IMAP password decrypted — only for reply scanning
function getImapConfig(userId) {
  const s = getSettings(userId);
  return { ...s, imap_pass: decryptSecret(s.imap_pass) };
}
// Mark a lead as having replied — stops follow-ups and surfaces it as "replied"
function markReplied(userId, businessId) {
  db.prepare("UPDATE businesses SET status='replied', replied_at=datetime('now') WHERE id=? AND user_id=? AND status!='customer'").run(businessId, userId);
}

// ---------------- Quotas (free tier) ----------------
const FREE_LEADS = Number(process.env.FREE_LEADS || 50);
const FREE_EMAILS = Number(process.env.FREE_EMAILS || 50);
function leadCount(userId) { return db.prepare('SELECT COUNT(*) n FROM businesses WHERE user_id = ?').get(userId).n; }
function emailSentCount(userId) { return db.prepare("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel='email' AND status='sent'").get(userId).n; }
function quota(userId) {
  const u = getUser(userId);
  const pro = !!(u?.pro || u?.is_admin);   // admins always get unlimited searches and sending
  const leadsUsed = leadCount(userId), emailsUsed = emailSentCount(userId);
  return {
    plan: pro ? 'pro' : 'free', pro, pro_until: u?.pro_until || null,
    leads: { used: leadsUsed, limit: pro ? null : FREE_LEADS, left: pro ? null : Math.max(0, FREE_LEADS - leadsUsed) },
    emails: { used: emailsUsed, limit: pro ? null : FREE_EMAILS, left: pro ? null : Math.max(0, FREE_EMAILS - emailsUsed) },
  };
}

// ---------------- Search history ----------------
function startSearch(userId, { source, state, city, categories, label }) {
  const r = db.prepare('INSERT INTO searches (user_id, source, state, city, categories, label) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, source, state || null, city || null, (categories || []).join(','), label || null);
  return Number(r.lastInsertRowid);
}
function finishSearch(id, { error } = {}) {
  const c = db.prepare('SELECT COUNT(*) found, SUM(is_new) inserted FROM search_results WHERE search_id = ?').get(id);
  db.prepare(`UPDATE searches SET status = ?, error = ?, found = ?, inserted = ?, finished_at = datetime('now') WHERE id = ?`)
    .run(error ? 'failed' : 'done', error || null, c.found || 0, c.inserted || 0, id);
}

const token = () => crypto.randomBytes(12).toString('hex');
const shortToken = () => crypto.randomBytes(5).toString('base64url');

// ---------------- Businesses ----------------
function upsertBusiness(b, userId, searchId) {
  const ns = b.place_id ? `u${userId}|${b.place_id}` : null;
  const existing = ns
    ? db.prepare('SELECT id FROM businesses WHERE place_id = ?').get(ns)
    : db.prepare("SELECT id FROM businesses WHERE user_id = ? AND name = ? AND IFNULL(phone,'') = IFNULL(?, '') AND IFNULL(state,'') = IFNULL(?, '')")
        .get(userId, b.name, b.phone ?? null, b.state ?? null);
  let id, inserted;
  if (existing) {
    db.prepare(`UPDATE businesses SET
        phone = COALESCE(phone, @phone), whatsapp = COALESCE(whatsapp, @whatsapp),
        website = COALESCE(website, @website), email = COALESCE(email, @email),
        address = COALESCE(address, @address), rating = COALESCE(@rating, rating),
        state = COALESCE(state, @state), city = COALESCE(city, @city)
      WHERE id = @id`).run({ ...nullify(b), id: existing.id });
    id = existing.id; inserted = false;
  } else {
    const r = db.prepare(`INSERT INTO businesses
        (user_id, place_id, name, category, address, phone, whatsapp, website, email, rating, state, city, unsub_token)
        VALUES (@user_id, @place_id, @name, @category, @address, @phone, @whatsapp, @website, @email, @rating, @state, @city, @unsub_token)`)
      .run({ ...nullify(b), place_id: ns, user_id: userId, unsub_token: token() });
    id = Number(r.lastInsertRowid); inserted = true;
  }
  if (searchId) db.prepare('INSERT OR IGNORE INTO search_results (search_id, business_id, is_new) VALUES (?, ?, ?)').run(searchId, id, inserted ? 1 : 0);
  return { id, inserted };
}
function nullify(b) {
  const keys = ['name', 'category', 'address', 'phone', 'whatsapp', 'website', 'email', 'rating', 'state', 'city'];
  return Object.fromEntries(keys.map(k => [k, b[k] ?? null]));
}

// opt-out: token is globally unique (public unsubscribe); id/email/phone are scoped to the user
function optOut({ id, token: t, email, phone, userId }) {
  if (t) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE unsub_token = ?').run(t).changes;
  if (id) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE id = ? AND user_id = ?').run(id, userId).changes;
  if (email) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE lower(email) = lower(?) AND user_id = ?').run(email, userId).changes;
  if (phone) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE (phone = ? OR whatsapp = ?) AND user_id = ?').run(phone, phone, userId).changes;
  return 0;
}

function sentToday(userId, channel) {
  return db.prepare("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel = ? AND status = 'sent' AND date(sent_at) = date('now')").get(userId, channel).n;
}
function logMessage(m) {
  db.prepare(`INSERT INTO messages (user_id, business_id, channel, step, to_address, status, provider_id, error, track_token)
    VALUES (@user_id, @business_id, @channel, @step, @to_address, @status, @provider_id, @error, @track_token)`)
    .run({ provider_id: null, error: null, step: 1, track_token: null, ...m });
  if (m.status === 'sent') db.prepare("UPDATE businesses SET status = 'contacted' WHERE id = ? AND status = 'new'").run(m.business_id);
}

// ---------------- Tracking (keyed by globally-unique token / provider id) ----------------
const BOT_OPEN_SECONDS = Number(process.env.IGNORE_OPENS_WITHIN_SECONDS || 20);
function trackOpen(t) {
  const m = db.prepare('SELECT id, sent_at FROM messages WHERE track_token = ?').get(t);
  if (!m) return;
  const age = db.prepare("SELECT (julianday('now') - julianday(?)) * 86400 AS s").get(m.sent_at).s;
  if (age < BOT_OPEN_SECONDS) return;
  db.prepare("UPDATE messages SET open_count = open_count + 1, opened_at = COALESCE(opened_at, datetime('now')) WHERE id = ?").run(m.id);
}
function trackClick(t) {
  const m = db.prepare('SELECT id, business_id, channel FROM messages WHERE track_token = ?').get(t);
  if (!m) return null;
  const alsoOpen = m.channel === 'email' ? ", opened_at = COALESCE(opened_at, datetime('now')), open_count = MAX(open_count, 1)" : '';
  db.prepare(`UPDATE messages SET click_count = click_count + 1, clicked_at = COALESCE(clicked_at, datetime('now'))${alsoOpen} WHERE id = ?`).run(m.id);
  return m;
}
function trackProviderStatus(providerId, status, error) {
  if (!providerId) return;
  const s = String(status || '').toLowerCase();
  const sets = ['delivery_status = @status'];
  if (/deliver|read/.test(s)) sets.push("delivered_at = COALESCE(delivered_at, datetime('now'))");
  if (s === 'read') sets.push("opened_at = COALESCE(opened_at, datetime('now'))", 'open_count = MAX(open_count, 1)');
  if (/fail|reject|expired|dnd|undeliver/.test(s)) sets.push("status = 'failed'", 'error = COALESCE(@error, error)');
  db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE provider_id = @id`).run({ id: providerId, status: s, error: error || null });
}

function engagement(userId) {
  return db.prepare(`SELECT channel,
      SUM(status = 'sent') AS sent, SUM(delivered_at IS NOT NULL) AS delivered,
      SUM(opened_at IS NOT NULL) AS opened, SUM(clicked_at IS NOT NULL) AS clicked
    FROM messages WHERE user_id = ? AND status IN ('sent','failed') GROUP BY channel`).all(userId);
}
function stats(userId) {
  const one = sql => db.prepare(sql).get(userId).n;
  return {
    businesses: one('SELECT COUNT(*) n FROM businesses WHERE user_id = ?'),
    with_email: one("SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND email IS NOT NULL"),
    with_phone: one("SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND phone IS NOT NULL"),
    opted_out: one('SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND opted_out = 1'),
    by_state: db.prepare('SELECT state, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY state ORDER BY n DESC').all(userId),
    by_category: db.prepare('SELECT category, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY category ORDER BY n DESC').all(userId),
    by_status: db.prepare('SELECT status, COUNT(*) n FROM businesses WHERE user_id = ? GROUP BY status').all(userId),
    sent: db.prepare("SELECT channel, step, COUNT(*) n FROM messages WHERE user_id = ? AND status='sent' GROUP BY channel, step").all(userId),
    sent_today: { email: sentToday(userId, 'email'), whatsapp: sentToday(userId, 'whatsapp'), sms: sentToday(userId, 'sms') },
    engagement: engagement(userId),
    quota: quota(userId),
  };
}

// ---------------- Admin ----------------
const nowStr = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
function adminOverview() {
  const n = sql => db.prepare(sql).get().n;
  return {
    users: n('SELECT COUNT(*) n FROM users'),
    pro_users: db.prepare("SELECT COUNT(*) n FROM users WHERE plan='pro' AND (pro_until IS NULL OR pro_until > ?)").get(nowStr()).n,
    leads: n('SELECT COUNT(*) n FROM businesses'),
    emails_sent: n("SELECT COUNT(*) n FROM messages WHERE channel='email' AND status='sent'"),
    signups_7d: n("SELECT COUNT(*) n FROM users WHERE created_at > datetime('now','-7 days')"),
    paid_count: n("SELECT COUNT(*) n FROM payments WHERE status='success'"),
    revenue_kobo: db.prepare("SELECT IFNULL(SUM(amount),0) n FROM payments WHERE status='success'").get().n,
  };
}
function adminUsers() {
  // Grouped aggregates joined once (avoids per-user correlated subqueries that
  // scale as users × rows and block the event loop at scale).
  return db.prepare(`SELECT u.id, u.email, u.name, u.plan, u.pro_until, u.is_admin, u.suspended, u.email_verified, u.created_at,
      IFNULL(b.leads, 0) AS leads, IFNULL(m.emails, 0) AS emails, m.last_send
    FROM users u
    LEFT JOIN (SELECT user_id, COUNT(*) AS leads FROM businesses GROUP BY user_id) b ON b.user_id = u.id
    LEFT JOIN (SELECT user_id, SUM(CASE WHEN channel='email' AND status='sent' THEN 1 ELSE 0 END) AS emails, MAX(sent_at) AS last_send FROM messages GROUP BY user_id) m ON m.user_id = u.id
    ORDER BY u.id DESC`).all().map(u => ({ ...u, is_admin: !!u.is_admin, suspended: !!u.suspended, email_verified: !!u.email_verified, pro: isProNow(u) }));
}
function adminPayments() {
  return db.prepare(`SELECT p.id, p.reference, p.amount, p.currency, p.days, p.status, p.created_at, p.paid_at, u.email
    FROM payments p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT 100`).all();
}
// Full picture of one user, for the admin detail drawer
function adminUserDetail(id) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return null;
  const n = sql => db.prepare(sql).get(id).n;
  const s = getSettings(id);
  return {
    user: publicUser(u),
    counts: {
      leads: n('SELECT COUNT(*) n FROM businesses WHERE user_id = ?'),
      with_email: n('SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND email IS NOT NULL'),
      searches: n('SELECT COUNT(*) n FROM searches WHERE user_id = ?'),
      emails_sent: n("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel='email' AND status='sent'"),
      opened: n('SELECT COUNT(*) n FROM messages WHERE user_id = ? AND opened_at IS NOT NULL'),
      clicked: n('SELECT COUNT(*) n FROM messages WHERE user_id = ? AND clicked_at IS NOT NULL'),
      opted_out: n('SELECT COUNT(*) n FROM businesses WHERE user_id = ? AND opted_out = 1'),
    },
    email_ready: emailReady(id),
    from: s.email_from || null,
    last_send: db.prepare('SELECT MAX(sent_at) m FROM messages WHERE user_id = ?').get(id).m,
    payments: db.prepare('SELECT reference, amount, currency, days, status, created_at FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(id),
  };
}
// Reversible block: suspended users can't log in and their sessions stop working
function suspendUser(id, val) {
  db.prepare('UPDATE users SET suspended = ? WHERE id = ?').run(val ? 1 : 0, id);
  if (val) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
}
// Set an exact Pro expiry (ISO date) or perpetual Pro when date is empty
function setProUntil(id, date) {
  if (!date) return db.prepare("UPDATE users SET plan='pro', pro_until=NULL WHERE id=?").run(id);
  const iso = new Date(date).toISOString().replace('T', ' ').slice(0, 19);
  if (isNaN(new Date(date))) throw new Error('Invalid date');
  db.prepare("UPDATE users SET plan='pro', pro_until=? WHERE id=?").run(iso, id);
}
// Platform configuration & health (job-running state is merged in by the API layer)
function adminConfig() {
  const fs = require('fs'); const st = storageInfo();
  let db_bytes = 0; try { db_bytes = fs.statSync(st.file).size; } catch {}
  return {
    storage: st, db_bytes,
    mailer: !!(process.env.PLATFORM_SMTP_HOST && process.env.PLATFORM_SMTP_USER),
    paystack: !!process.env.PAYSTACK_SECRET_KEY,
    google: !!process.env.GOOGLE_PLACES_API_KEY,
    require_verification: process.env.REQUIRE_EMAIL_VERIFICATION !== 'off',
    public_url: process.env.PUBLIC_URL || null,
    counts: {
      users: db.prepare('SELECT COUNT(*) n FROM users').get().n,
      suspended: db.prepare('SELECT COUNT(*) n FROM users WHERE suspended=1').get().n,
      verified: db.prepare('SELECT COUNT(*) n FROM users WHERE email_verified=1').get().n,
    },
  };
}
// Signups (14d) and revenue (30d) by day, plus free→pro conversion
function adminGrowth() {
  return {
    signups: db.prepare("SELECT date(created_at) d, COUNT(*) n FROM users WHERE created_at > datetime('now','-14 days') GROUP BY date(created_at) ORDER BY d").all(),
    revenue: db.prepare("SELECT date(created_at) d, IFNULL(SUM(amount),0) n FROM payments WHERE status='success' AND created_at > datetime('now','-30 days') GROUP BY date(created_at) ORDER BY d").all(),
    users: db.prepare('SELECT COUNT(*) n FROM users').get().n,
    pro: db.prepare("SELECT COUNT(*) n FROM users WHERE plan='pro' AND (pro_until IS NULL OR pro_until > ?)").get(nowStr()).n,
  };
}
// Audit log of admin actions
function logAdmin(adminId, adminEmail, action, targetId, detail) {
  try { db.prepare('INSERT INTO admin_actions (admin_id, admin_email, action, target_id, detail) VALUES (?,?,?,?,?)').run(adminId, adminEmail, action, targetId || null, detail || null); } catch (e) { console.error('audit:', e.message); }
}
const adminAudit = () => db.prepare('SELECT * FROM admin_actions ORDER BY id DESC LIMIT 100').all();

// CSV exports
const csvCell = v => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const toCsv = (head, rows) => [head.join(','), ...rows.map(r => head.map(h => csvCell(r[h])).join(','))].join('\n');
const exportUsersCsv = () => toCsv(['id', 'email', 'name', 'plan', 'pro', 'pro_until', 'is_admin', 'suspended', 'email_verified', 'leads', 'emails', 'last_send', 'created_at'], adminUsers());
const exportPaymentsCsv = () => toCsv(['id', 'email', 'reference', 'amount', 'currency', 'days', 'status', 'created_at', 'paid_at'],
  db.prepare('SELECT p.id, u.email, p.reference, p.amount, p.currency, p.days, p.status, p.created_at, p.paid_at FROM payments p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC').all());

function storageInfo() {
  const file = db.prepare('PRAGMA database_list').all().find(d => d.name === 'main')?.file || '';
  const onRailway = !!(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
  const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH || '';
  const persistent = !onRailway || (!!volume && file.startsWith(volume));
  let problem = null;
  if (onRailway && !volume) problem = 'No Railway Volume is attached. All accounts and leads are wiped every time the app redeploys or restarts.';
  else if (onRailway && !persistent) problem = `A Volume is attached at ${volume}, but the database is saved at ${file}. Set DB_PATH=${volume.replace(/\/$/, '')}/outreach.db in Railway Variables.`;
  return { persistent, problem, file, volume: volume || null };
}

// ---------------- One-time migration of a pre-accounts database ----------------
function migrateLegacy() {
  if (db.prepare("SELECT value FROM meta WHERE key='accounts_migrated'").get()) return;
  const legacy = tableExists('businesses') && !db.prepare('SELECT 1 FROM users LIMIT 1').get()
    && db.prepare('SELECT COUNT(*) n FROM businesses').get().n > 0
    && db.prepare("SELECT COUNT(*) n FROM businesses WHERE user_id IS NULL").get().n > 0;
  if (legacy) {
    const email = (process.env.OWNER_EMAIL || 'owner@wastecore.local').toLowerCase();
    const pw = process.env.OWNER_PASSWORD || crypto.randomBytes(9).toString('base64url');
    const owner = createUser({ email, password: pw, name: 'Owner', plan: 'pro', is_admin: 1 });
    db.prepare('UPDATE businesses SET user_id = ? WHERE user_id IS NULL').run(owner.id);
    if (hasCol('messages', 'user_id')) db.prepare('UPDATE messages SET user_id = ? WHERE user_id IS NULL').run(owner.id);
    if (hasCol('searches', 'user_id')) db.prepare('UPDATE searches SET user_id = ? WHERE user_id IS NULL').run(owner.id);
    // namespace existing place_ids so other users can hold the same place
    db.prepare("UPDATE businesses SET place_id = 'u' || user_id || '|' || place_id WHERE place_id IS NOT NULL AND place_id NOT LIKE 'u%|%'").run();
    console.log(`Migrated existing data to owner account ${email}${process.env.OWNER_PASSWORD ? '' : ` (temp password: ${pw})`}`);
  }
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('accounts_migrated', datetime('now'))").run();
}
ensureCols('users', [['pro_until', 'TEXT'], ['email_verified', 'INTEGER DEFAULT 0'], ['verified_at', 'TEXT'], ['suspended', 'INTEGER DEFAULT 0']]); // older accounts DB may predate these
ensureCols('user_settings', [['booking_url', 'TEXT'], ['imap_host', 'TEXT'], ['imap_port', 'INTEGER DEFAULT 993'], ['imap_user', 'TEXT'], ['imap_pass', 'TEXT'], ['ai_personalize', 'INTEGER DEFAULT 0'], ['ai_instructions', 'TEXT'], ['site_summary', 'TEXT']]);
ensureCols('businesses', [['replied_at', 'TEXT']]);
db.exec(`CREATE TABLE IF NOT EXISTS admin_actions (
  id INTEGER PRIMARY KEY, admin_id INTEGER, admin_email TEXT, action TEXT,
  target_id INTEGER, detail TEXT, at TEXT DEFAULT (datetime('now')))`);
// Encrypt any SMTP passwords that were stored in plain text before encryption existed
for (const r of db.prepare("SELECT user_id, smtp_pass FROM user_settings WHERE smtp_pass IS NOT NULL AND smtp_pass <> '' AND smtp_pass NOT LIKE 'enc:v1:%'").all()) {
  db.prepare('UPDATE user_settings SET smtp_pass = ? WHERE user_id = ?').run(encryptSecret(r.smtp_pass), r.user_id);
}
migrateLegacy();
// Promote any existing accounts whose email is listed in ADMIN_EMAILS
if (ADMIN_EMAILS.size) {
  const q = [...ADMIN_EMAILS].map(() => '?').join(',');
  try { db.prepare(`UPDATE users SET is_admin = 1 WHERE lower(email) IN (${q})`).run(...ADMIN_EMAILS); } catch (e) { console.error('admin promote:', e.message); }
}
// Ensure an owner admin account exists from OWNER_EMAIL / OWNER_PASSWORD.
// Runs on every boot, so the owner can always log in as admin — even after a
// redeploy recreates the database. OWNER_PASSWORD must be at least 8 characters.
function ensureOwner() {
  const email = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
  const pw = String(process.env.OWNER_PASSWORD || '');
  if (!email || !pw) return;
  try {
    const u = db.prepare('SELECT id, is_admin FROM users WHERE email = ?').get(email);
    if (u) { if (!u.is_admin) db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(u.id); }
    else { createUser({ email, password: pw, name: 'Owner', plan: 'pro', is_admin: 1 }); console.log('Owner admin account ready:', email); }
  } catch (e) { console.error('ensureOwner:', e.message); }
}
ensureOwner();
db.exec("UPDATE searches SET status='failed', error='App restarted', finished_at=datetime('now') WHERE status='running'");

module.exports = {
  db, token, shortToken,
  createUser, verifyLogin, getUser, userByEmail, setPlan, createSession, getSessionUser, destroySession, deleteUser,
  createEmailToken, consumeEmailToken, markVerified, setUserPassword,
  recordSignup, signupAllowed, grantPro, recordPayment, paymentByRef, completePayment,
  getSettings, saveSettings, getSmtpConfig, getImapConfig, emailReady, imapReady, markReplied, quota, FREE_LEADS, FREE_EMAILS,
  startSearch, finishSearch, upsertBusiness, optOut, sentToday, logMessage, stats,
  trackOpen, trackClick, trackProviderStatus, storageInfo,
  adminOverview, adminUsers, adminPayments, adminUserDetail, suspendUser, setProUntil,
  adminConfig, adminGrowth, logAdmin, adminAudit, exportUsersCsv, exportPaymentsCsv,
  DEFAULT_SUBJECT, DEFAULT_BODY, DEFAULT_FOLLOW_SUBJECT, DEFAULT_FOLLOW_BODY,
};
