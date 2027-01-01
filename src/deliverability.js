// Deliverability checks: look up the DNS records that decide whether cold email lands
// in the inbox vs spam — SPF, DKIM, DMARC, and MX — for the user's sending domain.
// Runs at request time on the server (outbound DNS). Every lookup is wrapped so a missing
// record or a slow resolver never throws.
const dns = require('dns').promises;

const withTimeout = (p, ms = 6000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
async function txt(name) {
  try { const r = await withTimeout(dns.resolveTxt(name)); return r.map((a) => a.join('')); }
  catch { return []; }
}

// Common DKIM selectors by provider (DKIM is selector-specific, so we probe the usual ones).
const DKIM_SELECTORS = ['google', 'default', 'selector1', 'selector2', 's1', 's2', 'k1', 'k2', 'mail', 'dkim', 'zoho', 'pm', 'mandrill', 'mailjet', 'sendgrid'];

async function checkDomain(domain) {
  const [spfRecs, dmarcRecs, mx] = await Promise.all([
    txt(domain),
    txt('_dmarc.' + domain),
    (async () => { try { return await withTimeout(dns.resolveMx(domain)); } catch { return []; } })(),
  ]);

  const spfRec = spfRecs.find((r) => /^v=spf1/i.test(r));
  const spf = spfRec
    ? { status: /[-~]all\b/.test(spfRec) ? 'pass' : 'warn', record: spfRec, note: /[-~]all\b/.test(spfRec) ? 'SPF is set up.' : 'SPF found, but it has no ~all / -all policy at the end.' }
    : { status: 'fail', record: null, note: `No SPF record. Add a TXT record on ${domain}: v=spf1 include:YOUR_EMAIL_PROVIDER ~all` };

  const dmarcRec = dmarcRecs.find((r) => /^v=DMARC1/i.test(r));
  let dmarc;
  if (dmarcRec) {
    const pol = (dmarcRec.match(/\bp=(\w+)/i) || [])[1] || 'none';
    dmarc = { status: pol === 'none' ? 'warn' : 'pass', record: dmarcRec, note: pol === 'none' ? 'DMARC found, but policy is p=none (monitoring only).' : `DMARC is set up (p=${pol}).` };
  } else {
    dmarc = { status: 'fail', record: null, note: `No DMARC record. Add a TXT record at _dmarc.${domain}: v=DMARC1; p=none; rua=mailto:you@${domain}` };
  }

  let dkim = { status: 'unknown', record: null, note: 'Could not auto-detect a DKIM selector. DKIM is provider-specific — confirm it is enabled in your email provider’s DNS / sending setup.' };
  for (const sel of DKIM_SELECTORS) {
    const recs = await txt(sel + '._domainkey.' + domain);
    if (recs.find((r) => /v=DKIM1|p=[A-Za-z0-9]/i.test(r))) { dkim = { status: 'pass', record: `${sel}._domainkey`, note: `DKIM is set up (selector “${sel}”).` }; break; }
  }

  const mxOk = Array.isArray(mx) && mx.length > 0;
  const mxCheck = { status: mxOk ? 'pass' : 'warn', record: mxOk ? mx.map((m) => m.exchange).slice(0, 2).join(', ') : null, note: mxOk ? 'Domain can receive mail (so replies arrive).' : 'No MX records — replies to this domain may not be delivered.' };

  return { spf, dkim, dmarc, mx: mxCheck };
}

module.exports = { checkDomain };
