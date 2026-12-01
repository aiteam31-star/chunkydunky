// Shared response shapers. Every route that returns a product, seller, negotiation thread or message
// MUST go through these so the JSON is identical everywhere (see docs/API_CONTRACT.md "Shared objects").
import { admin } from './supabase.js';
import { must } from './rpc.js';

// ---------------------------------------------------------------- paging / misc
export function paging(q = {}, { defaultSize = 24, maxSize = 100 } = {}) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const page_size = Math.min(maxSize, Math.max(1, parseInt(q.page_size, 10) || defaultSize));
  return { page, page_size, from: (page - 1) * page_size, to: (page - 1) * page_size + page_size - 1 };
}
export const listResponse = (items, total, pg) => ({ items, total: total ?? items.length, page: pg.page, page_size: pg.page_size });

/** Escape % _ and , ( ) for use inside a PostgREST ilike/or filter value. */
export const escapeLike = (s) => String(s).replace(/[\\%_,()]/g, (c) => `\\${c}`);

export const num = (v) => (v === null || v === undefined ? null : Number(v));

// ---------------------------------------------------------------- sellers
export const SELLER_COLUMNS = 'user_id, slug, store_name, city, bio, initials, since, rating, reviews_count, verified, status';

export function toSeller(s, { priv = false } = {}) {
  if (!s) return null;
  return {
    id: s.user_id,
    slug: s.slug,
    store_name: s.store_name,
    city: s.city,
    bio: s.bio,
    initials: s.initials,
    since: s.since,
    rating: num(s.rating),
    reviews_count: s.reviews_count,
    verified: !!s.verified,
    ...(priv ? { status: s.status, ...(s.payout_info !== undefined ? { payout_info: s.payout_info } : {}) } : {}),
  };
}

// ---------------------------------------------------------------- products
/** PostgREST select string for products with the seller embedded. `!inner` lets you filter on seller.status. */
export const PRODUCT_SELECT =
  'id, seller_id, category, brand, name, description, size, condition, price, retail, images_json, tryon_type, verified, status, is_hidden, reject_reason, created_at, updated_at, ' +
  'seller:sellers!inner(user_id, slug, store_name, city, bio, initials, since, rating, reviews_count, verified, status)';

/** Set of product ids (from `ids`) that currently sit in a scheduled/live auction. */
export async function productsInAuction(ids) {
  if (!ids.length) return new Set();
  const rows = must(await admin()
    .from('auction_lots')
    .select('product_id, auction:auctions!inner(status)')
    .in('product_id', ids)
    .eq('status', 'open')
    .in('auction.status', ['scheduled', 'live']));
  return new Set(rows.map((r) => r.product_id));
}

export function toProduct(row, { priv = false, inAuction = false } = {}) {
  const images = Array.isArray(row.images_json) ? row.images_json : [];
  const price = Number(row.price);
  const retail = num(row.retail);
  return {
    id: row.id,
    seller_id: row.seller_id,
    seller: toSeller(row.seller),
    category: row.category,
    brand: row.brand,
    name: row.name,
    description: row.description,
    size: row.size,
    condition: row.condition,
    price,
    retail,
    discount_pct: retail && retail > price ? Math.round((1 - price / retail) * 100) : 0,
    images,
    image: images[0] ?? null,
    tryon_type: row.tryon_type ?? null,
    verified: !!row.verified,
    in_auction: !!inAuction,
    status: row.status,
    created_at: row.created_at,
    days_ago: Math.max(0, Math.floor((Date.now() - new Date(row.created_at).getTime()) / 86_400_000)),
    ...(priv ? { is_hidden: !!row.is_hidden, reject_reason: row.reject_reason ?? null, updated_at: row.updated_at } : {}),
  };
}

/** Shape many product rows (fetched with PRODUCT_SELECT) and fill `in_auction` with a single extra query. */
export async function toProducts(rows, opts = {}) {
  const inAuc = await productsInAuction(rows.map((r) => r.id));
  return rows.map((r) => toProduct(r, { ...opts, inAuction: inAuc.has(r.id) }));
}

// ---------------------------------------------------------------- negotiation threads
export const THREAD_COLUMNS =
  'id, kind, product_id, lot_id, flex_item_id, buyer_id, seller_id, status, list_price, agreed_price, last_offer_amount, last_offer_by, expires_at, subject_title, subject_brand, subject_image, created_at, last_message_at';

/**
 * Shape thread rows (selected with THREAD_COLUMNS). `meId` is the viewer; for admins viewing someone
 * else's thread my_role is null. Loads participant names with two extra queries.
 */
