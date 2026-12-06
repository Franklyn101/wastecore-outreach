// Finds businesses with the Google Places API (New) — Text Search.
// Docs: https://developers.google.com/maps/documentation/places/web-service/text-search
const { upsertBusiness } = require('./db');
const { normalizeNG, isMobileNG } = require('./phone');
const CATEGORIES = require('./categories');

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.nationalPhoneNumber',
  'places.internationalPhoneNumber', 'places.websiteUri', 'places.rating', 'places.businessStatus',
  'nextPageToken',
].join(',');

// Rough box around Yenagoa so results stay in the city.
const YENAGOA_BOX = {
  rectangle: {
    low: { latitude: 4.86, longitude: 6.18 },
    high: { latitude: 5.05, longitude: 6.40 },
  },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function searchText(query, pageToken) {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set in .env');
  const body = { textQuery: query, pageSize: 20, locationRestriction: YENAGOA_BOX, regionCode: 'NG' };
  if (pageToken) body.pageToken = pageToken;
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Places API ${res.status}: ${await res.text()}`);
  return res.json();
}

async function discover({ only } = {}) {
  let inserted = 0, seen = 0;
  for (const [category, queries] of Object.entries(CATEGORIES)) {
    if (only && !only.includes(category)) continue;
    for (const q of queries) {
      let pageToken, pages = 0;
      do {
        const data = await searchText(q, pageToken);
        for (const p of data.places || []) {
          if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') continue;
          seen++;
          const phone = normalizeNG(p.internationalPhoneNumber || p.nationalPhoneNumber);
          const r = upsertBusiness({
            place_id: p.id,
            name: p.displayName?.text || 'Unknown',
            category,
            address: p.formattedAddress,
            phone,
            whatsapp: isMobileNG(phone) ? phone : null,
            website: p.websiteUri,
            rating: p.rating,
          });
          if (r.inserted) inserted++;
        }
        pageToken = data.nextPageToken;
        pages++;
        await sleep(1500);
      } while (pageToken && pages < 3); // max 60 results per query
      console.log(`  ${category.padEnd(15)} "${q}" done`);
    }
  }
  return { seen, inserted };
}

module.exports = { discover };
