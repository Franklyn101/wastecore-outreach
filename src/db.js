// Node's built-in SQLite (Node 22.13+): no native module to compile, so it can't break on deploy.
// Hide its one-time "experimental" notice.
const emit = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w?.message ?? w).includes('SQLite') ? undefined : emit.call(process, w, ...a));
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const crypto = require('crypto');

const fs = require('fs');
const dbFile = process.env.DB_PATH || path.join(__dirname, '..', 'outreach.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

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
    run: (...args) => stmt.run(...fix(args)),
    get: (...args) => stmt.get(...fix(args)),
    all: (...args) => stmt.all(...fix(args)),
  };
};

db.exec(`
CREATE TABLE IF NOT EXISTS businesses (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  place_id      TEXT UNIQUE,
  name          TEXT NOT NULL,
  category      TEXT,
  address       TEXT,
  phone         TEXT,          -- normalised +234...
  whatsapp      TEXT,          -- defaults to phone if it is a mobile number
  website       TEXT,
  email         TEXT,
  rating        REAL,
  status        TEXT DEFAULT 'new',  -- new | contacted | replied | interested | customer | not_interested
  opted_out     INTEGER DEFAULT 0,
  unsub_token   TEXT,
  notes         TEXT,
  enriched_at   TEXT,
  created_at    TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id  INTEGER REFERENCES businesses(id),
  channel      TEXT,           -- email | whatsapp | sms
  step         INTEGER DEFAULT 1, -- 1 = first message, 2 = follow-up
  to_address   TEXT,
  status       TEXT,           -- sent | failed | dry_run
  provider_id  TEXT,
  error        TEXT,
  sent_at      TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_msg_biz ON messages(business_id, channel);
`);

