// Finds businesses with the Google Places API (New) — Text Search.
// Docs: https://developers.google.com/maps/documentation/places/web-service/text-search
const { upsertBusiness, db } = require('./db');
const { normalizeNG, isMobileNG, cleanPhone } = require('./phone');
const CATEGORIES = require('./categories');
const { resolveLocation, cityBox } = require('./locations');

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const FULL_FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.nationalPhoneNumber',
  'places.internationalPhoneNumber', 'places.websiteUri', 'places.rating', 'places.businessStatus',
  'nextPageToken',
].join(',');
// Used only if Google refuses the full field list (e.g. a key type that can't return contact data)
const BASIC_FIELDS = ['places.id', 'places.displayName', 'places.formattedAddress', 'places.businessStatus', 'nextPageToken'].join(',');
let fields = FULL_FIELDS;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- Key type & daily budget ----
// GOOGLE_KEY_TYPE=demo  → free Maps Demo Key (no card): 100 requests/day, so 1 page per search
// GOOGLE_KEY_TYPE=standard (default) → normal billed key with its free monthly allowance
const isDemo = () => String(process.env.GOOGLE_KEY_TYPE || '').toLowerCase() === 'demo';
const dailyLimit = () => Number(process.env.GOOGLE_DAILY_LIMIT || (isDemo() ? 98 : 0)); // 0 = no daily cap
const today = () => new Date().toISOString().slice(0, 10);
const counterKey = () => `google_requests:${today()}`;
function usedToday() {
  return Number(db.prepare('SELECT value FROM meta WHERE key = ?').get(counterKey())?.value || 0);
}
function countRequest() {
  db.prepare(`INSERT INTO meta (key, value) VALUES (?, '1')
    ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`).run(counterKey());
}
function usage() {
  const limit = dailyLimit();
  return { key_type: isDemo() ? 'demo' : 'standard', used_today: usedToday(), daily_limit: limit || null,
    left_today: limit ? Math.max(0, limit - usedToday()) : null };
}

class QuotaError extends Error {}

// Remember finished searches per user so a re-run continues instead of repeating them
db.exec(`CREATE TABLE IF NOT EXISTS google_done2 (user_id INTEGER, text TEXT, found INTEGER, done_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (user_id, text))`);
const REDO_AFTER_DAYS = () => Number(process.env.GOOGLE_REDO_AFTER_DAYS || 30);
const isDone = (userId, text) => !!db.prepare(`SELECT 1 FROM google_done2 WHERE user_id = ? AND text = ? AND done_at > datetime('now', ?)`).get(userId, text, `-${REDO_AFTER_DAYS()} days`);
const markDone = (userId, text, found) => db.prepare(`INSERT INTO google_done2 (user_id, text, found) VALUES (?, ?, ?)
  ON CONFLICT(user_id, text) DO UPDATE SET found = excluded.found, done_at = datetime('now')`).run(userId, text, found);

async function searchText(query, pageToken, box, regionCode = 'NG') {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set in .env');
  const body = { textQuery: query, pageSize: 20 };
  if (regionCode) body.regionCode = regionCode;
  if (box) body.locationRestriction = { rectangle: { low: { latitude: box.south, longitude: box.west }, high: { latitude: box.north, longitude: box.east } } };
  if (pageToken) body.pageToken = pageToken;
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields },
    body: JSON.stringify(body),
  });
  countRequest();
  if (res.ok) return res.json();
  const text = await res.text();
  if (res.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(text)) throw new QuotaError(text);
  // Some keys can't return contact fields: fall back to the basic list once
  if (fields === FULL_FIELDS && res.status === 400 && /field|mask|permission/i.test(text)) {
    console.log('  Note: Google refused phone/website fields for this key — continuing with names and addresses only');
    fields = BASIC_FIELDS;
    return searchText(query, pageToken, box, regionCode);
  }
  throw new Error(`Places API ${res.status}: ${text.slice(0, 300)}`);
}

