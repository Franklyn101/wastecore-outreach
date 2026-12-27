const fs = require('fs');
const { upsertBusiness } = require('./db');
const dbx = require('./dbx');
const { normalizeNG, isMobileNG } = require('./phone');

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

// Columns (header row, any order): name, category, phone, email, website, address, state, city
const { findState } = require('./locations');
function importCsv(file) {
  return importCsvText(fs.readFileSync(file, 'utf8'));
}

async function importCsvText(text, { state, city, userId, searchId, maxNew = Infinity } = {}) {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!header) throw new Error('CSV is empty');
  const idx = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
  if (idx.name === undefined) throw new Error('CSV needs at least a "name" column');
  let inserted = 0, quotaReached = false;
  for (const r of rows) {
    if (inserted >= maxNew) { quotaReached = true; break; }
    const get = k => (idx[k] !== undefined ? r[idx[k]]?.trim() : '') || null;
    const phone = normalizeNG(get('phone'));
    const res = await upsertBusiness({
      name: get('name'), category: get('category') || 'small_business', phone,
      whatsapp: isMobileNG(phone) ? phone : null, email: get('email')?.toLowerCase(),
      website: get('website'), address: get('address'),
      state: findState(get('state'))?.name || state || null,
      city: get('city') || city || null,
    }, userId, searchId);
    if (res.inserted) inserted++;
  }
  return { rows: rows.length, inserted, quota_reached: quotaReached };
}

async function exportCsv(userId, { search, state, city } = {}) {
  const cols = ['id', 'name', 'category', 'state', 'city', 'phone', 'whatsapp', 'email', 'website', 'address', 'rating', 'status', 'opted_out', 'notes'];
  const esc = v => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const where = ['user_id = ?'], args = [userId];
  if (search) { where.push('id IN (SELECT business_id FROM search_results WHERE search_id = ?)'); args.push(Number(search)); }
  if (state) { where.push('state = ?'); args.push(state); }
  if (city) { where.push('city = ?'); args.push(city); }
  const rows = await dbx.many(`SELECT ${cols.join(',')} FROM businesses WHERE ${where.join(' AND ')} ORDER BY state, city, category, name`, args);
  return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n');
}

module.exports = { importCsv, importCsvText, exportCsv, parseCsv };
