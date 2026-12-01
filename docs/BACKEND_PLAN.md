# Chunky Dunky: Backend + Dashboards Build Plan

Status: planning. Decisions already made by the owner:
- Stack: **Supabase (hosted Postgres + Auth + Realtime + Storage)** with a small **Node/Express API deployed as Vercel serverless functions**. NO SQLite: Vercel has no persistent disk, so it would lose data after deploy.
- Payments: **simulated**, with a `payments/` provider interface so Razorpay can be swapped in later.
- Build location: **locally on the owner's Mac**, talking to a real Supabase project from day one (so local and deployed behave the same). Deploy plan: new GitHub repo, then Vercel, with the same env vars.
- Frontend today: plain HTML/CSS/JS, no build step (`index.html`, `app.js`, `data.js`, `collections.js`, `styles.css`). Keep it that way. Static files are served by Vercel; the API lives in `/api` (Express app exported for Vercel, also runnable locally with `npm run dev`).
- Secrets: Supabase keys live ONLY in `.env` (git-ignored) and in Vercel project settings. Never paste keys into chat, commit them, or put the service-role key in browser code.

### Supabase setup (already done by the owner)
- Project id `iglrlxsjaubiuijyqulq`, URL `https://iglrlxsjaubiuijyqulq.supabase.co`, region ap-northeast-1. The Supabase connector is attached to the owner's Claude account: use it (`apply_migration`, `execute_sql`, `list_tables`, `get_advisors`) to create tables, RLS policies, SQL functions and seed data. Run the security advisor after every schema change.
- The server talks to Supabase through `@supabase/supabase-js` using the **secret key** (`SUPABASE_SECRET_KEY`, from `.env`). No direct Postgres password or `DATABASE_URL` is needed.
- Anything that must be atomic (placing a bid, checkout, accepting an offer) is a **SQL function** called with `supabase.rpc(...)`, so concurrent requests cannot corrupt data.
- The owner pastes `SUPABASE_SECRET_KEY` into `.env` themselves. Never ask for it in chat, never print it, never commit it, never send it to the browser.

## 1. Product summary
A marketplace for pre-owned luxury and streetwear (sneakers, clothing, watches, perfumes, bags, accessories).
Sellers list products. Customers browse, add to cart, and **negotiate with the seller on-platform** (no "Buy now").
Three unique features: **Auctions** (token-paid passes, scheduled dates), **Flex Wall** (public collector profiles with "I want this at ₹X" quotes), and the community around it.

## 2. Roles
| Role | Where | Can do |
|---|---|---|
| Customer | the website | browse, cart, wishlist, make offers/negotiate, reserve auction passes, bid, follow collectors, quote on Flex Wall items |
| Seller | `/seller` dashboard | list and manage products, answer offers, manage orders, curate their Flex Wall profile, see earnings |
| Admin (founder/owner) | `/admin` dashboard | approve sellers and products, create and run auctions, see all orders and offers, moderate Flex Wall, platform analytics |

There is **no separate auctioneer role**. The admin creates and runs auctions.

## 3. Key flows
1. **Cart and checkout**: customer adds items, checks out (simulated payment), order created, split by seller.
2. **Negotiate**: product page shows **Negotiate / Talk to the seller** instead of Buy Now. Opens an offer thread: customer proposes a price, seller accepts, counters, or declines (chat messages inside the thread). Accepted offer creates a locked-price "deal"; the customer then adds it to cart at that price (expires in 48h).
3. **Auction**: admin schedules an auction (date/time, lots, starting bid, base/reserve bid, pass token amount). Customers "Reserve your pass" (simulated token payment). Only pass holders can bid. Live bidding with server-side validation (min increment, anti-sniping extension). Winner gets an on-platform "deal" thread with the admin to complete the purchase.
4. **Flex Wall**: sellers (and customers, if enabled) have a public profile showing their collection. Visitors can like, follow, and **send a quote** ("I'd buy this for ₹X") which lands in the owner's offers inbox. Community feed shows recent flexes.
5. **Homepage auction slide**: shows next scheduled auction (title, date, countdown, lot preview, starting bid) with a **Reserve your pass** button.

## 4. Data model (Supabase Postgres; use uuid primary keys, `timestamptz`, `numeric(12,2)` for money, `jsonb` for image lists)
profiles(id = Supabase auth user id, name, email, role[customer|seller|admin], status, created_at)  -- passwords handled by Supabase Auth, never stored by us
sellers(user_id, store_name, city, bio, rating, verified, payout_info)
products(id, seller_id, category, brand, name, description, size, condition, price, retail, images_json, status[pending|live|sold|rejected], created_at)
cart_items(user_id, product_id, qty, locked_price, deal_id)
orders(id, user_id, total, status, payment_ref, created_at) · order_items(order_id, product_id, seller_id, price)
offer_threads(id, product_id, buyer_id, seller_id, status[open|accepted|declined|expired], agreed_price, expires_at)
offer_messages(id, thread_id, sender_id, kind[offer|counter|text|system], amount, body, created_at)
auctions(id, title, starts_at, ends_at, status[draft|scheduled|live|ended], pass_token_amount, cover_image)
auction_lots(id, auction_id, product_id|title+images, starting_bid, base_bid, min_increment, current_bid, current_bidder_id, status)
auction_passes(id, auction_id, user_id, payment_ref, status)
bids(id, lot_id, user_id, amount, created_at)
flex_profiles(user_id, handle, headline, avatar, bio) · flex_items(id, owner_id, title, brand, images_json, note, visibility)
flex_likes(user_id, item_id) · flex_follows(follower_id, followee_id) · flex_quotes(id, item_id, buyer_id, amount, message, status)
audit_log(id, actor_id, action, entity, entity_id, created_at)

