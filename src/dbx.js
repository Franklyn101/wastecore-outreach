// Async data-access layer over SQLite (default) or Postgres (when DATABASE_URL is set).
//
// Why this exists: node:sqlite is synchronous, Postgres (pg) is asynchronous. To make
// the app horizontally scalable we need Postgres, which forces the whole data layer to
// be async. This module gives every caller one async interface (one/many/run/exec/tx)
// so the rest of the code never knows which driver is underneath.
//
// Phase 1 (current): the SQLite backend is complete and behaviour-identical to the old
// synchronous db.js (it just wraps the sync calls in resolved Promises). This lets the
// entire async refactor land and be tested with zero infrastructure.
//
// Phase 3 (when a real Postgres is provisioned): the pg backend below is exercised and
// its dialect translation finalized against live Postgres. Spots that still need a look
// then are marked `TODO(pg)`.

const USE_PG = !!process.env.DATABASE_URL;
const backend = USE_PG ? 'pg' : 'sqlite';

let sqlite = null; // node:sqlite DatabaseSync
let pool = null;   // pg Pool

// ---------------------------------------------------------------- SQLite backend
// Preserve the old db.js behaviour: node:sqlite rejects named params the SQL doesn't
// use, so we drop unused keys when an object is passed as the only argument.
function sqlitePrepare(sql) {
  const stmt = sqlite.prepare(sql);
  const used = new Set([...sql.matchAll(/[@:$](\w+)/g)].map((m) => m[1]));
  const fix = (args) => {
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
}
// Turn one params value (scalar | array | object | undefined) into a prepare() arg list.
function sqliteArgs(params) {
  if (params === undefined || params === null) return [];
  if (Array.isArray(params)) return params;
  if (typeof params === 'object') return [params];
  return [params];
}

// ---------------------------------------------------------------- Postgres backend
// Best-effort translation of the SQLite SQL we write into Postgres. The handful of
// constructs not covered here are refactored at the source (see db.js: engagement/
// trackOpen use portable forms) so this stays small.
function toPg(sql, params) {
  let text = sql;
  // date/time helpers
  text = text.replace(/datetime\('now',\s*'([^']*)'\)/gi, "(now() + interval '$1')");
  text = text.replace(/datetime\('now',\s*\?\)/gi, '(now() + (?)::interval)'); // the ? is renumbered in the placeholder pass below
  text = text.replace(/datetime\('now'\)/gi, 'now()');
  text = text.replace(/date\('now'\)/gi, 'current_date');
  text = text.replace(/\bdate\(([^')][^)]*)\)/gi, '($1)::date'); // date(col) -> (col)::date  (after date('now'))
  text = text.replace(/\bIFNULL\s*\(/gi, 'COALESCE(');

  // Build the positional values array and swap placeholders for $1..$n.
  let values = [];
  let n = 0;
  if (params && typeof params === 'object' && !Array.isArray(params)) {
    const map = new Map();
    text = text.replace(/[@:](\w+)/g, (_m, name) => {
      if (!map.has(name)) { map.set(name, ++n); values.push(params[name] ?? null); }
      return '$' + map.get(name);
    });
  } else {
    values = Array.isArray(params) ? [...params] : params === undefined ? [] : [params];
    let i = 0;
    text = text.replace(/\?/g, () => '$' + (++i));
    n = i;
  }
  return { text, values };
}

// ---------------------------------------------------------------- public API
async function init() {
  if (backend === 'pg') {
    const pg = require('pg');
    // node-postgres returns int8/bigint (and COUNT/SUM) as strings to avoid precision loss.
    // Our ids and counts are well within Number.MAX_SAFE_INTEGER, so parse them as numbers —
    // otherwise `id === req.user.id` (string vs number) and arithmetic on counts break.
    pg.types.setTypeParser(20, v => (v === null ? null : parseInt(v, 10)));
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX || 10) });
    await pool.query('SELECT 1');
  } else {
    const emit = process.emitWarning;
    process.emitWarning = (w, ...a) => (String(w?.message ?? w).includes('SQLite') ? undefined : emit.call(process, w, ...a));
    const { DatabaseSync } = require('node:sqlite');
    const path = require('path');
    const fs = require('fs');
    const dbFile = process.env.DB_PATH || path.join(__dirname, '..', 'outreach.db');
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    sqlite = new DatabaseSync(dbFile);
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  }
}

async function one(sql, params) {
  if (backend === 'pg') { const { text, values } = toPg(sql, params); const r = await pool.query(text, values); return r.rows[0] ?? null; }
  return sqlitePrepare(sql).get(...sqliteArgs(params)) ?? null;
}
async function many(sql, params) {
  if (backend === 'pg') { const { text, values } = toPg(sql, params); const r = await pool.query(text, values); return r.rows; }
  return sqlitePrepare(sql).all(...sqliteArgs(params));
}
async function run(sql, params) {
  if (backend === 'pg') {
    const { text, values } = toPg(sql, params);
    const r = await pool.query(text, values);
    return { changes: r.rowCount, lastId: r.rows?.[0]?.id ?? null };
  }
  const r = sqlitePrepare(sql).run(...sqliteArgs(params));
  return { changes: r.changes, lastId: r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null };
}
// Run raw (multi-statement) DDL. SQLite: exec. Postgres: query (single statements or a block).
async function exec(sql) {
  if (backend === 'pg') { await pool.query(sql); return; }
  sqlite.exec(sql);
}
// Transaction helper. fn receives a {one,many,run} bound to the same connection/tx.
async function tx(fn) {
  if (backend === 'pg') {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const api = {
        one: async (s, p) => { const { text, values } = toPg(s, p); return (await client.query(text, values)).rows[0] ?? null; },
        many: async (s, p) => { const { text, values } = toPg(s, p); return (await client.query(text, values)).rows; },
        run: async (s, p) => { const { text, values } = toPg(s, p); const r = await client.query(text, values); return { changes: r.rowCount, lastId: r.rows?.[0]?.id ?? null }; },
      };
      const out = await fn(api);
      await client.query('COMMIT');
      return out;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  // SQLite is synchronous; wrap in its own transaction for atomicity.
  sqlite.exec('BEGIN');
  try { const out = await fn({ one, many, run }); sqlite.exec('COMMIT'); return out; }
  catch (e) { try { sqlite.exec('ROLLBACK'); } catch {} throw e; }
}

// Raw handle escape hatch (SQLite only) for the few PRAGMA/introspection calls that
// have no portable form. Returns null under Postgres so callers must branch on backend.
const raw = () => sqlite;

module.exports = { init, one, many, run, exec, tx, backend, raw };
