// Finds businesses with the Google Places API (New) — Text Search.
// Docs: https://developers.google.com/maps/documentation/places/web-service/text-search
const { upsertBusiness } = require('./db');
const { normalizeNG, isMobileNG } = require('./phone');
const CATEGORIES = require('./categories');
const { resolveLocation, cityBox } = require('./locations');

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.nationalPhoneNumber',
  'places.internationalPhoneNumber', 'places.websiteUri', 'places.rating', 'places.businessStatus',
  'nextPageToken',
].join(',');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function searchText(query, pageToken, box) {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set in .env');
  const body = { textQuery: query, pageSize: 20, regionCode: 'NG' };
  if (box) body.locationRestriction = { rectangle: { low: { latitude: box.south, longitude: box.west }, high: { latitude: box.north, longitude: box.east } } };
  if (pageToken) body.pageToken = pageToken;
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Places API ${res.status}: ${await res.text()}`);
  return res.json();
}

async function discover({ only, state, city } = {}) {
  const loc = resolveLocation({ state, city });
  // Safety cap so one click can't use up Google's free monthly allowance (e.g. "whole state" of Lagos).
  const maxRequests = Number(process.env.GOOGLE_MAX_REQUESTS_PER_RUN || 300);
  let requests = 0;
  // Whole state = search each of its listed cities in turn
  const cities = loc.city ? [loc.city] : loc.state.cities;
  let inserted = 0, seen = 0;
  for (const c of cities) {
    const box = cityBox(c);
    console.log(`  — ${c.name}, ${loc.state.name}`);
    for (const [category, queries] of Object.entries(CATEGORIES)) {
      if (only && !only.includes(category)) continue;
      for (const q of queries) {
        const text = q.replace('{place}', `${c.name}, ${loc.state.name}`);
        let pageToken, pages = 0;
        do {
          if (requests >= maxRequests) {
            console.log(`  Stopped at the safety limit of ${maxRequests} Google requests (GOOGLE_MAX_REQUESTS_PER_RUN). Run again tomorrow or pick a single city.`);
            return { area: loc.city ? `${loc.city.name}, ${loc.state.name}` : loc.state.name, seen, inserted, requests, stopped_at_limit: true };
          }
          const data = await searchText(text, pageToken, box);
          requests++;
          for (const p of data.places || []) {
            if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') continue;
            seen++;
            const phone = normalizeNG(p.internationalPhoneNumber || p.nationalPhoneNumber);
            const r = upsertBusiness({
              place_id: p.id, name: p.displayName?.text || 'Unknown', category,
              address: p.formattedAddress, phone, whatsapp: isMobileNG(phone) ? phone : null,
              website: p.websiteUri, rating: p.rating, state: loc.state.name, city: c.name,
            });
            if (r.inserted) inserted++;
          }
          pageToken = data.nextPageToken;
          pages++;
          await sleep(1500);
        } while (pageToken && pages < 3);
        console.log(`    ${category.padEnd(15)} "${text}" done`);
      }
    }
  }
  return { area: loc.city ? `${loc.city.name}, ${loc.state.name}` : `${loc.state.name} (${cities.length} cities)`, seen, inserted, requests };
}

module.exports = { discover };
