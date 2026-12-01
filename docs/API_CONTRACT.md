# Chunky Dunky API contract

Authoritative spec for the backend (`/api`), the shared libraries, and the cross-page links between the
frontends. Workers implement **exactly** this. If something is wrong or missing, report it to the manager;
do not invent a different shape. Database: `server/db/schema.sql`, `server/db/functions.sql`.

Stack: Node 26 + **Express 5** (async handlers: a thrown error or rejected promise reaches the error handler,
no `try/catch` boilerplate; `req.query` is read-only; wildcard paths are `/*splat`), ESM (`import ... from './x.js'`,
always with the `.js` extension), `@supabase/supabase-js` with the service-role key, `zod` **v4**.

---------------------------------------------------------------------------------------------------------

## 0. Conventions

| Topic | Rule |
|---|---|
| Base path | everything is under `/api` (same origin as the site; no CORS) |
| Format | JSON in, JSON out. `Content-Type: application/json` on bodies |
| Auth | `Authorization: Bearer <Supabase access token>`. Missing/invalid token = anonymous |
| Success bodies | a plain object. Single resource: `{ "product": {...} }`. Lists: `{ "items": [...], "total": 57, "page": 1, "page_size": 24 }` |
| Error body | `{ "error": { "code": "BID_TOO_LOW", "message": "...", "details": {...}? } }` (see section 2) |
| Money | INR, JSON **numbers** (`6499`, `2500000.5`), at most 2 decimals. Never strings |
| Time | ISO 8601 UTC strings (`2026-12-03T14:30:00+00:00`) |
| IDs | uuid strings. Validate with `id` from `server/lib/validate.js` (`z.guid()`), never `z.uuid()` (seeded ids are not RFC-4122 versioned) |
| Paging | `?page=1&page_size=24` (max 100). Helpers: `paging()` / `listResponse()` in `server/lib/shape.js` |
| Escaping | The API stores text as given. **Every frontend must escape text it renders** (`BNL.fmt.esc` / `Dash.esc`). Never put API text into `innerHTML` unescaped |
| Caching | all `/api` responses are `Cache-Control: no-store` |
| Images | a value in an `images` array is: a URL in OUR Supabase Storage public bucket (what `BNL.upload` returns), an `https://images.unsplash.com/...` URL, a site-relative path (`assets/wear/p1.png`, no `..`), or a bare Unsplash photo id. Any other host/scheme is rejected with `422 VALIDATION` (use `images()` from `validate.js`). Resolve with `BNL.img(ref, width)` |
| Server time | auction responses include `server_time`; `BNL.api` syncs `BNL.clock` from it. Countdowns use `BNL.clock.now()` |

### Shared libraries (manager-owned, read-only for workers)

`server/lib/`: `config.js`, `errors.js` (`HttpError`, `notFound()`, `forbidden()`, `conflict(code,msg,details)`, `invalid()`), `supabase.js` (`admin()`),
`rpc.js` (`rpc(name,args)`, `must(res)`, `mustWithCount(res)`, `fromPgError`), `auth.js` (`requireAuth`, `requireShopper`, `requireSeller`, `requireAdmin`, `requireRole`),
`validate.js` (`z`, `parse`, `id`, `money`, `text`, `nonEmptyText`, `optional`, `pageQuery`, `images`, `imageRef`), `shape.js`, `ratelimit.js` (`rateLimit({name,windowMs,max,key})`), `audit.js` (`audit(req, action, entity, entityId, meta)`),
`server/payments/index.js` (`payments.charge`, `payments.refund`).
Browser: `/bnl-client.js` (`BNL`), `/shared/dash.js` + `/shared/dash.css` (`Dash`, dashboards only).

Typical handler:

```js
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, rpc } from '../lib/rpc.js';
import { requireShopper } from '../lib/auth.js';
import { parse, z, id, money, text } from '../lib/validate.js';

const router = Router();
router.post('/products/:id/offers', requireShopper, async (req, res) => {
  const productId = parse(id, req.params.id);
  const b = parse(z.object({ amount: money, message: text(2000).optional() }), req.body);
  const { thread_id } = await rpc('submit_offer', { p_buyer: req.user.id, p_product: productId, p_amount: b.amount, p_message: b.message ?? '' });
  // ...load the thread, shape it with toThreads(), respond
});
export default router;
```

**Never** take a user id, role or seller id from the request body or URL for authorisation: use `req.user`.
Use `req.user.id` as `p_user` / `p_buyer` / `p_admin` for the SQL functions.

---------------------------------------------------------------------------------------------------------

## 1. Roles and access

| Role | How it is set | Can use |
|---|---|---|
| anonymous | no/invalid token | public catalogue, sellers, auctions (read), flex feed/profiles |
| customer | `profiles.role='customer'` (default for every signup) | everything above + cart, wishlist, checkout, orders, offers, auction passes + bids, flex wall, uploads (flex/avatar) |
| seller | `role='seller'` **and** `sellers.status='approved'` | everything a customer can + `/api/seller/*`, product uploads |
| admin | `role='admin'` (set by seed/DB only, never via API) | `/api/admin/*`; may read any thread; **cannot** buy, negotiate, pass or bid |

Middleware: `requireAuth` (any active signed-in user), `requireShopper` (signed in, not admin), `requireSeller`, `requireAdmin`.
A `suspended` user gets `403 ACCOUNT_SUSPENDED` on every authenticated call.
A seller may only touch their own rows: always filter by `seller_id = req.user.id`; answer `404` (not `403`) for other sellers' ids.
Customers calling `/api/admin/*` or `/api/seller/*` get `403 FORBIDDEN` (tested).

---------------------------------------------------------------------------------------------------------

## 2. Error codes

HTTP status is fixed per code. `details` is optional JSON.

