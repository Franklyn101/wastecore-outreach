# Scaling NudgeLab: SQLite → Postgres + stateless process

**Status:** Phases 1, 2 & 3 done on branch `postgres-migration` and **validated against a
real Postgres 16** (async data layer + dual-backend `dbx.js`; DB-backed job queue + login
throttle; `scripts/sqlite-to-pg.js` migration). Phase 0 provisioning done (Railway Postgres
added). Only Phase 4 (cutover) remains — that's the production step you run when ready.
**Goal:** remove the single-instance ceiling so NudgeLab can run 2+ app
instances behind Railway and survive real concurrent load.

---

## Why

Today the whole platform runs as **one Node process** on **one synchronous
SQLite file** (`node:sqlite`, `DatabaseSync`). Consequences:

- One slow synchronous query blocks **every** request (the event loop is
  shared). We already cut the worst offender (`adminUsers` 1132ms → 12ms),
  but the ceiling is structural.
- You **cannot run more than one instance**: the DB is a local file, and key
  state lives in process memory (`jobs` map, `FAILS` login throttle,
  `geoCache`). A second instance would have its own copy of all of it.
- Write bursts (a big search inserting thousands of rows) serialize and stall
  reads for everyone during the insert.

Postgres + a stateless app process fixes all three: shared DB over the
network, async queries that don't block the loop, and N interchangeable
instances behind the load balancer.

**When to actually do this:** when you're approaching hundreds of concurrent
active users, or you need zero-downtime deploys / horizontal scale. Below
that, the current single instance on a Railway Volume is fine and cheaper.
This doc is the ready-to-go plan, not a "do it today."

---

## The hard part (read this first)

`node:sqlite` is **synchronous**: `db.prepare(sql).get(...)` returns a row
immediately. `pg` (Postgres) is **asynchronous**: every query returns a
Promise. So the migration is not just "swap the driver" — it forces:

- every one of the **~193 call sites** to become `await q(...)`, and
- every function that contains one to become `async`, and
- every caller of those functions to `await` them too (ripple up through
  `api.js`, `campaign.js`, `places.js`, `osm.js`, `enrich.js`, `replies.js`).

Call-site inventory (from `grep`):

| File            | sync DB calls |
|-----------------|---------------|
| `src/db.js`     | 121           |
| `src/api.js`    | 55            |
| `src/places.js` | 7             |
| `src/enrich.js` | 4             |
| `src/replies.js`| 2             |
| `src/campaign.js`| 2            |
| `src/locations.js`| 1           |
| `src/csv.js`    | 1             |

`db.js` exports **50 functions**; nearly all become `async`.

There is no clean synchronous-Postgres driver for Node, so "keep the call
sites sync" is not an option. Budget the work around the async conversion —
it's mechanical but it's the bulk of the effort.

---

## Open decisions (need your answer before Phase 1)

1. **Where does Postgres live?** Railway's managed Postgres plugin is the
   path of least resistance (same project, `DATABASE_URL` injected
   automatically). Alternative: Neon/Supabase (serverless, generous free
   tier, good if you want the DB independent of Railway).
2. **Redis or not?** The login throttle and job queue can live in Postgres
   (no extra service) or Redis (faster, purpose-built). Recommendation:
   **Postgres-only to start** — one less moving part — and add Redis only if
   throttle/queue contention shows up.
3. **Cutover style?** Recommended: **dual-write is overkill here**; instead
   do a short maintenance window (minutes), run the data-migration script
   once, flip `DATABASE_URL`, done. The app is pre-scale, so a 5-minute
   window is acceptable.
4. **Keep SQLite as a fallback driver?** Recommended **yes** for Phase 1 (see
   below) — it lets us ship the async refactor and test it on SQLite before
   Postgres is even provisioned, de-risking the big change.

---

## Phased plan

### Phase 0 — Provision & baseline (yours, ~30 min)
- [ ] Add Postgres (Railway plugin or Neon). Capture `DATABASE_URL`.
- [ ] Confirm current SQLite DB is on the Railway Volume and back it up
      (download `/data/outreach.db`).
- [ ] Record current row counts (`users`, `businesses`, `messages`,
      `payments`, `searches`, `sessions`) for post-migration verification.

### Phase 1 — Async data layer with a driver abstraction (the big one) — ✅ DONE (branch)
Done on `postgres-migration`: `src/dbx.js` provides `one/many/run/exec/tx` over a SQLite
backend (default) or a Postgres backend (`DATABASE_URL`). `db.js` is fully async and all
callers (`api.js`, `campaign/places/osm/enrich/replies/csv`, `server.js`) await it. Schema
+ migrations run in `D.init()`, awaited at boot. Verified on a fresh DB and the 2000-user
seed (auth, sessions, settings encryption, leads, quota, stats, admin, CSV, full HTTP
round-trip). The checklist below records what was built; the Postgres backend's dialect
edge-cases get their final pass in Phase 3 against a live DB.

