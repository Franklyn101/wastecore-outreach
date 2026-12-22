// Nigerian states (+ FCT) with their ISO code and main cities.
// lat/lon are city centres; r = search radius in km around that centre.
// Add more cities freely — they appear in the dashboard automatically.
const STATES = [
  { code: 'AB', name: 'Abia', cities: [['Umuahia', 5.525, 7.494], ['Aba', 5.107, 7.367]] },
  { code: 'AD', name: 'Adamawa', cities: [['Yola', 9.204, 12.495], ['Mubi', 10.268, 13.264]] },
  { code: 'AK', name: 'Akwa Ibom', cities: [['Uyo', 5.038, 7.913], ['Eket', 4.642, 7.924], ['Ikot Ekpene', 5.181, 7.715]] },
  { code: 'AN', name: 'Anambra', cities: [['Awka', 6.210, 7.074], ['Onitsha', 6.145, 6.789], ['Nnewi', 6.018, 6.917]] },
  { code: 'BA', name: 'Bauchi', cities: [['Bauchi', 10.316, 9.844], ['Azare', 11.676, 10.191]] },
  { code: 'BY', name: 'Bayelsa', cities: [['Yenagoa', 4.927, 6.268, 12], ['Amassoma', 4.970, 6.110, 5], ['Brass', 4.315, 6.241, 5]] },
  { code: 'BE', name: 'Benue', cities: [['Makurdi', 7.732, 8.539], ['Gboko', 7.325, 9.005], ['Otukpo', 7.190, 8.130]] },
  { code: 'BO', name: 'Borno', cities: [['Maiduguri', 11.831, 13.151]] },
  { code: 'CR', name: 'Cross River', cities: [['Calabar', 4.976, 8.342], ['Ogoja', 6.655, 8.799]] },
  { code: 'DE', name: 'Delta', cities: [['Asaba', 6.198, 6.732], ['Warri', 5.517, 5.750], ['Sapele', 5.894, 5.677], ['Ughelli', 5.500, 5.993]] },
  { code: 'EB', name: 'Ebonyi', cities: [['Abakaliki', 6.325, 8.114], ['Afikpo', 5.893, 7.935]] },
  { code: 'ED', name: 'Edo', cities: [['Benin City', 6.335, 5.604, 15], ['Auchi', 7.068, 6.264], ['Ekpoma', 6.743, 6.140]] },
  { code: 'EK', name: 'Ekiti', cities: [['Ado-Ekiti', 7.621, 5.221], ['Ikere-Ekiti', 7.497, 5.232]] },
  { code: 'EN', name: 'Enugu', cities: [['Enugu', 6.458, 7.546], ['Nsukka', 6.857, 7.396]] },
  { code: 'FC', name: 'FCT Abuja', cities: [['Abuja Central', 9.058, 7.495, 10], ['Gwarinpa', 9.104, 7.405, 5], ['Kubwa', 9.155, 7.322, 6], ['Lugbe', 8.977, 7.378, 6], ['Gwagwalada', 8.943, 7.085, 6]] },
  { code: 'GO', name: 'Gombe', cities: [['Gombe', 10.290, 11.167]] },
  { code: 'IM', name: 'Imo', cities: [['Owerri', 5.484, 7.033], ['Orlu', 5.796, 7.035], ['Okigwe', 5.829, 7.351]] },
  { code: 'JI', name: 'Jigawa', cities: [['Dutse', 11.756, 9.339], ['Hadejia', 12.453, 10.041]] },
  { code: 'KD', name: 'Kaduna', cities: [['Kaduna', 10.511, 7.417, 12], ['Zaria', 11.086, 7.720]] },
  { code: 'KN', name: 'Kano', cities: [['Kano', 12.002, 8.592, 14]] },
  { code: 'KT', name: 'Katsina', cities: [['Katsina', 12.991, 7.602], ['Funtua', 11.523, 7.312]] },
  { code: 'KE', name: 'Kebbi', cities: [['Birnin Kebbi', 12.454, 4.198]] },
  { code: 'KO', name: 'Kogi', cities: [['Lokoja', 7.802, 6.733], ['Okene', 7.551, 6.236], ['Anyigba', 7.493, 7.173]] },
  { code: 'KW', name: 'Kwara', cities: [['Ilorin', 8.497, 4.542, 12], ['Offa', 8.149, 4.720]] },
  { code: 'LA', name: 'Lagos', cities: [
    ['Ikeja', 6.602, 3.352, 5], ['Lekki', 6.470, 3.585, 7], ['Victoria Island', 6.428, 3.422, 3], ['Lagos Island', 6.454, 3.395, 3],
    ['Ikoyi', 6.452, 3.436, 3], ['Surulere', 6.497, 3.354, 4], ['Yaba', 6.509, 3.378, 3], ['Ikorodu', 6.619, 3.511, 6],
    ['Festac / Amuwo', 6.466, 3.283, 5], ['Ajah', 6.468, 3.570, 4], ['Ikotun / Egbeda', 6.565, 3.270, 5], ['Badagry', 6.416, 2.881, 5]] },
  { code: 'NA', name: 'Nasarawa', cities: [['Lafia', 8.494, 8.515], ['Keffi', 8.849, 7.874], ['Karu / Mararaba', 9.004, 7.588, 6]] },
  { code: 'NI', name: 'Niger', cities: [['Minna', 9.614, 6.557], ['Suleja', 9.181, 7.179], ['Bida', 9.083, 6.010]] },
  { code: 'OG', name: 'Ogun', cities: [['Abeokuta', 7.148, 3.362], ['Ota', 6.680, 3.236], ['Ijebu-Ode', 6.819, 3.917], ['Sagamu', 6.837, 3.647]] },
  { code: 'ON', name: 'Ondo', cities: [['Akure', 7.257, 5.206], ['Ondo', 7.093, 4.835], ['Owo', 7.196, 5.587]] },
  { code: 'OS', name: 'Osun', cities: [['Osogbo', 7.783, 4.542], ['Ile-Ife', 7.482, 4.560], ['Ilesa', 7.617, 4.741]] },
  { code: 'OY', name: 'Oyo', cities: [['Ibadan', 7.378, 3.947, 15], ['Ogbomoso', 8.134, 4.240], ['Oyo', 7.853, 3.931]] },
  { code: 'PL', name: 'Plateau', cities: [['Jos', 9.897, 8.858, 12]] },
  { code: 'RI', name: 'Rivers', cities: [['Port Harcourt', 4.816, 7.050, 14], ['Obio-Akpor', 4.870, 6.980, 6], ['Bonny', 4.450, 7.167, 4]] },
  { code: 'SO', name: 'Sokoto', cities: [['Sokoto', 13.006, 5.248]] },
  { code: 'TA', name: 'Taraba', cities: [['Jalingo', 8.883, 11.367]] },
  { code: 'YO', name: 'Yobe', cities: [['Damaturu', 11.747, 11.961], ['Potiskum', 11.709, 11.069]] },
  { code: 'ZA', name: 'Zamfara', cities: [['Gusau', 12.163, 6.661]] },
].map(s => ({
  ...s,
  iso: 'NG-' + s.code,
  cities: s.cities.map(([name, lat, lon, r = 8]) => ({ name, lat, lon, r })),
}));

