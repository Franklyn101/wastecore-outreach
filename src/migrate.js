// SQLite -> Postgres data copy, usable two ways:
//   - from the CLI (scripts/sqlite-to-pg.js), or
//   - automatically at boot when RUN_MIGRATION is set (see server.js).
// Idempotent: rows use ON CONFLICT DO NOTHING, and a 'migrated_from_sqlite' marker in the
// Postgres meta table makes repeat boots skip the copy (set RUN_MIGRATION=force to override).
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { Client } = require('pg');
const { PG_SCHEMA } = require('./db');

// Copy order respects foreign keys. meta first so the enc_key lands before anything needs it.
const TABLES = [
  'meta', 'users', 'user_settings', 'businesses', 'searches', 'search_results',
  'messages', 'payments', 'sessions', 'email_tokens', 'signup_log', 'admin_actions', 'google_done2',
];
const SEQ_TABLES = ['users', 'payments', 'businesses', 'messages', 'searches', 'admin_actions'];
const CONFLICT = {
  meta: 'key', users: 'id', user_settings: 'user_id', businesses: 'id', searches: 'id',
  search_results: 'search_id, business_id', messages: 'id', payments: 'id', sessions: 'token',
  email_tokens: 'token', admin_actions: 'id', google_done2: 'user_id, text', signup_log: null,
};

// log defaults to console.log; verbose per-table lines.
async function migrateSqliteToPg({ sqlitePath, force = false, log = console.log } = {}) {
  const path = sqlitePath || process.env.SQLITE_PATH || process.env.DB_PATH || '/data/outreach.db';
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  if (!fs.existsSync(path)) { log(`[migrate] no SQLite file at ${path} — nothing to migrate`); return { skipped: 'no-source' }; }

  const sq = new DatabaseSync(path, { readOnly: true });
  const pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  try {
    await pg.query("SET TIME ZONE 'UTC'"); // SQLite datetime('now') is UTC; store it as UTC
    await pg.query(PG_SCHEMA);

    const marker = (await pg.query("SELECT value FROM meta WHERE key='migrated_from_sqlite'")).rows[0];
    if (marker && !force) { log(`[migrate] already migrated (${marker.value}) — skipping. Set RUN_MIGRATION=force to redo.`); return { skipped: 'already', at: marker.value }; }

    const tableExists = t => !!sq.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    let grand = 0;
    for (const table of TABLES) {
      if (!tableExists(table)) { log(`[migrate] ${table}: (not in source, skipped)`); continue; }
      const rows = sq.prepare(`SELECT * FROM ${table}`).all();
      if (!rows.length) { log(`[migrate] ${table}: 0 rows`); continue; }
      const cols = Object.keys(rows[0]);
      const colList = cols.map(c => `"${c}"`).join(', ');
      const onConflict = table in CONFLICT && CONFLICT[table] === null ? '' : ` ON CONFLICT (${CONFLICT[table] || 'id'}) DO NOTHING`;
      const stmt = `INSERT INTO ${table} (${colList}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')})${onConflict}`;
      const BATCH = 500;
      for (let i = 0; i < rows.length; i += BATCH) {
        await pg.query('BEGIN');
        for (const r of rows.slice(i, i + BATCH)) await pg.query(stmt, cols.map(c => r[c]));
        await pg.query('COMMIT');
      }
      grand += rows.length;
      log(`[migrate] ${table}: ${rows.length} rows`);
    }

    for (const t of SEQ_TABLES) {
      try { await pg.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM ${t}), 1))`); }
      catch (e) { log(`[migrate]  (setval ${t}: ${e.message})`); }
    }

    let ok = true;
    for (const table of ['users', 'businesses', 'messages', 'payments']) {
      if (!tableExists(table)) continue;
      const a = sq.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
      const b = Number((await pg.query(`SELECT COUNT(*) n FROM ${table}`)).rows[0].n);
      if (a !== b) ok = false;
      log(`[migrate] verify ${table}: ${a} -> ${b} ${a === b ? 'OK' : 'MISMATCH'}`);
    }
    if (!ok) throw new Error('row counts do not match after copy — aborting before marking complete');

    await pg.query("INSERT INTO meta (key, value) VALUES ('migrated_from_sqlite', now()::text) ON CONFLICT (key) DO UPDATE SET value = now()::text");
    log(`[migrate] done — ~${grand} rows copied, counts verified.`);
    return { ok: true, rows: grand };
  } finally { await pg.end(); sq.close(); }
}

module.exports = { migrateSqliteToPg };
