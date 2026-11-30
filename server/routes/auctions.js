// OWNER: Worker C (auctions)
// Public auction API (contract section 4.8):
//   GET  /api/auctions            list (status filter)
//   GET  /api/auctions/next       live auction, else the soonest scheduled one (homepage slide)
//   GET  /api/auctions/:id        auction + lots
//   POST /api/auctions/:id/pass   buy a pass (simulated payment, refunded if the pass cannot be reserved)
//   GET  /api/lots/:id            lot + latest 20 bids
//   POST /api/lots/:id/bids       place a bid (SQL function place_bid does all validation under a row lock)
//
// SECURITY NOTES
//  - The reserve ("base_bid", table auction_lot_reserves) is never selected here. Only admin-auctions.js reads it.
//  - Lots are always selected with an explicit column list and shaped by toLot(): the raw columns current_bidder_id and
//    winner_id are used only to compute `i_am_leading` and are never returned. Bids expose bidder_label only.
//  - Drafts are invisible: every read answers 404 for them.
//  - Identity (who is leading / whose bid is "mine") always comes from req.user, never from the request.
//
// The helpers exported below (tick, toLot, toAuction, effectiveStatus, ...) are shared with admin-auctions.js.
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, rpc } from '../lib/rpc.js';
import { requireShopper } from '../lib/auth.js';
import { notFound, conflict, invalid } from '../lib/errors.js';
import { parse, z, id, money, optional } from '../lib/validate.js';
import { rateLimit } from '../lib/ratelimit.js';
import { num } from '../lib/shape.js';
import { payments } from '../payments/index.js';

const router = Router();
const db = () => admin();

// ---------------------------------------------------------------- columns
// Explicit lists (never `select('*')`): the lot row carries current_bidder_id / winner_id which must not leak.
export const AUCTION_COLS =
  'id, title, description, cover_image, starts_at, ends_at, status, pass_token_amount, snipe_window_seconds, snipe_extension_seconds, created_by, created_at';
export const LOT_COLS =
  'id, auction_id, product_id, position, title, brand, description, images_json, starting_bid, min_increment, current_bid, current_bidder_id, ' +
  'current_bidder_label, bid_count, reserve_met, ends_at, status, winner_id, final_price, created_at';
export const BID_COLS = 'id, lot_id, user_id, amount, bidder_label, created_at';

// ---------------------------------------------------------------- small helpers
export const round2 = (n) => Math.round(Number(n) * 100) / 100;
const ms = (s) => (s ? Date.parse(s) : Number.NaN);

/** One clock reading per request: effective statuses and `server_time` always agree. */
export function clock() {
  const now = Date.now();
  return { now, server_time: new Date(now).toISOString() };
}

/**
 * Every auction handler starts with tick_auctions (starts due auctions, settles finished ones, creates winner threads).
 * A failure must not take the whole endpoint down (the effective status below is computed from time anyway), so it is logged.
 */
export async function tick() {
  try {
    await rpc('tick_auctions');
  } catch (e) {
    console.error('[auctions] tick_auctions failed:', e?.code || '', e?.message || e);
  }
}

/** Read every row of a query, paging past PostgREST's 1000-row cap. `build` must return a fresh, deterministically ordered query. */
export async function fetchAll(build, { pageSize = 1000, max = 20_000 } = {}) {
  const out = [];
  for (let from = 0; from < max; from += pageSize) {
    const rows = must(await build().range(from, from + pageSize - 1));
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

/** Run `fn` over slices of `items` (keeps `.in()` URLs short) and concatenate the results. */
export async function chunked(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await fn(items.slice(i, i + size))));
  return out;
}

// ---------------------------------------------------------------- status logic (contract: "effective status")
/**
 * Effective auction status, computed from time so it is right even between cron ticks.
 *   'draft' (admin only) | 'ended' if the DB says ended or EVERY lot has run out | 'live' if now >= starts_at | 'scheduled'
 */
export function effectiveStatus(a, lots, now) {
  if (a.status === 'draft') return 'draft';
  if (a.status === 'ended') return 'ended';
  if (lots.length > 0 && lots.every((l) => l.status !== 'open' || ms(l.ends_at ?? a.ends_at) <= now)) return 'ended';
  return now >= ms(a.starts_at) ? 'live' : 'scheduled';
}

