// OWNER: Worker B (offers, seller API, admin API)
//
// Negotiation: contract section 4.5.
//   POST /api/products/:id/offers      shop   open a negotiation on a product
//   GET  /api/offers/summary           auth   badge counts (registered BEFORE /offers/:id)
//   GET  /api/offers                   auth   my threads
//   GET  /api/offers/:id               auth   thread + messages (participants and admins)
//   GET  /api/offers/:id/messages      auth   polling: messages newer than after_seq
//   POST /api/offers/:id/messages      auth   chat
//   POST /api/offers/:id/counter       auth   counter-offer
//   POST /api/offers/:id/accept        auth   accept the other side's latest offer
//   POST /api/offers/:id/decline       auth   decline / withdraw
//   POST /api/offers/:id/pay           shop   the winner pays an AUCTION deal
//
// Turn order, price limits, 48h deal locks and participation are enforced inside the SQL functions (submit_offer,
// offer_*). This file validates input, passes req.user.id as the acting user (never a client-supplied id) and shapes
// the responses with shape.js.
//
// Named exports (listThreads, shapeOrders, ORDER_SELECT) are shared with seller.js and admin.js (same owner).
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, mustWithCount, rpc } from '../lib/rpc.js';
import { requireAuth, requireShopper } from '../lib/auth.js';
import { forbidden, notFound, conflict, invalid } from '../lib/errors.js';
import { parse as zodParse, z, id, money, text, nonEmptyText, optional, pageQuery } from '../lib/validate.js';
import { rateLimit } from '../lib/ratelimit.js';
import { THREAD_COLUMNS, MESSAGE_COLUMNS, toThreads, toMessages, listResponse, shapeOrders, ORDER_SELECT } from '../lib/shape.js';
import { payments } from '../payments/index.js';

const router = Router();

// ---------------------------------------------------------------- shared helpers (also used by seller.js / admin.js)

// Postgres cannot store a NUL character, and PostgREST cannot carry a lone UTF-16 surrogate half (both would otherwise
// surface as a 500 DB_ERROR). They are never legitimate text, so they are refused up front with a 422.
const BAD_TEXT = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** True when any string (or object key) anywhere inside `root` contains NUL or a broken surrogate pair. Iterative: deep JSON cannot blow the stack. */
function hasBadText(root) {
  const stack = [root];
  for (let budget = 250_000; stack.length && budget > 0; budget--) {
    const v = stack.pop();
    if (typeof v === 'string') { if (BAD_TEXT.test(v)) return true; }
    else if (v !== null && typeof v === 'object') {
      for (const k of Object.keys(v)) {
        if (BAD_TEXT.test(k)) return true;
        stack.push(v[k]);
      }
    }
  }
  return false;
}

/** validate.js parse() plus the bad-text check. Every route of offers.js, seller.js and admin.js parses its input through this. */
export function parse(schema, data) {
  if (hasBadText(data)) throw invalid('Text contains characters that are not allowed', [{ path: '', message: 'Remove null bytes and broken Unicode characters' }]);
  return zodParse(schema, data);
}

/** Query-string schema of GET /offers (and /seller/offers, /admin/offers). */
export const offersQuery = pageQuery.extend({
  role: optional(z.enum(['buyer', 'seller', 'all'])),
  status: optional(z.enum(['open', 'accepted', 'declined', 'expired', 'completed', 'active'])),
  kind: optional(z.enum(['product', 'auction', 'flex'])),
});

/**
 * One page of a count:'exact' list query. `build` must return a NEW query each call (filters + order, no range).
 * PostgREST answers PGRST103 ("range not satisfiable") when the offset is past the last row; that is just an empty page.
 * searching:true -> the query carries user-typed search text; if the hosting gateway's firewall rejects that text
 * (an HTML 403 with no PostgREST error code) the caller gets a clean 422 instead of a 500.
 */