Introduce a tiny async query API and make **one** driver implement it, so the
rest of the code never calls the driver directly.

```js
// src/dbx.js  — the only file that knows which driver is in use
// one() -> single row | null, many() -> rows[], run() -> {changes, lastId}, tx(fn)
module.exports = { one, many, run, tx, init };
```

- [ ] Write `dbx.js` with a **Postgres (`pg` Pool)** backend. Use numbered
      placeholders (`$1,$2`) — convert the current named/positional params.
- [ ] (Recommended) Also give `dbx.js` a **SQLite backend** behind the same
      async interface (wrap `node:sqlite` calls, return resolved Promises).
      Pick backend by `DATABASE_URL` present? → pg : sqlite. This lets us
      land and test the entire async refactor **before** Postgres exists.
- [ ] Convert `src/db.js`: every `db.prepare(...).get/all/run` → `await
      dbx.one/many/run(...)`; mark the 50 functions `async`. Keep function
      names and return shapes identical so callers barely change.
- [ ] Ripple `await` up through `api.js` route handlers and
      `campaign/places/osm/enrich/replies/csv/locations`.
- [ ] Replace the SQLite-specific schema bootstrap (`ensureCols`,
      `tableExists`, `DatabaseSync` pragmas) with portable DDL. Keep the
      idempotent "create if not exists / add column if missing" style but in
      Postgres-compatible SQL (`information_schema` checks).
- [ ] SQL dialect fixes: `AUTOINCREMENT`→`BIGSERIAL`/`IDENTITY`; `INTEGER`
      booleans → `BOOLEAN`; `datetime('now')` → `now()`;
      `strftime` usage → `to_char`/`date_trunc`; `INSERT OR IGNORE` →
      `ON CONFLICT DO NOTHING`; `INSERT ... RETURNING id` for new-row ids;
      `LIKE` → `ILIKE` for the case-insensitive search filters.
- [ ] Test the whole app on the **SQLite backend** of `dbx.js` first (fast,
      local), then against a throwaway Postgres.

### Phase 2 — Externalize in-process state (required for >1 instance) — ✅ DONE (branch)
Done on `postgres-migration`: login throttle moved to a `login_attempts` table
(`D.loginBlockedSeconds/noteLoginFail/clearLoginFail`); background jobs moved to a
`job_queue` table with a polling worker in `src/jobs.js` (atomic claim via FOR UPDATE
SKIP LOCKED on PG / a short tx on SQLite, per-user one-active-job via a unique partial
index, a heartbeat lease with stale-job reclaim, and log streamed to the row). The HTTP
layer just enqueues and reads. `send` jobs are never auto-reclaimed (no double-send).
Verified on SQLite: enqueue/self-lock/run/complete, 5 users' jobs running concurrently,
and the throttle. Original checklist below.

- [ ] **Sessions:** already in the DB (`sessions` table) — good, nothing to do
      beyond confirming the query path is async.
- [ ] **Login throttle** (`FAILS` map in `api.js`): move to a
      `login_attempts` table (key, count, first_at, until) with a cheap
      upsert, or Redis. Prune with a periodic `DELETE WHERE until < now()`.
- [ ] **Background jobs** (`jobs` map + per-user slot): replace with a
      DB-backed **job queue**:
      - `jobs` table: `id, user_id, type, args jsonb, status
        (queued|running|done|error), log text[], created_at, started_at,
        finished_at, instance_id`.
      - A **worker** (either an in-process loop guarded by
        `SELECT ... FOR UPDATE SKIP LOCKED`, or a separate Railway worker
        service) claims queued jobs, runs them, appends log lines to the row.
      - The per-user "one job at a time" rule becomes a unique partial index
        (`WHERE status IN ('queued','running')`) on `user_id`.
      - Global concurrency cap becomes "N workers" instead of an in-memory
        counter.
      - `GET /api/jobs` reads the user's current job row instead of the map;
        the dashboard poll is unchanged.
- [ ] **geoCache** (`locations.js`): fine to keep per-instance (it's a pure
      cache), or back it with a `geo_cache` table so instances share it.
- [ ] **`ensureOwner()`**: keep, but make it safe under concurrent boots
      (`ON CONFLICT DO NOTHING` on the owner email).

