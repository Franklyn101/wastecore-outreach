// Custom Next.js server: React/App Router for all pages, Express for the API,
// in one process. Keeps the proven backend (src/) unchanged behind Next.
require('dotenv').config({ quiet: true });
const express = require('express');
const next = require('next');

const dev = process.env.NODE_ENV !== 'production';
const port = Number(process.env.PORT) || 3000;
const nextApp = next({ dev });
const handle = nextApp.getRequestHandler();

const { router, currentUser } = require('./src/api');
const D = require('./src/db');
const jobs = require('./src/jobs');

Promise.all([nextApp.prepare(), D.init()]).then(() => {
  jobs.startWorker().catch(e => console.error('job worker:', e.message)); // DB-backed background-job runner
  const app = express();
  app.set('trust proxy', 1);
  // rawBody kept for webhook signature checks
  app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));
  app.use(express.urlencoded({ extended: false }));

  // Security headers (CSP relaxed enough for Next's client runtime + Google Fonts)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const script = dev ? "'self' 'unsafe-inline' 'unsafe-eval'" : "'self' 'unsafe-inline'";
    res.setHeader('Content-Security-Policy',
      `default-src 'self'; script-src ${script}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'`);
    next();
  });

  // Backend API + tracking + webhooks (handles /api/*, /o, /c, /verify, /unsubscribe, /webhooks)
  app.use(router);

  const path = require('path');
  // Landing: static marketing page for logged-out visitors; logged-in → dashboard
  app.get('/', async (req, res) => {
    if (await currentUser(req)) return res.redirect('/dashboard');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'landing.html'));
  });

  // Page protection for the app screens (the API is already gated inside the router)
  const needsLogin = ['/dashboard', '/settings', '/add'];
  app.use(async (req, res, nextFn) => {
    const p = req.path;
    if (p === '/admin' || p.startsWith('/admin/')) {
      const u = await currentUser(req);
      if (!u) return res.redirect('/login');
      if (!u.is_admin) return res.redirect('/dashboard');
      return nextFn();
    }
    if (needsLogin.some(x => p === x || p.startsWith(x + '/'))) {
      if (!(await currentUser(req))) return res.redirect('/login');
    }
    nextFn();
  });

  // Everything else → Next (pages, _next assets, static)
  app.all(/.*/, (req, res) => handle(req, res));

  app.listen(port, () => console.log(`NudgeLab (Next.js) → http://localhost:${port}`));
});
