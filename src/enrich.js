// Visits each business website (homepage + common contact pages) to find an email address.
const dbx = require('./dbx');

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BAD = /(\.png|\.jpg|\.jpeg|\.gif|\.webp|\.svg|example\.|sentry|wixpress|domain\.com|email\.com|yourname|@2x)/i;
const CONTACT_PATHS = ['', '/contact', '/contact-us', '/contactus', '/about', '/about-us'];
const PREFERRED = ['info', 'contact', 'hello', 'admin', 'enquiries', 'enquiry', 'bookings', 'reservations', 'sales', 'manager'];

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchPage(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal, redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WasteCoreOutreach/1.0; +https://wastecore.com.ng)' },
    });
    if (!res.ok || !(res.headers.get('content-type') || '').includes('text/html')) return '';
    return (await res.text()).slice(0, 500000);
  } catch { return ''; } finally { clearTimeout(t); }
}

function extractEmails(html) {
  const decoded = html
    .replace(/&#64;|&#x40;|\[at\]|\(at\)/gi, '@')
    .replace(/&#46;|\[dot\]|\(dot\)/gi, '.');
  const found = new Set();
  for (const m of decoded.matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase().replace(/^mailto:/, '').replace(/[.,;]+$/, '');
    if (!BAD.test(e) && e.length < 80) found.add(e);
  }
  return [...found];
}

function pickBest(emails, website) {
  if (!emails.length) return null;
  let host = '';
  try { host = new URL(website).hostname.replace(/^www\./, ''); } catch {}
  const score = e => {
    const [local, domain] = e.split('@');
    let s = 0;
    if (host && domain.endsWith(host)) s += 10;
    const i = PREFERRED.indexOf(local);
    if (i >= 0) s += 10 - i * 0.5;
    if (/no-?reply/.test(local)) s -= 50;
    return s;
  };
  return emails.sort((a, b) => score(b) - score(a))[0];
}

async function findEmail(website) {
  let base;
  try { base = new URL(website); } catch { return null; }
  // Social links aren't worth scraping (login walls) — skip them.
  if (/facebook\.com|instagram\.com|linktr\.ee|wa\.me|twitter\.com|x\.com/.test(base.hostname)) return null;
  const all = new Set();
  for (const p of CONTACT_PATHS) {
    const html = await fetchPage(new URL(p, base.origin).href);
    extractEmails(html).forEach(e => all.add(e));
    if (all.size && p !== '') break; // found on a contact page — good enough
    await sleep(500);
  }
  return pickBest([...all], website);
}

async function enrichAll({ userId, limit = 500 } = {}) {
  const rows = await dbx.many(`SELECT id, name, website FROM businesses
    WHERE user_id = ? AND website IS NOT NULL AND email IS NULL AND enriched_at IS NULL LIMIT ?`, [userId, limit]);
  let found = 0;
  for (const b of rows) {
    const email = await findEmail(b.website);
    await dbx.run(`UPDATE businesses SET email = COALESCE(email, ?), enriched_at = datetime('now') WHERE id = ?`, [email, b.id]);
    if (email) found++;
    console.log(`  ${email ? 'found' : '-'} ${b.name}${email ? ' -> ' + email : ''}`);
  }
  return { checked: rows.length, found };
}

module.exports = { enrichAll, extractEmails, pickBest };
