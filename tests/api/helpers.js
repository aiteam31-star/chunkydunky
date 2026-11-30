// QA-API helpers (tag QA). Shared by every tests/api/*.test.js file.
//
// Importing this module:
//   1. sets TEST_TAG=QA (so dev-tools' cleanup() removes only QA's throwaway data),
//   2. starts the Express app IN-PROCESS on an ephemeral port (http.createServer(app).listen(0)),
//   3. points dev-tools' API_BASE at it,
//   4. registers an after() hook that closes the server.
//
// Every response that goes through req()/api() is inspected automatically:
//   - the SECRET key (or any service_role JWT / sb_secret_ token) must never appear in a body or header,
//   - error bodies must never leak stack traces, file paths or SQL/PostgREST internals,
//   - error bodies must have the contract shape and an (error.code, HTTP status) pair from the contract table.
// A violation throws immediately, so the test that triggered it fails with a precise message.
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { after } from 'node:test';

process.env.TEST_TAG = 'QA';

// ------------------------------------------------------------------------------------------------ server
const { default: app } = await import('../../server/app.js');
const server = http.createServer(app);
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
server.unref();
export const PORT = server.address().port;
export const BASE = `http://127.0.0.1:${PORT}`;
process.env.API_BASE = BASE;
export const ENV = { url: process.env.SUPABASE_URL, publishable: process.env.SUPABASE_PUBLISHABLE_KEY };
const SECRET = process.env.SUPABASE_SECRET_KEY || '';
if (!SECRET || !ENV.url || !ENV.publishable) throw new Error('QA: SUPABASE_* variables are missing (run through `npm test` / node --env-file=.env)');

export function closeServer() {
  return new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
}
after(() => closeServer());

const tools = await import('../../server/db/dev-tools.js');
export const { TEST_PREFIX, ACCOUNTS, SEED, DEMO_PASSWORD, userId, cleanup, login } = tools;
export { admin } from '../../server/lib/supabase.js';
import { admin } from '../../server/lib/supabase.js';

// ------------------------------------------------------------------------------------------------ contract tables
/** error.code -> HTTP status, from docs/API_CONTRACT.md section 2 */
export const ERROR_STATUS = {
  BAD_REQUEST: 400, UNAUTHENTICATED: 401, PAYMENT_FAILED: 402,
  FORBIDDEN: 403, ACCOUNT_SUSPENDED: 403, OWN_ITEM: 403, NO_PASS: 403, NOT_FOUND: 404,
  CONFLICT: 409, EMAIL_TAKEN: 409, HANDLE_TAKEN: 409, SELLER_EXISTS: 409, OFFER_EXISTS: 409, ITEM_UNAVAILABLE: 409, IN_AUCTION: 409,
  DEAL_INVALID: 409, DEAL_EXPIRED: 409, CART_INVALID: 409, EMPTY_CART: 409, TOTAL_MISMATCH: 409, THREAD_CLOSED: 409, NOT_YOUR_TURN: 409,
  THREAD_NOT_NEGOTIABLE: 409, NOT_AUCTION_DEAL: 409, ALREADY_HAS_PASS: 409, AUCTION_ENDED: 409, AUCTION_NOT_LIVE: 409, LOT_ENDED: 409,
  ALREADY_LEADING: 409, BAD_STATE: 409, HAS_PASSES: 409, NO_LOTS: 409, HAS_ORDERS: 409,
  PAYLOAD_TOO_LARGE: 413,
  VALIDATION: 422, OFFER_ABOVE_PRICE: 422, OFFER_TOO_LOW: 422, BID_TOO_LOW: 422, AMOUNT_MISMATCH: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500, DB_ERROR: 500, SERVER_MISCONFIGURED: 500, REGISTER_FAILED: 500, UPLOAD_UNAVAILABLE: 500, NO_ADMIN: 500,
};

