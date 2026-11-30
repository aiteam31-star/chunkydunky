// OWNER: Worker B (offers, seller API, admin API)
//
// Seller API: contract section 4.6. Every route requires an APPROVED seller (requireSeller) and every query is
// filtered by seller_id = req.user.id: another seller's ids answer 404, never 403. The seller's body can never set
// status, seller_id, verified or any other server-owned column: update payloads are built field by field below.
//
// (POST /api/seller/apply lives in auth.js and is intentionally NOT guarded here: customers use it.)
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, mustWithCount } from '../lib/rpc.js';
import { requireSeller } from '../lib/auth.js';
import { config } from '../lib/config.js';
import { notFound, conflict, invalid } from '../lib/errors.js';
import { z, id, money, text, nonEmptyText, optional, pageQuery, images, imageRef } from '../lib/validate.js';
import { rateLimit } from '../lib/ratelimit.js';
import { PRODUCT_SELECT, SELLER_COLUMNS, toSeller, toProducts, listResponse } from '../lib/shape.js';
import { parse, listThreads, offersQuery, selectPage } from './offers.js'; // parse = validate.js parse + NUL / broken-surrogate guard

const router = Router();

// ---------------------------------------------------------------- helpers

const round2 = (n) => Math.round(n * 100) / 100;
const feeOf = (price) => Math.round((Number(price) * config.platformFeePct) / 100);

/**
 * Free-text search term for an ilike filter inside a PostgREST or(). The value is double-quoted at the call site, so
 * only the double quote and the backslash could break out of it, and % and * would act as wildcards: those four are
 * removed (plus ";" and runs of "--", which the hosting firewall treats as SQL), control characters become spaces.
 */
