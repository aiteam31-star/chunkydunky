// OWNER: Worker C (auctions)
// Admin auction management (contract section 4.9). Every route is admin-only (requireAdmin on each route: this router is
// mounted at /api without a prefix, so a router-wide guard would also hit other workers' routes).
//
//   GET    /api/admin/auctions                 all auctions incl. drafts, with pass/bid/revenue stats
//   POST   /api/admin/auctions                 create a draft
//   GET    /api/admin/auctions/:id             detail: lots (WITH the hidden reserve base_bid), passes, latest 100 bids (real identities)
//   PATCH  /api/admin/auctions/:id             edit while draft/scheduled
//   DELETE /api/admin/auctions/:id             delete a draft, or a scheduled auction without passes
//   POST   /api/admin/auctions/:id/lots        add a lot (+ its private reserve row)
//   PATCH  /api/admin/lots/:id                 edit a lot (no bids yet, auction draft/scheduled)
//   DELETE /api/admin/lots/:id                 delete a lot (same rule)
//   POST   /api/admin/auctions/:id/{publish,unpublish,start,stop}   lifecycle via the SQL function auction_admin_action
//
// AUDIT: create/update/delete of auctions and lots are written here with audit(). The four lifecycle actions are already
// audited INSIDE auction_admin_action (action 'auction.publish' etc., actor = the admin) and settlement is audited by
// settle_auction ('auction.settled'), so they are not written a second time.
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, mustWithCount, rpc } from '../lib/rpc.js';
import { requireAdmin } from '../lib/auth.js';
import { notFound, conflict, invalid } from '../lib/errors.js';
import { parse, z, id, money, text, nonEmptyText, imageRef, optional } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import {
  AUCTION_COLS, LOT_COLS, tick, clock, chunked, fetchAll, loadLots, lotContext, toAuction, toLot, round2,
} from './auctions.js';

const router = Router();
const db = () => admin();

// ---------------------------------------------------------------- input schemas
/** Numbers and numeric strings only; blank strings, booleans, arrays and objects are rejected instead of being coerced. */
const strictNumber = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? v : Number.NaN);
const positiveAmount = z.preprocess(strictNumber, money);
const zeroOrMore = z.preprocess(strictNumber, z.coerce.number().min(0).max(9_999_999_999)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'At most 2 decimal places'));
const seconds = z.preprocess(strictNumber, z.coerce.number().int().min(0).max(86_400));
const position = z.preprocess(strictNumber, z.coerce.number().int().min(0).max(10_000));

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i;
const isoDate = z.string().trim().refine((s) => {
  if (!ISO_RE.test(s)) return false;
  const t = Date.parse(s);
  return Number.isFinite(t) && t > Date.UTC(2000, 0, 1) && t < Date.UTC(2100, 0, 1);
}, 'Use an ISO 8601 date-time with a timezone, e.g. 2026-12-03T14:30:00Z').transform((s) => new Date(s).toISOString());

const coverImage = z.preprocess((v) => (v === '' ? null : v), imageRef.nullable());

const auctionCreate = z.object({
  title: nonEmptyText(120),
  description: text(4000).optional(),
  cover_image: coverImage.optional(),
  starts_at: isoDate,
  ends_at: isoDate,
  pass_token_amount: zeroOrMore,
  snipe_window_seconds: seconds.optional(),
  snipe_extension_seconds: seconds.optional(),
});
const auctionPatch = z.object({
  title: nonEmptyText(120).optional(),
  description: text(4000).optional(),
  cover_image: coverImage.optional(),
  starts_at: isoDate.optional(),
  ends_at: isoDate.optional(),
  pass_token_amount: zeroOrMore.optional(),
  snipe_window_seconds: seconds.optional(),
  snipe_extension_seconds: seconds.optional(),
});

