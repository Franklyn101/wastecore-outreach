const nodemailer = require('nodemailer');

// ---------- Email (any SMTP: Brevo, Resend, Zoho, Gmail Workspace) ----------
let transporter;
function mailer() {
  if (!transporter) {
    if (!process.env.SMTP_HOST) throw new Error('SMTP_HOST is not set in .env');
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

async function sendEmail({ to, subject, text, html, unsubUrl }) {
  const info = await mailer().sendMail({
    from: process.env.EMAIL_FROM,          // e.g. "WasteCore <hello@mail.wastecore.com.ng>"
    replyTo: process.env.EMAIL_REPLY_TO || undefined,
    to, subject, text, html,
    headers: {
      'List-Unsubscribe': `<${unsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  });
  return info.messageId;
}

// ---------- WhatsApp (official Meta WhatsApp Cloud API) ----------
// https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-message-templates
async function sendWhatsApp({ to, params }) {
  const { WA_PHONE_NUMBER_ID, WA_TOKEN, WA_TEMPLATE_NAME, WA_TEMPLATE_LANG = 'en' } = process.env;
  if (!WA_PHONE_NUMBER_ID || !WA_TOKEN || !WA_TEMPLATE_NAME) throw new Error('WhatsApp settings missing in .env');
  const res = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: to.replace('+', ''),
      type: 'template',
      template: {
        name: WA_TEMPLATE_NAME,
        language: { code: WA_TEMPLATE_LANG },
        components: [{ type: 'body', parameters: params.map(t => ({ type: 'text', text: String(t) })) }],
      },
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `WhatsApp HTTP ${res.status}`);
  return data.messages?.[0]?.id;
}

// ---------- SMS (Termii — Nigerian gateway) ----------
// https://developers.termii.com/messaging-api
async function sendSms({ to, text }) {
  const { TERMII_API_KEY, TERMII_SENDER_ID, TERMII_CHANNEL = 'generic' } = process.env;
  if (!TERMII_API_KEY || !TERMII_SENDER_ID) throw new Error('Termii settings missing in .env');
  // Your base URL is shown on the Termii dashboard; override with TERMII_BASE_URL if different.
  const base = process.env.TERMII_BASE_URL || 'https://api.ng.termii.com';
  const res = await fetch(`${base}/api/sms/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: TERMII_API_KEY,
      to: to.replace('+', ''),
      from: TERMII_SENDER_ID,
      sms: text,
      type: 'plain',
      channel: TERMII_CHANNEL,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.code && data.code !== 'ok')) throw new Error(data.message || `Termii HTTP ${res.status}`);
  return data.message_id;
}

module.exports = { sendEmail, sendWhatsApp, sendSms };
