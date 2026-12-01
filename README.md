# Chunky Dunky

A marketplace for pre-owned luxury and streetwear (sneakers, clothing, watches, bags, accessories).
Sellers list pieces, customers **negotiate with the seller on the platform** (there is no "Buy now"),
the admin runs **auctions** with token-paid passes and live bidding, and the **Flex Wall** is a public
collector community where visitors can send "I'd buy this for ₹X" quotes.

Payments are **simulated** (no real money moves). The frontend is plain HTML, CSS and JavaScript with no build step.
The backend is an Express API on Supabase (Postgres + Auth + Realtime + Storage) that deploys to Vercel as one serverless function.

## Run it on your Mac

You need Node 20.6 or newer (`brew install node`).

```bash
npm install
cp .env.example .env            # skip if .env already exists
bash server/db/set-secret-key.sh   # asks for your Supabase SECRET key with hidden input and saves it into .env
npm run dev
```

Then open <http://localhost:3000> (add `?nointro` to skip the intro animation).

`.env` needs three values. The first two are already filled in by `.env.example`; the third is a secret that lives only
in `.env` (git-ignored) and, later, in Vercel's project settings. It must never go into chat, GitHub or browser code.

| Variable | What it is | Safe in the browser? |
|---|---|---|
| `SUPABASE_URL` | `https://iglrlxsjaubiuijyqulq.supabase.co` | yes |
| `SUPABASE_PUBLISHABLE_KEY` | publishable key, limited by Row Level Security | yes |
| `SUPABASE_SECRET_KEY` | secret key (starts `sb_secret_`), full access, used by the API only | **never** |

Optional: `PLATFORM_FEE_PCT` (default 10, seller commission shown in the seller dashboard) and `FLEX_CUSTOMERS_ENABLED` (default `true`).

## Demo logins

Password for all five: `BootDemo#2026`

| Role | Email | Notes |
|---|---|---|
| Admin | `admin@bootnloot.demo` | `/admin/` |
| Seller 1 | `seller1@bootnloot.demo` | owns **Sneaker Syndicate**, `/seller/` |
| Seller 2 | `seller2@bootnloot.demo` | owns **The Luxury Rack**, `/seller/` |
| Customer 1 | `customer1@bootnloot.demo` | has an open offer on the Free Run Flyknit |
| Customer 2 | `customer2@bootnloot.demo` | has an open offer on the Barocco Silk Shirt |

> **Before you make the site public**, change these passwords (they are written in this file and in `server/db/seed.sql`):
> `npm run rotate-demo-passwords -- 'a-long-new-password'`

## What is where

| Path | What |
|---|---|
| `index.html`, `app.js`, `data.js`, `styles.css` | storefront (home, shop, product, cart, checkout, orders, sign in) |
| `offers-ui.js`, `auction-ui.js`, `extra.css` | negotiation inbox/threads and the live auction section of the storefront |
| `collections.js` | "Top collections" leaderboard on the home page |
| `intro.js`, `tryon*.js`, `pricetrend.js` | intro animation, virtual try-on, price-trend chips (unchanged features) |
| `flex/` | Flex Wall: feed, collector profiles, manage my wall |
| `seller/` | seller dashboard (products, orders, offers, earnings) |
| `admin/` | admin dashboard (approvals, auctions, orders, offers, users, moderation, audit log) |
| `shared/`, `bnl-client.js` | shared browser client (`BNL`) and dashboard kit (`Dash`) |
| `vendor/supabase.js` | local copy of supabase-js (no CDN dependency at runtime) |
| `api/index.js` | Vercel serverless entry (exports the Express app) |
| `server/app.js`, `server/dev.js` | the Express app; local server that also serves the static site |
| `server/lib/`, `server/routes/` | auth and role middleware, validation, one file per API area |
| `server/payments/` | simulated payment provider (same interface a real provider such as Razorpay would implement) |
| `server/db/` | `schema.sql`, `functions.sql`, `seed.sql` (+ generator), helper scripts |
| `docs/API_CONTRACT.md` | every endpoint, request and response shape, error codes, business rules |
| `tests/` | API tests and browser flow tests |