const lotImages = z.array(imageRef).max(8);
const lotCreate = z.object({
  title: nonEmptyText(160).optional(),
  brand: text(80).optional(),
  description: text(4000).optional(),
  images: lotImages.optional(),
  starting_bid: positiveAmount,
  base_bid: positiveAmount,
  min_increment: positiveAmount,
  product_id: id.nullish(),
  position: position.optional(),
});
const lotPatch = z.object({
  title: nonEmptyText(160).optional(),
  brand: text(80).optional(),
  description: text(4000).optional(),
  images: lotImages.optional(),
  starting_bid: positiveAmount.optional(),
  base_bid: positiveAmount.optional(),
  min_increment: positiveAmount.optional(),
  product_id: id.nullish(),
  position: position.optional(),
});

const listQuery = z.object({ status: optional(z.enum(['draft', 'scheduled', 'live', 'ended', 'upcoming'])) });

// ---------------------------------------------------------------- loaders / shapers
async function auctionRow(auctionId) {
  const a = must(await db().from('auctions').select(AUCTION_COLS).eq('id', auctionId).maybeSingle());
  if (!a) throw notFound('Auction not found');
  return a;
}

/** Admin Auction: the public shape + raw_status, stats and the anti-sniping settings the edit form needs. */
async function adminAuctions(rows, now, { lotsBy: preloaded } = {}) {
  const ids = rows.map((r) => r.id);
  const [lotsBy, passRows] = await Promise.all([
    preloaded ?? loadLots(ids),
    chunked(ids, 40, (c) => fetchAll(() => db().from('auction_passes').select('id, auction_id, amount, status').in('auction_id', c).order('id'))),
  ]);
  const stats = new Map();
  for (const p of passRows) {
    if (p.status !== 'active') continue;
    const s = stats.get(p.auction_id) ?? { n: 0, sum: 0 };
    s.n += 1; s.sum += Number(p.amount);
    stats.set(p.auction_id, s);
  }
  return rows.map((a) => {
    const lots = lotsBy.get(a.id) ?? [];
    const s = stats.get(a.id) ?? { n: 0, sum: 0 };
    return {
      ...toAuction(a, lots, { now, hasPass: false }),
      raw_status: a.status,
      snipe_window_seconds: a.snipe_window_seconds,
      snipe_extension_seconds: a.snipe_extension_seconds,
      pass_count: s.n,
      bid_count: lots.reduce((n, l) => n + (l.bid_count || 0), 0),
      pass_revenue: round2(s.sum),
    };
  });
}

const person = (u) => (u ? { id: u.id, name: u.name, email: u.email } : null);

/** Admin Lot: the public shape + base_bid (the hidden reserve) + the real current bidder / winner. */
async function adminLots(a, lotRows, now) {
  const ids = lotRows.map((l) => l.id);
  const peopleIds = [...new Set(lotRows.flatMap((l) => [l.current_bidder_id, l.winner_id]).filter(Boolean))];
  const [reserves, profiles] = await Promise.all([
    chunked(ids, 40, async (c) => must(await db().from('auction_lot_reserves').select('lot_id, base_bid').in('lot_id', c))),
    chunked(peopleIds, 40, async (c) => must(await db().from('profiles').select('id, name, email').in('id', c))),
  ]);
  const baseOf = new Map(reserves.map((r) => [r.lot_id, Number(r.base_bid)]));
  const who = new Map(profiles.map((p) => [p.id, p]));
  return lotRows.map((l) => ({
    ...toLot(l, a, now, null),
    base_bid: baseOf.get(l.id) ?? null,
    current_bidder: person(who.get(l.current_bidder_id)),
    winner: person(who.get(l.winner_id)),
  }));
}

async function oneAdminLot(a, lotRow, now) {
  return (await adminLots(a, [lotRow], now))[0];
}

function assertEditable(a) {
  if (!['draft', 'scheduled'].includes(a.status)) {
    throw conflict('BAD_STATE', 'This can only be changed while the auction is a draft or scheduled', { status: a.status });
  }
}