export async function toThreads(rows, meId = null) {
  if (!rows.length) return [];
  const ids = [...new Set(rows.flatMap((r) => [r.buyer_id, r.seller_id]))];
  const db = admin();
  const [profiles, sellers] = await Promise.all([
    db.from('profiles').select('id, name').in('id', ids).then(must),
    db.from('sellers').select('user_id, store_name, slug').in('user_id', ids).then(must),
  ]);
  const nameOf = Object.fromEntries(profiles.map((p) => [p.id, p.name]));
  const storeOf = Object.fromEntries(sellers.map((s) => [s.user_id, s]));
  const now = Date.now();

  return rows.map((t) => {
    const expired = t.status === 'accepted' && t.kind === 'product' && t.expires_at && new Date(t.expires_at).getTime() <= now;
    const effective = expired ? 'expired' : t.status;
    const open = effective === 'open' && t.last_offer_amount != null && t.kind !== 'auction';
    const awaiting = open ? (t.last_offer_by === t.buyer_id ? 'seller' : 'buyer') : null;
    const myRole = meId === t.buyer_id ? 'buyer' : meId === t.seller_id ? 'seller' : null;
    const sellerStore = storeOf[t.seller_id];
    return {
      id: t.id,
      kind: t.kind,
      status: t.status,
      effective_status: effective,
      list_price: num(t.list_price),
      agreed_price: num(t.agreed_price),
      last_offer_amount: num(t.last_offer_amount),
      last_offer_by: t.last_offer_by,
      expires_at: t.expires_at,
      awaiting,
      my_role: myRole,
      my_turn: !!myRole && awaiting === myRole,
      buyer: { id: t.buyer_id, name: nameOf[t.buyer_id] ?? 'Customer' },
      seller: {
        id: t.seller_id,
        name: t.kind === 'auction' ? 'Chunky Dunky' : (nameOf[t.seller_id] ?? 'Seller'),
        store_name: t.kind === 'auction' ? 'Chunky Dunky' : (sellerStore?.store_name ?? null),
        slug: sellerStore?.slug ?? null,
      },
      subject: {
        type: t.kind === 'product' ? 'product' : t.kind === 'auction' ? 'lot' : 'flex_item',
        id: t.product_id ?? t.lot_id ?? t.flex_item_id ?? null,
        title: t.subject_title,
        brand: t.subject_brand,
        image: t.subject_image,
      },
      created_at: t.created_at,
      last_message_at: t.last_message_at,
    };
  });
}

export const MESSAGE_COLUMNS = 'id, seq, thread_id, sender_id, kind, amount, body, created_at';

export function toMessages(rows, thread, meId = null) {
  return rows.map((m) => ({
    id: m.id,
    seq: Number(m.seq),
    thread_id: m.thread_id,
    sender_id: m.sender_id,
    sender_role: m.kind === 'system' || m.sender_id == null ? 'system' : m.sender_id === thread.buyer_id ? 'buyer' : m.sender_id === thread.seller_id ? 'seller' : 'other',
    kind: m.kind,
    amount: num(m.amount),
    body: m.body,
    created_at: m.created_at,
    mine: meId != null && m.sender_id === meId,
  }));
}


// ---------------------------------------------------------------- orders (ONE shaper for /orders, checkout, /offers/:id/pay, /admin/orders)
export const ORDER_ITEM_COLUMNS = 'id, product_id, lot_id, seller_id, deal_id, title, brand, image, price, fulfillment_status, created_at';
/** PostgREST select for an order with its items embedded as `items`. */
export const ORDER_SELECT = `id, user_id, status, total, payment_provider, payment_ref, shipping, created_at, items:order_items(${ORDER_ITEM_COLUMNS})`;

/** delivered if every item is delivered, else shipped if every item is shipped/delivered, else placed */
export function fulfillmentOf(items) {
  if (items.length && items.every((i) => i.fulfillment_status === 'delivered')) return 'delivered';
  if (items.length && items.every((i) => i.fulfillment_status === 'shipped' || i.fulfillment_status === 'delivered')) return 'shipped';
  return 'placed';
}

/**
 * Shape order rows (fetched with ORDER_SELECT) into contract Orders. withBuyer adds { buyer:{id,name,email} } (admin views only).
 * Item `seller` is null for a sale by Chunky Dunky itself (auction win); a seller whose store row is gone shows as "Seller".
 */
export async function shapeOrders(rows, { withBuyer = false } = {}) {
  if (!rows.length) return [];
  const db = admin();
  const sellerIds = [...new Set(rows.flatMap((o) => o.items.map((i) => i.seller_id)).filter(Boolean))];
  const buyerIds = withBuyer ? [...new Set(rows.map((o) => o.user_id))] : [];
  const [sellers, buyers] = await Promise.all([
    sellerIds.length ? db.from('sellers').select('user_id, store_name, slug').in('user_id', sellerIds).then(must) : [],
    buyerIds.length ? db.from('profiles').select('id, name, email').in('id', buyerIds).then(must) : [],
  ]);
  const sellerOf = Object.fromEntries(sellers.map((x) => [x.user_id, x]));
  const buyerOf = Object.fromEntries(buyers.map((b) => [b.id, b]));

  return rows.map((o) => {
    const items = [...o.items]
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)))
      .map((i) => ({
        id: i.id,
        product_id: i.product_id ?? null,
        lot_id: i.lot_id ?? null,
        title: i.title,
        brand: i.brand,
        image: i.image ?? null,
        price: Number(i.price),
        fulfillment_status: i.fulfillment_status,
        deal_id: i.deal_id ?? null,
        seller: i.seller_id
          ? { id: i.seller_id, store_name: sellerOf[i.seller_id]?.store_name ?? 'Seller', slug: sellerOf[i.seller_id]?.slug ?? null }
          : null,
      }));
    return {
      id: o.id,
      status: o.status,
      fulfillment: fulfillmentOf(items),
      total: Number(o.total),
      payment_provider: o.payment_provider,
      payment_ref: o.payment_ref,
      shipping: o.shipping ?? {},
      created_at: o.created_at,
      items,
      ...(withBuyer ? { buyer: { id: o.user_id, name: buyerOf[o.user_id]?.name ?? null, email: buyerOf[o.user_id]?.email ?? null } } : {}),
    };
  });
}

/** One order by id, only if it belongs to `userId` (null otherwise). */
export async function loadOrder(orderId, userId) {
  const row = must(await admin().from('orders').select(ORDER_SELECT).eq('id', orderId).eq('user_id', userId).maybeSingle());
  return row ? (await shapeOrders([row]))[0] : null;
}
