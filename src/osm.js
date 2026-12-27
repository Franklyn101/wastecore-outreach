// Finds businesses anywhere in Nigeria from OpenStreetMap via the free Overpass API.
// No API key, no account, no card. Coverage is thinner than Google, so combine
// with your own CSV imports for best results.
const { upsertBusiness } = require('./db');
const { normalizeNG, isMobileNG, cleanPhone } = require('./phone');
const { resolveLocation } = require('./locations');
const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// category -> OSM tag filters  (key, regex of values)
const MAP = {
  hotel: [['tourism', 'hotel|guest_house|motel|hostel|apartment|resort']],
  restaurant: [['amenity', 'restaurant|fast_food|cafe|bar|pub|food_court|ice_cream|biergarten']],
  event_centre: [['amenity', 'events_venue|conference_centre|community_centre|exhibition_centre'], ['leisure', 'event_venue']],
  government: [['office', 'government|administrative'], ['amenity', 'townhall|courthouse'], ['government', '.+']],
  school: [['amenity', 'school|university|college|kindergarten']],
  health: [['amenity', 'hospital|clinic|pharmacy|doctors|dentist'], ['healthcare', '.+']],
  office: [['office', 'company|ngo|insurance|estate_agent|lawyer|accountant|it|telecommunication|financial|energy|association'], ['amenity', 'bank|bureau_de_change']],
  retail: [['shop', 'supermarket|mall|department_store|convenience|wholesale|general|electronics|clothes|furniture|hardware|mobile_phone'], ['amenity', 'marketplace']],
  small_business: [['shop', 'hairdresser|beauty|bakery|car_repair|car|tailor|laundry|dry_cleaning|butcher|cosmetics|shoes|tyres|printing|copyshop'], ['amenity', 'fuel|car_wash']],
  religious: [['amenity', 'place_of_worship']],
  estate: [['building', 'apartments|residential'], ['landuse', 'residential']],
};

// scope: { city } → circle around the city centre; otherwise the whole state's official boundary
function buildQuery(categories, { state, city }) {
  const where = city ? `(around:${city.r * 1000},${city.lat},${city.lon})` : '(area.s)';
  const parts = [];
  for (const cat of categories) {
    for (const [k, v] of MAP[cat] || []) parts.push(`nwr["name"]["${k}"~"^(${v})$"]${where};`);
  }
  const areaLine = city ? '' : `area["ISO3166-2"="${state.iso}"]->.s;`;
  return `[out:json][timeout:180];${areaLine}(${parts.join('')});out center tags;`;
}

// Worldwide: search inside a geocoded bounding box
function buildQueryBox(categories, box) {
  const where = `(${box.south},${box.west},${box.north},${box.east})`;
  const parts = [];
  for (const cat of categories) for (const [k, v] of MAP[cat] || []) parts.push(`nwr["name"]["${k}"~"^(${v})$"]${where};`);
  return `[out:json][timeout:120];(${parts.join('')});out center tags;`;
}

function categorize(tags) {
  for (const [cat, rules] of Object.entries(MAP)) {
    for (const [k, v] of rules) if (tags[k] && new RegExp(`^(${v})$`).test(tags[k])) return cat;
  }
  return 'small_business';
}

function address(t, fallbackCity) {
  const parts = [t['addr:housenumber'], t['addr:street'], t['addr:suburb'] || t['addr:neighbourhood'], t['addr:city'] || fallbackCity];
  return t['addr:full'] || parts.filter(Boolean).join(', ');
}

function firstPhone(t, intl) {
  const raw = t.phone || t['contact:phone'] || t['contact:mobile'] || t.mobile || t['contact:whatsapp'] || '';
  if (intl) return cleanPhone(raw);
  for (const p of raw.split(/[;,/]/)) { const n = normalizeNG(p); if (n) return n; }  // Nigeria: normalise to +234
  return null;
}

function toBusiness(el, loc = {}) {
  const t = el.tags || {};
  const intl = loc.cc && loc.cc !== 'NG';
  const phone = firstPhone(t, intl);
  const email = (t.email || t['contact:email'] || '').split(/[;,\s]/)[0].toLowerCase() || null;
  return {
    place_id: `osm:${el.type}/${el.id}`,
    name: t.name,
    category: categorize(t),
    address: address(t, loc.city),
    state: loc.state || null,
    city: loc.city || t['addr:city'] || null,
    phone,
    whatsapp: !intl && isMobileNG(phone) ? phone : null,
    website: t.website || t['contact:website'] || t.url || null,
    email: email && email.includes('@') ? email : null,
    rating: null,
  };
}

