# NudgeLab

A multi-user cold-email tool. Anyone can sign up, connect their own email, find businesses across any Nigerian state (hotels, restaurants, event centres, offices, schools, shops and more), and send cold emails about whatever they offer — with open/click tracking, follow-ups, opt-outs and a dashboard.

## Stack & architecture

- **Frontend:** Next.js (App Router) + React, one shared dark theme in `app/globals.css`. Pages: landing (static marketing page in `public/landing.html`), `/login` `/signup` `/forgot` `/reset`, and the app — `/dashboard`, `/settings`, `/admin`, `/add`.
- **Backend:** Node.js + Express, mounted inside a **custom Next.js server** (`server.js`) so pages and the API run in one process / one deploy. All API, tracking, webhook and auth routes live in `src/api.js`; the data layer and integrations are the framework-agnostic modules in `src/` (SQLite via Node's built-in `node:sqlite`, nodemailer, Paystack, Google Places, OpenStreetMap).
- **Run locally:** `npm install`, then `npm run dev` (or `npm run build && npm start` for production). The server listens on `PORT` (default 3000).
- **Deploy (Railway):** `railway.json` builds with `npm run build` (`next build`) and starts with `npm start` (`node server.js`). Attach a Volume at `/data` and set `DB_PATH=/data/outreach.db` so accounts survive redeploys.

## How accounts work

- **Sign up / log in** at `/signup` and `/login`. Each user's leads, searches, settings and sending are completely private to them.
- **Settings** (`/settings.html`): each user adds their own **SMTP** details (Brevo, Zoho, a Gmail app password, Outlook, etc.), their sender identity, and writes their own **email + follow-up templates** with placeholders (`{{name}}`, `{{city}}`, `{{offer}}`, `{{sender_name}}`, `{{contact}}`, `{{website}}`).
- **Free plan limits** (set by the platform owner in `.env`): `FREE_LEADS` business contacts and `FREE_EMAILS` cold emails. When a user hits a limit, finding/sending stops and they're prompted to upgrade. Pro users are unlimited.
- **Business search is platform-wide:** the owner provides one Google Maps **Demo Key** (free, no card) plus OpenStreetMap; users consume it within their own lead quota, so they don't each need a key.
- **Payment (Paystack):** set `PAYSTACK_SECRET_KEY` to turn on checkout. The Upgrade button sends the user to Paystack; on success they get `PRO_DAYS` of Pro (unlimited leads and emails), granted both on the return redirect and by a signed webhook. Set the webhook URL in the Paystack dashboard to `<PUBLIC_URL>/webhooks/paystack`. Without the key, Upgrade shows "coming soon", and an admin account can still lift a user's limit via `POST /api/admin/plan`.

- **Email verification & password reset:** set the **platform mailer** (`PLATFORM_SMTP_*`, `PLATFORM_EMAIL_FROM`) in `.env` and new users get a confirm-email link on signup, there's a "Forgot password?" flow at `/forgot` → `/reset`, and buyers get a receipt after a successful Paystack payment. With the mailer set, a user must confirm their email before they can send cold emails (turn this off with `REQUIRE_EMAIL_VERIFICATION=off`). Leave the mailer blank and all of this is simply skipped — signup and sending still work. This is a separate mailbox from each user's own SMTP (which only sends their outreach).

Emails only for now; WhatsApp/SMS DMs are a planned per-user add-on.

- **Admin area** (`/admin.html`, admin accounts only): platform totals (users, Pro users, leads, emails sent, signups this week, payments, revenue), a list of every user with their plan, lead and email counts and last activity, and controls to make a user Pro/free, grant 30 days, or delete them. The owner account created on migration is an admin; mark others admin by setting `is_admin = 1` on their row.

- **Search anywhere:** type any location (e.g. "Accra, Ghana", "Nairobi") to search worldwide — it's geocoded with OpenStreetMap, then searched. The Nigeria state/city picker stays as a shortcut.
- **Delete account:** each user can permanently delete their account and all their data from Settings.
- **Quota-dodging:** signups are capped per network (`FREE_ACCOUNTS_PER_IP`), and the record survives account deletion so re-registering from the same network doesn't reset it. This slows casual abuse but isn't foolproof — the durable fixes are email verification and paid plans (both planned).

## Security

- **Passwords** are scrypt-hashed with a per-user salt.
- **Users' SMTP passwords are encrypted at rest** (AES-256-GCM). Set `SECRET_KEY` in the environment so the key lives outside the database — then a leaked DB file can't decrypt them. The password is never sent back to the browser (shown as `••••`).
- **Login is rate-limited** — repeated failures from the same network/account are locked out for 15 minutes.
- **Sessions** use a random HttpOnly, SameSite=Lax, Secure cookie; data is isolated per user; admin routes are gated; basic security headers (CSP, X-Frame-Options, nosniff) are set.
- **Email verification & password reset** are built in (see above); a password reset also logs the account out everywhere, and reset links expire after 2 hours.
- Still recommended next: making the GitHub repo private.

## Choosing a state

Under **1 · Find businesses**, pick a **state** (all 36 states and the FCT), then a **city**, or choose **Whole state**.
- **City:** searches a circle around that city. Lagos and Abuja are split into areas (Ikeja, Lekki, VI, Gwarinpa…).
- **Whole state:** searches the state's official boundary, one category at a time, which takes a few minutes for big states.
- To add towns that aren't listed, edit `src/locations.js` (name, latitude, longitude, radius in km).

Every business is saved with its state and city. The table's area filter and the **Send** area picker show only places you have leads in, so you can message one city or state at a time. Messages mention each business's own city. Only message places WasteCore actually serves.

On the command line: `node cli.js discover --state Lagos --city Ikeja`, `node cli.js send --channel email --state Rivers`, and `node cli.js states` to list them all.

## Setup

```bash
npm install
cp .env.example .env      # then fill it in (see below)
npm start                 # dashboard on http://localhost:3000
```

Requires Node.js 18 or newer.

## How to use it

1. **Find businesses.** Use one or both sources:
   - **Search OpenStreetMap:** free, with no key, account or card. Fewer businesses than Google, and fewer of them have phone numbers.
   - **Search Google Places:** more complete, but needs a Google Cloud key with billing turned on.
   On the command line, run `node cli.js discover --source osm` or `--source google`. Add `--only hotel,restaurant` to search some categories only.
2. **Find emails.** Click **Find emails on websites**, or run `node cli.js enrich`. Most Yenagoa businesses have no website, so expect emails for roughly 10–25% of them. Phone numbers come from Google.
3. **Add your own contacts.** Click **Import CSV** in the dashboard, or run `node cli.js import mylist.csv`. Start from `contacts-template.csv`, which has the columns `name,category,phone,email,website,address`. Phone numbers can be in any format (0803…, +234…). Contacts you collect by walking around town often beat any online source for small businesses.
   - **Fill in missing contacts:** set the contact filter to **Missing contact**. Each business shows a **Find** link that searches Google for its number, and boxes to paste the phone or email into. It saves as soon as you leave the box.
   - **Quick add on your phone:** open `/add.html` on your phone, or tap **＋ Quick add** at the top of the dashboard. Add it to your home screen, and use it while walking past businesses. It remembers the last street, so a row of shops is fast to enter.
4. **Preview.** Leave "Send for real" unticked and click **Run**. The tool shows exactly what each business would receive.
5. **Send.** Tick **Send for real**. The tool sends slowly, with random gaps between messages, and stops at the daily limit set in `.env`. You can run it once a day.
6. **Follow up.** About 4 days later, run the email **Follow-up**. It goes only to businesses that haven't replied.
7. **Track replies.** When someone replies, change their status in the table (replied → interested → customer) and add notes.

CLI equivalent: `node cli.js send --channel email --limit 20 --live`. If you leave out `--live`, it does a preview only.

## Channels

The tool starts with **email and SMS** only (`CHANNELS=email,sms` in `.env`). WhatsApp stays in the code. When your Meta business verification and template are approved, change the setting to `CHANNELS=email,sms,whatsapp`.

## Accounts you need

### Google Places with the free Maps Demo Key (no card)

Google's **Maps Demo Key** needs no card or prepayment and includes Places API (New). It allows **100 requests a day**, and each request returns up to 20 businesses.
1. Sign in with a personal Gmail account (Google Workspace accounts aren't eligible), go to `https://console.cloud.google.com/google/maps-hosted/tos`, and accept the terms. The key shows straight away.
2. In Railway Variables, add `GOOGLE_PLACES_API_KEY=<the key>` and `GOOGLE_KEY_TYPE=demo`.
3. The Google button turns on and shows how many searches are left today. A whole city takes about 40 searches. When the day's searches run out, it stops. Click it again the next day and it carries on where it stopped, skipping what it already did.

Google describes the demo key as being for testing and prototyping. For heavy, ongoing use, upgrade the same key by adding billing later.

### Google Places API (finding businesses)
1. Go to console.cloud.google.com, create a project and turn on billing. Google gives a free monthly credit, and one full Yenagoa sweep uses only a small part of it.
2. Under **APIs & Services → Library**, enable **Places API (New)**.
3. Under **Credentials**, create an API key and put it in `GOOGLE_PLACES_API_KEY`.

### Email: use Brevo (free for 300 emails/day) or Resend
- **Send from a subdomain**, e.g. `hello@mail.wastecore.com.ng`, not your main address. Cold email gets spam reports. A subdomain keeps those reports from hurting the email you use with customers.
- In Brevo, add and verify the domain, and add the SPF, DKIM and DMARC records it gives you to your DNS. If you skip this, most emails go to spam.
- Start with `DAILY_LIMIT_EMAIL=20–40` and raise it slowly over a few weeks.

### WhatsApp (later): use the official Cloud API only
Tools that automate WhatsApp Web, or that blast messages from your phone, get the number banned, often within a day. That would cost you the number your customers already use for pickups. **Use a separate number** on the official API:

1. Go to business.facebook.com and create a WhatsApp Business Account. Add a new phone number, not your main WasteCore line.
2. Create a **Marketing** message template named `wastecore_business_intro`, for example:

   > Hello {{1}}, this is WasteCore, a waste collection service in Yenagoa. We offer a Monthly Business Plan with scheduled pickups and waste bags supplied. Would you like a free site visit to find the right plan? Call or WhatsApp {{2}}. Reply STOP to opt out.

3. After Meta approves it, copy the Phone Number ID and a permanent access token into `.env`.
4. Under the webhook settings, use `https://YOUR-DOMAIN/webhooks/whatsapp` with your `WA_VERIFY_TOKEN`, and subscribe to `messages`. When a business replies, it is marked **replied**. When it replies STOP, it is opted out automatically.

Meta charges per marketing conversation and caps new numbers at a small daily limit. If many people block you, your quality rating drops. Send to fewer, better-targeted businesses, and keep `DAILY_LIMIT_WHATSAPP` low at first.

### SMS: Termii
1. Create an account at termii.com, fund the wallet and **register a sender ID** (e.g. `WasteCore`). Approval takes a few days.
2. Put the API key and sender ID in `.env`.
3. Numbers on the NCC Do-Not-Disturb list won't receive promotional SMS on the `generic` channel. That is expected, and it's the law.

## Tracking opens, reads and clicks

The dashboard shows, for each channel, how many messages were sent, delivered, opened or read, and clicked. Each business row shows what happened to every message sent to it. To list only businesses who engaged, set the contact filter to **Opened / read** or **Clicked link**. Those businesses are the warmest leads, so call them first.

| Channel | Delivered | Opened | Clicked |
|---|---|---|---|
| Email | — | yes — hidden 1×1 image | yes — "See our business plans" button |
| WhatsApp | yes — Meta receipts | yes — "read" (blue ticks) | — |
| SMS | yes — Termii delivery report | no — SMS can't report opens | yes — short tracked link |

**What you need to set up:**
- The tool must be online at a public address, set as `PUBLIC_URL` (see "Running it online"). Opens and clicks hit that address, so on `localhost` nothing gets recorded.
- **WhatsApp:** in the Meta webhook settings, subscribe to `messages`. Delivered and read receipts arrive on the same webhook as replies.
- **SMS:** in the Termii dashboard, set the delivery report webhook to `https://YOUR-DOMAIN/webhooks/termii?secret=YOUR_SECRET`, using the same secret as `TERMII_WEBHOOK_SECRET`.
- Set `CLICK_DESTINATION` to your plans or pricing page. Tracked links lead there.

**How accurate are the numbers?**
- **Email opens are an estimate.** Some people block images, so their opens never show. Apple Mail and some company scanners load images automatically, which can record an "open" nobody saw. The tool ignores opens in the first 20 seconds after sending (`IGNORE_OPENS_WITHIN_SECONDS`) to filter scanners. **Clicks are the reliable signal**, and a click also marks the email as opened.
- **WhatsApp "read"** only appears if the business has read receipts switched on.
- **The SMS link adds length.** With a long `PUBLIC_URL`, an SMS can run past 160 characters and be charged as 2 SMS. A short domain like `go.wastecore.com.ng` avoids this. To leave the link out, set `SMS_INCLUDE_LINK=off`, but then you won't see SMS clicks.
- Set `TRACKING=off` to turn off the pixel and tracked links completely.

## Staying within the rules

- **Nigeria Data Protection Act 2023.** Contact only business numbers and emails, say clearly who you are, and honour opt-outs straight away. Every email includes an unsubscribe link. WhatsApp and SMS replies of STOP are handled, and you can opt anyone out from the dashboard or with `node cli.js optout --phone ...`.
- **Government offices.** Cold messages rarely win government contracts. Use the tool to find them, then send a formal letter or make a visit to the Admin or Works department. Procurement there goes through official processes.
- **Opted-out businesses are never contacted again**, on any channel.

## Running it online

For unsubscribe links and the WhatsApp webhook to work, the tool must be reachable on the internet. Deploy it to a small VPS or Render/Railway with a persistent disk (the database is the `outreach.db` file), then set `PUBLIC_URL` to that address. Set `DASHBOARD_PASSWORD`.

### Search history

Every search (OpenStreetMap or Google) and every CSV import is saved under **Search history** on the dashboard, with the businesses it returned. Click **View** to see them again, or **CSV** to download them. Removing a search from the history keeps its businesses in your leads. Your filters are also remembered when you refresh the page.

If the dashboard shows a red **"not being saved permanently"** warning, the database isn't on a Railway Volume. Fix that before collecting more leads.

### Deploying on Railway
1. On railway.com, choose **New Project → Deploy from GitHub repo** and pick this repo. Railway detects Node and runs `npm start`.
2. Right-click the service, choose **Attach Volume** and set the mount path to `/data`. Without a volume, the database is wiped on every redeploy.
3. Under **Variables**, add everything from `.env.example`, plus `DB_PATH=/data/outreach.db`.
4. Under **Settings → Networking**, click **Generate Domain**, or add your own domain, e.g. `go.wastecore.com.ng`. Put that address in `PUBLIC_URL`.
5. Point the Termii delivery webhook at `https://<that domain>/webhooks/termii?secret=...`.

## Files
```
cli.js              command-line commands
server.js           dashboard, unsubscribe page, WhatsApp webhook
public/index.html   dashboard UI
src/places.js       Google Places search (Yenagoa only)
src/enrich.js       email finder for websites
src/templates.js    message wording for each category  ← edit your copy here
src/campaign.js     sending queue, daily limits, follow-ups
src/senders.js      Email (SMTP), WhatsApp Cloud API, Termii SMS
src/categories.js   business types and search terms
```