/** Zero uuid: a syntactically valid id that exists nowhere (answers 404 / NOT_FOUND). */
export const NIL = '00000000-0000-0000-0000-000000000000';
export const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
export const rand = (n = 4) => crypto.randomBytes(n).toString('hex');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------ leak detection
const SERVICE_JWT = /eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;
const STACK_OR_SQL = [
  /\n\s+at\s+\S+.*\(.*:\d+:\d+\)/, /\bat\s+file:\/\//, /node_modules/, /\/Users\/\w+/, /\bserver\/(routes|lib)\//,
  /\bPGRST\d{3}\b/, /\bSQLSTATE\b/i, /\b(violates|duplicate key value violates) (foreign key|unique|check|not-null)/i,
  /relation "[^"]+" does not exist/i, /syntax error at or near/i, /column "[^"]+" (of relation|does not exist)/i,
  /\binvalid input syntax for type\b/i, /\bpg_catalog\b/, /permission denied for (table|function|schema)/i,
  /\bSELECT\b[\s\S]{0,80}\bFROM\b/, /\bINSERT INTO\b/i, /<!doctype html|<html/i,
];

function leakProblems(method, path, status, text, headers) {
  const where = `${method} ${path.split('?')[0]} -> ${status}`;
  const problems = [];
  const all = [text, ...[...headers.entries()].map(([k, v]) => `${k}: ${v}`)];
  for (const chunk of all) {
    if (chunk.includes(SECRET)) problems.push(`SECRET KEY VALUE present in a response (${where})`);
    if (/sb_secret_[A-Za-z0-9_-]{8,}/.test(chunk)) problems.push(`an sb_secret_ token is present in a response (${where})`);
    for (const m of chunk.matchAll(SERVICE_JWT)) {
      try { if (JSON.parse(Buffer.from(m[1], 'base64url').toString()).role === 'service_role') problems.push(`a service_role JWT is present in a response (${where})`); } catch { /* not json */ }
    }
  }
  if (status >= 400) {
    for (const re of STACK_OR_SQL) if (re.test(text)) problems.push(`error body leaks internals matching ${re} (${where}): ${text.slice(0, 200)}`);
  }
  return problems;
}

function contractProblems(method, path, status, json, text) {
  if (status < 400) return [];
  const where = `${method} ${path.split('?')[0]} -> ${status}`;
  if (!json || typeof json !== 'object' || !json.error) return [`error response is not {error:{...}} JSON (${where}): ${String(text).slice(0, 160)}`];
  const keys = Object.keys(json);
  const ek = Object.keys(json.error);
  const out = [];
  if (keys.length !== 1) out.push(`error body has extra top-level keys ${keys} (${where})`);
  for (const k of ek) if (!['code', 'message', 'details'].includes(k)) out.push(`error has unexpected key "${k}" (${where})`);
  if (typeof json.error.code !== 'string' || typeof json.error.message !== 'string') out.push(`error.code/message must be strings (${where})`);
  const want = ERROR_STATUS[json.error.code];
  if (want === undefined) out.push(`error code "${json.error.code}" is not in the contract table (${where})`);
  else if (want !== status) out.push(`error code ${json.error.code} must answer HTTP ${want} but answered ${status} (${where})`);
  return out;
}

// ------------------------------------------------------------------------------------------------ HTTP
/**
 * One API call. Returns { status, body (parsed JSON or null), text, headers, ok }. Never throws on HTTP errors.
 *   opts.raw      send this exact string as the body (for malformed JSON / odd content types)
 *   opts.headers  extra request headers
 *   opts.lenient  skip the contract-shape check (leak checks always run)
 */
