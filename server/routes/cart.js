// OWNER: Worker A (catalogue, cart, orders)
// Wishlist, cart and checkout (docs/API_CONTRACT.md section 4.3). Every route is `shop` (signed in, not admin).
//   GET /api/wishlist   PUT|DELETE /api/wishlist/:productId   POST /api/wishlist/merge
//   GET /api/cart       POST /api/cart   DELETE /api/cart/:productId   DELETE /api/cart
//   POST /api/checkout
//
// The user is ALWAYS req.user.id. Prices come from the SQL function cart_lines(); the client never sends a
// price or a total (a "total" in the body is simply ignored).
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, mustWithCount, rpc } from '../lib/rpc.js';
import { requireShopper } from '../lib/auth.js';
import { conflict, notFound, CODE_MESSAGE } from '../lib/errors.js';
import { parse, z, id, nonEmptyText, text } from '../lib/validate.js';
import { rateLimit } from '../lib/ratelimit.js';
import { PRODUCT_SELECT, num, toProducts } from '../lib/shape.js';
import { payments } from '../payments/index.js';
import { visible } from './products.js';
import { loadOrder } from './orders.js';

const router = Router();

const WISHLIST_MAX = 200; // keeps reads cheap and bounds abuse
const CART_MAX = 100;     // one-of-one pieces: far more than anyone buys at once; also bounds the id lists sent to PostgREST

const writeLimit = (name) => rateLimit({ name, windowMs: 60_000, max: 120 });

/** INR amounts as numbers with at most 2 decimals, summed in paise to avoid float drift. */
const sumMoney = (values) => values.reduce((paise, v) => paise + Math.round(Number(v) * 100), 0) / 100;

// ================================================================= wishlist
// A wishlist row only counts while its product is still visible (live, not hidden, approved seller).
const visibleWish = (qb) => qb.eq('product.status', 'live').eq('product.is_hidden', false).eq('product.seller.status', 'approved');

async function wishlistIds(userId) {
  const rows = must(await visibleWish(admin().from('wishlist_items')
    .select('product_id, product:products!inner(status, is_hidden, seller:sellers!inner(status))'))
    .eq('user_id', userId).order('created_at', { ascending: false }).limit(WISHLIST_MAX));
  return rows.map((r) => r.product_id);
}

router.get('/wishlist', requireShopper, async (req, res) => {
  const rows = must(await visibleWish(admin().from('wishlist_items')
    .select(`product_id, created_at, product:products!inner(${PRODUCT_SELECT})`))
    .eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(WISHLIST_MAX));
  const items = await toProducts(rows.map((r) => r.product));
  res.json({ items, ids: rows.map((r) => r.product_id) });
});

/** Which of `ids` are visible products (unknown / hidden / sold / suspended-seller ids are dropped). */
async function visibleProductIds(ids) {
  if (!ids.length) return [];
  const rows = must(await visible(admin().from('products').select('id, seller:sellers!inner(status)')).in('id', ids));
  return rows.map((r) => r.id);
}

/** Add products to the wishlist (idempotent). Returns the number of ids that did not fit under WISHLIST_MAX. */
async function addToWishlist(userId, ids) {
  const db = admin();
  const have = new Set(must(await db.from('wishlist_items').select('product_id').eq('user_id', userId).in('product_id', ids)).map((r) => r.product_id));
  const fresh = ids.filter((p) => !have.has(p));
  if (!fresh.length) return 0;
  const { count } = mustWithCount(await db.from('wishlist_items').select('product_id', { count: 'exact', head: true }).eq('user_id', userId));
  const room = Math.max(0, WISHLIST_MAX - count);
  const take = fresh.slice(0, room);
  if (take.length) {
    must(await db.from('wishlist_items').upsert(take.map((product_id) => ({ user_id: userId, product_id })), { onConflict: 'user_id,product_id', ignoreDuplicates: true }));
  }
  return fresh.length - take.length;
}

router.put('/wishlist/:productId', requireShopper, writeLimit('wishlist'), async (req, res) => {
  const pid = parse(id, req.params.productId);
  const [ok] = await visibleProductIds([pid]);
  if (!ok) throw notFound('Product not found');
  if (await addToWishlist(req.user.id, [ok])) throw conflict('CONFLICT', `Your wishlist is full (max ${WISHLIST_MAX} items)`);
  res.json({ ids: await wishlistIds(req.user.id) });
});

router.delete('/wishlist/:productId', requireShopper, writeLimit('wishlist'), async (req, res) => {
  const pid = parse(id, req.params.productId);
  must(await admin().from('wishlist_items').delete().eq('user_id', req.user.id).eq('product_id', pid));
  res.json({ ids: await wishlistIds(req.user.id) });
});

// Guest wishlist merged after sign-in. A guest list can hold legacy/non-uuid ids (the static demo catalogue uses
// "p1"...), so malformed entries are ignored like unknown ones instead of failing the whole merge.
router.post('/wishlist/merge', requireShopper, writeLimit('wishlist'), async (req, res) => {
  const b = parse(z.object({ product_ids: z.array(z.string().max(80)).max(100) }), req.body);
  const wanted = [...new Set(b.product_ids.filter((v) => id.safeParse(v).success).map((v) => v.toLowerCase()))];
  const ok = await visibleProductIds(wanted);
  if (ok.length) await addToWishlist(req.user.id, ok);
  res.json({ ids: await wishlistIds(req.user.id) });
});