| Status | Codes |
|---|---|
| 400 | `BAD_REQUEST` (malformed JSON body or malformed URL percent-encoding). A malformed `:id` (not a uuid) is `422 VALIDATION` |
| 401 | `UNAUTHENTICATED` |
| 402 | `PAYMENT_FAILED` (simulated decline) |
| 403 | `FORBIDDEN`, `ACCOUNT_SUSPENDED`, `OWN_ITEM`, `NO_PASS` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT`, `EMAIL_TAKEN`, `HANDLE_TAKEN`, `SELLER_EXISTS`, `OFFER_EXISTS` (`details.thread_id`), `ITEM_UNAVAILABLE`, `IN_AUCTION`, `DEAL_INVALID`, `DEAL_EXPIRED`, `CART_INVALID` (`details.items:[{product_id,issue}]`), `EMPTY_CART`, `TOTAL_MISMATCH` (`details.total`), `THREAD_CLOSED`, `NOT_YOUR_TURN`, `THREAD_NOT_NEGOTIABLE`, `NOT_AUCTION_DEAL`, `ALREADY_HAS_PASS`, `AUCTION_ENDED`, `AUCTION_NOT_LIVE` (`details.starts_at`), `LOT_ENDED`, `ALREADY_LEADING`, `BAD_STATE`, `HAS_PASSES`, `NO_LOTS`, `HAS_ORDERS` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 422 | `VALIDATION` (`details:[{path,message}]` from zod, or `{field}` from SQL), `OFFER_ABOVE_PRICE` (`details.list_price`), `OFFER_TOO_LOW` (`details.min_amount`), `BID_TOO_LOW` (`details.min_next_bid`,`details.current_bid`), `AMOUNT_MISMATCH` |
| 429 | `RATE_LIMITED` |
| 500 | `INTERNAL`, `DB_ERROR`, `SERVER_MISCONFIGURED`, `REGISTER_FAILED`, `UPLOAD_UNAVAILABLE`, `NO_ADMIN` |

SQL functions raise business codes with `RAISE EXCEPTION '<CODE>'`; `rpc()` converts them to `HttpError` automatically.
Frontends branch on `error.code`, and may show `error.message` directly.

---------------------------------------------------------------------------------------------------------

## 3. Shared objects

Build these ONLY with the helpers in `server/lib/shape.js`.

**Seller (public)** `{ id, slug, store_name, city, bio, initials, since, rating, reviews_count, verified }`
(+ `status`, `payout_info?` when the owner/admin asks: `toSeller(row,{priv:true})`).  `id` is the seller's user id.

**Product** (from `toProduct` / `toProducts`)
```
{ id, seller_id, seller: Seller, category, brand, name, description, size, condition,
  price, retail|null, discount_pct, images: [..], image|null, tryon_type|null, verified,
  in_auction, status: 'pending'|'live'|'sold'|'rejected', created_at, days_ago,
  // only for owner/admin (priv:true): is_hidden, reject_reason|null, updated_at }
```
Categories: `sneakers | jackets | hoodies | tshirts | watches | accessories`.
Conditions: `Brand New | Like New | Gently Used | Used`. `tryon_type`: `top|shoes|watch|glasses|bag|belt|null`.

**Thread** (negotiation; from `toThreads`)
```
{ id, kind: 'product'|'auction'|'flex',
  status: 'open'|'accepted'|'declined'|'expired'|'completed',
  effective_status,                  // 'expired' once an accepted product deal passes expires_at
  list_price|null, agreed_price|null, last_offer_amount|null, last_offer_by|null, expires_at|null,
  awaiting: 'buyer'|'seller'|null,   // whose turn it is to answer the latest offer (null when closed/auction)
  my_role: 'buyer'|'seller'|null, my_turn: boolean,
  buyer:  { id, name },
  seller: { id, name, store_name|null, slug|null },     // for kind 'auction' the seller is the Chunky Dunky team
  subject: { type: 'product'|'lot'|'flex_item', id, title, brand, image },
  created_at, last_message_at }
```
**Message** (from `toMessages`)
`{ id, seq, thread_id, sender_id|null, sender_role: 'buyer'|'seller'|'system', kind: 'offer'|'counter'|'text'|'system', amount|null, body, created_at, mine }`
`system` messages are notices ("Deal accepted at ₹5,500..."): render them centred, not as chat bubbles.

---------------------------------------------------------------------------------------------------------

## 4. Endpoints

Legend: **[A]** worker A (`products.js`, `cart.js`, `orders.js`), **[B]** worker B (`offers.js`, `seller.js`, `admin.js`),
**[C]** worker C (`auctions.js`, `admin-auctions.js`), **[D]** worker D (`flex.js`, `admin-flex.js`), **[M]** manager (done).
Access column: `pub` anonymous, `auth`, `shop` (= requireShopper), `seller`, `admin`.

### 4.1 Meta and auth [M] (already implemented in `meta.js`, `auth.js`, `uploads.js`)

| Method + path | Access | Body / query | Response |
|---|---|---|---|
| `GET /api/health` | pub | | `{ ok, time, configured }` |
| `GET /api/config` | pub | | `{ supabase_url, supabase_publishable_key, currency:'INR', platform_fee_pct, deal_hours:48, min_offer_pct:20, flex_customers_enabled }` |
| `POST /api/auth/register` | pub | `{ name, email, password(8..72) }` | `201 { user:{ id,email,name,role:'customer' } }`. `409 EMAIL_TAKEN`. Then sign in via `BNL.auth.signIn` |
| `GET /api/auth/me` | auth | | `{ profile:{ id,email,name,role,status,created_at, seller:Seller(priv)\|null, flex_handle\|null, bidder_label (your random public bid pseudonym, "Bidder K7M3Q") } }` |
| `PATCH /api/auth/me` | auth | `{ name }` | `{ profile }` |
| `POST /api/seller/apply` | auth (customer) | `{ store_name, city?, bio? }` | `201 { seller }` with `status:'pending'`. `409 SELLER_EXISTS` |
| `POST /api/uploads/sign` | auth | `{ kind:'product'\|'auction'\|'flex'\|'avatar', content_type }` | `{ bucket, path, token, upload_url, public_url }` (use `BNL.upload(file, kind)`) |

Sign-in is done in the browser (`BNL.auth.signIn(email, password)`), not through this API.
`product` uploads need a seller (or admin), `auction` needs admin.

### 4.2 Catalogue [A] `server/routes/products.js`

| Method + path | Access | Notes |
|---|---|---|
| `GET /api/products` | pub | Query: `q` (matches brand or name, case-insensitive), `category`, `brand` (case-insens exact), `size`, `condition`, `min_price`, `max_price`, `seller` (store slug), `verified=true`, `sort` = `newest`(default) \| `price_asc` \| `price_desc` \| `discount`, `page`, `page_size`. Only products that are `status='live'`, not hidden, and whose seller is `approved`. Response `{ items: Product[], total, page, page_size }`. For `discount`, sort in memory over the filtered set (cap 500 rows) |
| `GET /api/products/facets` | pub | Over the same visible set: `{ categories:[{key,label,count}], brands:[{name,count}], sizes:[{name,count}], conditions:[{name,count}], price:{min,max} }`. Labels: sneakers=Sneakers, jackets=Jackets, hoodies=Sweatshirts & Hoodies, tshirts=T-Shirts, watches=Watches, accessories=Bags & Accessories |
| `GET /api/products/:id` | pub | `{ product, my_offer, in_wishlist }`. Non-live products are visible only to their seller and admins (else 404). `my_offer` = the signed-in buyer's active (open/accepted) negotiation on this product: `{ thread_id, status, effective_status, agreed_price, expires_at }` or `null` (always `null` when anonymous). `in_wishlist` boolean (false when anonymous) |
| `GET /api/sellers` | pub | approved stores: `{ items: (Seller & { product_count })[] }` ordered by rating desc |
| `GET /api/sellers/:slug` | pub | `{ seller: Seller & { product_count }, products: Product[] }` (live, visible). 404 unless approved |

### 4.3 Wishlist, cart, checkout [A] `server/routes/cart.js`  (all `shop`)

**Wishlist**
- `GET /api/wishlist` -> `{ items: Product[], ids: string[] }` (only products still visible)
- `PUT /api/wishlist/:productId` -> `{ ids }` (idempotent add) ; `DELETE /api/wishlist/:productId` -> `{ ids }`
- `POST /api/wishlist/merge` `{ product_ids: string[] (<=100) }` -> `{ ids }` (guest wishlist merged after sign-in; ignores unknown/hidden ids)

**Cart** (pre-owned pieces are one-of-one: quantity is always 1)
- `GET /api/cart` -> `{ items: CartItem[], count, subtotal, has_issues }`
  `CartItem = { id, product: Product, price, list_price, locked_price|null, deal: { id, expires_at }|null, issue: null|'UNAVAILABLE'|'DEAL_EXPIRED' }`.
  Use SQL function `cart_lines(p_user)` for `price` (= effective price), `issue`, `deal_expires_at`; fetch products with `PRODUCT_SELECT` (items whose product row is missing: skip).
  `subtotal` = sum of `price` of items with no issue.
- `POST /api/cart` `{ product_id, deal_id? }` -> `201 { items, count, subtotal, has_issues }` (same body as GET). Calls `add_to_cart`. Errors `ITEM_UNAVAILABLE`, `OWN_ITEM`, `DEAL_INVALID`, `DEAL_EXPIRED`.
  With `deal_id` (an accepted, unexpired offer thread of this buyer for this product) the price is the negotiated one.
- `DELETE /api/cart/:productId` -> cart body ; `DELETE /api/cart` -> cart body (clear)

**Checkout** `POST /api/checkout`
```
body { shipping: { name, phone, line1, line2?, city, state, pincode /^\d{6}$/ },
       payment:  { method:'simulated', outcome?:'success'|'fail', card_number?: string } }
201  { order: Order }
```
Steps (must be in this order): `cart_lines` -> if empty `EMPTY_CART`, if any issue `CART_INVALID` -> total = sum(effective_price) ->
`payments.charge({ amount: total, user: req.user, outcome, card: card_number })` -> `rpc('checkout', { p_user, p_payment_ref: ref, p_expected_total: total, p_shipping, p_provider: 'simulated' })`;
if the RPC throws, call `payments.refund(ref)` and rethrow. Rate-limit: 20 per 10 minutes per user.
Declined payment (`outcome:'fail'` or card `4000000000000002`) -> `402 PAYMENT_FAILED`, nothing is created, the cart is untouched.

### 4.4 Orders [A] `server/routes/orders.js` (all `shop`; sellers see their own purchases here too)

- `GET /api/orders?page` -> `{ items: Order[], total, page, page_size }` newest first
- `GET /api/orders/:id` -> `{ order }` (404 if not yours)

`Order = { id, status:'paid'|'cancelled', fulfillment:'placed'|'shipped'|'delivered', total, payment_provider, payment_ref, shipping, created_at, items: OrderItem[] }`
`OrderItem = { id, product_id|null, lot_id|null, title, brand, image, price, fulfillment_status:'placed'|'shipped'|'delivered', deal_id|null, seller:{ id, store_name, slug }|null }`
Order `fulfillment`: `delivered` if all items delivered, else `shipped` if all are shipped/delivered, else `placed`. `seller:null` = sold by Chunky Dunky (auction win).

### 4.5 Offers / negotiation [B] `server/routes/offers.js`

Create: `POST /api/products/:id/offers` (`shop`) body `{ amount, message?(<=2000) }` -> `201 { thread, messages }` via `submit_offer`.
Errors: `OFFER_EXISTS` (details.thread_id: client opens that thread), `OFFER_TOO_LOW`, `OFFER_ABOVE_PRICE`, `ITEM_UNAVAILABLE`, `IN_AUCTION`, `OWN_ITEM`.

All below are `auth` (SQL verifies participation; non-participants get 404; **admins may also read any thread** via the GET routes):

| Method + path | Body / query | Response |
|---|---|---|
| `GET /api/offers/summary` | `role=buyer\|seller\|all` (default all) | `{ awaiting_me, open, accepted }` counts over my threads (for badges); `role=seller` counts only threads where I am the seller (seller dashboard badge). Register BEFORE `/offers/:id` |
| `GET /api/offers` | `role=buyer\|seller\|all`(default all), `status=open\|accepted\|declined\|expired\|completed\|active`(`active` = open+accepted), `kind=product\|auction\|flex`, `page`, `page_size` | `{ items: Thread[], total, page, page_size }` newest activity first. Calls `rpc('expire_stale_offers')` first |
| `GET /api/offers/:id` | | `{ thread, messages }` (messages oldest first) |
| `GET /api/offers/:id/messages` | `after_seq=N` | `{ items: Message[] }` newer than N (client polling every 3s) |
| `POST /api/offers/:id/messages` | `{ body(1..2000) }` | `201 { thread, messages }` via `offer_text` |
| `POST /api/offers/:id/counter` | `{ amount, body? }` | `{ thread, messages }` via `offer_counter` |
| `POST /api/offers/:id/accept` | | `{ thread, messages }` via `offer_accept` |
| `POST /api/offers/:id/decline` | `{ body? }` | `{ thread, messages }` via `offer_decline` |
| `POST /api/offers/:id/pay` | `{ shipping, payment }` (as checkout) | `201 { order, thread, messages }`. Winner pays an **auction** deal: read the thread, charge `agreed_price`, `complete_auction_deal`, refund on failure. Buyer only |

Rules (enforced in SQL): offer must be `>= 20%` and `<= 100%` of list price; turn-based (you cannot counter or accept your own latest offer: `NOT_YOUR_TURN`);
accepting a product offer locks the price for **48 h** (`expires_at`) and the buyer then does `POST /api/cart { product_id, deal_id: thread.id }`;
text chat works on open/accepted/completed threads; either side can decline an open or accepted thread; auction threads allow chat, decline and `pay` only.
Flex-wall quotes (kind `flex`) use the same endpoints; accepting one records the agreed price and the two people continue in chat.

### 4.6 Seller API [B] `server/routes/seller.js` (all `seller`)

| Method + path | Notes |
|---|---|
| `GET /api/seller/me` | `{ seller }` with `status` and `payout_info` |
| `PATCH /api/seller/me` | `{ store_name?, city?, bio?, payout_info? (object <=2KB) }` -> `{ seller }` |
| `GET /api/seller/products` | `status=pending\|live\|sold\|rejected\|hidden`, `q`, `page`. Own products, all statuses, `priv:true` shape. `hidden` = live with `is_hidden` |
| `POST /api/seller/products` | `{ category, brand, name, description?, size?, condition, price, retail?, images:[...](<=8), tryon_type? }` -> `201 { product }` with `status:'pending'` (needs admin approval) |
| `GET /api/seller/products/:id` | own only (404 otherwise) |
| `PATCH /api/seller/products/:id` | any of the create fields plus `is_hidden`. Cannot edit `sold` (409 `BAD_STATE`). Changing `name`, `brand`, `description`, `category` or `images` on a `live` or `rejected` product sends it back to `pending` (re-approval) and clears `reject_reason`. Changing only `price`, `retail`, `size`, `condition`, `tryon_type`, `is_hidden` keeps it live. Never accept `status`, `seller_id`, `verified` from the body |
| `DELETE /api/seller/products/:id` | allowed when the product has no order items and is not in an auction, else `409 HAS_ORDERS` / `IN_AUCTION` (suggest hiding) |
| `GET /api/seller/orders` | `fulfillment_status`, `page`. Order items of this seller: `{ items: [{ id, order_id, ordered_at, product_id, title, brand, image, price, fee, net, fulfillment_status, buyer_name, shipping }] }`. `fee = round(price * platform_fee_pct/100)`, `net = price - fee` |
| `PATCH /api/seller/orders/:itemId` | `{ fulfillment_status:'shipped'\|'delivered' }`, exactly one step at a time (`placed->shipped`, then `shipped->delivered`; skipping a step is `409 BAD_STATE`), own items only -> `{ item }` |
| `GET /api/seller/offers` | same as `GET /api/offers?role=seller` (product and flex threads where I am the seller) |
| `GET /api/seller/stats` | `{ products:{pending,live,sold,rejected,hidden}, orders:{ items_sold, gross, fee, net, awaiting_shipment }, offers:{ open, awaiting_me }, by_month:[{ month:'2026-11', items, gross, net }] (last 6 months, oldest first) }` |

### 4.7 Admin API [B] `server/routes/admin.js` (all `admin`; write an `audit()` entry for every change)

| Method + path | Notes |
|---|---|
| `GET /api/admin/stats` | `{ users:{customers,sellers,admins}, sellers:{pending,approved,suspended}, products:{pending,live,sold,rejected}, orders:{ count, gmv }, offers:{open,accepted}, auctions:{scheduled,live,ended}, flex:{ profiles, items, open_quotes }, orders_by_day:[{ day:'2026-11-30', count, total }] (last 14 days), recent:{ orders:[...5], signups:[...5] } }` |
| `GET /api/admin/sellers` | `status`. `{ items: [{ seller: Seller(priv), owner:{ id,name,email }, product_counts:{ live, pending, sold } }] }` |
| `PATCH /api/admin/sellers/:userId` | `{ status:'approved'\|'suspended'\|'pending', verified? }` -> `rpc('admin_set_seller_status')` -> `{ seller }` (approving promotes the profile to role seller) |
| `GET /api/admin/products` | `status` (default `pending`), `q`, `seller` (slug), `page`. All sellers, `priv:true` |
| `PATCH /api/admin/products/:id` | `{ status:'live'\|'rejected'\|'pending', reject_reason?, verified? }`. `rejected` requires `reject_reason` (422). `sold` products cannot change (409 `BAD_STATE`) -> `{ product }` |
| `GET /api/admin/orders` | `page`. `{ items: (Order & { buyer:{id,name,email} })[] }` |
| `GET /api/admin/offers` | `kind`, `status`, `page` -> `{ items: Thread[] }` ALL threads (`my_role` null) |
| `GET /api/admin/users` | `role`, `q` (name/email), `page` -> `{ items: [{ id,name,email,role,status,created_at }] }` |
| `PATCH /api/admin/users/:id` | `{ status:'active'\|'suspended' }`. Cannot change yourself or another admin (403) -> `{ user }` |
| `GET /api/admin/audit` | `page` -> `{ items: [{ id, actor:{id,name}\|null, action, entity, entity_id, meta, created_at }] }` newest first |

### 4.8 Auctions, public [C] `server/routes/auctions.js`

Objects:
```
Auction = { id, title, description, cover_image|null, starts_at, ends_at, status:'scheduled'|'live'|'ended', pass_token_amount,
            lot_count, has_pass, created_at }          // drafts are never returned here
Lot     = { id, auction_id, position, product_id|null, title, brand, description, images, image|null,
            starting_bid, min_increment, current_bid|null, bid_count, min_next_bid, reserve_met,
            ends_at, status:'open'|'sold'|'unsold', live_state:'upcoming'|'live'|'ended',
            current_bidder_label|null, i_am_leading, final_price|null }     // the reserve amount is NEVER returned
Bid     = { id, lot_id, amount, bidder_label, created_at, mine }
```
`status` of an Auction is *effective*, computed from time so it is right even between cron ticks: `ended` if the DB says ended or every lot's `ends_at` has passed;
else `live` if `now >= starts_at`; else `scheduled`. `live_state` for a lot likewise. `min_next_bid = current_bid === null ? starting_bid : current_bid + min_increment`.
Every auction endpoint first calls `rpc('tick_auctions')`. Every response includes `server_time` (ISO now).

| Method + path | Access | Response |
|---|---|---|
| `GET /api/auctions` | pub | `status=scheduled\|live\|ended\|upcoming` (`upcoming` = scheduled+live, default all non-draft) -> `{ items: Auction[], server_time }` ordered by `starts_at` |
| `GET /api/auctions/next` | pub | the live auction if any, else the soonest scheduled one -> `{ auction: (Auction & { lots: Lot[] }) \| null, server_time }`. Drives the homepage slide |
| `GET /api/auctions/:id` | pub | `{ auction, lots: Lot[], server_time }` (404 for drafts) |
| `POST /api/auctions/:id/pass` | shop | body `{ payment:{ method:'simulated', outcome?, card_number? } }` -> `201 { pass:{ id, auction_id, amount, created_at }, auction }`. Pre-check for an existing pass (`ALREADY_HAS_PASS`) BEFORE charging; charge `pass_token_amount` (skip the charge when it is 0, ref `free`); `reserve_pass`; refund if it throws |
| `GET /api/lots/:id` | pub | `{ lot, bids: Bid[] (latest 20, newest first), server_time }` |
| `POST /api/lots/:id/bids` | shop | body `{ amount }` -> `201 { bid, lot, server_time }`. Rate limit 30/min/user. Errors: `NO_PASS`, `AUCTION_NOT_LIVE`, `LOT_ENDED`, `BID_TOO_LOW`, `ALREADY_LEADING`, `OWN_ITEM`, `FORBIDDEN` |

Winners: when a lot ends with `reserve_met`, SQL creates a thread `kind:'auction'` between the winner and the Chunky Dunky admin; it appears in `GET /api/offers`.
Anti-sniping: a bid within `snipe_window_seconds` (default 120) of a lot's end pushes that lot's `ends_at` to `now + snipe_extension_seconds` (default 120).
Live updates: browsers subscribe to Realtime on `auction_lots` / `bids` (`BNL.live.subscribe`), with 2 s polling of `GET /api/auctions/:id` as fallback.
**Bidder privacy:** public bids show only a random pseudonym (`bidder_label`, e.g. `Bidder K7M3Q`, stored on the profile, unique, NOT derived from the user id and the same in every auction).
The identity columns (`bids.user_id`, `auction_lots.current_bidder_id`, `auction_lots.winner_id`) are not readable with the browser key and are stripped from Realtime payloads.
API responses compute `i_am_leading` server-side. For Realtime rows `BNL.live.normalizeLot` sets `i_am_leading` by comparing `current_bidder_label` with `BNL.auth.me.bidder_label` (returned by `GET /api/auth/me`).
A Realtime `auction_lots` row carries only: id, auction_id, product_id, position, title, brand, description, images_json, starting_bid, min_increment, current_bid, current_bidder_label, bid_count, reserve_met, ends_at, status, final_price, created_at
(no `live_state`, `image`, `my_*`): merge it into the lot you already have from `GET /api/auctions/:id`, and recompute `live_state` from `starts_at`/`ends_at` and `BNL.clock`. Changes to the `auctions` row itself (scheduled to live) are NOT broadcast: take them from the poll or the lot events.

### 4.9 Auctions, admin [C] `server/routes/admin-auctions.js` (all `admin`; audit every change)

| Method + path | Notes |
|---|---|
| `GET /api/admin/auctions` | `status`. All incl. drafts: `{ items: (Auction & { raw_status, pass_count, bid_count, pass_revenue })[] }` (`raw_status` = DB status) |
| `POST /api/admin/auctions` | `{ title, description?, cover_image?, starts_at, ends_at, pass_token_amount (>=0), snipe_window_seconds?, snipe_extension_seconds? }` -> `201 { auction }` as `draft`, `created_by = admin`. `ends_at` must be after `starts_at` (422) |
| `GET /api/admin/auctions/:id` | `{ auction, lots: (Lot & { base_bid })[], passes:[{ user:{id,name,email}, amount, created_at }], bids:[{ id, lot_id, amount, bidder:{id,name,email}, created_at }] (latest 100) }` |
| `PATCH /api/admin/auctions/:id` | same fields as create, only while raw status is `draft`/`scheduled`; `pass_token_amount` locked once a pass exists (`409 HAS_PASSES`); live/ended -> `409 BAD_STATE`. Moving `ends_at` moves the lots with it (DB trigger) |
| `DELETE /api/admin/auctions/:id` | only `draft`, or `scheduled` with no passes -> `{ ok:true }` |
| `POST /api/admin/auctions/:id/lots` | `{ title, brand?, description?, images:[...], starting_bid, base_bid, min_increment, product_id?, position? }`; `base_bid >= starting_bid` (422). If `product_id` is given the product must exist and be `live`, and missing `title/brand/images` default from it. Only while auction is draft/scheduled. Insert the lot, then its row in `auction_lot_reserves` (delete the lot if that fails) -> `201 { lot }` (admin Lot incl. `base_bid`) |
| `PATCH /api/admin/lots/:id` | lot fields + `base_bid`; only while the auction is draft/scheduled and the lot has no bids |
| `DELETE /api/admin/lots/:id` | same conditions -> `{ ok:true }` |
| `POST /api/admin/auctions/:id/publish` | draft -> scheduled (needs >= 1 lot) via `auction_admin_action` -> `{ auction }` |
| `POST /api/admin/auctions/:id/unpublish` | scheduled -> draft (only before any pass is sold: `HAS_PASSES`) |
| `POST /api/admin/auctions/:id/start` | scheduled -> live now (`starts_at` moves to now) |
| `POST /api/admin/auctions/:id/stop` | live -> ended now; settles lots, creates winner threads -> `{ auction, result:{ sold, unsold } }` |

### 4.10 Flex Wall [D] `server/routes/flex.js`

```
FlexItem = { id, owner:{ handle, name, avatar_url|null }, title, brand, images, image|null, note, est_value, visibility:'public'|'private',
             status:'active'|'removed', like_count, liked_by_me, quote_count (owner only, else null), created_at }
FlexProfile = { handle, name, headline, bio, avatar_url|null, city, is_public, hidden_by_admin, follower_count, following_count, item_count, total_value,
                followed_by_me, is_me, created_at }
```
`hidden_by_admin: true` means moderators hid this wall: it is invisible to everyone but the owner and admins, and `PUT /api/flex/me { is_public: true }` cannot undo it
(a database trigger keeps `is_public` false while the flag is set). The owner's manage screen should show a notice. `PATCH /api/admin/flex/profiles/:userId { is_public }` sets/clears the flag.
Handles: `^[a-z0-9_]{3,24}$`, not one of `me top items follow admin api feed` (422), unique (`409 HANDLE_TAKEN`).
Who may have a wall: any non-admin when `flex_customers_enabled`, else sellers only (403).
Register fixed paths **before** `/flex/:handle`.

| Method + path | Access | Notes |
|---|---|---|
| `GET /api/flex` | pub | community feed: `{ items: FlexItem[], total, page, page_size }`, newest first, only public+active items of public profiles. `liked_by_me` filled when signed in |
| `GET /api/flex/top` | pub | `limit` (default 20, max 50) -> `{ items:[{ rank, handle, name, city, headline, avatar_url, pieces, value, thumbs:[<=3 image refs], follower_count }] }` ranked by sum of `est_value` of public active items. Drives `collections.js` |
| `GET /api/flex/me` | auth | `{ profile: FlexProfile\|null, items: FlexItem[] }` all my items incl. private/removed |
| `PUT /api/flex/me` | auth | `{ handle, headline?, bio?, avatar_url?, city?, is_public? }` create or update -> `{ profile }` |
| `GET /api/flex/:handle` | pub | `{ profile, items: FlexItem[] }`; owner sees private items too; 404 if the profile is not public (unless me/admin) |
| `POST /api/flex/items` | auth | `{ title, brand?, images:[...], note?, est_value?, visibility? }` (needs a profile, else 409 `BAD_STATE`) -> `201 { item }` |
| `PATCH /api/flex/items/:id` / `DELETE` | auth | owner only; a `removed` item cannot be re-published by the owner |
| `POST /api/flex/items/:id/like` / `DELETE` | shop | `{ liked, like_count }` via `flex_toggle_like` |
| `POST /api/flex/items/:id/quote` | shop | `{ amount, message? }` -> `201 { quote:{ id, item_id, amount, message, status, created_at }, thread }` via `flex_send_quote`. Lands in the owner's offers inbox. `OFFER_EXISTS`, `OWN_ITEM` |
| `POST /api/flex/follow/:handle` / `DELETE` | shop | `{ following, follower_count }`; following yourself -> 422 |

### 4.11 Flex Wall moderation [D] `server/routes/admin-flex.js` (all `admin`; audit)

- `GET /api/admin/flex/items` `status=active\|removed`, `q`, `page` -> `{ items: (FlexItem & { owner_id, owner_name, owner_email })[] }`
- `PATCH /api/admin/flex/items/:id` `{ status:'active'\|'removed' }` -> `{ item }`
- `GET /api/admin/flex/profiles` `q`, `page` -> `{ items: (FlexProfile & { user_id, email })[] }`
- `PATCH /api/admin/flex/profiles/:userId` `{ is_public }` -> `{ profile }`
- `GET /api/admin/flex/quotes` `page` -> recent quotes `{ items:[{ id, item_title, amount, message, status, buyer:{id,name}, owner:{id,name}, thread_id, created_at }] }`

---------------------------------------------------------------------------------------------------------

## 5. SQL functions (called through `rpc(name, args)`, service role only)

| Function | Args | Returns | Notes |
|---|---|---|---|
| `cart_lines` | `p_user` | rows `{ cart_item_id, product_id, list_price, locked_price, deal_id, deal_expires_at, effective_price, issue }` | single source of cart pricing |
| `add_to_cart` | `p_user, p_product, p_deal?` | `{ cart_item_id }` | |
| `checkout` | `p_user, p_payment_ref, p_expected_total, p_shipping, p_provider` | `{ order_id, total }` | atomic: locks products, creates order + items, marks sold, completes deals, clears cart |
| `submit_offer` | `p_buyer, p_product, p_amount, p_message` | `{ thread_id }` | |
| `offer_text` / `offer_counter` / `offer_accept` / `offer_decline` | `p_user, p_thread, ...` | `{ thread_id, ... }` | |
| `complete_auction_deal` | `p_user, p_thread, p_payment_ref, p_expected_total, p_shipping, p_provider` | `{ order_id, total }` | |
| `expire_stale_offers` | | count | expires accepted deals past 48 h |
| `tick_auctions` | | `{ started, settled }` | also run every minute by pg_cron |
| `auction_admin_action` | `p_admin, p_auction, p_action` (`publish\|unpublish\|start\|stop`) | `{ status }` | |
| `reserve_pass` | `p_user, p_auction, p_payment_ref, p_amount` | `{ pass_id }` | |
| `place_bid` | `p_user, p_lot, p_amount` | `{ bid_id, amount, min_next_bid, ends_at, extended, reserve_met, bidder_label }` | row-locked; validates window, pass, increment |
| `flex_send_quote` | `p_buyer, p_item, p_amount, p_message` | `{ quote_id, thread_id }` | |
| `flex_toggle_like` | `p_user, p_item, p_like` | `{ liked, like_count }` | |
| `admin_set_seller_status` | `p_admin, p_user, p_status, p_verified?` | `{ user_id, status }` | |

Tables (see `schema.sql`): `profiles, sellers, products, wishlist_items, cart_items, orders, order_items, offer_threads, offer_messages,
auctions, auction_lots, auction_lot_reserves (private), auction_passes, bids, flex_profiles, flex_items, flex_likes, flex_follows, flex_quotes, audit_log`.
RLS is on for every table; the API bypasses it with the service key, so **authorisation lives in your route code**.

---------------------------------------------------------------------------------------------------------

## 6. Business rules (summary)

- **No "Buy now".** Customers add to cart or negotiate. A product page shows *Add to cart* (list price) and *Negotiate / Talk to the seller*.
- **Deals:** accepted offer = price locked 48 h for that buyer; add to cart with `deal_id`; checkout uses the locked price; expired deal -> cart line shows `DEAL_EXPIRED` and checkout is refused (`CART_INVALID`) until removed/renegotiated.
- **Availability:** a product is buyable if `live`, not hidden, seller `approved`, not in a scheduled/live auction, and not the buyer's own. Checkout marks products `sold` atomically; the second of two simultaneous buyers gets `CART_INVALID/UNAVAILABLE`.
- **Seller commission:** `platform_fee_pct` (10) is taken from seller earnings (`fee`, `net` in seller views). Display only; no payouts in this version.
- **Auctions:** admin creates draft -> adds lots (starting bid, hidden reserve `base_bid`, min increment) -> publish -> customers buy a pass (simulated token payment) -> only pass holders bid -> lot ends (anti-sniping may extend it) -> if the reserve is met the winner gets a deal thread with the admin and pays from it (`/offers/:id/pay`); otherwise the lot is `unsold`.
- **Simulated payments:** no real money. `payment.outcome:'fail'` or card `4000000000000002` -> `402 PAYMENT_FAILED`. Interface in `server/payments/` so Razorpay can replace it later.
- **Sign-up:** email auto-confirmed (no email service yet). Anyone can register as a customer; seller status needs admin approval; admin is seed-only.

---------------------------------------------------------------------------------------------------------

## 7. Frontend structure and cross-page links

Deviation from the original plan: dashboards live in **top-level folders** (`admin/`, `seller/`, `flex/`, `shared/`), not under `public/`.
A `public/` folder makes Vercel serve ONLY that folder and would hide the storefront. URLs are the same: `/admin/`, `/seller/`, `/flex/`.
In HTML **always use absolute paths** (`/shared/dash.css`, `/admin/admin.js`), because `/admin` may be opened without a trailing slash.

Every page loads, in order:
```html
<script src="/vendor/supabase.js"></script>   <!-- local copy of supabase-js 2.120.0, no CDN -->
<script src="/bnl-client.js"></script>
<!-- dashboards: -->  <link rel="stylesheet" href="/shared/dash.css"> <script src="/shared/dash.js"></script>
```
Fonts (`Anton`, `Inter`, `Space Mono`) via the same Google Fonts link the storefront uses.

| Area | URL | Files | Worker |
|---|---|---|---|
| Storefront core | `/` | `index.html`, `app.js`, `data.js`, `styles.css`, and (minimal edits only, to read live data) `pricetrend.js`, `tryon.js` | Storefront 1 (SF1) |
| Storefront negotiation + auctions | on `/` | `offers-ui.js`, `auction-ui.js`, `extra.css` (already linked/loaded by `index.html`, before `app.js`) | Storefront 2 (SF2) |
| Top collections section | on `/` | `collections.js` (keeps `window.BNL_flex = { html(), init() }`, now fetching `/api/flex/top`) | Flex UI |
| Flex Wall | `/flex/` feed, `/flex/?u=<handle>` profile, `/flex/?me=1` manage my wall | `flex/index.html`, `flex/flex.js`, `flex/flex.css` | Flex UI |
| Seller dashboard | `/seller/` | `seller/index.html`, `seller/seller.js`, `seller/seller.css` | Seller UI |
| Admin dashboard | `/admin/` | `admin/index.html`, `admin/admin.js`, `admin/admin.css` | Admin UI |

`intro.js` and `tryon-data.js` are off limits to everyone (the intro has its own private data).

### `window.BNL` is shared: MERGE, never replace
`bnl-client.js` creates `window.BNL` (api, auth, live, fmt, ...). The existing storefront also exports helpers there for `tryon.js`
(`app.js` currently ends with `window.BNL = { openModal, toast, addToCart, prodOf, esc, inr, ICON }`, which would wipe the client).
SF1 must change that line to `Object.assign(window.BNL = window.BNL || {}, { ... })`. Nobody may ever assign `window.BNL = ...`.

### Storefront hash routes other pages may link to (SF1 implements the router; SF2 renders offers)
`/#/` home · `/#/product/<productId>` · `/#/store/<slug>` · `/#/offers` inbox · `/#/offers/<threadId>` thread · `/#/orders` · `/#/orders/<orderId>` ·
`/#/auctions` (scrolls to the auction section) · `/#/login?next=<url-encoded path>` (opens the sign-in/register modal; after a successful sign-in the page
navigates to `next`, but ONLY if it is a same-origin path starting with a single `/`, otherwise to `/#/`).
Header: a **Flex Wall** link to `/flex/`; a profile menu with My orders, My offers (with a badge from `BNL_offers.badge()`), and by role *Seller dashboard* `/seller/` or *Admin* `/admin/`; a **Sign in / Register** modal using `BNL.auth`.

### Interface between SF1 and SF2 (frozen; both sides code to this)
SF1 exposes on `window.BNL` (merged): `openModal(html, dark?, extra?)`, `closeModal()`, `toast(msg)`, `esc`, `inr`, `ICON`,
`requireLogin() -> Promise<profile|null>` (opens the sign-in modal when anonymous; resolves with the profile once signed in, or `null` if dismissed),
`refreshCart()` (reload the cart badge/drawer from `GET /api/cart`), `navigate(hash)` (e.g. `navigate('#/offers/abc')`), `prodOf(id)`.
SF1 calls, SF2 implements:
- `window.BNL_offers = { openNegotiate(productId), mount(el, threadId|null) -> cleanup(), badge() -> Promise<number> }`
  `openNegotiate` opens the "Talk to the seller" modal for a product (login required via `requireLogin`; offer amount + optional message; handles `OFFER_EXISTS` by opening that thread; on success navigates to `#/offers/<threadId>`).
  `mount` renders the inbox (threadId null) or one thread (chat, offer/counter/accept/decline, "Add to cart at <price>" for an accepted product deal with countdown, "Pay for this lot" for auction deals) into `el`, polling every 3 s; the returned `cleanup()` stops timers. `badge()` = number of threads where it is my turn (`GET /api/offers/summary`).
- `window.BNL_auction = { html() -> string, init(), destroy() }`
  `html()` = the homepage auction section (`<section id="auction">`) showing the next auction from `GET /api/auctions/next` (title, date, countdown from `BNL.clock`, lot previews with starting bid, **Reserve your pass** button) plus an auctions list (upcoming / live / ended); `init()` runs after SF1 mounts the HTML and starts timers, Realtime (`BNL.live.subscribe`) and the pass/bid modals; `destroy()` is called when leaving the home view.
SF1 renders on the product page a **Negotiate / Talk to the seller** button (`data-action="negotiate"`) that calls `BNL_offers.openNegotiate(id)`, and when `product.my_offer` exists a **View negotiation** link to `#/offers/<thread_id>`. There is **no "Buy now"** anywhere.

Student market (`STUDENT_*` in `data.js`): stays a static demo, not backed by the API. Its items cannot be added to the real cart or negotiated; show a small "demo listing" notice instead.
Legacy field mapping for existing storefront code: `cat`=`category`, `cond`=`condition`, `img`=`image`, `vendor`=`seller.slug`, `days`=`days_ago`, `tryon`=`tryon_type`, `verified`=`verified`.

---------------------------------------------------------------------------------------------------------

## 8. Demo data and logins (seeded; see `server/db/seed.sql`)

| Account | Email | Role | Password |
|---|---|---|---|
| Admin | `admin@bootnloot.demo` | admin | `BootDemo#2026` |
| Seller 1 (Rahul Shah, store **Sneaker Syndicate**) | `seller1@bootnloot.demo` | seller | `BootDemo#2026` |
| Seller 2 (Neha Arora, store **The Luxury Rack**) | `seller2@bootnloot.demo` | seller | `BootDemo#2026` |
| Customer 1 (Aarav Mehta) | `customer1@bootnloot.demo` | customer | `BootDemo#2026` |
| Customer 2 (Diya Kapoor) | `customer2@bootnloot.demo` | customer | `BootDemo#2026` |

Seeded: 6 approved stores (4 without a login), 24 live products, 1 pending seller application (`thrift-theory`), 24 flex profiles (20 collectors for "Top collections", 4 demo accounts),
one auction **The Vault Auction** (3 lots, pass ₹2,500, starts ~3 days after seeding, status `scheduled`), and two open offer threads:
customer1 -> Free Run Flyknit (seller1, offer ₹5,500) and customer2 -> Barocco Silk Shirt (seller2, offer ₹20,000).
Other seeded accounts (`store-*`, `collector-*`, `applicant`) have random unknown passwords.
`npm run refresh-demo` re-creates a future demo auction when the seeded one has passed. `npm run rotate-demo-passwords -- <newPassword>` changes the five demo passwords (do this before a public deployment).

### Rules for tests (QA)
- Tests create their own data (unique names/emails with a timestamp) and use fresh auctions with `starts_at` seconds away; never rely on the seeded auction's dates.
- Do not mutate the seeded threads, the seeded auction or the seeded product rows destructively (sell the seeded products only in tests that restore nothing: prefer products the test created itself via the seller API and approved via the admin API).
- Never hit `/api` with the secret key; use real sign-ins (`BNL`-style password login against Supabase Auth) to obtain tokens.

---------------------------------------------------------------------------------------------------------

## 9. File ownership (edit only your own files)

| Worker | Owns |
|---|---|
| Manager | `server/app.js`, `server/dev.js`, `server/lib/*`, `server/db/*`, `server/routes/{meta,auth,uploads}.js`, `api/index.js`, `vercel.json`, `.vercelignore`, `package.json`, `bnl-client.js`, `shared/*`, `docs/*`, `README.md` |
| A: catalogue, cart, orders | `server/routes/{products,cart,orders}.js` |
| B: offers, seller API, admin API | `server/routes/{offers,seller,admin}.js` |
| C: auctions | `server/routes/{auctions,admin-auctions}.js`, `server/payments/*` (extend, keep the `charge`/`refund` signatures) |
| D: flex wall API | `server/routes/{flex,admin-flex}.js` |
| Storefront 1 (core shop, auth, cart, orders, router) | `index.html`, `app.js`, `data.js`, `styles.css`, `pricetrend.js`, `tryon.js` (minimal) |
| Storefront 2 (negotiation UI, auction UI) | `offers-ui.js`, `auction-ui.js`, `extra.css` |
| Admin UI | `admin/*` |
| Seller UI | `seller/*` |
| Flex UI | `collections.js`, `flex/*` |
| QA | `tests/*` (reports bugs to the manager; never edits other files) |

Rules: follow this contract exactly; no real money or external services; all prices in INR; every route enforces its role server-side; escape all user text;
do not add dependencies (ask the manager); do not touch `.env`, git, or Supabase (schema changes go through the manager).
