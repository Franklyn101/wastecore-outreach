// Platform email — the app's OWN mailbox, used for system mail (verification,
// password reset, receipts). Separate from each user's sending SMTP.
const nodemailer = require('nodemailer');

function cfg() {
  return {
    host: process.env.PLATFORM_SMTP_HOST,
    port: Number(process.env.PLATFORM_SMTP_PORT || 587),
    user: process.env.PLATFORM_SMTP_USER,
    pass: process.env.PLATFORM_SMTP_PASS,
    from: process.env.PLATFORM_EMAIL_FROM || process.env.PLATFORM_SMTP_USER,
  };
}
const configured = () => { const c = cfg(); return !!(c.host && c.user && c.pass && c.from); };
const brand = () => process.env.PLATFORM_NAME || 'NudgeLab';
const baseUrl = () => (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');

async function sendSystemEmail({ to, subject, text, html }) {
  const c = cfg();
  if (!configured()) throw new Error('Platform email is not configured');
  const t = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.port === 465, auth: { user: c.user, pass: c.pass } });
  return t.sendMail({ from: c.from, to, subject, text, html });
}

// Minimal branded wrapper so system emails look consistent
function layout(title, bodyHtml) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#2b2d31">
    <div style="font-size:20px;font-weight:700;margin:0 0 16px">${brand()}</div>
    <div style="font-size:15px;line-height:1.6">${bodyHtml}</div>
    <div style="color:#9aa0a6;font-size:12px;margin-top:24px">You received this because someone used this address on ${brand()}. If it wasn't you, you can ignore this email.</div>
  </div>`;
}

async function sendVerify(to, link) {
  await sendSystemEmail({
    to, subject: `Confirm your email for ${brand()}`,
    text: `Confirm your email to start using ${brand()}:\n${link}\n\nThis link expires in 48 hours.`,
    html: layout('Confirm your email', `<p>Confirm your email address to start using ${brand()}.</p>
      <p><a href="${link}" style="display:inline-block;background:#ffc93c;color:#2b2d31;font-weight:700;text-decoration:none;padding:11px 18px;border-radius:9px">Confirm email</a></p>
      <p style="color:#6b6e76">Or paste this link: ${link}<br>It expires in 48 hours.</p>`),
  });
}
async function sendReset(to, link) {
  await sendSystemEmail({
    to, subject: `Reset your ${brand()} password`,
    text: `Reset your ${brand()} password:\n${link}\n\nThis link expires in 2 hours. If you didn't ask for this, ignore this email.`,
    html: layout('Reset your password', `<p>We got a request to reset your ${brand()} password.</p>
      <p><a href="${link}" style="display:inline-block;background:#ffc93c;color:#2b2d31;font-weight:700;text-decoration:none;padding:11px 18px;border-radius:9px">Reset password</a></p>
      <p style="color:#6b6e76">Or paste this link: ${link}<br>It expires in 2 hours. If you didn't ask for this, ignore this email.</p>`),
  });
}
async function sendReceipt(to, { amount, currency, days, until, reference }) {
  const amt = `${currency || 'NGN'} ${(amount / 100).toLocaleString()}`;
  await sendSystemEmail({
    to, subject: `Your ${brand()} Pro receipt`,
    text: `Thanks for upgrading to ${brand()} Pro.\nAmount: ${amt}\nPro for ${days} days${until ? `, until ${until}` : ''}.\nReference: ${reference}`,
    html: layout('Payment received', `<p>Thanks for upgrading to <b>${brand()} Pro</b>.</p>
      <table style="font-size:14px;color:#2b2d31"><tr><td style="padding:3px 16px 3px 0;color:#6b6e76">Amount</td><td><b>${amt}</b></td></tr>
      <tr><td style="padding:3px 16px 3px 0;color:#6b6e76">Plan</td><td>Pro — ${days} days${until ? `, until ${until}` : ''}</td></tr>
      <tr><td style="padding:3px 16px 3px 0;color:#6b6e76">Reference</td><td>${reference}</td></tr></table>`),
  });
}

module.exports = { configured, brand, baseUrl, sendSystemEmail, sendVerify, sendReset, sendReceipt };