async function fetchOverpass(query) {
  let lastErr;
  for (const url of SERVERS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'WasteCoreOutreach/1.0 (wastecore.com.ng)' },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(150000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      console.log(`  ${new URL(url).host} failed (${e.message}), trying next server…`);
    }
  }
  throw new Error('All OpenStreetMap servers failed: ' + lastErr?.message);
}

async function discoverOSM({ only, state, city, userId, searchId, maxNew = Infinity, box, storeState, storeCity, cc } = {}) {
  // Worldwide path: a geocoded bounding box (any country)
  if (box) {
    const cats = only?.length ? only : Object.keys(MAP);
    const catLabel = only?.length ? only.map(c => c.replace(/_/g, ' ')).join(', ') : 'all business types';
    console.log(`  Searching OpenStreetMap in ${storeCity || 'that area'}${storeState ? ', ' + storeState : ''} for: ${catLabel}`);
    const data = await fetchOverpass(buildQueryBox(cats, box));
    let found = 0, inserted = 0, withPhone = 0, withEmail = 0, quotaReached = false;
    for (const el of data.elements || []) {
      if (!el.tags?.name) continue;
      const b = toBusiness(el, { state: storeState, city: storeCity, cc });
      if (only?.length && !only.includes(b.category)) continue;
      if (inserted >= maxNew) { quotaReached = true; break; }
      const r = await upsertBusiness(b, userId, searchId);
      found++; if (r.inserted) inserted++; if (b.phone) withPhone++; if (b.email) withEmail++;
    }
    if (quotaReached) console.log('  Reached your free lead limit — upgrade to keep adding more.');
    return { area: [storeCity, storeState].filter(Boolean).join(', '), found, inserted, with_phone: withPhone, with_email: withEmail, quota_reached: quotaReached };
  }
  const loc = resolveLocation({ state, city });
  const cats = only?.length ? only : Object.keys(MAP);
  const where = loc.city ? `${loc.city.name}, ${loc.state.name}` : `all of ${loc.state.name} State`;
  const catLabel = only?.length ? only.map(c => c.replace(/_/g, ' ')).join(', ') : 'all business types';
  console.log(`  Searching OpenStreetMap in ${where} for: ${catLabel}`);
  const batches = loc.city ? [cats] : cats.map(c => [c]);
  let found = 0, inserted = 0, withPhone = 0, withEmail = 0, quotaReached = false;
  for (const batch of batches) {
    if (quotaReached) break;
    const data = await fetchOverpass(buildQuery(batch, loc));
    let n = 0;
    for (const el of data.elements || []) {
      if (!el.tags?.name) continue;
      const b = toBusiness(el, { state: loc.state.name, city: loc.city?.name });
      if (only?.length && !only.includes(b.category)) continue;
      if (inserted >= maxNew) { quotaReached = true; break; }
      const r = await upsertBusiness(b, userId, searchId);
      found++; n++;
      if (r.inserted) inserted++;
      if (b.phone) withPhone++;
      if (b.email) withEmail++;
    }
    if (batches.length > 1) {
      console.log(`  ${batch[0].padEnd(15)} ${n} found`);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  if (!loc.city && found === 0 && !quotaReached) {
    console.log('  State boundary returned nothing — searching its main cities instead');
    for (const c of loc.state.cities) {
      if (inserted >= maxNew) { quotaReached = true; break; }
      const r = await discoverOSM({ only, state: loc.state.name, city: c.name, userId, searchId, maxNew: maxNew - inserted });
      found += r.found; inserted += r.inserted; withPhone += r.with_phone; withEmail += r.with_email;
      if (r.quota_reached) quotaReached = true;
    }
  }
  if (quotaReached) console.log('  Reached your free lead limit — upgrade to keep adding more.');
  return { area: where, found, inserted, with_phone: withPhone, with_email: withEmail, quota_reached: quotaReached };
}

module.exports = { discoverOSM, toBusiness, buildQuery, categorize };