const searchTerm = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[\\"%*;]/g, '').replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);

/** Run a paged query until it returns a short page (PostgREST caps one response at ~1000 rows). `build` must return a NEW query each call. */
async function fetchAll(build, pageSize = 1000, cap = 50_000) {
  const out = [];
  for (let from = 0; from < cap; from += pageSize) {
    const rows = must(await build().range(from, from + pageSize - 1));
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

const countOf = (res) => mustWithCount(res).count;

/** Own product row (PRODUCT_SELECT shape) or 404. */
async function ownProduct(productId, sellerId) {
  const row = must(await admin().from('products').select(PRODUCT_SELECT).eq('id', productId).eq('seller_id', sellerId).maybeSingle());
  if (!row) throw notFound('Product not found');
  return row;
}

const shapeOwn = async (row) => (await toProducts([row], { priv: true }))[0];

// ---------------------------------------------------------------- my seller profile

router.get('/seller/me', requireSeller, async (req, res) => {
  const row = must(await admin().from('sellers').select(`${SELLER_COLUMNS}, payout_info`).eq('user_id', req.user.id).single());
  res.json({ seller: toSeller(row, { priv: true }) });
});

const patchMeSchema = z.object({
  store_name: nonEmptyText(60).min(2).optional(),
  city: text(60).optional(),
  bio: text(500).optional(),
  payout_info: z.record(z.string(), z.unknown())
    .refine((v) => Buffer.byteLength(JSON.stringify(v)) <= 2048, 'payout_info must be at most 2 KB')
    .optional(),
});

router.patch('/seller/me', requireSeller, async (req, res) => {
  const b = parse(patchMeSchema, req.body);
  const patch = {};
  if (b.store_name !== undefined) {
    patch.store_name = b.store_name;
    patch.initials = b.store_name.split(/\s+/).map((w) => [...w][0] ?? '').slice(0, 2).join('').toUpperCase(); // by code point: an emoji must not be cut into a lone surrogate
  }
  if (b.city !== undefined) patch.city = b.city;
  if (b.bio !== undefined) patch.bio = b.bio;
  if (b.payout_info !== undefined) patch.payout_info = b.payout_info;
  if (!Object.keys(patch).length) throw invalid('Nothing to update', [{ path: '', message: 'Send at least one of store_name, city, bio, payout_info' }]);

  const row = must(await admin().from('sellers').update(patch).eq('user_id', req.user.id)
    .select(`${SELLER_COLUMNS}, payout_info`).single());
  res.json({ seller: toSeller(row, { priv: true }) });
});

// ---------------------------------------------------------------- products

const CATEGORIES = ['sneakers', 'jackets', 'hoodies', 'tshirts', 'watches', 'accessories'];
const CONDITIONS = ['Brand New', 'Like New', 'Gently Used', 'Used'];
const TRYON = ['top', 'shoes', 'watch', 'glasses', 'bag', 'belt'];

const createSchema = z.object({
  category: z.enum(CATEGORIES),
  brand: nonEmptyText(80),
  name: nonEmptyText(160),
  description: text(4000).default(''),
  size: text(40).default(''),
  condition: z.enum(CONDITIONS),
  price: money,
  retail: money.nullable().optional(),
  images: images(8),
  tryon_type: z.enum(TRYON).nullable().optional(),
});

// NOT images(): that helper defaults to [] and a PATCH without `images` must leave the images alone.
const patchSchema = z.object({
  category: z.enum(CATEGORIES).optional(),
  brand: nonEmptyText(80).optional(),
  name: nonEmptyText(160).optional(),
  description: text(4000).optional(),
  size: text(40).optional(),
  condition: z.enum(CONDITIONS).optional(),
  price: money.optional(),
  retail: money.nullable().optional(),
  images: z.array(imageRef).max(8).optional(),
  tryon_type: z.enum(TRYON).nullable().optional(),
  is_hidden: z.boolean().optional(),
});

const listQuery = pageQuery.extend({
  status: optional(z.enum(['pending', 'live', 'sold', 'rejected', 'hidden'])),
  q: optional(z.string().trim().max(100)),
});

router.get('/seller/products', requireSeller, async (req, res) => {
  const q = parse(listQuery, req.query);
  const term = searchTerm(q.q);
  const build = () => {
    let qb = admin().from('products').select(PRODUCT_SELECT, { count: 'exact' }).eq('seller_id', req.user.id);
    if (q.status === 'hidden') qb = qb.eq('status', 'live').eq('is_hidden', true);
    else if (q.status === 'live') qb = qb.eq('status', 'live').eq('is_hidden', false);
    else if (q.status) qb = qb.eq('status', q.status);
    if (term) qb = qb.or(`name.ilike."%${term}%",brand.ilike."%${term}%"`);
    return qb.order('created_at', { ascending: false }).order('id', { ascending: false });
  };
  const { data, count } = await selectPage(build, q, { searching: !!term });
  res.json(listResponse(await toProducts(data, { priv: true }), count, q));
});

router.post('/seller/products', requireSeller, rateLimit({ name: 'seller-product-create', windowMs: 3_600_000, max: 60 }), async (req, res) => {
  const b = parse(createSchema, req.body);
  const created = must(await admin().from('products').insert({
    seller_id: req.user.id, // from the session, never from the body
    category: b.category,
    brand: b.brand,
    name: b.name,
    description: b.description,
    size: b.size,
    condition: b.condition,
    price: b.price,
    retail: b.retail ?? null,
    images_json: b.images,
    tryon_type: b.tryon_type ?? null,
    status: 'pending', // always needs admin approval
    verified: false,
    is_hidden: false,
  }).select('id').single());
  res.status(201).json({ product: await shapeOwn(await ownProduct(created.id, req.user.id)) });
});

router.get('/seller/products/:id', requireSeller, async (req, res) => {
  const productId = parse(id, req.params.id);
  res.json({ product: await shapeOwn(await ownProduct(productId, req.user.id)) });
});

router.patch('/seller/products/:id', requireSeller, async (req, res) => {
  const productId = parse(id, req.params.id);
  const b = parse(patchSchema, req.body);
  const cur = await ownProduct(productId, req.user.id);
  if (cur.status === 'sold') throw conflict('BAD_STATE', 'A sold product cannot be edited');

  const patch = {};
  for (const k of ['category', 'brand', 'name', 'description', 'size', 'condition', 'price', 'retail', 'tryon_type', 'is_hidden']) {
    if (b[k] !== undefined) patch[k] = b[k];
  }
  if (b.images !== undefined) patch.images_json = b.images;
  if (!Object.keys(patch).length) throw invalid('Nothing to update', [{ path: '', message: 'Send at least one editable product field' }]);

  // Re-approval: a changed name / brand / description / category / images on a live or rejected product goes back to
  // the admin queue (the verified tag belonged to the old content, so it is cleared too).
  const sameImages = b.images === undefined || JSON.stringify(b.images) === JSON.stringify(cur.images_json ?? []);
  const contentChanged = (b.name !== undefined && b.name !== cur.name)
    || (b.brand !== undefined && b.brand !== cur.brand)
    || (b.description !== undefined && b.description !== cur.description)
    || (b.category !== undefined && b.category !== cur.category)
    || !sameImages;
  if (contentChanged && (cur.status === 'live' || cur.status === 'rejected')) {
    patch.status = 'pending';
    patch.reject_reason = null;
    patch.verified = false;
  }

  const updated = must(await admin().from('products').update(patch)
    .eq('id', productId).eq('seller_id', req.user.id).neq('status', 'sold')
    .select('id').maybeSingle());
  if (!updated) { // sold (checkout won the race) or removed in between
    const again = await ownProduct(productId, req.user.id);
    throw conflict('BAD_STATE', again.status === 'sold' ? 'A sold product cannot be edited' : 'The product could not be updated, please try again');
  }
  res.json({ product: await shapeOwn(await ownProduct(productId, req.user.id)) });
});

router.delete('/seller/products/:id', requireSeller, async (req, res) => {
  const productId = parse(id, req.params.id);
  await ownProduct(productId, req.user.id); // 404 unless it is mine
  const db = admin();

  const orderItems = countOf(await db.from('order_items').select('id', { count: 'exact', head: true }).eq('product_id', productId));
  if (orderItems > 0) throw conflict('HAS_ORDERS', 'This product has been ordered and cannot be deleted. Hide it instead.');

  // a product that sits in (or was sold through) an auction cannot go: draft/scheduled/live auctions and won lots
  const lots = must(await db.from('auction_lots').select('id, status, auction:auctions!inner(status)').eq('product_id', productId));
  if (lots.some((l) => l.status === 'sold' || l.auction?.status !== 'ended')) {
    throw conflict('IN_AUCTION', 'This product is part of an auction and cannot be deleted. Hide it instead.');
  }

  // negotiations that point at it end with it (the FK would just null product_id and leave a zombie thread)
  const threads = must(await db.from('offer_threads').select('id').eq('product_id', productId).in('status', ['open', 'accepted']));

  must(await db.from('products').delete().eq('id', productId).eq('seller_id', req.user.id));

  if (threads.length) {
    const ids = threads.map((t) => t.id);
    await db.from('offer_threads').update({ status: 'declined', last_message_at: new Date().toISOString() }).in('id', ids);
    await db.from('offer_messages').insert(ids.map((tid) => ({ thread_id: tid, sender_id: null, kind: 'system', body: 'The seller removed this item.' })));
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------- orders (order items sold by me)

const ITEM_SELECT = 'id, order_id, product_id, title, brand, image, price, fulfillment_status, created_at, orders!inner(id, created_at, shipping, status, user_id)';

async function shapeSellerItems(rows) {
  if (!rows.length) return [];
  const buyerIds = [...new Set(rows.map((r) => r.orders.user_id))];
  const buyers = must(await admin().from('profiles').select('id, name').in('id', buyerIds));
  const nameOf = Object.fromEntries(buyers.map((p) => [p.id, p.name]));
  return rows.map((r) => {
    const price = Number(r.price);
    const fee = feeOf(price);
    return {
      id: r.id,
      order_id: r.order_id,
      ordered_at: r.orders.created_at,
      product_id: r.product_id ?? null,
      title: r.title,
      brand: r.brand,
      image: r.image ?? null,
      price,
      fee,
      net: round2(price - fee),
      fulfillment_status: r.fulfillment_status,
      buyer_name: nameOf[r.orders.user_id] ?? 'Customer',
      shipping: r.orders.shipping,
    };
  });
}

const FULFILLMENT = ['placed', 'shipped', 'delivered'];

router.get('/seller/orders', requireSeller, async (req, res) => {
  const q = parse(pageQuery.extend({ fulfillment_status: optional(z.enum(FULFILLMENT)) }), req.query);
  const build = () => {
    let qb = admin().from('order_items').select(ITEM_SELECT, { count: 'exact' })
      .eq('seller_id', req.user.id).eq('orders.status', 'paid');
    if (q.fulfillment_status) qb = qb.eq('fulfillment_status', q.fulfillment_status);
    return qb.order('created_at', { ascending: false }).order('id', { ascending: false });
  };
  const { data, count } = await selectPage(build, q);
  res.json(listResponse(await shapeSellerItems(data), count, q));
});

router.patch('/seller/orders/:itemId', requireSeller, async (req, res) => {
  const itemId = parse(id, req.params.itemId);
  const b = parse(z.object({ fulfillment_status: z.enum(['shipped', 'delivered']) }), req.body);
  const db = admin();
  const find = async () => must(await db.from('order_items').select(ITEM_SELECT).eq('id', itemId).eq('seller_id', req.user.id).maybeSingle());

  const cur = await find();
  if (!cur) throw notFound('Order item not found');
  if (cur.orders.status !== 'paid') throw conflict('BAD_STATE', 'This order is cancelled');
  if (FULFILLMENT.indexOf(b.fulfillment_status) !== FULFILLMENT.indexOf(cur.fulfillment_status) + 1) {
    throw conflict('BAD_STATE', `Fulfilment moves one step at a time (placed, then shipped, then delivered): this item is ${cur.fulfillment_status}`);
  }
  const moved = must(await db.from('order_items').update({ fulfillment_status: b.fulfillment_status })
    .eq('id', itemId).eq('seller_id', req.user.id).eq('fulfillment_status', cur.fulfillment_status) // lost a race: no row
    .select('id').maybeSingle());
  if (!moved) throw conflict('BAD_STATE', 'This item was just updated, please reload');
  const [item] = await shapeSellerItems([await find()]);
  res.json({ item });
});

// ---------------------------------------------------------------- offers (threads where I am the seller)

router.get('/seller/offers', requireSeller, async (req, res) => {
  const q = parse(offersQuery, req.query);
  res.json(await listThreads(req.user, q, { forceRole: 'seller' }));
});

// ---------------------------------------------------------------- stats

/** 'YYYY-MM' keys of the last n calendar months (UTC), oldest first. */
function lastMonths(n, now = new Date()) {
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - 1 - k), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

router.get('/seller/stats', requireSeller, async (req, res) => {
  const me = req.user.id;
  const db = admin();
  const prod = () => db.from('products').select('id', { count: 'exact', head: true }).eq('seller_id', me);
  const threads = () => db.from('offer_threads').select('id', { count: 'exact', head: true }).eq('seller_id', me).in('kind', ['product', 'flex']);

  const [pending, live, sold, rejected, hidden, open, awaiting, items] = await Promise.all([
    prod().eq('status', 'pending').then(countOf),
    prod().eq('status', 'live').eq('is_hidden', false).then(countOf),
    prod().eq('status', 'sold').then(countOf),
    prod().eq('status', 'rejected').then(countOf),
    prod().eq('status', 'live').eq('is_hidden', true).then(countOf),
    threads().eq('status', 'open').then(countOf),
    threads().eq('status', 'open').not('last_offer_amount', 'is', null).neq('last_offer_by', me).then(countOf),
    fetchAll(() => db.from('order_items').select('price, fulfillment_status, created_at, orders!inner(status)')
      .eq('seller_id', me).eq('orders.status', 'paid').order('id')),
  ]);

  const months = lastMonths(6);
  const byMonth = Object.fromEntries(months.map((m) => [m, { month: m, items: 0, gross: 0, net: 0 }]));
  let gross = 0, fee = 0, awaitingShipment = 0;
  for (const it of items) {
    const price = Number(it.price);
    const f = feeOf(price);
    gross += price;
    fee += f;
    if (it.fulfillment_status === 'placed') awaitingShipment += 1;
    const bucket = byMonth[new Date(it.created_at).toISOString().slice(0, 7)];
    if (bucket) { bucket.items += 1; bucket.gross += price; bucket.net += price - f; }
  }

  res.json({
    products: { pending, live, sold, rejected, hidden },
    orders: { items_sold: items.length, gross: round2(gross), fee: round2(fee), net: round2(gross - fee), awaiting_shipment: awaitingShipment },
    offers: { open, awaiting_me: awaiting },
    by_month: months.map((m) => ({ month: m, items: byMonth[m].items, gross: round2(byMonth[m].gross), net: round2(byMonth[m].net) })),
  });
});

export default router;