async function discover({ only, state, city, userId, searchId, maxNew = Infinity, box, placeLabel, storeState, cc } = {}) {
  // Worldwide path: a geocoded place (any country)
  if (box) {
    const area = placeLabel || 'that area';
    const limit = dailyLimit();
    const maxRun = Number(process.env.GOOGLE_MAX_REQUESTS_PER_RUN || 300);
    const cats = Object.entries(CATEGORIES).filter(([c]) => !only || only.includes(c));
    let requests = 0, inserted = 0, seen = 0, withPhone = 0, quotaReached = false;
    const budget = () => Math.min(maxRun - requests, limit ? limit - usedToday() : Infinity);
    const catLabel = only?.length ? only.map(c => c.replace(/_/g, ' ')).join(', ') : 'all business types';
    console.log(`  ${cats.length} Google searches for ${area} (${catLabel})${limit ? `, ${budget()} left today` : ''}`);
    try {
      for (const [category, qs] of cats) {
        if (inserted >= maxNew) { quotaReached = true; break; }
        if (budget() <= 0) { console.log('  Google daily limit reached — run again tomorrow.'); return { area, seen, inserted, with_phone: withPhone, requests, stopped_at_limit: true }; }
        const text = qs[0].replace('{place}', area);
        const data = await searchText(text, null, box, cc || '');
        requests++;
        for (const p of data.places || []) {
          if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') continue;
          if (inserted >= maxNew) { quotaReached = true; break; }
          seen++;
          const phone = cleanPhone(p.internationalPhoneNumber || p.nationalPhoneNumber);
          if (phone) withPhone++;
          const r = upsertBusiness({ place_id: p.id, name: p.displayName?.text || 'Unknown', category,
            address: p.formattedAddress, phone, whatsapp: null, website: p.websiteUri, rating: p.rating,
            state: storeState || cc || null, city: placeLabel || null }, userId, searchId);
          if (r.inserted) inserted++;
        }
        console.log(`    ${category.padEnd(15)} "${text}" → ${data.places?.length || 0}`);
        await sleep(isDemo() ? 600 : 1200);
      }
    } catch (e) {
      if (e instanceof QuotaError) { console.log('  Google daily limit reached — run again tomorrow.'); return { area, seen, inserted, with_phone: withPhone, requests, stopped_at_limit: true }; }
      throw e;
    }
    if (quotaReached) console.log('  Reached your free lead limit — upgrade to keep adding more.');
    return { area, seen, inserted, with_phone: withPhone, requests, quota_reached: quotaReached };
  }
  const loc = resolveLocation({ state, city });
  const area = loc.city ? `${loc.city.name}, ${loc.state.name}` : loc.state.name;
  // Per-search safety cap, plus the daily cap (demo key: 100/day, shared across the platform's key)
  const maxRun = Number(process.env.GOOGLE_MAX_REQUESTS_PER_RUN || 300);
  const limit = dailyLimit();
  const budget = () => Math.min(maxRun - requests, limit ? limit - usedToday() : Infinity);
  const maxPages = isDemo() ? 1 : 3;
  let requests = 0, inserted = 0, seen = 0, withPhone = 0, quotaReached = false;

  if (budget() <= 0) {
    console.log(`  Today's Google limit is used up (${usedToday()}/${limit}). It resets tomorrow — use OpenStreetMap meanwhile.`);
    return { area, seen, inserted, requests, stopped_at_limit: true };
  }

  // Order the work so the most useful searches run first: the 1st phrase of every
  // category, then the 2nd phrase of every category, and so on. With a small daily
  // budget you get every business type before any extra variations.
  const cities = loc.city ? [loc.city] : loc.state.cities;
  const cats = Object.entries(CATEGORIES).filter(([c]) => !only || only.includes(c));
  const rounds = Math.max(...cats.map(([, q]) => q.length));
  const plan = [];
  let skipped = 0;
  for (let r = 0; r < rounds; r++) for (const c of cities) for (const [category, qs] of cats) {
    if (!qs[r]) continue;
    const text = qs[r].replace('{place}', `${c.name}, ${loc.state.name}`);
    if (isDone(userId, text)) { skipped++; continue; }
    plan.push({ c, category, text });
  }
  if (skipped) console.log(`  Skipping ${skipped} searches already done in the last ${REDO_AFTER_DAYS()} days`);
  if (!plan.length) {
    console.log(`  Everything for ${area} was searched recently. Pick another city, or set GOOGLE_REDO_AFTER_DAYS lower.`);
    return { area, seen, inserted, requests, skipped };
  }
  const catLabel = only?.length ? only.map(c => c.replace(/_/g, ' ')).join(', ') : 'all business types';
  console.log(`  ${plan.length} Google searches to do for ${area} (${catLabel})${limit ? `, ${budget()} left today` : ''}`);

  try {
    for (const { c, category, text } of plan) {
      if (inserted >= maxNew) { quotaReached = true; break; }
      const box = cityBox(c);
      let pageToken, pages = 0, n = 0;
      do {
        if (budget() <= 0) {
          const why = limit && usedToday() >= limit ? `today's limit of ${limit} Google requests` : `the per-search limit of ${maxRun}`;
          console.log(`  Stopped at ${why}. Run the same search again ${limit && usedToday() >= limit ? 'tomorrow' : 'later'} — businesses already found are skipped automatically.`);
          return { area, seen, inserted, with_phone: withPhone, requests, stopped_at_limit: true, remaining_searches: plan.length - plan.findIndex(x => x.text === text) };
        }
        const data = await searchText(text, pageToken, box);
        requests++;
        for (const p of data.places || []) {
          if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') continue;
          seen++; n++;
          const phone = normalizeNG(p.internationalPhoneNumber || p.nationalPhoneNumber);
          if (phone) withPhone++;
          if (inserted >= maxNew) { quotaReached = true; break; }
          const r = upsertBusiness({
            place_id: p.id, name: p.displayName?.text || 'Unknown', category,
            address: p.formattedAddress, phone, whatsapp: isMobileNG(phone) ? phone : null,
            website: p.websiteUri, rating: p.rating, state: loc.state.name, city: c.name,
          }, userId, searchId);
          if (r.inserted) inserted++;
        }
        pageToken = data.nextPageToken;
        pages++;
        await sleep(isDemo() ? 600 : 1500);
      } while (pageToken && pages < maxPages && !quotaReached);
      markDone(userId, text, n);
      console.log(`    ${category.padEnd(15)} "${text}" → ${n}`);
      if (quotaReached) { console.log('  Reached your free lead limit — upgrade to keep adding more.'); break; }
    }
  } catch (e) {
    if (e instanceof QuotaError) {
      console.log('  Google says the daily limit is reached. Run the same search again tomorrow — it carries on where it stopped.');
      return { area, seen, inserted, with_phone: withPhone, requests, stopped_at_limit: true };
    }
    throw e;
  }
  return { area, seen, inserted, with_phone: withPhone, requests, quota_reached: quotaReached };
}

module.exports = { discover, usage };