/** 'upcoming' (auction not started) | 'live' | 'ended', per lot, from time. */
export function lotLiveState(l, a, now) {
  if (a.status === 'ended' || l.status !== 'open') return 'ended';
  if (now >= ms(l.ends_at ?? a.ends_at)) return 'ended';
  if (now < ms(a.starts_at)) return 'upcoming';
  return 'live';
}

/** Anti-sniping can push a lot past the auction's stored ends_at: the auction ends when its LAST lot ends. */
function latestEnd(a, lots) {
  let best = a.ends_at;
  for (const l of lots) if (l.ends_at && ms(l.ends_at) > ms(best)) best = l.ends_at;
  return best;
}

// ---------------------------------------------------------------- shapes
/** Public Lot. `l` is a row selected with LOT_COLS, `a` its auction row. The reserve is not part of any public shape. */
export function toLot(l, a, now, meId = null) {
  const images = Array.isArray(l.images_json) ? l.images_json : [];
  const current = num(l.current_bid);
  const starting = Number(l.starting_bid);
  const inc = Number(l.min_increment);
  return {
    id: l.id,
    auction_id: l.auction_id,
    position: l.position,
    product_id: l.product_id ?? null,
    title: l.title,
    brand: l.brand,
    description: l.description,
    images,
    image: images[0] ?? null,
    starting_bid: starting,
    min_increment: inc,
    current_bid: current,
    bid_count: l.bid_count,
    min_next_bid: current === null ? starting : round2(current + inc),
    reserve_met: !!l.reserve_met,
    ends_at: l.ends_at,
    status: l.status,
    live_state: lotLiveState(l, a, now),
    current_bidder_label: l.current_bidder_label ?? null,
    i_am_leading: !!(meId && l.current_bidder_id && l.current_bidder_id === meId),
    final_price: num(l.final_price),
  };
}

export function toAuction(a, lots, { now, hasPass = false }) {
  return {
    id: a.id,
    title: a.title,
    description: a.description,
    cover_image: a.cover_image ?? null,
    starts_at: a.starts_at,
    ends_at: latestEnd(a, lots),
    status: effectiveStatus(a, lots, now),
    pass_token_amount: Number(a.pass_token_amount),
    lot_count: lots.length,
    has_pass: !!hasPass,
    created_at: a.created_at,
  };
}

const byPosition = (x, y) => (x.position - y.position) || String(x.created_at).localeCompare(String(y.created_at)) || String(x.id).localeCompare(String(y.id));

/** Auction columns + its lots in ONE query (PostgREST embedding), so a read costs a single round trip. */
const WITH_LOTS = `${AUCTION_COLS}, lots:auction_lots(${LOT_COLS})`;

/** Map auction_id -> lot rows (LOT_COLS), ordered by position. Used by the admin router. */
export async function loadLots(auctionIds) {
  const rows = await chunked(auctionIds, 40, (c) =>
    fetchAll(() => db().from('auction_lots').select(LOT_COLS).in('auction_id', c).order('id')));
  const by = new Map(auctionIds.map((i) => [i, []]));
  for (const r of rows) by.get(r.auction_id)?.push(r);
  for (const list of by.values()) list.sort(byPosition);
  return by;
}

/** Set of auction ids for which `userId` holds an active pass (optionally just for one auction). */
async function myPassIds(userId, auctionId = null) {
  if (!userId) return new Set();
  const rows = await fetchAll(() => {
    let q = db().from('auction_passes').select('auction_id').eq('user_id', userId).eq('status', 'active');
    if (auctionId) q = q.eq('auction_id', auctionId);
    return q.order('id');
  });
  return new Set(rows.map((r) => r.auction_id));
}

/** Rows selected with WITH_LOTS -> [{ a, lots (rows, ordered), auction (public shape) }]. */
function toBundles(rows, passes, now) {
  return rows.map(({ lots: embedded, ...a }) => {
    const lots = [...(embedded ?? [])].sort(byPosition);
    return { a, lots, auction: toAuction(a, lots, { now, hasPass: passes.has(a.id) }) };
  });
}

