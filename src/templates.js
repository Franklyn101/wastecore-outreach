// Message copy for the Monthly Business Plan offer.
// Placeholders: {{name}} business name, {{city}} the business's city (or state), {{contact_phone}}, {{website}}, {{sender_name}}, {{plan_price}}
// Each category can override the "hook" line; everything else is shared.

const HOOKS = {
  hotel: 'Guests notice overflowing bins before they notice anything else. We keep your hotel clean with scheduled pickups.',
  restaurant: 'Food waste left overnight brings smell, flies and inspectors. We collect on a fixed schedule so your kitchen stays clean.',
  event_centre: 'After every event comes the clean-up. We clear your event waste quickly, so the hall is ready for the next booking.',
  government: 'We help public offices in {{city}} keep their premises clean with reliable, documented waste collection.',
  school: 'A clean campus is a healthy campus. We provide scheduled waste collection for schools across {{city}}.',
  health: 'Clinics and pharmacies need dependable general-waste collection. We pick up on schedule, every time.',
  office: 'Keep your office and compound clean without chasing anyone — we come on a fixed schedule.',
  retail: 'Shops and supermarkets produce waste every day. We take it away on a fixed schedule so your store stays presentable.',
  small_business: 'Small business, big impression. We handle your waste so you can focus on your customers.',
  religious: 'We help churches and mosques keep their grounds clean after every service.',
  estate: 'We provide scheduled waste collection for estates and apartment blocks — no more piles at the gate.',
  default: 'We provide reliable, scheduled waste collection for businesses across {{city}}.',
};

const fill = (s, v) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k] ?? '');

function vars(business) {
  const v = {
    name: business.name,
    city: business.city || business.state || 'your area',
    contact_phone: process.env.CONTACT_PHONE || '',
    website: process.env.WEBSITE || 'wastecore.com.ng',
    sender_name: process.env.SENDER_NAME || 'WasteCore',
    plan_price: process.env.PLAN_PRICE || '',
  };
  v.hook = fill(HOOKS[business.category] || HOOKS.default, v);
  return v;
}

function email(business, { step = 1, unsubUrl, clickUrl, pixelUrl }) {
  const v = vars(business);
  const priceLine = v.plan_price ? `Plans start from ${v.plan_price} per month.` : '';
  const subject = step === 1
    ? fill('Waste collection for {{name}}', v)
    : fill('Re: Waste collection for {{name}}', v);
  const body = step === 1 ? `Hello {{name}} team,

{{hook}}

WasteCore's Monthly Business Plan gives you:
• Scheduled pickups on the days that suit you
• Waste bags supplied
• One fixed monthly fee, with no extra charges per trip
• A dedicated contact on WhatsApp for extra or urgent pickups

${priceLine}

Would you like us to visit and recommend the right plan for {{name}}? Just reply to this email or call/WhatsApp {{contact_phone}}.

Best regards,
{{sender_name}}
WasteCore — {{website}}` : `Hello {{name}} team,

Following up on my last message about WasteCore's Monthly Business Plan for waste collection in {{city}}.

If waste pickup is something you'd like sorted, reply "yes" and we'll arrange a free site visit at a time that suits you.

Best regards,
{{sender_name}}
WasteCore — {{website}} — {{contact_phone}}`;

  const clean = fill(body, v).replace(/\n{3,}/g, '\n\n');
  const text = clean + `\n\n—\nDon't want to hear from us? Unsubscribe: ${unsubUrl}`;
  // Tracked button: clicks go through /c/<token> then on to your website.
  const cta = clickUrl
    ? `<p><a href="${clickUrl}" style="display:inline-block;background:#1f7a3f;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">See our business plans</a></p>`
    : '';
  // Invisible 1x1 image: loads when the email is opened with images on.
  const pixel = pixelUrl ? `<img src="${pixelUrl}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : '';
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#222">'
    + escapeHtml(clean).replace(/\n/g, '<br>')
    + cta
    + `<br><span style="font-size:12px;color:#888">Don't want to hear from us? <a href="${unsubUrl}">Unsubscribe</a></span>${pixel}</div>`;
  return { subject, text, html };
}

function sms(business, { clickUrl } = {}) {
  const v = vars(business);
  // A tracked short link is the only way to know an SMS got attention (SMS has no "opened" signal).
  const link = clickUrl ? ` Plans: ${clickUrl}` : '';
  return fill('Hello {{name}}, WasteCore offers monthly waste pickup for businesses in {{city}}.' + link + ' Call/WhatsApp {{contact_phone}}. Reply STOP to opt out', v).slice(0, 300);
}

// WhatsApp Cloud API requires a template pre-approved by Meta.
// These are the parameter values sent into it ({{1}} = business name, {{2}} = contact phone).
function whatsappParams(business) {
  const v = vars(business);
  return [v.name, v.contact_phone];
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

module.exports = { email, sms, whatsappParams, HOOKS };