const byName = Object.fromEntries(STATES.map(s => [s.name.toLowerCase(), s]));

function findState(nameOrCode) {
  if (!nameOrCode) return null;
  const k = String(nameOrCode).trim().toLowerCase().replace(/ state$/, '');
  return byName[k] || STATES.find(s => s.code.toLowerCase() === k || s.iso.toLowerCase() === k)
    || STATES.find(s => s.name.toLowerCase().startsWith(k)) || null;
}

function findCity(state, cityName) {
  if (!state || !cityName) return null;
  const k = String(cityName).trim().toLowerCase();
  return state.cities.find(c => c.name.toLowerCase() === k) || null;
}

// Bounding box (south, west, north, east) around a city
function cityBox(c) {
  const dLat = c.r / 111;
  const dLon = c.r / (111 * Math.cos(c.lat * Math.PI / 180));
  return { south: c.lat - dLat, west: c.lon - dLon, north: c.lat + dLat, east: c.lon + dLon };
}

// Resolve { state, city } from user input. city may be empty/"all" = whole state.
function resolveLocation({ state, city } = {}) {
  const s = findState(state || process.env.DEFAULT_STATE || 'Bayelsa');
  if (!s) throw new Error(`Unknown state "${state}". Use one of: ${STATES.map(x => x.name).join(', ')}`);
  if (!city || /^(all|whole|\*)$/i.test(city)) return { state: s, city: null };
  const c = findCity(s, city);
  if (!c) throw new Error(`Unknown city "${city}" in ${s.name}. Options: ${s.cities.map(x => x.name).join(', ')} (or leave blank for the whole state)`);
  return { state: s, city: c };
}

// ---- Geocode any place in the world (free, no key) via OpenStreetMap Nominatim ----
const geoCache = new Map();
async function geocode(query) {
  const q = String(query || '').trim();
  if (!q) return null;
  if (geoCache.has(q.toLowerCase())) return geoCache.get(q.toLowerCase());
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'OutreachTool/1.0 (contact via app)' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Geocoder error ${res.status}`);
  const arr = await res.json();
  if (!arr.length) { geoCache.set(q.toLowerCase(), null); return null; }
  const r = arr[0];
  const bb = r.boundingbox.map(Number); // [south, north, west, east]
  const country = r.address?.country || (r.display_name || '').split(',').pop().trim();
  const result = {
    name: (r.display_name || q).split(',')[0].trim(),
    display: r.display_name || q,
    lat: Number(r.lat), lon: Number(r.lon),
    box: { south: bb[0], north: bb[1], west: bb[2], east: bb[3] },
    cc: (r.address?.country_code || '').toUpperCase() || null,
    country,
  };
  geoCache.set(q.toLowerCase(), result);
  return result;
}

module.exports = { STATES, findState, findCity, cityBox, resolveLocation, geocode };