export async function selectPage(build, q, { searching = false } = {}) {
  const from = (q.page - 1) * q.page_size;
  const res = await build().range(from, from + q.page_size - 1);
  if (res.error?.code === 'PGRST103') {
    return { data: [], count: mustWithCount(await build().range(0, 0)).count };
  }
  if (searching && res.error && res.status === 403 && !res.error.code) {
    throw invalid('That search text is not allowed', [{ path: 'q', message: 'Remove special characters and try again' }]);
  }
  return mustWithCount(res);
}

/**
 * Page of negotiation threads, newest activity first.
 *   all:true      -> every thread in the system (admin overview, my_role is null)
 *   forceRole     -> 'buyer' | 'seller' overrides the ?role= query value
 */
export async function listThreads(user, q, { all = false, forceRole } = {}) {
  await rpc('expire_stale_offers'); // so status 'expired' filters and counts are right
  const build = () => {
    let qb = admin().from('offer_threads').select(THREAD_COLUMNS, { count: 'exact' });
    if (!all) {
      const role = forceRole ?? q.role ?? 'all';
      if (role === 'buyer') qb = qb.eq('buyer_id', user.id);
      else if (role === 'seller') qb = qb.eq('seller_id', user.id);
      else qb = qb.or(`buyer_id.eq.${user.id},seller_id.eq.${user.id}`); // user.id comes from the database, not the request
    }
    if (q.status) qb = q.status === 'active' ? qb.in('status', ['open', 'accepted']) : qb.eq('status', q.status);
    if (q.kind) qb = qb.eq('kind', q.kind);
    return qb.order('last_message_at', { ascending: false }).order('id', { ascending: false });
  };
  const { data, count } = await selectPage(build, q);
  const items = await toThreads(data, all ? null : user.id);
  return listResponse(items, count, q);
}

// The Order shaper lives in lib/shape.js (shared with orders.js / checkout); re-exported for admin.js.
export { shapeOrders, ORDER_SELECT };

// ---------------------------------------------------------------- thread access + response building

/** Load a thread row. Admins may read any thread; everyone else must be its buyer or seller, otherwise 404. */
async function getThreadRow(threadId, user) {
  const row = must(await admin().from('offer_threads').select(THREAD_COLUMNS).eq('id', threadId).maybeSingle());
  if (!row) throw notFound();
  if (user.role !== 'admin' && row.buyer_id !== user.id && row.seller_id !== user.id) throw notFound();
  return row;
}

const MESSAGE_PAGE = 500;

/** Messages oldest first. Without afterSeq: the latest MESSAGE_PAGE. With afterSeq: the first MESSAGE_PAGE newer than it. */
async function loadMessages(threadRow, user, afterSeq = null) {
  const base = admin().from('offer_messages').select(MESSAGE_COLUMNS).eq('thread_id', threadRow.id);
  const rows = afterSeq === null
    ? must(await base.order('seq', { ascending: false }).limit(MESSAGE_PAGE)).reverse()
    : must(await base.gt('seq', afterSeq).order('seq', { ascending: true }).limit(MESSAGE_PAGE));
  return toMessages(rows, threadRow, user.id);
}

async function threadView(threadRow, user) {
  // The row and its messages are separate queries. Read the messages FIRST and the row AFTER, so the row is never older than
  // the newest message we return (a write landing in between used to give 'Deal accepted' with a thread still 'open').
  // A row that is newer than the messages is harmless: the client's next poll (after_seq) picks the rest up.
  const messages = await loadMessages(threadRow, user);
  const fresh = await getThreadRow(threadRow.id, user);
  const [thread] = await toThreads([fresh], user.id);
  return { thread, messages };
}

/** After a successful write: re-read the thread and answer { thread, messages }. */
async function respondThread(res, status, threadId, user) {
  res.status(status).json(await threadView(await getThreadRow(threadId, user), user));
}

// ---------------------------------------------------------------- create

const createSchema = z.object({ amount: money, message: text(2000).optional() });

