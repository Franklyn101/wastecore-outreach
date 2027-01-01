// DB-backed background-job queue + worker.
//
// Replaces the in-process job map so jobs survive restarts and can be claimed by any
// app instance (required once we run >1 instance on Postgres). Each user may have one
// active job at a time (enforced by a unique partial index). A per-instance worker polls
// for queued jobs, claims them atomically, runs them, and streams log lines back to the
// job's row.
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const dbx = require('./dbx');
const D = require('./db');
const { findState, geocode } = require('./locations');

const INSTANCE_ID = crypto.randomBytes(6).toString('hex');
const MAX_CONCURRENT_JOBS = Number(process.env.MAX_CONCURRENT_JOBS || 4); // per instance
const POLL_MS = Number(process.env.JOB_POLL_MS || 1500);
const LEASE_MS = Number(process.env.JOB_LEASE_MS || 120000); // a running job must heartbeat within this
const FLUSH_MS = 1500;
const MAX_LOG_LINES = 2000;

// Route module console.log into the running job's buffer (installed once).
const jobLogStore = new AsyncLocalStorage();
const _origConsoleLog = console.log;
console.log = (...a) => { const sink = jobLogStore.getStore(); if (sink) sink(a.map(String).join(' ')); else _origConsoleLog(...a); };

const tsStr = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

// ---- public: enqueue / read ----
// Returns { id } on success, or 'self' if the user already has an active job.
async function enqueue(userId, type, args) {
  const active = await dbx.one("SELECT 1 AS x FROM job_queue WHERE user_id = ? AND status IN ('queued','running')", userId);
  if (active) return 'self';
  try {
    const r = await dbx.one('INSERT INTO job_queue (user_id, type, args, status) VALUES (?, ?, ?, ?) RETURNING id',
      [userId, type, JSON.stringify(args || {}), 'queued']);
    return { id: Number(r.id) };
  } catch (e) {
    if (/unique|duplicate|constraint/i.test(e.message)) return 'self'; // lost the race on the partial index
    throw e;
  }
}
async function getUserJob(userId) {
  const j = await dbx.one('SELECT type, status, log FROM job_queue WHERE user_id = ? ORDER BY id DESC LIMIT 1', userId);
  if (!j) return { running: false, name: null, log: [] };
  return { running: j.status === 'queued' || j.status === 'running', name: j.type, status: j.status, log: (j.log || '').split('\n').filter(Boolean) };
}
async function runningCount() { return (await dbx.one("SELECT COUNT(*) n FROM job_queue WHERE status = 'running'")).n; }

// ---- job handlers (moved out of the HTTP layer so the worker can run them) ----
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
const HANDLERS = {
  discover: (userId, b) => findRun(userId, 'google', b, (args) => require('./places').discover(args)),
  osm: (userId, b) => findRun(userId, 'osm', b, (args) => require('./osm').discoverOSM(args)),
  enrich: (userId, b) => require('./enrich').enrichAll({ userId, limit: Number(b.limit) || 500 }),
  send: (userId, b, log) => require('./campaign').run({
    userId, step: Number(b.step) || 1, limit: b.limit ? Number(b.limit) : undefined,
    categories: b.only?.length ? b.only : undefined, state: b.state || undefined, city: b.city || undefined,
    campaignId: b.campaignId || null, dryRun: b.live !== true, log,
  }),
  replies: (userId, b, log) => require('./replies').checkReplies({ userId, days: Number(b.days) || 30, log }),
};
const JOB_TYPES = Object.keys(HANDLERS);