// ---- Tracking columns (added to existing databases too) ----
const msgCols = db.prepare('PRAGMA table_info(messages)').all().map(c => c.name);
for (const [col, type] of [
  ['track_token', 'TEXT'],      // short id used in pixel + tracked links
  ['delivered_at', 'TEXT'],     // WhatsApp / SMS delivery receipt
  ['opened_at', 'TEXT'],        // email pixel loaded / WhatsApp "read"
  ['open_count', 'INTEGER DEFAULT 0'],
  ['clicked_at', 'TEXT'],       // tracked link clicked (email or SMS)
  ['click_count', 'INTEGER DEFAULT 0'],
  ['delivery_status', 'TEXT'],  // last raw status from provider
]) if (!msgCols.includes(col)) db.exec(`ALTER TABLE messages ADD COLUMN ${col} ${type}`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_token ON messages(track_token);
         CREATE INDEX IF NOT EXISTS idx_msg_provider ON messages(provider_id);`);

// ---- Location columns (multi-state support) ----
const bizCols = db.prepare('PRAGMA table_info(businesses)').all().map(c => c.name);
if (!bizCols.includes('state')) {
  db.exec('ALTER TABLE businesses ADD COLUMN state TEXT');
  db.exec('ALTER TABLE businesses ADD COLUMN city TEXT');
  // Everything collected before this existed was Yenagoa
  db.exec("UPDATE businesses SET state = 'Bayelsa', city = 'Yenagoa' WHERE state IS NULL");
}
db.exec('CREATE INDEX IF NOT EXISTS idx_biz_state ON businesses(state, city)');

// ---- Search history: every search/import is saved with the businesses it returned ----
db.exec(`
CREATE TABLE IF NOT EXISTS searches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT,          -- osm | google | csv
  state       TEXT,
  city        TEXT,
  categories  TEXT,          -- comma list, empty = all
  label       TEXT,          -- e.g. file name for imports
  found       INTEGER DEFAULT 0,
  inserted    INTEGER DEFAULT 0,
  status      TEXT DEFAULT 'running',  -- running | done | failed
  error       TEXT,
  started_at  TEXT DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS search_results (
  search_id   INTEGER REFERENCES searches(id) ON DELETE CASCADE,
  business_id INTEGER REFERENCES businesses(id),
  is_new      INTEGER DEFAULT 0,
  PRIMARY KEY (search_id, business_id)
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', datetime('now'));
`);
// Searches still "running" when the app restarted never finished
db.exec("UPDATE searches SET status = 'failed', error = 'App restarted before this finished', finished_at = datetime('now') WHERE status = 'running'");

let currentSearch = null;
function startSearch({ source, state, city, categories, label }) {
  const r = db.prepare(`INSERT INTO searches (source, state, city, categories, label) VALUES (?, ?, ?, ?, ?)`)
    .run(source, state || null, city || null, (categories || []).join(','), label || null);
  currentSearch = Number(r.lastInsertRowid);
  return currentSearch;
}
function finishSearch(id, { error } = {}) {
  const c = db.prepare('SELECT COUNT(*) found, SUM(is_new) inserted FROM search_results WHERE search_id = ?').get(id);
  db.prepare(`UPDATE searches SET status = ?, error = ?, found = ?, inserted = ?, finished_at = datetime('now') WHERE id = ?`)
    .run(error ? 'failed' : 'done', error || null, c.found || 0, c.inserted || 0, id);
  if (currentSearch === id) currentSearch = null;
}
function linkResult(businessId, isNew) {
  if (!currentSearch) return;
  db.prepare('INSERT OR IGNORE INTO search_results (search_id, business_id, is_new) VALUES (?, ?, ?)').run(currentSearch, businessId, isNew ? 1 : 0);
}

const token = () => crypto.randomBytes(12).toString('hex');
const shortToken = () => crypto.randomBytes(5).toString('base64url'); // 7 chars, fits in SMS links

function upsertBusiness(b) {
  const existing = b.place_id
    ? db.prepare('SELECT id FROM businesses WHERE place_id = ?').get(b.place_id)
    : db.prepare("SELECT id FROM businesses WHERE name = ? AND IFNULL(phone,'') = IFNULL(?, '') AND IFNULL(state,'') = IFNULL(?, '')").get(b.name, b.phone, b.state ?? null);
  if (existing) {
    db.prepare(`UPDATE businesses SET
        phone = COALESCE(phone, @phone), whatsapp = COALESCE(whatsapp, @whatsapp),
        website = COALESCE(website, @website), email = COALESCE(email, @email),
        address = COALESCE(address, @address), rating = COALESCE(@rating, rating),
        state = COALESCE(state, @state), city = COALESCE(city, @city)
      WHERE id = @id`).run({ ...nullify(b), id: existing.id });
    linkResult(existing.id, false);
    return { id: existing.id, inserted: false };
  }
  const r = db.prepare(`INSERT INTO businesses
      (place_id, name, category, address, phone, whatsapp, website, email, rating, state, city, unsub_token)
      VALUES (@place_id, @name, @category, @address, @phone, @whatsapp, @website, @email, @rating, @state, @city, @unsub_token)`)
    .run({ ...nullify(b), unsub_token: token() });
  const id = Number(r.lastInsertRowid);
  linkResult(id, true);
  return { id, inserted: true };
}

function nullify(b) {
  const keys = ['place_id', 'name', 'category', 'address', 'phone', 'whatsapp', 'website', 'email', 'rating', 'state', 'city'];
  return Object.fromEntries(keys.map(k => [k, b[k] ?? null]));
}

function optOut({ id, token: t, email, phone }) {
  if (id) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE id = ?').run(id).changes;
  if (t) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE unsub_token = ?').run(t).changes;
  if (email) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE lower(email) = lower(?)').run(email).changes;
  if (phone) return db.prepare('UPDATE businesses SET opted_out = 1 WHERE phone = ? OR whatsapp = ?').run(phone, phone).changes;
  return 0;
}

function sentToday(channel) {
  return db.prepare(`SELECT COUNT(*) n FROM messages
    WHERE channel = ? AND status = 'sent' AND date(sent_at) = date('now')`).get(channel).n;
}

function logMessage(m) {
  db.prepare(`INSERT INTO messages (business_id, channel, step, to_address, status, provider_id, error, track_token)
    VALUES (@business_id, @channel, @step, @to_address, @status, @provider_id, @error, @track_token)`)
    .run({ provider_id: null, error: null, step: 1, track_token: null, ...m });
  if (m.status === 'sent') {
    db.prepare(`UPDATE businesses SET status = 'contacted' WHERE id = ? AND status = 'new'`).run(m.business_id);
  }
}

// ---- Tracking events ----
// Opens within this many seconds of sending are usually mail-server scanners, not people.
const BOT_OPEN_SECONDS = Number(process.env.IGNORE_OPENS_WITHIN_SECONDS || 20);

function trackOpen(t) {
  const m = db.prepare('SELECT id, sent_at FROM messages WHERE track_token = ?').get(t);
  if (!m) return;
  const age = db.prepare("SELECT (julianday('now') - julianday(?)) * 86400 AS s").get(m.sent_at).s;
  if (age < BOT_OPEN_SECONDS) return;
  db.prepare(`UPDATE messages SET open_count = open_count + 1, opened_at = COALESCE(opened_at, datetime('now')) WHERE id = ?`).run(m.id);
}

function trackClick(t) {
  const m = db.prepare('SELECT id, business_id, channel FROM messages WHERE track_token = ?').get(t);
  if (!m) return null;
  // A click proves an email was opened (even if images were blocked). Not true for SMS, which has no "open".
  const alsoOpen = m.channel === 'email' ? ", opened_at = COALESCE(opened_at, datetime('now')), open_count = MAX(open_count, 1)" : '';
  db.prepare(`UPDATE messages SET click_count = click_count + 1, clicked_at = COALESCE(clicked_at, datetime('now'))${alsoOpen} WHERE id = ?`).run(m.id);
  return m;
}

// status: delivered | read | failed | (anything else is stored raw)
function trackProviderStatus(providerId, status, error) {
  if (!providerId) return;
  const s = String(status || '').toLowerCase();
  const sets = ['delivery_status = @status'];
  if (/deliver|read/.test(s)) sets.push("delivered_at = COALESCE(delivered_at, datetime('now'))");
  if (s === 'read') sets.push("opened_at = COALESCE(opened_at, datetime('now'))", 'open_count = MAX(open_count, 1)');
  if (/fail|reject|expired|dnd|undeliver/.test(s)) sets.push("status = 'failed'", 'error = COALESCE(@error, error)');
  db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE provider_id = @id`).run({ id: providerId, status: s, error: error || null });
}