/** A product that may be put into a lot: exists, live, and not already in another open lot of a draft/scheduled/live auction. */
async function usableProduct(productId, { exceptLotId = null } = {}) {
  const p = must(await db().from('products').select('id, name, brand, images_json, status').eq('id', productId).maybeSingle());
  if (!p) throw invalid('That product does not exist', [{ path: 'product_id', message: 'No such product' }]);
  if (p.status !== 'live') throw invalid('Only live products can go into an auction', [{ path: 'product_id', message: `The product is ${p.status}` }]);
  let q = db().from('auction_lots').select('id, auction:auctions!inner(status)').eq('product_id', productId).eq('status', 'open')
    .in('auction.status', ['draft', 'scheduled', 'live']);
  if (exceptLotId) q = q.neq('id', exceptLotId);
  if (must(await q).length) throw conflict('IN_AUCTION', 'This product is already in another auction lot');
  return p;
}

// ---------------------------------------------------------------- GET /admin/auctions
router.get('/admin/auctions', requireAdmin, async (req, res) => {
  const q = parse(listQuery, req.query);
  await tick();
  const { now, server_time } = clock();
  let query = db().from('auctions').select(AUCTION_COLS).order('starts_at', { ascending: false }).limit(200);
  if (q.status === 'draft') query = query.eq('status', 'draft');
  else if (q.status && q.status !== 'ended') query = query.in('status', ['scheduled', 'live']);
  let items = await adminAuctions(must(await query), now);
  if (q.status === 'upcoming') items = items.filter((x) => x.status === 'scheduled' || x.status === 'live');
  else if (q.status) items = items.filter((x) => x.status === q.status);
  res.json({ items, server_time });
});

// ---------------------------------------------------------------- POST /admin/auctions
router.post('/admin/auctions', requireAdmin, async (req, res) => {
  const b = parse(auctionCreate, req.body ?? {});
  if (Date.parse(b.ends_at) <= Date.parse(b.starts_at)) {
    throw invalid('ends_at must be after starts_at', [{ path: 'ends_at', message: 'Must be after starts_at' }]);
  }
  const row = must(await db().from('auctions').insert({
    title: b.title,
    description: b.description ?? '',
    cover_image: b.cover_image ?? null,
    starts_at: b.starts_at,
    ends_at: b.ends_at,
    pass_token_amount: b.pass_token_amount,
    ...(b.snipe_window_seconds !== undefined ? { snipe_window_seconds: b.snipe_window_seconds } : {}),
    ...(b.snipe_extension_seconds !== undefined ? { snipe_extension_seconds: b.snipe_extension_seconds } : {}),
    status: 'draft',
    created_by: req.user.id,
  }).select(AUCTION_COLS).single());
  await audit(req, 'auction.create', 'auction', row.id, { title: row.title, starts_at: row.starts_at, ends_at: row.ends_at, pass_token_amount: Number(row.pass_token_amount) });
  const { now, server_time } = clock();
  res.status(201).json({ auction: (await adminAuctions([row], now))[0], server_time });
});

// ---------------------------------------------------------------- GET /admin/auctions/:id
router.get('/admin/auctions/:id', requireAdmin, async (req, res) => {
  const auctionId = parse(id, req.params.id);
  await tick();
  const { now, server_time } = clock();
  // everything keyed by the auction id is fetched at once; a missing auction answers 404 afterwards
  const [a, lotsBy, passRows, bidRows] = await Promise.all([
    db().from('auctions').select(AUCTION_COLS).eq('id', auctionId).maybeSingle().then(must),
    loadLots([auctionId]),
    db().from('auction_passes').select('amount, created_at, user:profiles(id, name, email)')
      .eq('auction_id', auctionId).eq('status', 'active').order('created_at', { ascending: false }).limit(1000).then(must),
    db().from('bids').select('id, lot_id, amount, created_at, user:profiles(id, name, email), lot:auction_lots!inner(auction_id)')
      .eq('lot.auction_id', auctionId).order('created_at', { ascending: false }).order('amount', { ascending: false }).limit(100).then(must),
  ]);
  if (!a) throw notFound('Auction not found');
  const [auction, lots] = await Promise.all([
    adminAuctions([a], now, { lotsBy }).then((x) => x[0]),
    adminLots(a, lotsBy.get(auctionId) ?? [], now),
  ]);
  res.json({
    auction,
    lots,
    passes: passRows.map((p) => ({ user: person(p.user), amount: Number(p.amount), created_at: p.created_at })),
    bids: bidRows.map((x) => ({ id: x.id, lot_id: x.lot_id, amount: Number(x.amount), bidder: person(x.user), created_at: x.created_at })),
    server_time,
  });
});