router.post('/products/:id/offers', requireShopper, rateLimit({ name: 'offer-create', windowMs: 600_000, max: 30 }), async (req, res) => {
  const productId = parse(id, req.params.id);
  const b = parse(createSchema, req.body);
  const { thread_id } = await rpc('submit_offer', { p_buyer: req.user.id, p_product: productId, p_amount: b.amount, p_message: b.message ?? '' });
  await respondThread(res, 201, thread_id, req.user);
});

// ---------------------------------------------------------------- read

router.get('/offers/summary', requireAuth, async (req, res) => {
  await rpc('expire_stale_offers');
  const me = req.user.id; // from the database
  // ?role=seller counts only threads where I am the seller (the seller dashboard badge); ?role=buyer only where I am the buyer
  const role = parse(z.object({ role: optional(z.enum(['buyer', 'seller', 'all'])) }), req.query).role ?? 'all';
  const asBuyer = role !== 'seller', asSeller = role !== 'buyer';
  const head = () => admin().from('offer_threads').select('id', { count: 'exact', head: true });
  const mine = () => (role === 'seller' ? head().eq('seller_id', me) : role === 'buyer' ? head().eq('buyer_id', me) : head().or(`buyer_id.eq.${me},seller_id.eq.${me}`));
  const none = Promise.resolve({ count: 0, error: null });
  const [open, accepted, awaitingAsBuyer, awaitingAsSeller] = (await Promise.all([
    mine().eq('status', 'open'),
    mine().eq('status', 'accepted'),
    // my turn as the buyer: the seller made the latest offer (same rule as toThreads(): open, not an auction, has an offer)
    asBuyer ? head().eq('buyer_id', me).eq('status', 'open').neq('kind', 'auction').not('last_offer_amount', 'is', null)
      .or(`last_offer_by.is.null,last_offer_by.neq.${me}`) : none,
    // my turn as the seller: the buyer made the latest offer
    asSeller ? head().eq('seller_id', me).eq('status', 'open').neq('kind', 'auction').not('last_offer_amount', 'is', null)
      .neq('last_offer_by', me) : none,
  ])).map((r) => mustWithCount(r).count);
  res.json({ awaiting_me: awaitingAsBuyer + awaitingAsSeller, open, accepted });
});

router.get('/offers', requireAuth, async (req, res) => {
  const q = parse(offersQuery, req.query);
  res.json(await listThreads(req.user, q));
});

router.get('/offers/:id', requireAuth, async (req, res) => {
  const threadId = parse(id, req.params.id);
  await rpc('expire_stale_offers'); // an overdue deal becomes 'expired' (with its system message) before it is shown
  res.json(await threadView(await getThreadRow(threadId, req.user), req.user));
});

const pollQuery = z.object({ after_seq: optional(z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER)) });

router.get('/offers/:id/messages', requireAuth, async (req, res) => {
  const threadId = parse(id, req.params.id);
  const q = parse(pollQuery, req.query);
  const row = await getThreadRow(threadId, req.user);
  // keep the stored status honest for pollers without writing on every poll: only when this very thread is overdue
  if (row.status === 'accepted' && row.kind === 'product' && row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    await rpc('expire_stale_offers');
  }
  res.json({ items: await loadMessages(row, req.user, q.after_seq ?? null) });
});

// ---------------------------------------------------------------- write (SQL checks participation: strangers get 404)

router.post('/offers/:id/messages', requireAuth, rateLimit({ name: 'offer-chat', windowMs: 60_000, max: 60 }), async (req, res) => {
  const threadId = parse(id, req.params.id);
  const b = parse(z.object({ body: nonEmptyText(2000) }), req.body);
  await rpc('offer_text', { p_user: req.user.id, p_thread: threadId, p_body: b.body });
  await respondThread(res, 201, threadId, req.user);
});

router.post('/offers/:id/counter', requireAuth, rateLimit({ name: 'offer-counter', windowMs: 60_000, max: 30 }), async (req, res) => {
  const threadId = parse(id, req.params.id);
  const b = parse(z.object({ amount: money, body: text(2000).optional() }), req.body);
  await rpc('offer_counter', { p_user: req.user.id, p_thread: threadId, p_amount: b.amount, p_body: b.body ?? '' });
  await respondThread(res, 200, threadId, req.user);
});