The dashboards are top-level folders (`/admin/`, `/seller/`, `/flex/`) rather than `public/*`: a `public/` folder makes Vercel serve only
that folder and would hide the storefront.

## How it works

- **Sign-in** is Supabase Auth (email + password) in the browser. The API verifies the Supabase JWT against the project's public keys and reads
  the user's **role from the database on every request** (customer, seller, admin). Customers cannot call `/api/admin/*` or `/api/seller/*`.
- **The API uses the secret key**, so authorisation lives in the route code; Row Level Security is enabled on every table as a second safety net
  (the browser's publishable key can only read the public catalogue and live auction rows, never carts, orders, offers, reserves or payout info).
- **Anything that must be atomic is a SQL function** (`server/db/functions.sql`): placing an offer, accepting a deal, checkout, buying a pass,
  placing a bid (row-locked, minimum increment, anti-sniping extension), settling an auction. Concurrent requests cannot corrupt data
  (for example two buyers racing for the same one-of-one piece: exactly one wins).
- **Negotiation**: offer, counter, accept or decline in a chat thread. An accepted offer locks the price for 48 hours; add it to the cart at that price.
- **Auctions**: the admin creates an auction with lots (starting bid, hidden reserve, minimum increment), customers buy a pass (simulated token payment),
  only pass holders can bid, a bid in the last two minutes extends that lot, and the winner gets a deal thread with the admin and pays from it.
  Live bid updates use Supabase Realtime, with 2-second polling as a fallback. A database job (`pg_cron`) also advances auctions every minute.
- **Images** upload straight from the browser to a Supabase Storage bucket through one-time signed URLs minted by the API.

## Database

The Supabase project is `iglrlxsjaubiuijyqulq` (region ap-northeast-1). To recreate it on an empty project, run in the SQL editor, in this order:
`server/db/schema.sql`, `server/db/functions.sql`, `server/db/seed.sql`. Then enable the `pg_cron` extension and schedule
`select public.tick_auctions()` every minute (optional; auctions also advance whenever someone loads them).

Helper scripts (all read `.env`):

| Command | Does |
|---|---|
| `npm run dev` | local server with the site and the API on port 3000 |
| `npm run refresh-demo` | recreates the demo auction 3 days ahead when the seeded one has already started or ended |
| `npm run rotate-demo-passwords -- 'new-password'` | changes the five demo passwords |
| `node server/db/gen-seed.js` | regenerates `seed.sql` from `data.js` and `collections.js` |
| `bash server/db/set-secret-key.sh` | asks for the Supabase secret key with hidden input and saves it into `.env` |
| `npm test` | API, security and database-permission tests (168 tests, about 20 minutes) |
| `npm run test:e2e` | browser flow tests in headless Chrome (11 flows, 570+ checks, about 16 minutes) |
| `npm run cleanup-test-data` | removes any leftover throwaway test rows (names starting `ZZ TEST`, accounts `zztest-*`) |

## Tests

Both suites run against the real Supabase project with the demo data and clean up after themselves (every throwaway row is named `ZZ TEST ...`
and removed afterwards; the seeded rows are never changed). They sign in with real passwords, never forged tokens.

- `tests/api/` (node:test): the role matrix for every route (customer, seller, admin, anonymous), access to other people's rows, business rules,
  concurrency (double checkout, 20 parallel bids), hostile input, XSS round trips, Row Level Security through the browser key, response-shape
  parity, and deploy readiness (the API handler started with only environment variables, no `.env`).
- `tests/e2e/` (Playwright with the Chrome already installed on your Mac, no downloads): register and check out, no "Buy now" anywhere,
  negotiation between customer and seller, seller creates a product and the admin approves it, the admin creates an auction, two browsers watching
  live bids, the Flex Wall, access control, XSS in the UI, mobile layouts, error states. Run one flow with `node --env-file=.env tests/e2e/run.js 03-negotiate`.

## Before you go live (checklist)

1. Rotate the demo passwords: `npm run rotate-demo-passwords -- 'a-long-new-password'`.
2. Clear the audit log. It holds about 1,400 entries written by automated testing while this was built, and it is append-only on purpose, so it was left
   for you to decide. In the Supabase SQL editor run `delete from public.audit_log;` (the Admin > Audit log page then starts clean).
3. Decide whether the seeded demo catalogue, stores and collectors should stay. They are fictional, as is every price.
4. Turn on email confirmation in Supabase Auth once you add an email service.

## Security notes and known limits

- Demo accounts have a documented password: rotate it before going public (see above).
- Sign-up auto-confirms the email address (there is no email service in this version). Turn on email confirmation when you add one.
- Payments are simulated. Card `4000 0000 0000 0002` simulates a declined payment.
- Rate limiting is per server instance and best effort. Add Vercel Firewall rules for a hard limit.
- Live auction rows are readable by anyone with the publishable key (that is how bids appear live). They contain only a random bidder pseudonym such as `Bidder K7M3Q`: never user ids, names, emails or the reserve (the identity columns are not granted to the browser keys, and Realtime strips them).
- Each auction lot is settled on its own end time (a sniped lot does not hold back the others); the winner gets a deal thread with the admin and pays from it.
- A moderator-hidden Flex Wall stays hidden: the owner cannot undo it. Suspending a store owner also suspends their store.
- Not included yet: real payments, email/SMS, shipping/courier integration, seller payouts, KYC.

## Deploy (new GitHub repo + Vercel)

1. **Rotate the demo passwords** if the site will be public: `npm run rotate-demo-passwords -- 'a-long-new-password'` (this changes them in Supabase, which both your Mac and the live site use).
2. **Check nothing secret is staged**, then create the repo (replace the URL with yours):
   ```bash
   git init -b main
   git add .
   git status            # .env must NOT be listed (it is git-ignored)
   git commit -m "Chunky Dunky"
   git remote add origin https://github.com/<you>/<new-repo>.git
   git push -u origin main
   ```
3. In Vercel choose **Add New > Project**, import the repository, and set:
   - Framework Preset **Other** (the repo's `vercel.json` already sets `"framework": null`), leave Build Command and Output Directory empty.
   - **Environment Variables** (Production and Preview): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (the same values as your `.env`).
4. Click **Deploy**. When it finishes open `https://<your-project>.vercel.app/api/health`. It must show `"configured": true`. Then open the site and sign in with a demo login.
5. About what is public on Vercel: the whole repository root is served as static files, so `vercel.json` redirects `/server/*`, `/package.json`,
   `/package-lock.json` and `/vercel.json` to the home page, and `.vercelignore` keeps `tests/`, `docs/`, `server/db/` and any `.env*` out of the deployment.
   (`server/` cannot simply be ignored: the API function needs it.) There are no secrets in those files either way.
6. Nothing else needs configuring in Supabase: sign-in is password-only (no redirect URLs) and the browser talks to Supabase directly only for sign-in, image upload and live bids.

Every push to `main` redeploys. Environment variable changes need a redeploy to take effect.

## Troubleshooting

- `Missing in .env: SUPABASE_SECRET_KEY` on start: run `bash server/db/set-secret-key.sh`.
- `/api/health` says `"configured": false` on Vercel: the three environment variables are missing in the Vercel project settings, or you have not redeployed after adding them.
- The home page auction shows "no auction scheduled": run `npm run refresh-demo`.
- Live bids do not update: they fall back to polling every 2 seconds, so they still work; check the browser console for Realtime errors.
