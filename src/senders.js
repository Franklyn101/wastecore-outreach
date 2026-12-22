const nodemailer = require('nodemailer');

// Email through each user's own SMTP (Brevo, Zoho, Gmail app password, Outlook, etc.).
// A fresh transport per send keeps users isolated and avoids stale pooled connections.
function makeTransport(cfg) {
  if (!cfg?.smtp_host || !cfg?.smtp_user || !cfg?.smtp_pass) {
    throw new Error('Email is not set up yet — add your SMTP details on the Settings page');
  }
  const port = Number(cfg.smtp_port || 587);
  return nodemailer.createTransport({
    host: cfg.smtp_host,
    port,
    secure: port === 465,
    auth: { user: cfg.smtp_user, pass: cfg.smtp_pass },
  });
}

async function verifySmtp(cfg) {
  const t = makeTransport(cfg);
  await t.verify();
  return true;
}

async function sendEmail(cfg, { to, subject, text, html, unsubUrl }) {
  const from = cfg.email_from || cfg.smtp_user;
  const info = await makeTransport(cfg).sendMail({
    from,
    replyTo: cfg.reply_to || undefined,
    to, subject, text, html,
    headers: unsubUrl ? {
      'List-Unsubscribe': `<${unsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    } : {},
  });
  return info.messageId;
}

module.exports = { sendEmail, verifySmtp };