// ================================================================= cart
/** CartItem[] + totals for a user, priced by cart_lines(). */
async function cartBody(userId) {
  const lines = await rpc('cart_lines', { p_user: userId });
  const ids = lines.map((l) => l.product_id);
  // no "seller approved" filter here: a line may legitimately be flagged UNAVAILABLE and must still render
  const rows = ids.length ? must(await admin().from('products').select(PRODUCT_SELECT).in('id', ids)) : [];
  const products = new Map((await toProducts(rows)).map((p) => [p.id, p]));

  const items = [];
  for (const l of lines) {
    const product = products.get(l.product_id);
    if (!product) continue; // product row vanished: skip the line
    items.push({
      id: l.cart_item_id,
      product,
      price: Number(l.effective_price),
      list_price: Number(l.list_price),
      locked_price: num(l.locked_price),
      deal: l.deal_id ? { id: l.deal_id, expires_at: l.deal_expires_at } : null,
      issue: l.issue ?? null,
    });
  }
  return {
    items,
    count: items.length,
    subtotal: sumMoney(items.filter((i) => !i.issue).map((i) => i.price)),
    has_issues: items.some((i) => i.issue),
  };
}

router.get('/cart', requireShopper, async (req, res) => {
  res.json(await cartBody(req.user.id));
});

router.post('/cart', requireShopper, writeLimit('cart'), async (req, res) => {
  const b = parse(z.object({ product_id: id, deal_id: id.nullish() }), req.body);
  const db = admin();
  const { count } = mustWithCount(await db.from('cart_items').select('id', { count: 'exact', head: true }).eq('user_id', req.user.id));
  if (count >= CART_MAX) {
    const already = must(await db.from('cart_items').select('id').eq('user_id', req.user.id).eq('product_id', b.product_id).limit(1));
    if (!already.length) throw conflict('CONFLICT', `Your cart is full (max ${CART_MAX} items)`);
  }
  // add_to_cart enforces: product exists and is buyable, not your own, deal belongs to you / this product / is unexpired
  await rpc('add_to_cart', { p_user: req.user.id, p_product: b.product_id, p_deal: b.deal_id ?? null });
  res.status(201).json(await cartBody(req.user.id));
});

router.delete('/cart/:productId', requireShopper, writeLimit('cart'), async (req, res) => {
  const pid = parse(id, req.params.productId);
  must(await admin().from('cart_items').delete().eq('user_id', req.user.id).eq('product_id', pid));
  res.json(await cartBody(req.user.id));
});

router.delete('/cart', requireShopper, writeLimit('cart'), async (req, res) => {
  must(await admin().from('cart_items').delete().eq('user_id', req.user.id));
  res.json(await cartBody(req.user.id));
});

// ================================================================= checkout
export const shippingSchema = z.object({
  name: nonEmptyText(80),
  phone: z.string().trim().regex(/^[0-9+()\-.\s]{5,20}$/, 'Enter a valid phone number'),
  line1: nonEmptyText(200),
  line2: text(200).default(''),
  city: nonEmptyText(80),
  state: nonEmptyText(80),
  pincode: z.string().trim().regex(/^\d{6}$/, 'Pincode must be 6 digits'),
});

const checkoutSchema = z.object({
  shipping: shippingSchema,
  payment: z.object({
    method: z.literal('simulated'),
    outcome: z.enum(['success', 'fail']).optional(),
    card_number: z.string().trim().max(32).regex(/^[0-9 -]*$/, 'Card number may contain digits only').optional(),
  }),
});

router.post('/checkout', requireShopper, rateLimit({ name: 'checkout', windowMs: 600_000, max: 20 }), async (req, res) => {
  const b = parse(checkoutSchema, req.body);
  const userId = req.user.id;

  // 1. price the cart on the server
  const lines = await rpc('cart_lines', { p_user: userId });
  if (!lines.length) throw conflict('EMPTY_CART', CODE_MESSAGE.EMPTY_CART);
  const bad = lines.filter((l) => l.issue);
  if (bad.length) throw conflict('CART_INVALID', CODE_MESSAGE.CART_INVALID, { items: bad.map((l) => ({ product_id: l.product_id, issue: l.issue })) });
  const total = sumMoney(lines.map((l) => l.effective_price));

  // 2. charge (a decline throws 402 PAYMENT_FAILED here: nothing has been created, the cart is untouched)
  const charge = await payments.charge({ amount: total, user: req.user, outcome: b.payment.outcome, card: b.payment.card_number });

  // 3. create the order atomically; if that fails (item sold meanwhile, total changed ...) give the money back
  let done;
  try {
    done = await rpc('checkout', {
      p_user: userId,
      p_payment_ref: charge.ref,
      p_expected_total: total,
      p_shipping: b.shipping,
      p_provider: charge.provider ?? 'simulated',
    });
  } catch (err) {
    try { await payments.refund(charge.ref, total); } catch (e) { console.error('[checkout] REFUND FAILED for', charge.ref, e?.message); }
    throw err;
  }
  res.status(201).json({ order: await loadOrder(done.order_id, userId) });
});

export default router;