// ---------------------------------------------------------------- PATCH /admin/auctions/:id
router.patch('/admin/auctions/:id', requireAdmin, async (req, res) => {
  const auctionId = parse(id, req.params.id);
  const b = parse(auctionPatch, req.body ?? {});
  if (!Object.values(b).some((v) => v !== undefined)) throw invalid('Nothing to update', [{ path: '', message: 'Send at least one field' }]);
  await tick();
  const a = await auctionRow(auctionId);
  assertEditable(a);

  const patch = {};
  for (const k of ['title', 'description', 'cover_image', 'starts_at', 'ends_at', 'snipe_window_seconds', 'snipe_extension_seconds']) {
    if (b[k] !== undefined) patch[k] = b[k];
  }
  if (b.pass_token_amount !== undefined && round2(b.pass_token_amount) !== round2(a.pass_token_amount)) {
    const { count } = mustWithCount(await db().from('auction_passes').select('id', { count: 'exact', head: true }).eq('auction_id', auctionId));
    if (count > 0) throw conflict('HAS_PASSES', 'The pass price cannot change after passes have been sold', { pass_count: count });
    patch.pass_token_amount = b.pass_token_amount;
  }

  const s = Date.parse(patch.starts_at ?? a.starts_at);
  const e = Date.parse(patch.ends_at ?? a.ends_at);
  if (e <= s) throw invalid('ends_at must be after starts_at', [{ path: 'ends_at', message: 'Must be after starts_at' }]);
  if (a.status === 'scheduled' && patch.ends_at && e <= Date.now()) {
    throw invalid('A scheduled auction must end in the future', [{ path: 'ends_at', message: 'Must be in the future' }]);
  }

  // Guarded update: if the auction went live/ended in the meantime nothing is written.
  const rows = must(await db().from('auctions').update(patch).eq('id', auctionId).in('status', ['draft', 'scheduled']).select(AUCTION_COLS));
  if (!rows.length) {
    const now2 = await auctionRow(auctionId);
    throw conflict('BAD_STATE', 'This can only be changed while the auction is a draft or scheduled', { status: now2.status });
  }
  await audit(req, 'auction.update', 'auction', auctionId, { fields: Object.keys(patch) });
  const { now, server_time } = clock();
  res.json({ auction: (await adminAuctions(rows, now))[0], server_time });
});