### Phase 3 — Data migration (one-time) — ✅ DONE & TESTED (branch)
`scripts/sqlite-to-pg.js` copies every table in FK order (meta first so the enc_key lands
before anything needs it), preserves ids, bumps sequences, copies encrypted secrets
verbatim, and verifies counts. Validated against a real Postgres 16: a realistic SQLite DB
(users, settings with encrypted SMTP passwords, businesses, messages, a payment) migrated
with matching counts; then the app ran on the migrated DB — logins worked, SMTP passwords
decrypted (enc_key carried over), admin counts were right, and new inserts got fresh ids
(no sequence collision). SQL-dialect edge cases (parameterized `datetime('now', ?)`
intervals, `date()` comparisons, `IFNULL`, `SUM`) and the job worker's `FOR UPDATE SKIP
LOCKED` were all exercised on real Postgres. Original checklist below.

- [ ] Script `scripts/sqlite-to-pg.js`: open the SQLite file read-only, create
      the Postgres schema, copy each table in id order in batches, reset
      sequences (`setval`) to `max(id)+1`. Copy order respects FKs: `users`
      → `user_settings` → `businesses` → `searches`/`search_results` →
      `messages` → `payments` → `sessions` → `admin_actions` → tokens.
- [ ] Encrypted columns (`smtp_pass`, `imap_pass`) copy **as-is** (ciphertext)
      — do **not** re-encrypt; keep the same `SECRET_KEY`.
- [ ] Verify: row counts per table match Phase 0; spot-check a few users'
      leads/emails; confirm an admin login works against PG.

### Phase 4 — Rollout & rollback (the production cutover — run when ready)
Prereqs: `SECRET_KEY` is set on the app service (so encrypted SMTP/IMAP passwords keep
decrypting). Postgres is already provisioned.

**Easiest path — all in the Railway dashboard, no terminal:**
1. Merge `postgres-migration` → `main` and let it deploy (still SQLite, so no change yet).
2. App service → **Variables** → add `DATABASE_URL = ${{Postgres.DATABASE_URL}}` **and**
   `RUN_MIGRATION = once`. Save → Railway redeploys.
3. On boot the app copies all SQLite data into Postgres (watch the deploy logs for
   `[migrate] … done — … counts verified`), then starts running on Postgres.
4. **Remove the `RUN_MIGRATION` variable** (keep `DATABASE_URL`). Done — you're on Postgres.
   If migration ever fails it stops the boot (logs say why) instead of serving partial data;
   it's also safe to leave `RUN_MIGRATION` set — a marker row makes repeat boots skip it.
5. Verify (log in, `/admin`, run a job), then App service → **Settings → Replicas = 2**.
6. Rollback within the first week: remove `DATABASE_URL`, redeploy → back on SQLite.

**CLI alternative** (same copy, run by hand) is below.


1. **Ship the code.** Merge `postgres-migration` → `main` (or deploy the branch). Because
   `DATABASE_URL` is **not** yet on the app service, it still runs on SQLite — no behaviour
   change. Confirm prod is green.
2. **Migrate the data (brief window).** Open a shell on the running service
   (`railway ssh`), then run the migration with the **internal** Postgres URL:
   ```
   DATABASE_URL="postgresql://postgres:PASSWORD@postgres.railway.internal:5432/railway" \
   SQLITE_PATH=/data/outreach.db \
   node scripts/sqlite-to-pg.js
   ```
   It prints per-table counts and a sqlite→pg verification. Do this when traffic is low;
   any writes made *after* the copy and *before* step 3 won't carry over (fine for a
   minutes-long window on a pre-scale app).
3. **Flip to Postgres.** On the app service → **Variables**, add
   `DATABASE_URL = ${{Postgres.DATABASE_URL}}` (reference variable). Redeploy. The app now
   runs on Postgres.
4. **Verify.** Log in, open the dashboard and `/admin`, start a search/send job and watch
   it run. Confirm an existing user's SMTP settings still work (proves enc_key carried over).
5. **Scale out.** Railway service → **Settings → Replicas** → set **2**. Confirm sessions,
   the login throttle, and jobs work across both (log in via one, verify via the other;
   start a job, see it claimed once).
6. **Rollback (keep for ~1 week).** Leave the SQLite Volume untouched. If Postgres
   misbehaves, **remove** `DATABASE_URL` from the app service and redeploy → it falls back
   to SQLite at the pre-cutover state. After a week of healthy Postgres, you can detach the
   Volume. Also rotate the Postgres password once (it was exposed in chat during setup).

---

## Effort estimate
- Phase 1 (async refactor + dbx): the bulk — most of the work is mechanical
  `await` threading across ~193 sites, plus SQL dialect fixes and testing.
- Phase 2: medium — the job queue is the substantive new piece.
- Phase 3: small — one scripted copy.
- Phase 4: small — config + verification.

## What does NOT change
- Multi-tenant isolation (`user_id` scoping) — same queries, same indexes.
- Auth model (cookie sessions, scrypt, AES-GCM secrets at rest).
- The Next.js app, pages, API shapes, and the custom `server.js` — the HTTP
  surface is untouched; only the data layer underneath moves.

---

## Suggested starting point
Do **Phase 1 on a branch with the dual-backend `dbx.js`** first. It's the
riskiest change, but with the SQLite backend kept alive we can land and test
the entire async conversion with zero infrastructure and zero prod risk, then
switch the backend to Postgres once it's provisioned.