export async function req(token, method, path, body, opts = {}) {
  const url = BASE + (path.startsWith('/api') ? path : '/api' + path);
  const headers = { Accept: 'application/json', ...(opts.headers ?? {}) };
  let payload;
  if (opts.raw !== undefined) payload = opts.raw;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(opts.timeout ?? 90_000) });
      break;
    } catch (e) {
      if (attempt >= 1) throw new Error(`fetch failed for ${method} ${path}: ${e?.cause?.code || e?.message}`);
      await sleep(300);
    }
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  const problems = leakProblems(method, path, res.status, text, res.headers);
  if (!opts.lenient) problems.push(...contractProblems(method, path, res.status, json, text));
  if (problems.length) throw new Error(`QA response inspection failed:\n  ${problems.join('\n  ')}`);
  return { status: res.status, body: json, text, headers: res.headers, ok: res.ok };
}
export const api = req;
export const GET = (t, p, o) => req(t, 'GET', p, undefined, o);
export const POST = (t, p, b = {}, o) => req(t, 'POST', p, b, o);
export const PUT = (t, p, b = {}, o) => req(t, 'PUT', p, b, o);
export const PATCH = (t, p, b = {}, o) => req(t, 'PATCH', p, b, o);
export const DEL = (t, p, b, o) => req(t, 'DELETE', p, b, o);

/** assert status (number or array of numbers) and, for errors, the error code */
export function expectStatus(r, status, code, label = '') {
  const ok = Array.isArray(status) ? status.includes(r.status) : r.status === status;
  assert.ok(ok, `${label} expected HTTP ${status}${code ? ' ' + code : ''} but got ${r.status} ${r.body?.error ? r.body.error.code + ': ' + r.body.error.message : r.text.slice(0, 200)}`);
  if (code) assert.equal(r.body?.error?.code, code, `${label} error code (HTTP ${r.status}: ${r.text.slice(0, 200)})`);
  return r;
}
export const ok = (r, label = '', status = 200) => expectStatus(r, status, undefined, label);

// ------------------------------------------------------------------------------------------------ users and roles
const created = { users: [] };

/** throwaway customer: { id, email, password, token } */
export async function makeUser(name) {
  const u = await tools.testUser(name ?? `${TEST_PREFIX} User ${rand(2)}`);
  created.users.push(u);
  return u;
}
export const makeUsers = (n, name) => Promise.all(Array.from({ length: n }, () => makeUser(name)));

/** demo admin / seller tokens (real password sign-ins) */
export const loginDemo = (key) => login(ACCOUNTS[key]);

/** throwaway SELLER: registers, applies (pending), optionally admin-approves. Returns the user + { seller }. */
export async function makeSeller(adminToken, { approve = true, store } = {}) {
  const u = await makeUser(`${TEST_PREFIX} Seller ${rand(2)}`);
  const storeName = store ?? `${TEST_PREFIX} Store ${rand(3)}`;
  const r = ok(await POST(u.token, '/seller/apply', { store_name: storeName, city: 'Testville', bio: 'throwaway test store' }), 'seller apply', 201);
  u.seller = r.body.seller;
  if (approve) {
    const a = ok(await PATCH(adminToken, `/admin/sellers/${u.id}`, { status: 'approved' }), 'approve seller');
    u.seller = a.body.seller;
  }
  return u;
}

export const SHIPPING = { name: 'QA Tester', phone: '+91 98765 43210', line1: '12 Test Street', line2: 'Floor 2', city: 'Mumbai', state: 'Maharashtra', pincode: '400001' };
export const PAY_OK = { method: 'simulated' };
export const PAY_FAIL = { method: 'simulated', outcome: 'fail' };
export const checkoutBody = (payment = PAY_OK) => ({ shipping: SHIPPING, payment });

// ------------------------------------------------------------------------------------------------ data builders
/**
 * Insert a throwaway product straight into the database (fast; for tests that are not about product creation).
 * Name always starts with TEST_PREFIX so cleanup() removes it.
 */
export async function dbProduct({ sellerId, price = 5000, retail = null, category = 'sneakers', brand = 'ZZQA Brand', size = 'UK 9', condition = 'Like New',
  status = 'live', hidden = false, verified = false, name, description = 'Throwaway test product', images = ['assets/wear/p1.png'] } = {}) {
  const { data, error } = await admin().from('products').insert({
    seller_id: sellerId, category, brand, name: `${TEST_PREFIX} ${name ?? rand(3)}`, description, size, condition, price, retail,
    images_json: images, status, is_hidden: hidden, verified,
  }).select().single();
  if (error) throw new Error('dbProduct: ' + error.message);
  return data;
}