// ---- worker ----
// Claim one eligible job atomically. Eligible = queued, or a non-send 'running' job whose
// lease has expired (its instance died). Send jobs are never auto-reclaimed (avoid double-send).
async function claim() {
  const stale = tsStr(Date.now() - LEASE_MS);
  if (dbx.backend === 'pg') {
    return dbx.one(`UPDATE job_queue SET status='running', started_at=COALESCE(started_at, now()), locked_at=now(), instance_id=?
      WHERE id = (SELECT id FROM job_queue
        WHERE status='queued' OR (status='running' AND type <> 'send' AND locked_at < ?)
        ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`, [INSTANCE_ID, stale]);
  }
  // SQLite: single writer, so a short transaction is atomic enough.
  return dbx.tx(async (t) => {
    const row = await t.one(`SELECT * FROM job_queue
      WHERE status='queued' OR (status='running' AND type <> 'send' AND locked_at < ?)
      ORDER BY id LIMIT 1`, stale);
    if (!row) return null;
    await t.run(`UPDATE job_queue SET status='running', started_at=COALESCE(started_at, datetime('now')), locked_at=datetime('now'), instance_id=? WHERE id=?`, [INSTANCE_ID, row.id]);
    return { ...row, status: 'running' };
  });
}

async function runJob(row) {
  const args = (() => { try { return JSON.parse(row.args || '{}'); } catch { return {}; } })();
  const lines = (row.log || '').split('\n').filter(Boolean);
  lines.push(`${row.type} started ${new Date().toLocaleTimeString()}`);
  let dirty = true;
  const log = (...a) => { lines.push(a.map(String).join(' ')); if (lines.length > MAX_LOG_LINES) lines.splice(0, lines.length - MAX_LOG_LINES); dirty = true; };
  const flush = async (final, status, result) => {
    if (!dirty && !final) return;
    dirty = false;
    try {
      if (final) await dbx.run('UPDATE job_queue SET status=?, log=?, result=?, finished_at=datetime(\'now\'), locked_at=NULL WHERE id=?', [status, lines.join('\n'), result ? JSON.stringify(result) : null, row.id]);
      else await dbx.run("UPDATE job_queue SET log=?, locked_at=datetime('now') WHERE id=?", [lines.join('\n'), row.id]);
    } catch (e) { _origConsoleLog('job flush error:', e.message); }
  };
  const timer = setInterval(() => flush(false), FLUSH_MS);
  try {
    const handler = HANDLERS[row.type];
    if (!handler) throw new Error('unknown job type: ' + row.type);
    const result = await jobLogStore.run(log, () => Promise.resolve(handler(row.user_id, args, log)));
    log('Done', JSON.stringify(result));
    clearInterval(timer); await flush(true, 'done', result);
  } catch (e) {
    log('Error:', e.message);
    clearInterval(timer); await flush(true, 'error', null);
  }
}

let localRunning = 0;
let ticking = false;
async function tick() {
  if (ticking) return; ticking = true;
  try {
    while (localRunning < MAX_CONCURRENT_JOBS) {
      const row = await claim();
      if (!row) break;
      localRunning++;
      runJob(row).catch((e) => _origConsoleLog('runJob fatal:', e.message)).finally(() => { localRunning--; });
    }
    // Sweep send jobs whose instance died (never auto-reclaimed, so fail them explicitly).
    await dbx.run("UPDATE job_queue SET status='error', log = log || '\nWorker stopped — job did not finish.', finished_at=datetime('now'), locked_at=NULL WHERE status='running' AND type='send' AND locked_at < ?", tsStr(Date.now() - LEASE_MS));
  } catch (e) { _origConsoleLog('job tick error:', e.message); }
  finally { ticking = false; }
}

let started = false;
async function startWorker() {
  if (started) return; started = true;
  // On SQLite (single instance) any 'running' job is from a previous process that died.
  if (dbx.backend === 'sqlite') await dbx.run("UPDATE job_queue SET status='error', log = log || '\nApp restarted.', finished_at=datetime('now'), locked_at=NULL WHERE status='running'");
  setInterval(() => { tick().catch(() => {}); }, POLL_MS);
  tick().catch(() => {});
}

module.exports = { enqueue, getUserJob, runningCount, startWorker, JOB_TYPES, MAX_CONCURRENT_JOBS, INSTANCE_ID };