## 5. API outline (all JSON, `/api/...`, bearer token auth, role-checked server-side; Row Level Security enabled on every table as a second safety net)
- Auth: Supabase Auth (email + password) on the client; the API verifies the Supabase JWT and loads the role from `profiles`. GET /auth/me returns the profile.
- Catalog: GET /products (filters, paging), GET /products/:id
- Cart: GET/POST/DELETE /cart, POST /checkout
- Offers: POST /products/:id/offers, GET /offers (mine), GET/POST /offers/:id/messages, POST /offers/:id/accept|counter|decline
- Auctions: GET /auctions, GET /auctions/next, GET /auctions/:id, POST /auctions/:id/pass, POST /lots/:id/bids, live price via Supabase Realtime on `auction_lots` and `bids` (fallback: poll every 2s). Bids go through the API only (server validates, uses a DB transaction/row lock)
- Flex Wall: GET /flex (feed), GET /flex/:handle, POST /flex/items, POST /flex/items/:id/like|quote, POST /flex/follow/:handle
- Seller: /seller/products CRUD, /seller/orders, /seller/offers, /seller/stats
- Admin: /admin/sellers (approve/suspend), /admin/products (approve/reject), /admin/auctions CRUD + lots + start/stop, /admin/orders, /admin/flex (moderate), /admin/stats

## 6. Build order and agent assignment
The manager agent writes `docs/API_CONTRACT.md` (exact request/response shapes) and `server/db/schema.sql` FIRST. Then workers run in parallel, each owning its own files only.

| Phase | Worker | Owns (only edit these) |
|---|---|---|
| 0 | Manager | `api/index.js` (Express app exported for Vercel; `server/` code is imported from it), `server/db/*`, `docs/API_CONTRACT.md`, seed script, auth + role middleware |
| 1 | Backend: catalog, cart, offers | `server/routes/{products,cart,offers,orders}.js` |
| 1 | Backend: auctions | `server/routes/auctions.js`, `server/payments/*` |
| 1 | Backend: flex wall | `server/routes/flex.js` |
| 2 | Storefront | `index.html`, `app.js`, `data.js` (replace mock data with API calls; cart; Negotiate button; login/signup; homepage auction slide) |
| 2 | Admin dashboard | `public/admin/*` |
| 2 | Seller dashboard | `public/seller/*` |
| 2 | Flex Wall + community UI | `collections.js`, `public/flex/*` |
| 3 | QA | `tests/*` (API tests + browser flows with Playwright); reports bugs to the manager, never edits worker files |
| 4 | Manager | integration, bug triage, README, final run-through |

Rules for all workers: do not edit files you do not own; follow `API_CONTRACT.md` exactly; no real money or real external services; all prices in INR; every route enforces role checks server-side; escape all user text.

## 7. Acceptance checklist (all must pass before "done")
- [ ] `npm install && npm run dev` runs the whole site at http://localhost:3000 against the Supabase project, with seeded demo data
- [ ] Deploy check: after pushing to a new GitHub repo and importing it in Vercel with the same env vars, the same flows work on the live URL (no SQLite, no local-disk dependencies, no long-lived server connections)
- [ ] Demo logins: admin, two sellers, two customers (listed in README)
- [ ] Customer can register, add to cart, check out (simulated), see the order
- [ ] No "Buy now" anywhere; Negotiate opens an offer thread; seller can accept/counter/decline; accepted price flows to cart
- [ ] Seller can create/edit/hide a product; admin can approve it; it appears on the storefront
- [ ] Admin can create an auction with lots, start bid, base bid, token amount; it shows on the Auctions section AND the homepage slide with countdown and "Reserve your pass"
- [ ] Pass purchase (simulated) unlocks bidding; two browsers see live bid updates; min-increment and ended-auction rules enforced; winner gets a deal thread
- [ ] Flex Wall: seller profile page, like, follow, quote; quote appears in the owner's inbox
- [ ] Customers cannot open /admin or /seller APIs (tested); sellers cannot touch other sellers' data (tested)
- [ ] API tests pass; browser flow tests pass

## 8. Out of scope for the first pass (do later)
Real payments, email/SMS, (image uploads use Supabase Storage buckets from the start), shipping/courier integration, seller payouts, KYC.

## 9. Kickoff prompt (paste into a new LOCAL Claude session opened on this project folder)

> Read `docs/BACKEND_PLAN.md` completely and build it end to end. Setup: if `.env` does not exist, copy `.env.example` to `.env` and run `open -e .env` so I can paste my `SUPABASE_SECRET_KEY` there myself. Never ask me to paste it in chat, never print it, never commit it. My Supabase project (`iglrlxsjaubiuijyqulq`) is connected through the Supabase connector: use it to create the tables, row-level-security policies, SQL functions and demo seed data, and run the security advisor afterwards. Use a workflow with multiple agents: you are the manager. First write the schema, `docs/API_CONTRACT.md` and the auth/role skeleton yourself, then run the worker agents in the phases listed, each editing only the files it owns, and run the QA worker last. Keep the frontend plain HTML/CSS/JS. Payments are simulated. Do not touch git remotes or push anything; I will create a new GitHub repo later. Take as long as needed, test every item on the acceptance checklist, then tell me how to run it, the demo logins, and the exact steps to deploy through a new GitHub repo and Vercel.
