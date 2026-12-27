#!/usr/bin/env node
// One-time data migration: SQLite (outreach.db) -> Postgres.
//
// Usage:
//   DATABASE_URL=postgres://...  SQLITE_PATH=/data/outreach.db  node scripts/sqlite-to-pg.js
//
// Where to run it:
//   - Easiest/safest: inside the Railway service container (it has the Volume with
//     outreach.db AND the internal DATABASE_URL). e.g. `railway ssh` then run the command.
//   - Or: download outreach.db from the Volume, then run locally with SQLITE_PATH pointing
//     at the downloaded file and DATABASE_URL set to the PUBLIC Postgres URL.
//
// It is safe to re-run: rows use ON CONFLICT (id/key) DO NOTHING, so a second run tops up
// rather than duplicating. Encrypted secrets (smtp_pass/imap_pass) and the meta enc_key are
// copied verbatim, so keep the same SECRET_KEY on the app and nothing needs re-encrypting.
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { Client } = require('pg');
const { PG_SCHEMA } = require('../src/db');

const SQLITE_PATH = process.env.SQLITE_PATH || process.env.DB_PATH || '/data/outreach.db';
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(1); }

// Copy order respects foreign keys. meta first so the enc_key lands before anything needs it.
const TABLES = [
  'meta', 'users', 'user_settings', 'businesses', 'searches', 'search_results',
  'messages', 'payments', 'sessions', 'email_tokens', 'signup_log', 'admin_actions', 'google_done2',
];
// Tables with a BIGSERIAL id whose sequence must be bumped after copying explicit ids.
const SEQ_TABLES = ['users', 'payments', 'businesses', 'messages', 'searches', 'admin_actions'];
// Conflict target (unique key) per table for idempotent re-runs; null = no unique key.
const CONFLICT = {
  meta: 'key', users: 'id', user_settings: 'user_id', businesses: 'id', searches: 'id',
  search_results: 'search_id, business_id', messages: 'id', payments: 'id', sessions: 'token',
  email_tokens: 'token', admin_actions: 'id', google_done2: 'user_id, text', signup_log: null,
};

async function main() {
  const sq = new DatabaseSync(SQLITE_PATH, { readOnly: true });
  const pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  await pg.query("SET TIME ZONE 'UTC'"); // SQLite datetime('now') is UTC; store it as UTC
  console.log('Connected. Ensuring Postgres schema…');
  await pg.query(PG_SCHEMA);

  const tableExists = t => !!sq.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  let grand = 0;
  for (const table of TABLES) {
    if (!tableExists(table)) { console.log(`- ${table}: (not in source, skipped)`); continue; }
    const rows = sq.prepare(`SELECT * FROM ${table}`).all();
    if (!rows.length) { console.log(`- ${table}: 0 rows`); continue; }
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
    console.log(`- ${table}: ${rows.length} rows`);
  }

  // Bump sequences so new inserts don't collide with copied ids.
  for (const t of SEQ_TABLES) {
    try { await pg.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM ${t}), 1))`); }
    catch (e) { console.warn(`  (setval ${t}: ${e.message})`); }
  }

  // Verify counts match for the big tables.
  console.log('\nVerification (sqlite -> pg):');
  let ok = true;
  for (const table of ['users', 'businesses', 'messages', 'payments']) {
    if (!tableExists(table)) continue;
    const a = sq.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
    const b = Number((await pg.query(`SELECT COUNT(*) n FROM ${table}`)).rows[0].n);
    const match = a === b;
    ok = ok && match;
    console.log(`  ${table}: ${a} -> ${b} ${match ? 'OK' : 'MISMATCH'}`);
  }
  await pg.end(); sq.close();
  console.log(ok ? `\nDone. Migrated ~${grand} rows. Counts match.` : '\nDone WITH MISMATCHES — investigate before cutover.');
  process.exit(ok ? 0 : 2);
}
main().catch(e => { console.error('Migration failed:', e.stack); process.exit(1); });