/** product created through the SELLER API and approved through the ADMIN API (the real lifecycle). */
export async function apiProduct(sellerToken, adminToken, fields = {}, { approve = true } = {}) {
  const body = {
    category: 'sneakers', brand: 'ZZQA Brand', name: `${TEST_PREFIX} ${rand(3)}`, description: 'Throwaway test product', size: 'UK 9',
    condition: 'Like New', price: 5000, images: ['assets/wear/p1.png'], ...fields,
  };
  if (!body.name.startsWith(TEST_PREFIX)) body.name = `${TEST_PREFIX} ${body.name}`;
  const c = ok(await POST(sellerToken, '/seller/products', body), 'create product', 201);
  let product = c.body.product;
  if (approve) product = ok(await PATCH(adminToken, `/admin/products/${product.id}`, { status: 'live' }), 'approve product').body.product;
  return product;
}

export const inSeconds = (s) => new Date(Date.now() + s * 1000).toISOString();

/**
 * Admin auction with lots, published (scheduled). startsInSec < 0 means "already started" (live on the next tick).
 *   lots: [{ title?, starting_bid, base_bid, min_increment, product_id? ...}]
 * Returns { auction (admin shape), lots (admin lots) }.
 */
export async function makeAuction(adminToken, { title, startsInSec = -60, endsInSec = 900, pass = 500, lots = [{ starting_bid: 1000, base_bid: 2000, min_increment: 100 }],
  snipeWindow, snipeExtension, publish = true } = {}) {
  const body = {
    title: `${TEST_PREFIX} Auction ${title ?? rand(3)}`, description: 'throwaway test auction',
    starts_at: inSeconds(startsInSec), ends_at: inSeconds(endsInSec), pass_token_amount: pass,
    ...(snipeWindow !== undefined ? { snipe_window_seconds: snipeWindow } : {}),
    ...(snipeExtension !== undefined ? { snipe_extension_seconds: snipeExtension } : {}),
  };
  const a = ok(await POST(adminToken, '/admin/auctions', body), 'create auction', 201);
  const made = [];
  for (const [i, l] of lots.entries()) {
    const r = ok(await POST(adminToken, `/admin/auctions/${a.body.auction.id}/lots`, { title: `${TEST_PREFIX} Lot ${i + 1} ${rand(2)}`, brand: 'ZZQA', ...l }), 'create lot', 201);
    made.push(r.body.lot);
  }
  let auction = a.body.auction;
  if (publish) auction = ok(await POST(adminToken, `/admin/auctions/${auction.id}/publish`), 'publish auction').body.auction;
  return { auction, lots: made };
}

// ------------------------------------------------------------------------------------------------ misc utilities
/** poll until fn() returns truthy (or throw) */
export async function waitFor(fn, { timeout = 60_000, interval = 1000, label = 'condition' } = {}) {
  const t0 = Date.now();
  let last;
  for (;;) {
    last = await fn();
    if (last) return last;
    if (Date.now() - t0 > timeout) throw new Error(`timed out after ${timeout} ms waiting for ${label}`);
    await sleep(interval);
  }
}

/** map with limited concurrency */
export async function pmap(items, fn, concurrency = 6) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

/** every key name used anywhere in a JSON value */
export function allKeys(v, acc = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.add(k); allKeys(x, acc); }
  return acc;
}

/** key set equality with a readable message */
export function assertKeys(obj, expected, label) {
  assert.ok(obj && typeof obj === 'object', `${label}: expected an object, got ${JSON.stringify(obj)?.slice(0, 80)}`);
  assert.deepEqual(Object.keys(obj).sort(), [...expected].sort(), `${label}: key set`);
}