// ---------------------------------------------------------------- DELETE /admin/auctions/:id
router.delete('/admin/auctions/:id', requireAdmin, async (req, res) => {
  const auctionId = parse(id, req.params.id);
  await tick();
  const a = await auctionRow(auctionId);
  assertEditable(a);
  if (a.status === 'scheduled') {
    const { count } = mustWithCount(await db().from('auction_passes').select('id', { count: 'exact', head: true }).eq('auction_id', auctionId));
    if (count > 0) throw conflict('HAS_PASSES', 'Passes have already been sold for this auction', { pass_count: count });
  }
  const gone = must(await db().from('auctions').delete().eq('id', auctionId).in('status', ['draft', 'scheduled']).select('id'));
  if (!gone.length) throw conflict('BAD_STATE', 'This auction can no longer be deleted');
  await audit(req, 'auction.delete', 'auction', auctionId, { title: a.title, status: a.status });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- POST /admin/auctions/:id/lots
router.post('/admin/auctions/:id/lots', requireAdmin, async (req, res) => {
  const auctionId = parse(id, req.params.id);
  const b = parse(lotCreate, req.body ?? {});
  if (b.base_bid < b.starting_bid) {
    throw invalid('The reserve (base_bid) cannot be below the starting bid', [{ path: 'base_bid', message: 'Must be at least starting_bid' }]);
  }
  await tick();
  const a = await auctionRow(auctionId);
  assertEditable(a);

  let { title, brand, images } = b;
  if (b.product_id) {
    const p = await usableProduct(b.product_id);
    title ??= p.name;
    brand ??= p.brand;
    images ??= (Array.isArray(p.images_json) ? p.images_json : []).slice(0, 8);
  }
  if (!title) throw invalid('A title is required unless the lot is created from a product', [{ path: 'title', message: 'Required' }]);

  let pos = b.position;
  if (pos === undefined) {
    const top = must(await db().from('auction_lots').select('position').eq('auction_id', auctionId).order('position', { ascending: false }).limit(1));
    pos = (top[0]?.position ?? 0) + 1;
  }

  // 1) the lot (ends_at comes from the auction through a trigger), 2) its private reserve row; no reserve row = lot removed again.
  const lotRow = must(await db().from('auction_lots').insert({
    auction_id: auctionId,
    product_id: b.product_id ?? null,
    position: pos,
    title,
    brand: brand ?? '',
    description: b.description ?? '',
    images_json: images ?? [],
    starting_bid: b.starting_bid,
    min_increment: b.min_increment,
  }).select(LOT_COLS).single());

  const reserve = await db().from('auction_lot_reserves').insert({ lot_id: lotRow.id, base_bid: b.base_bid });
  if (reserve.error) {
    const undo = await db().from('auction_lots').delete().eq('id', lotRow.id);
    if (undo.error) console.error('[admin-auctions] could not remove lot', lotRow.id, 'after a failed reserve insert:', undo.error.message);
    must(reserve); // throws the mapped error
  }

  await audit(req, 'lot.create', 'lot', lotRow.id, { auction_id: auctionId, title: lotRow.title, product_id: lotRow.product_id, starting_bid: Number(lotRow.starting_bid), min_increment: Number(lotRow.min_increment) });
  const { now, server_time } = clock();
  res.status(201).json({ lot: await oneAdminLot(a, lotRow, now), server_time });
});

// ---------------------------------------------------------------- PATCH /admin/lots/:id
router.patch('/admin/lots/:id', requireAdmin, async (req, res) => {
  const lotId = parse(id, req.params.id);
  const b = parse(lotPatch, req.body ?? {});
  if (!Object.values(b).some((v) => v !== undefined)) throw invalid('Nothing to update', [{ path: '', message: 'Send at least one field' }]);
  await tick();
  const { lot, auction } = await lotContext(lotId);
  assertEditable(auction);
  if (lot.bid_count > 0) throw conflict('BAD_STATE', 'This lot already has bids and can no longer be edited', { bid_count: lot.bid_count });

  const reserveRow = must(await db().from('auction_lot_reserves').select('base_bid').eq('lot_id', lotId).maybeSingle());
  const oldBase = reserveRow ? Number(reserveRow.base_bid) : null;
  const starting = b.starting_bid ?? Number(lot.starting_bid);
  const base = b.base_bid ?? oldBase;
  if ((b.starting_bid !== undefined || b.base_bid !== undefined) && base !== null && base < starting) {
    throw invalid('The reserve (base_bid) cannot be below the starting bid', [{ path: 'base_bid', message: 'Must be at least starting_bid' }]);
  }
  if (b.product_id) await usableProduct(b.product_id, { exceptLotId: lotId });

  const patch = {};
  for (const k of ['title', 'brand', 'description', 'starting_bid', 'min_increment', 'position']) if (b[k] !== undefined) patch[k] = b[k];
  if (b.images !== undefined) patch.images_json = b.images;
  if (b.product_id !== undefined) patch.product_id = b.product_id ?? null;

  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, lot[k]])); // old values, to put the lot back if the reserve update fails
  let row = lot;
  if (Object.keys(patch).length) {
    // Guarded: only an open lot without bids is written (a bid that slipped in meanwhile wins).
    const rows = must(await db().from('auction_lots').update(patch).eq('id', lotId).eq('bid_count', 0).eq('status', 'open').select(LOT_COLS));
    if (!rows.length) throw conflict('BAD_STATE', 'This lot can no longer be edited');
    row = rows[0];
  }
  if (b.base_bid !== undefined) {
    const res2 = await db().from('auction_lot_reserves').upsert({ lot_id: lotId, base_bid: b.base_bid }, { onConflict: 'lot_id' });
    if (res2.error) {
      if (Object.keys(patch).length) await db().from('auction_lots').update(before).eq('id', lotId); // best effort: put the lot back
      must(res2);
    }
  }

  await audit(req, 'lot.update', 'lot', lotId, { fields: [...Object.keys(patch), ...(b.base_bid !== undefined ? ['base_bid'] : [])] });
  const { now, server_time } = clock();
  res.json({ lot: await oneAdminLot(auction, row, now), server_time });
});