function engagement() {
  return db.prepare(`SELECT channel,
      SUM(status = 'sent') AS sent,
      SUM(delivered_at IS NOT NULL) AS delivered,
      SUM(opened_at IS NOT NULL) AS opened,
      SUM(clicked_at IS NOT NULL) AS clicked
    FROM messages WHERE status IN ('sent','failed') GROUP BY channel`).all();
}

function stats() {
  const one = sql => db.prepare(sql).get().n;
  return {
    businesses: one('SELECT COUNT(*) n FROM businesses'),
    with_email: one("SELECT COUNT(*) n FROM businesses WHERE email IS NOT NULL"),
    with_phone: one("SELECT COUNT(*) n FROM businesses WHERE phone IS NOT NULL"),
    opted_out: one('SELECT COUNT(*) n FROM businesses WHERE opted_out = 1'),
    by_state: db.prepare('SELECT state, COUNT(*) n FROM businesses GROUP BY state ORDER BY n DESC').all(),
    by_category: db.prepare('SELECT category, COUNT(*) n FROM businesses GROUP BY category ORDER BY n DESC').all(),
    by_status: db.prepare('SELECT status, COUNT(*) n FROM businesses GROUP BY status').all(),
    sent: db.prepare("SELECT channel, step, COUNT(*) n FROM messages WHERE status='sent' GROUP BY channel, step").all(),
    sent_today: { email: sentToday('email'), whatsapp: sentToday('whatsapp'), sms: sentToday('sms') },
    engagement: engagement(),
  };
}

// ---- Is the database on permanent storage? ----
function storageInfo() {
  const file = db.prepare('PRAGMA database_list').all().find(d => d.name === 'main')?.file || '';
  const onRailway = !!(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
  const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH || '';
  const persistent = !onRailway || (!!volume && file.startsWith(volume));
  let problem = null;
  if (onRailway && !volume) problem = 'No Railway Volume is attached. Your leads and search history are wiped every time the app redeploys or restarts.';
  else if (onRailway && !persistent) problem = `A Volume is attached at ${volume}, but the database is saved at ${file}. Set DB_PATH=${volume.replace(/\/$/, '')}/outreach.db in Railway Variables.`;
  return {
    persistent, problem, file, volume: volume || null,
    created_at: db.prepare("SELECT value FROM meta WHERE key = 'created_at'").get()?.value,
  };
}

module.exports = { startSearch, finishSearch, storageInfo, db, upsertBusiness, optOut, sentToday, logMessage, stats, shortToken,
  trackOpen, trackClick, trackProviderStatus };