router.post('/offers/:id/accept', requireAuth, async (req, res) => {
  const threadId = parse(id, req.params.id);
  await rpc('offer_accept', { p_user: req.user.id, p_thread: threadId });
  await respondThread(res, 200, threadId, req.user);
});

router.post('/offers/:id/decline', requireAuth, async (req, res) => {
  const threadId = parse(id, req.params.id);
  const b = parse(z.object({ body: text(2000).optional() }), req.body ?? {});
  await rpc('offer_decline', { p_user: req.user.id, p_thread: threadId, p_body: b.body ?? '' });
  await respondThread(res, 200, threadId, req.user);
});

// ---------------------------------------------------------------- pay an auction deal

// Same shapes as POST /checkout (contract 4.3).
const shippingSchema = z.object({
  name: nonEmptyText(80),
  phone: z.string().trim().regex(/^[0-9+()\-.\s]{5,20}$/, 'Enter a valid phone number'),
  line1: nonEmptyText(200),
  line2: text(200).default(''),
  city: nonEmptyText(80),
  state: nonEmptyText(80),
  pincode: z.string().trim().regex(/^\d{6}$/, 'Pincode must be 6 digits'),
});
const paymentSchema = z.object({
  method: z.literal('simulated'),
  outcome: z.enum(['success', 'fail']).optional(),
  card_number: z.string().trim().max(32).regex(/^[0-9 -]*$/, 'Card number may contain digits only').optional(),
});
// `amount` is an optional safeguard: the price the buyer saw on screen. When sent it must equal the agreed price.
const paySchema = z.object({ shipping: shippingSchema, payment: paymentSchema, amount: money.optional() });

router.post('/offers/:id/pay', requireShopper, rateLimit({ name: 'offer-pay', windowMs: 600_000, max: 20 }), async (req, res) => {
  const threadId = parse(id, req.params.id);
  const b = parse(paySchema, req.body);

  // Pre-checks mirror complete_auction_deal so a doomed request never reaches the payment provider.
  const row = await getThreadRow(threadId, req.user); // 404 for non-participants
  if (row.buyer_id !== req.user.id) throw forbidden('Only the buyer can pay for this deal');
  if (row.kind !== 'auction') throw conflict('NOT_AUCTION_DEAL', 'This is not an auction deal');
  if (row.status !== 'open' && row.status !== 'accepted') throw conflict('THREAD_CLOSED', 'This negotiation is closed');
  const total = Number(row.agreed_price);
  if (!Number.isFinite(total) || total <= 0) throw conflict('NOT_AUCTION_DEAL', 'This deal has no agreed price');
  if (b.amount !== undefined && Math.abs(b.amount - total) > 0.001) {
    throw conflict('TOTAL_MISMATCH', 'The amount does not match the agreed price', { total });
  }

  const charge = await payments.charge({
    amount: total,
    user: req.user,
    description: `Chunky Dunky auction deal ${threadId}`,
    metadata: { thread_id: threadId },
    outcome: b.payment.outcome,
    card: b.payment.card_number,
  }); // a decline throws 402 PAYMENT_FAILED here and nothing has been created

  let done;
  try {
    done = await rpc('complete_auction_deal', {
      p_user: req.user.id,
      p_thread: threadId,
      p_payment_ref: charge.ref,
      p_expected_total: total,
      p_shipping: b.shipping,
      p_provider: charge.provider ?? 'simulated',
    });
  } catch (e) {
    try { await payments.refund(charge.ref, total); } catch (re) { console.error('[offers] refund failed for', charge.ref, re?.message); }
    throw e;
  }

  const orderRow = must(await admin().from('orders').select(ORDER_SELECT).eq('id', done.order_id).single());
  const [order] = await shapeOrders([orderRow]);
  const view = await threadView(await getThreadRow(threadId, req.user), req.user);
  res.status(201).json({ order, ...view });
});

export default router;