// ---------------------------------------------------------------- DELETE /admin/lots/:id
router.delete('/admin/lots/:id', requireAdmin, async (req, res) => {
  const lotId = parse(id, req.params.id);
  await tick();
  const { lot, auction } = await lotContext(lotId);
  assertEditable(auction);
  if (lot.bid_count > 0) throw conflict('BAD_STATE', 'This lot already has bids and can no longer be deleted', { bid_count: lot.bid_count });
  const gone = must(await db().from('auction_lots').delete().eq('id', lotId).eq('bid_count', 0).select('id'));
  if (!gone.length) throw conflict('BAD_STATE', 'This lot can no longer be deleted');
  await audit(req, 'lot.delete', 'lot', lotId, { auction_id: auction.id, title: lot.title });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- lifecycle: publish / unpublish / start / stop
/** Lots linked to a store product must still point at a live product when the auction is published (it may have sold meanwhile). */
async function assertLinkedProductsLive(auctionId) {
  const lots = must(await db().from('auction_lots').select('id, product_id').eq('auction_id', auctionId).not('product_id', 'is', null));
  if (!lots.length) return;
  const products = await chunked([...new Set(lots.map((l) => l.product_id))], 40, async (c) =>
    must(await db().from('products').select('id, status').in('id', c)));
  const live = new Set(products.filter((p) => p.status === 'live').map((p) => p.id));
  const bad = lots.filter((l) => !live.has(l.product_id));
  if (bad.length) throw conflict('ITEM_UNAVAILABLE', 'Some lots point at products that are no longer live', { lots: bad.map((l) => ({ lot_id: l.id, product_id: l.product_id })) });
}

async function lifecycle(req, res, action) {
  const auctionId = parse(id, req.params.id);
  await tick();
  const before = await auctionRow(auctionId);
  if (action === 'publish' && before.status === 'draft') await assertLinkedProductsLive(auctionId);
  await rpc('auction_admin_action', { p_admin: req.user.id, p_auction: auctionId, p_action: action });
  const a = await auctionRow(auctionId);
  const { now, server_time } = clock();
  const out = { auction: (await adminAuctions([a], now))[0], server_time };
  if (action === 'stop') {
    // settle_auction closes every open lot at once, so the lot statuses after the stop ARE the result.
    const lots = must(await db().from('auction_lots').select('status').eq('auction_id', auctionId));
    out.result = { sold: lots.filter((l) => l.status === 'sold').length, unsold: lots.filter((l) => l.status === 'unsold').length };
  }
  res.json(out);
}

for (const action of ['publish', 'unpublish', 'start', 'stop']) {
  router.post(`/admin/auctions/:id/${action}`, requireAdmin, (req, res) => lifecycle(req, res, action));
}

export default router;
