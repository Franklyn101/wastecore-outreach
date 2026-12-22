// Paystack checkout (redirect flow). Needs only PAYSTACK_SECRET_KEY.
const crypto = require('crypto');

const configured = () => !!process.env.PAYSTACK_SECRET_KEY;
const priceKobo = () => Number(process.env.PRO_PRICE_NGN || 5000) * 100;
const proDays = () => Number(process.env.PRO_DAYS || 30);
const currency = () => process.env.PRO_CURRENCY || 'NGN';

async function initTransaction({ email, reference, callbackUrl, metadata }) {
  const res = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, amount: priceKobo(), currency: currency(), reference, callback_url: callbackUrl, metadata }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.status) throw new Error(data.message || `Paystack init failed (${res.status})`);
  return data.data; // { authorization_url, access_code, reference }
}

async function verifyTransaction(reference) {
  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.status) throw new Error(data.message || `Paystack verify failed (${res.status})`);
  return data.data; // { status: 'success'|..., reference, amount, metadata }
}

function validSignature(rawBody, signature) {
  if (!signature || !rawBody) return false;
  const hash = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
  try { return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(String(signature))); } catch { return false; }
}

const newReference = () => 'wc_' + crypto.randomBytes(10).toString('hex');

module.exports = { configured, priceKobo, proDays, currency, initTransaction, verifyTransaction, validSignature, newReference };
