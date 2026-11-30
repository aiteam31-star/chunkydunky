// Helpers for TEST SCRIPTS (workers, QA, the manager). Not imported by the app.
// The database holds the demo data and is shared, so destructive tests must use throwaway rows whose
// names start with TEST_PREFIX (or accounts zztest-*@bootnloot.demo) and call cleanup() afterwards.
// cleanup() only ever deletes those throwaway rows.
//
// PARALLEL WORKERS: set TEST_TAG=<your tag> (e.g. A, B, C, D, SF, AD, SL, FX, QA) in the environment. Then
// TEST_PREFIX becomes "ZZ TEST <tag>:" and test accounts become zztest-<tag>-xxxx@..., and cleanup() deletes
// ONLY your own tagged data, never another worker's in-flight data. Without TEST_TAG it deletes ALL test data.
//
//   import { login, call, testProduct, testUser, cleanup, TEST_PREFIX, SEED, browser } from '<project>/server/db/dev-tools.js';
//   run with:  TEST_TAG=A API_BASE=http://localhost:3101 node --env-file=.env my-script.mjs
import crypto from 'node:crypto';
import { admin } from '../lib/supabase.js';

export const BASE = process.env.API_BASE || 'http://localhost:3000';
export const DEMO_PASSWORD = 'BootDemo#2026';
const TAG = (process.env.TEST_TAG || '').replace(/[^A-Za-z0-9]/g, '');
/** Start EVERY throwaway name you create (product, auction, lot, flex item titles...) with this. */
export const TEST_PREFIX = TAG ? `ZZ TEST ${TAG}:` : 'ZZ TEST';
const EMAIL_PREFIX = TAG ? `zztest-${TAG.toLowerCase()}-` : 'zztest-';
export const ACCOUNTS = {
  admin: 'admin@bootnloot.demo', seller1: 'seller1@bootnloot.demo', seller2: 'seller2@bootnloot.demo',
  customer1: 'customer1@bootnloot.demo', customer2: 'customer2@bootnloot.demo',
};

const uid = (key) => {
  const h = crypto.createHash('md5').update('bootnloot:' + key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};
/** Seeded rows. NEVER modify these permanently in tests. */
export const SEED = {
  auction: uid('auction:vault'),
  lots: [uid('lot:1'), uid('lot:2'), uid('lot:3')],
  threadCustomer1Flyknit: uid('thread:c1-p1'),   // customer1 -> seller1, offer 5,500 on Free Run Flyknit
  threadCustomer2Shirt: uid('thread:c2-p18'),    // customer2 -> seller2, offer 20,000 on Barocco Silk Shirt
  product: (p) => uid('product:' + p),            // SEED.product('p1') etc. (ids p1,p4,p5,p7,p9,p14..p21,p23,p25..p34)
  user: (key) => uid('user:' + key),
};

/** Sign in against Supabase Auth (password grant) and return the access token. */
export async function login(email, password = DEMO_PASSWORD) {
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`login failed for ${email}: ${j.msg || j.error_description || r.status}`);
  return j.access_token;
}

/** Call the API. Never throws on HTTP errors: returns { status, body }. token may be null (anonymous). */
export async function call(token, method, path, body) {
  // GET/HEAD cannot carry a body: an object passed as `body` becomes the query string
  if ((method === 'GET' || method === 'HEAD') && body && typeof body === 'object') {
    const qs = new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
    if (qs) path += (path.includes('?') ? '&' : '?') + qs;
    body = undefined;
  }
  const res = await fetch(BASE + (path.startsWith('/api') ? path : '/api' + path), {
    method,
    headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

export async function userId(email) {
  const { data, error } = await admin().from('profiles').select('id').eq('email', email).single();
  if (error) throw new Error(`no profile for ${email}: ${error.message}`);
  return data.id;
}

/** Insert a throwaway live product owned by a demo seller. Returns the DB row. */
export async function testProduct({ seller = ACCOUNTS.seller1, price = 5000, retail = null, category = 'sneakers', status = 'live', name, hidden = false } = {}) {
  const sid = await userId(seller);
  const { data, error } = await admin().from('products').insert({
    seller_id: sid, category, brand: 'ZZ Brand', name: `${TEST_PREFIX} ${name ?? crypto.randomBytes(3).toString('hex')}`,
    description: 'Throwaway test product', size: 'UK 9', condition: 'Like New', price, retail,
    images_json: ['assets/wear/p1.png'], status, is_hidden: hidden,
  }).select().single();
  if (error) throw new Error('testProduct: ' + error.message);
  return data;
}

/** Create a throwaway customer account (email <zztest-[tag-]><random>@bootnloot.demo). Returns { id, email, password, token }. */
export async function testUser(name = `${TEST_PREFIX} User`) {
  const email = `${EMAIL_PREFIX}${crypto.randomBytes(4).toString('hex')}@bootnloot.demo`;
  const password = 'ZzTest#' + crypto.randomBytes(4).toString('hex');
  const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } });
  if (error) throw new Error('testUser: ' + error.message);
  return { id: data.user.id, email, password, token: await login(email, password) };
}

/** Remove ONLY throwaway data (your TEST_TAG's, or all of it when no tag): products/auctions/flex items/threads/orders and zztest-* accounts. */
export async function cleanup() {
  const db = admin();
  const like = TEST_PREFIX + '%';
  const out = {};
  const ids = (r) => (r.data ?? []).map((x) => x.id);

  // accounts first: their orders (restrict FK) and products (restrict FK) must go before the user can be deleted
  const zz = (await db.from('profiles').select('id').like('email', `${EMAIL_PREFIX}%@bootnloot.demo`)).data ?? [];
  for (const u of zz) {
    await db.from('products').delete().eq('seller_id', u.id);
    await db.from('orders').delete().eq('user_id', u.id);
    await db.auth.admin.deleteUser(u.id);
  }
  out.users = zz.length;

  const pids = ids(await db.from('products').select('id').like('name', like));
  await db.from('offer_threads').delete().like('subject_title', like);
  if (pids.length) await db.from('offer_threads').delete().in('product_id', pids);
  const orderIds = [...new Set(((await db.from('order_items').select('order_id').like('title', like)).data ?? []).map((x) => x.order_id))];
  if (orderIds.length) await db.from('orders').delete().in('id', orderIds);
  out.orders = orderIds.length;
  out.auctions = ids(await db.from('auctions').select('id').like('title', like)).length;
  await db.from('auctions').delete().like('title', like);
  out.flexItems = ids(await db.from('flex_items').select('id').like('title', like)).length;
  await db.from('flex_items').delete().like('title', like);
  await db.from('products').delete().like('name', like);
  out.products = pids.length;
  return out;
}

/** Headless Google Chrome via playwright-core (uses the Chrome already installed on this Mac; nothing is downloaded). */
export async function browser(opts = {}) {
  const { chromium } = await import('playwright-core');
  return chromium.launch({ channel: 'chrome', headless: true, ...opts });
}