/** Run a WITH_LOTS query for several auctions together with the viewer's passes (two parallel round trips, not four in a row). */
async function bundlesFor(query, { meId, now }) {
  const [rows, passes] = await Promise.all([query.then(must), myPassIds(meId)]);
  return toBundles(rows, passes, now);
}

/** One non-draft auction as a bundle, or 404. */
async function publicBundle(auctionId, { meId, now }) {
  const [row, passes] = await Promise.all([
    db().from('auctions').select(WITH_LOTS).eq('id', auctionId).maybeSingle().then(must),
    myPassIds(meId, auctionId),
  ]);
  if (!row || row.status === 'draft') throw notFound('Auction not found');
  return toBundles([row], passes, now)[0];
}

/** One lot with its auction, or 404 (also for lots of drafts). */
export async function lotContext(lotId) {
  const row = must(await db().from('auction_lots').select(`${LOT_COLS}, auction:auctions!inner(${AUCTION_COLS})`).eq('id', lotId).maybeSingle());
  if (!row) throw notFound('Lot not found');
  const { auction, ...lot } = row;
  return { lot, auction };
}

const toBid = (b, meId) => ({
  id: b.id,
  lot_id: b.lot_id,
  amount: Number(b.amount),
  bidder_label: b.bidder_label,
  created_at: b.created_at,
  mine: !!(meId && b.user_id && b.user_id === meId),
});

// ---------------------------------------------------------------- GET /auctions
const listQuery = z.object({ status: optional(z.enum(['scheduled', 'live', 'ended', 'upcoming'])) });

router.get('/auctions', async (req, res) => {
  const q = parse(listQuery, req.query);
  await tick();
  const { now, server_time } = clock();
  let query = db().from('auctions').select(WITH_LOTS).order('starts_at', { ascending: false }).limit(100);
  query = q.status && q.status !== 'ended' ? query.in('status', ['scheduled', 'live']) : query.neq('status', 'draft');
  let items = (await bundlesFor(query, { meId: req.user?.id ?? null, now })).reverse().map((b) => b.auction); // oldest start first
  if (q.status === 'upcoming') items = items.filter((x) => x.status === 'scheduled' || x.status === 'live');
  else if (q.status) items = items.filter((x) => x.status === q.status);
  res.json({ items, server_time });
});

// ---------------------------------------------------------------- GET /auctions/next  (registered BEFORE /auctions/:id)
router.get('/auctions/next', async (req, res) => {
  await tick();
  const { now, server_time } = clock();
  const list = await bundlesFor(
    db().from('auctions').select(WITH_LOTS).in('status', ['scheduled', 'live']).order('starts_at').limit(50),
    { meId: req.user?.id ?? null, now });
  const pick = list.find((b) => b.auction.status === 'live') ?? list.find((b) => b.auction.status === 'scheduled') ?? null;
  res.json({
    auction: pick ? { ...pick.auction, lots: pick.lots.map((l) => toLot(l, pick.a, now, req.user?.id ?? null)) } : null,
    server_time,
  });
});

// ---------------------------------------------------------------- GET /auctions/:id
router.get('/auctions/:id', async (req, res) => {
  const auctionId = parse(id, req.params.id);
  await tick();
  const { now, server_time } = clock();
  const meId = req.user?.id ?? null;
  const b = await publicBundle(auctionId, { meId, now });
  res.json({ auction: b.auction, lots: b.lots.map((l) => toLot(l, b.a, now, meId)), server_time });
});

// ---------------------------------------------------------------- POST /auctions/:id/pass
const passBody = z.object({
  payment: z.object({
    method: z.literal('simulated').default('simulated'),
    outcome: z.enum(['success', 'fail']).optional(),
    card_number: z.string().trim().max(32).optional(),
  }).optional(),
});