/** run `fn` and always run cleanup afterwards (use in after()) */
export async function safeCleanup() {
  try { return await cleanup(); } catch (e) { console.error('QA cleanup failed:', e?.message); return null; }
}
export { assert };

/** Soft assertions: collect every failed check and report them together (so one test can list several distinct bugs). */
export function soft() {
  const failures = [];
  const api = {
    eq(actual, expected, msg) { try { assert.deepEqual(actual, expected, msg); } catch { failures.push(`${msg} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`); } return api; },
    ok(cond, msg) { if (!cond) failures.push(msg); return api; },
    done() { assert.equal(failures.length, 0, `${failures.length} check(s) failed:\n  - ${failures.join('\n  - ')}`); },
  };
  return api;
}

/** Supabase client with the PUBLISHABLE key (what a browser has). Optionally signed in with a real password grant. */
export async function browserClient(user = null) {
  const { createClient } = await import('@supabase/supabase-js');
  const c = createClient(ENV.url, ENV.publishable, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  if (user) {
    const { error } = await c.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error) throw new Error('browserClient sign-in failed: ' + error.message);
  }
  return c;
}

// Contract shapes (docs/API_CONTRACT.md section 3 and 4) used by several files.
export const SHAPES = {
  sellerPublic: ['id', 'slug', 'store_name', 'city', 'bio', 'initials', 'since', 'rating', 'reviews_count', 'verified'],
  sellerPriv: ['id', 'slug', 'store_name', 'city', 'bio', 'initials', 'since', 'rating', 'reviews_count', 'verified', 'status'],
  product: ['id', 'seller_id', 'seller', 'category', 'brand', 'name', 'description', 'size', 'condition', 'price', 'retail', 'discount_pct', 'images', 'image',
    'tryon_type', 'verified', 'in_auction', 'status', 'created_at', 'days_ago'],
  productPriv: ['id', 'seller_id', 'seller', 'category', 'brand', 'name', 'description', 'size', 'condition', 'price', 'retail', 'discount_pct', 'images', 'image',
    'tryon_type', 'verified', 'in_auction', 'status', 'created_at', 'days_ago', 'is_hidden', 'reject_reason', 'updated_at'],
  thread: ['id', 'kind', 'status', 'effective_status', 'list_price', 'agreed_price', 'last_offer_amount', 'last_offer_by', 'expires_at', 'awaiting', 'my_role', 'my_turn',
    'buyer', 'seller', 'subject', 'created_at', 'last_message_at'],
  message: ['id', 'seq', 'thread_id', 'sender_id', 'sender_role', 'kind', 'amount', 'body', 'created_at', 'mine'],
  order: ['id', 'status', 'fulfillment', 'total', 'payment_provider', 'payment_ref', 'shipping', 'created_at', 'items'],
  orderItem: ['id', 'product_id', 'lot_id', 'title', 'brand', 'image', 'price', 'fulfillment_status', 'deal_id', 'seller'],
  auction: ['id', 'title', 'description', 'cover_image', 'starts_at', 'ends_at', 'status', 'pass_token_amount', 'lot_count', 'has_pass', 'created_at'],
  lot: ['id', 'auction_id', 'position', 'product_id', 'title', 'brand', 'description', 'images', 'image', 'starting_bid', 'min_increment', 'current_bid', 'bid_count',
    'min_next_bid', 'reserve_met', 'ends_at', 'status', 'live_state', 'current_bidder_label', 'i_am_leading', 'final_price'],
  bid: ['id', 'lot_id', 'amount', 'bidder_label', 'created_at', 'mine'],
  flexItem: ['id', 'owner', 'title', 'brand', 'images', 'image', 'note', 'est_value', 'visibility', 'status', 'like_count', 'liked_by_me', 'quote_count', 'created_at'],
  flexProfile: ['handle', 'name', 'headline', 'bio', 'avatar_url', 'city', 'is_public', 'hidden_by_admin', 'follower_count', 'following_count', 'item_count',
    'total_value', 'followed_by_me', 'is_me', 'created_at'],
};
