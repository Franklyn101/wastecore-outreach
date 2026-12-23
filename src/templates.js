// Renders each user's own message templates. Placeholders:
//   {{name}} business name   {{city}} {{state}}   {{sender_name}}   {{contact}}   {{website}}   {{offer}}
const { DEFAULT_SUBJECT, DEFAULT_BODY, DEFAULT_FOLLOW_SUBJECT, DEFAULT_FOLLOW_BODY } = require('./db');

const fill = (s, v) => String(s || '').replace(/\{\{(\w+)\}\}/g, (_, k) => (v[k] ?? ''));

function vars(business, settings) {
  return {
    name: business.name,
    city: business.city || business.state || 'your area',
    state: business.state || '',
    sender_name: settings.sender_name || '',
    contact: settings.contact || '',
    website: settings.website || '',
    offer: settings.offer || '',
    booking: settings.booking_url || '',
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function email(business, settings, { step = 1, unsubUrl, clickUrl, pixelUrl, aiLine = '' }) {
  const v = { ...vars(business, settings), ai: aiLine || '' };
  const subjTpl = step === 2 ? (settings.follow_subject_tpl || DEFAULT_FOLLOW_SUBJECT) : (settings.subject_tpl || DEFAULT_SUBJECT);
  let bodyTpl = step === 2 ? (settings.follow_body_tpl || DEFAULT_FOLLOW_BODY) : (settings.body_tpl || DEFAULT_BODY);
  // If an AI opener was generated but the template has no {{ai}} slot, prepend it.
  if (aiLine && !/\{\{ai\}\}/.test(bodyTpl)) bodyTpl = '{{ai}}\n\n' + bodyTpl;
  const subject = fill(subjTpl, v);
  const clean = fill(bodyTpl, v).replace(/\n{3,}/g, '\n\n').trim();

  const text = clean + `\n\n—\nDon't want to hear from us? Unsubscribe: ${unsubUrl}`;
  const ctaUrl = v.booking ? v.booking : (clickUrl && v.website ? clickUrl : '');
  const ctaLabel = v.booking ? 'Book a quick call' : 'Learn more';
  const cta = ctaUrl
    ? `<p><a href="${ctaUrl}" style="display:inline-block;background:#ffc93c;color:#2b2d31;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold">${ctaLabel}</a></p>` : '';
  const pixel = pixelUrl ? `<img src="${pixelUrl}" width="1" height="1" alt="" style="display:block;width:1px;height:1px">` : '';
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#222">'
    + escapeHtml(clean).replace(/\n/g, '<br>') + cta
    + `<br><span style="font-size:12px;color:#888">Don't want to hear from us? <a href="${unsubUrl}">Unsubscribe</a></span>${pixel}</div>`;
  return { subject, text, html };
}

// Live preview for the settings page (no tracking/unsubscribe wrapping)
function preview(settings, step = 1) {
  const sample = { name: 'Sample Business', city: 'Yenagoa', state: 'Bayelsa' };
  const v = vars(sample, settings);
  const subjTpl = step === 2 ? (settings.follow_subject_tpl || DEFAULT_FOLLOW_SUBJECT) : (settings.subject_tpl || DEFAULT_SUBJECT);
  const bodyTpl = step === 2 ? (settings.follow_body_tpl || DEFAULT_FOLLOW_BODY) : (settings.body_tpl || DEFAULT_BODY);
  return { subject: fill(subjTpl, v), text: fill(bodyTpl, v).trim() };
}

module.exports = { email, preview };
