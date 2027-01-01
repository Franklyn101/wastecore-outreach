// Reply detection: scan the user's inbox over IMAP and mark any lead that
// has emailed them back as "replied" — which stops further follow-ups.
const { ImapFlow } = require('imapflow');
const D = require('./db');
const dbx = require('./dbx');

async function checkReplies({ userId, days = 30, log = console.log }) {
  const s = await D.getImapConfig(userId);
  if (!(s.imap_host && s.imap_user && s.imap_pass)) {
    throw new Error('Add your inbox (IMAP) details under Settings first.');
  }
  const client = new ImapFlow({
    host: s.imap_host,
    port: Number(s.imap_port) || 993,
    secure: true,
    auth: { user: s.imap_user, pass: s.imap_pass },
    logger: false,
    emitLogs: false,
  });

  // Build a lookup of this user's lead emails → business
  const leads = await dbx.many("SELECT id, name, lower(email) AS email, status FROM businesses WHERE user_id=? AND email IS NOT NULL", userId);
  const byEmail = new Map(leads.map(l => [l.email, l]));
  log(`Checking inbox for replies from ${leads.length} leads…`);

  let scanned = 0, matched = 0;
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const since = new Date(Date.now() - days * 24 * 3600 * 1000);
      for await (const msg of client.fetch({ since }, { envelope: true })) {
        scanned++;
        const from = msg.envelope?.from?.[0]?.address?.toLowerCase();
        if (!from) continue;
        const lead = byEmail.get(from);
        // Only first-time detection for leads still new/contacted; keep manual statuses intact.
        if (lead && (lead.status === 'new' || lead.status === 'contacted')) {
          const at = msg.envelope?.date ? new Date(msg.envelope.date).toISOString().replace('T', ' ').slice(0, 19) : null;
          await D.markReplied(userId, lead.id, { subject: msg.envelope?.subject || null, at });
          lead.status = 'replied'; // avoid double-counting within this run
          matched++;
          log(`Reply from ${from} -> ${lead.name}${msg.envelope?.subject ? ` ("${msg.envelope.subject}")` : ''}`);
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  log(`Scanned ${scanned} inbox messages · ${matched} new repl${matched === 1 ? 'y' : 'ies'} found.`);
  return { scanned, matched };
}

module.exports = { checkReplies };