router.post('/auctions/:id/pass', requireShopper, rateLimit({ name: 'pass', windowMs: 600_000, max: 30 }), async (req, res) => {
  const auctionId = parse(id, req.params.id);
  const body = parse(passBody, req.body ?? {});
  await tick();
  const { now } = clock();
  const me = req.user;

  const [bundle, existing] = await Promise.all([
    publicBundle(auctionId, { meId: me.id, now }), // 404 for drafts / unknown ids
    db().from('auction_passes').select('id').eq('auction_id', auctionId).eq('user_id', me.id).maybeSingle().then(must),
  ]);
  if (bundle.auction.status === 'ended') throw conflict('AUCTION_ENDED', 'This auction has ended');

  // Pre-check BEFORE charging: a second purchase must never reach the payment provider. (Any pass row counts, whatever its status.)
  if (existing) throw conflict('ALREADY_HAS_PASS', 'You already have a pass for this auction');

  const amount = Number(bundle.a.pass_token_amount);
  let paymentRef = 'free';
  if (amount > 0) {
    if (!body.payment) throw invalid('Payment details are required for this pass', [{ path: 'payment', message: 'Required' }]);
    const charge = await payments.charge({
      amount,
      user: me,
      description: `Auction pass: ${bundle.a.title}`,
      metadata: { auction_id: auctionId },
      outcome: body.payment.outcome,
      card: body.payment.card_number,
    });
    paymentRef = charge.ref;
  }

  let reserved;
  try {
    reserved = await rpc('reserve_pass', { p_user: me.id, p_auction: auctionId, p_payment_ref: paymentRef, p_amount: amount });
  } catch (e) {
    // The money was taken but the pass could not be created (double click race, auction just ended, price changed...): give it back.
    if (amount > 0) {
      try { await payments.refund(paymentRef, amount); } catch (re) { console.error('[auctions] REFUND FAILED for', paymentRef, re?.message || re); }
    }
    throw e;
  }

  const [pass, latest] = await Promise.all([
    db().from('auction_passes').select('id, auction_id, amount, created_at').eq('id', reserved.pass_id).single().then(must),
    publicBundle(auctionId, { meId: me.id, now }),
  ]);
  const after = clock();
  res.status(201).json({
    pass: { id: pass.id, auction_id: pass.auction_id, amount: Number(pass.amount), created_at: pass.created_at },
    auction: toAuction(latest.a, latest.lots, { now: after.now, hasPass: true }),
    server_time: after.server_time,
  });
});

// ---------------------------------------------------------------- GET /lots/:id
router.get('/lots/:id', async (req, res) => {
  const lotId = parse(id, req.params.id);
  await tick();
  const { now, server_time } = clock();
  const meId = req.user?.id ?? null;
  const [{ lot, auction }, bids] = await Promise.all([
    lotContext(lotId),
    db().from('bids').select(BID_COLS).eq('lot_id', lotId)
      .order('created_at', { ascending: false }).order('amount', { ascending: false }).limit(20).then(must),
  ]);
  if (auction.status === 'draft') throw notFound('Lot not found'); // (the bids of a draft's lot are discarded unseen)
  res.json({ lot: toLot(lot, auction, now, meId), bids: bids.map((b) => toBid(b, meId)), server_time });
});

// ---------------------------------------------------------------- POST /lots/:id/bids
// Strict amount: numbers or numeric strings only (z.coerce alone would turn `true` or `[5]` into 1 / 5).
const amountField = z.preprocess((v) => (typeof v === 'number' || typeof v === 'string' ? v : Number.NaN), money);
const bidBody = z.object({ amount: amountField });

router.post('/lots/:id/bids', requireShopper, rateLimit({ name: 'bid', windowMs: 60_000, max: 30, key: (r) => r.user.id }), async (req, res) => {
  const lotId = parse(id, req.params.id);
  const body = parse(bidBody, req.body ?? {});
  await tick();
  const me = req.user;

  // All rules (window, pass, own item, ALREADY_LEADING, increment) are enforced in SQL under a row lock.
  const placed = await rpc('place_bid', { p_user: me.id, p_lot: lotId, p_amount: body.amount });

  const [bidRow, { lot, auction }] = await Promise.all([
    db().from('bids').select(BID_COLS).eq('id', placed.bid_id).single().then(must),
    lotContext(lotId),
  ]);
  const { now, server_time } = clock();
  res.status(201).json({ bid: toBid(bidRow, me.id), lot: toLot(lot, auction, now, me.id), server_time });
});

export default router;
