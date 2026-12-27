#!/usr/bin/env node
// One-time data migration: SQLite (outreach.db) -> Postgres (CLI ent/*point).
//
// Usage:
//   DATABASE_URL=postgres://...  SQLITE_PATH=/data/outreach.db  node scripts/sqlite-to-pg.js
//   add FORCE=1 to re-run even if a previous migration marker exists.
//
// Most people won't need this: setting RUN_MIGRATION=once in the Railway dashboard runs the
// same copy automatically at boot (see server.js). This script is for running it by hand.
const { migrateSqliteToPg } = require('../src/migrate');

migrateSqliteToPg({ force: !!process.env.FORCE })
  .then(r => { console.log('Result:', JSON.stringify(r)); process.exit(r.ok || r.skipped ? 0 : 2); })
  .catch(e => { console.error('Migration failed:', e.stack); process.exit(1); });
