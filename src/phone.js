// Normalise Nigerian phone numbers to E.164 (+234XXXXXXXXXX).
function normalizeNG(raw) {
  if (!raw) return null;
  let d = String(raw).replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('234')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length !== 10) return null;
  return '+234' + d;
}

// Nigerian mobile numbers start 70x, 80x, 81x, 90x, 91x after the country code.
// Landlines (e.g. 0803.. is mobile, 089.. / 084.. are landlines) can't get WhatsApp or SMS reliably.
function isMobileNG(e164) {
  return !!e164 && /^\+234(70|71|80|81|90|91)\d{8}$/.test(e164);
}

// General international cleaner for worldwide search results.
// Keeps a leading + and digits; returns null if it clearly isn't a phone number.
function cleanPhone(raw) {
  if (!raw) return null;
  const first = String(raw).split(/[;,/]/)[0];
  let d = first.replace(/[^\d+]/g, '');
  if (d.indexOf('+') > 0) d = d.replace(/\+/g, '');     // '+' only valid at start
  const digits = d.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return d;
}

module.exports = { normalizeNG, isMobileNG, cleanPhone };
