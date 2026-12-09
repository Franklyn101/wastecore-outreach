#!/usr/bin/env node
require('dotenv').config({ quiet: true });
const fs = require('fs');
const { stats } = require('./src/db');

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name, def) => {
  const i = rest.indexOf('--' + name);
  if (i < 0) return def;
  const v = rest[i + 1];
  return v && !v.startsWith('--') ? v : true;
};

const HELP = `
WasteCore outreach

  node cli.js discover --state Lagos [--city Ikeja] [--source osm|google] [--only hotel,restaurant]
                                                   Find businesses (no --city = whole state; OpenStreetMap needs no key)
  node cli.js states                               List states and their cities
  node cli.js enrich [--limit 200]                 Visit websites to find email addresses
  node cli.js import contacts.csv                  Add your own list (name,category,phone,email,website,address)
  node cli.js export [file.csv]                    Export all leads to CSV
  node cli.js send --channel email|whatsapp|sms    Send first message (DRY RUN unless --live)
        [--state Lagos] [--city Ikeja] [--step 2] [--limit 20] [--only hotel] [--live]
  node cli.js optout --email x@y.com | --phone 0803...
  node cli.js stats
  npm start                                        Open the dashboard on http://localhost:3000
`;

(async () => {
  switch (cmd) {
    case 'discover': {
      const only = flag('only') ? String(flag('only')).split(',') : undefined;
      // --source google|osm  (default: google if a key is set, otherwise OpenStreetMap)
      const source = flag('source') || (process.env.GOOGLE_PLACES_API_KEY ? 'google' : 'osm');
      const loc = { state: flag('state'), city: flag('city') };
      console.log(source === 'google'
        ? await require('./src/places').discover({ only, ...loc })
        : await require('./src/osm').discoverOSM({ only, ...loc }));
      break;
    }
    case 'enrich':
      console.log(await require('./src/enrich').enrichAll({ limit: Number(flag('limit', 500)) }));
      break;
    case 'import':
      console.log(require('./src/csv').importCsv(rest[0]));
      break;
    case 'export': {
      const out = rest[0] && !rest[0].startsWith('--') ? rest[0] : 'leads.csv';
      fs.writeFileSync(out, require('./src/csv').exportCsv());
      console.log('Wrote', out);
      break;
    }
    case 'send': {
      const channel = flag('channel');
      if (!['email', 'whatsapp', 'sms'].includes(channel)) throw new Error('--channel must be email, whatsapp or sms');
      const r = await require('./src/campaign').run({
        channel,
        step: Number(flag('step', 1)),
        limit: flag('limit') ? Number(flag('limit')) : undefined,
        categories: flag('only') ? String(flag('only')).split(',') : undefined,
        state: flag('state') ? require('./src/locations').findState(flag('state'))?.name : undefined,
        city: flag('city') || undefined,
        dryRun: !flag('live', false),
      });
      console.log(r);
      break;
    }
    case 'optout': {
      const { optOut } = require('./src/db');
      const { normalizeNG } = require('./src/phone');
      const n = optOut({ email: flag('email'), phone: flag('phone') ? normalizeNG(flag('phone')) : undefined });
      console.log(n ? `Opted out ${n} record(s)` : 'No match found');
      break;
    }
    case 'states':
      for (const st of require('./src/locations').STATES) console.log(`${st.name.padEnd(12)} ${st.cities.map(c => c.name).join(', ')}`);
      break;
    case 'stats':
      console.log(JSON.stringify(stats(), null, 2));
      break;
    default:
      console.log(HELP);
  }
})().catch(e => { console.error('Error:', e.message); process.exit(1); });
