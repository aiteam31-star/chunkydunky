// OWNER: Worker B (offers, seller API, admin API)
//
// Admin API: contract section 4.7. Every route requires role 'admin' (requireAdmin) and every mutation writes an
// audit_log entry through audit(). Stats use head/count queries and aggregate the rest in JS (no per-row query loops).
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, mustWithCount, rpc } from '../lib/rpc.js';
import { requireAdmin } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { forbidden, notFound, conflict, invalid } from '../lib/errors.js';
import { z, id, nonEmptyText, optional, pageQuery } from '../lib/validate.js';
import { PRODUCT_SELECT, SELLER_COLUMNS, toSeller, toProducts, listResponse } from '../lib/shape.js';
import { parse, listThreads, offersQuery, shapeOrders, selectPage, ORDER_SELECT } from './offers.js'; // parse = validate.js parse + NUL / broken-surrogate guard

const router = Router();

// ---------------------------------------------------------------- helpers

const countOf = (res) => mustWithCount(res).count;
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
const round2 = (n) => Math.round(n * 100) / 100;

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

const USER_COLUMNS = 'id, name, email, role, status, created_at';
const toUser = (p) => ({ id: p.id, name: p.name, email: p.email, role: p.role, status: p.status, created_at: p.created_at });

// ---------------------------------------------------------------- stats

router.get('/admin/stats', requireAdmin, async (_req, res) => {
  const db = admin();
  // settle time-driven state first so offer / auction counts are current (both are idempotent, cron runs them too)
  await Promise.all([rpc('expire_stale_offers'), rpc('tick_auctions')]);

  const head = (table) => db.from(table).select('*', { count: 'exact', head: true });
  const today = new Date();
  const startDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 13));

  const [
    customers, sellersRole, admins,
    sPending, sApproved, sSuspended,
    pPending, pLive, pSold, pRejected,
    ordersCount, oOpen, oAccepted,
    aScheduled, aLive, aEnded,
    fProfiles, fItems, fOpenQuotes,
    paidOrders, recentOrderRows, recentSignups,
  ] = await Promise.all([
    head('profiles').eq('role', 'customer').then(countOf),
    head('profiles').eq('role', 'seller').then(countOf),
    head('profiles').eq('role', 'admin').then(countOf),
    head('sellers').eq('status', 'pending').then(countOf),
    head('sellers').eq('status', 'approved').then(countOf),
    head('sellers').eq('status', 'suspended').then(countOf),
    head('products').eq('status', 'pending').then(countOf),
    head('products').eq('status', 'live').then(countOf),
    head('products').eq('status', 'sold').then(countOf),
    head('products').eq('status', 'rejected').then(countOf),
    head('orders').eq('status', 'paid').then(countOf),
    head('offer_threads').eq('status', 'open').then(countOf),
    head('offer_threads').eq('status', 'accepted').then(countOf),
    head('auctions').eq('status', 'scheduled').then(countOf),
    head('auctions').eq('status', 'live').then(countOf),
    head('auctions').eq('status', 'ended').then(countOf),
    head('flex_profiles').then(countOf),
    head('flex_items').eq('status', 'active').then(countOf),
    head('flex_quotes').eq('status', 'open').then(countOf),
    // GMV needs a sum: page through (total, created_at) of paid orders and aggregate here
    fetchAll(() => db.from('orders').select('total, created_at').eq('status', 'paid').order('id')),
    db.from('orders').select(ORDER_SELECT).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(5).then(must),
    db.from('profiles').select(USER_COLUMNS).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(5).then(must),
  ]);

  let gmv = 0;
  const days = Array.from({ length: 14 }, (_, k) => dayKey(Date.UTC(startDay.getUTCFullYear(), startDay.getUTCMonth(), startDay.getUTCDate() + k)));
  const byDay = Object.fromEntries(days.map((d) => [d, { day: d, count: 0, total: 0 }]));
  for (const o of paidOrders) {
    const total = Number(o.total);
    gmv += total;
    const bucket = byDay[dayKey(o.created_at)];
    if (bucket) { bucket.count += 1; bucket.total += total; }
  }

  res.json({
    users: { customers, sellers: sellersRole, admins },
    sellers: { pending: sPending, approved: sApproved, suspended: sSuspended },
    products: { pending: pPending, live: pLive, sold: pSold, rejected: pRejected },
    orders: { count: ordersCount, gmv: round2(gmv) },
    offers: { open: oOpen, accepted: oAccepted },
    auctions: { scheduled: aScheduled, live: aLive, ended: aEnded },
    flex: { profiles: fProfiles, items: fItems, open_quotes: fOpenQuotes },
    orders_by_day: days.map((d) => ({ day: d, count: byDay[d].count, total: round2(byDay[d].total) })),
    recent: {
      orders: await shapeOrders(recentOrderRows, { withBuyer: true }),
      signups: recentSignups.map(toUser),
    },
  });
});

// ---------------------------------------------------------------- sellers

router.get('/admin/sellers', requireAdmin, async (req, res) => {
  const q = parse(pageQuery.extend({ status: optional(z.enum(['pending', 'approved', 'suspended'])) }), { page_size: 100, ...req.query });
  const db = admin();
  const { data, count } = await selectPage(() => {
    let qb = db.from('sellers').select(`${SELLER_COLUMNS}, owner:profiles!inner(id, name, email)`, { count: 'exact' });
    if (q.status) qb = qb.eq('status', q.status);
    return qb.order('created_at', { ascending: false }).order('user_id');
  }, q);

  // product counts for exactly these sellers, in one paged query (no per-seller loop)
  const ids = data.map((s) => s.user_id);
  const products = ids.length
    ? await fetchAll(() => db.from('products').select('seller_id, status').in('seller_id', ids).order('id'))
    : [];
  const counts = Object.fromEntries(ids.map((i) => [i, { live: 0, pending: 0, sold: 0 }]));
  for (const p of products) if (counts[p.seller_id] && p.status in counts[p.seller_id]) counts[p.seller_id][p.status] += 1;

  const items = data.map((s) => ({
    seller: toSeller(s, { priv: true }),
    owner: { id: s.owner.id, name: s.owner.name, email: s.owner.email },
    product_counts: counts[s.user_id],
  }));
  res.json(listResponse(items, count, q));
});

const sellerPatch = z.object({
  status: z.enum(['approved', 'suspended', 'pending']).optional(),
  verified: z.boolean().optional(),
});

router.patch('/admin/sellers/:userId', requireAdmin, async (req, res) => {
  const userId = parse(id, req.params.userId);
  const b = parse(sellerPatch, req.body);
  if (b.status === undefined && b.verified === undefined) {
    throw invalid('Nothing to update', [{ path: 'status', message: 'Send status and/or verified' }]);
  }
  const db = admin();
  const before = must(await db.from('sellers').select('user_id, status, verified, store_name').eq('user_id', userId).maybeSingle());
  if (!before) throw notFound('Seller not found');

  await rpc('admin_set_seller_status', {
    p_admin: req.user.id,
    p_user: userId,
    p_status: b.status ?? before.status,
    p_verified: b.verified ?? null,
  });
  // (admin_set_seller_status already writes the audit row, so the route does not add a second one)
  const row = must(await db.from('sellers').select(SELLER_COLUMNS).eq('user_id', userId).single());
  res.json({ seller: toSeller(row, { priv: true }) });
});

// ---------------------------------------------------------------- products

router.get('/admin/products', requireAdmin, async (req, res) => {
  const q = parse(pageQuery.extend({
    status: optional(z.enum(['pending', 'live', 'sold', 'rejected', 'all'])),
    q: optional(z.string().trim().max(100)),
    seller: optional(z.string().trim().max(60)),
  }), req.query);
  const status = q.status ?? 'pending';
  const db = admin();

  let sellerId = null;
  if (q.seller) {
    const s = must(await db.from('sellers').select('user_id').eq('slug', q.seller).maybeSingle());
    if (!s) return res.json(listResponse([], 0, q)); // unknown store slug: nothing to show
    sellerId = s.user_id;
  }

  const term = searchTerm(q.q);
  const { data, count } = await selectPage(() => {
    let qb = db.from('products').select(PRODUCT_SELECT, { count: 'exact' });
    if (status !== 'all') qb = qb.eq('status', status);
    if (sellerId) qb = qb.eq('seller_id', sellerId);
    if (term) qb = qb.or(`name.ilike."%${term}%",brand.ilike."%${term}%"`);
    return qb.order('created_at', { ascending: false }).order('id', { ascending: false });
  }, q, { searching: !!term });
  res.json(listResponse(await toProducts(data, { priv: true }), count, q));
});

const productPatch = z.object({
  status: z.enum(['live', 'rejected', 'pending']).optional(),
  reject_reason: z.string().trim().max(500).nullish(),
  verified: z.boolean().optional(),
});

router.patch('/admin/products/:id', requireAdmin, async (req, res) => {
  const productId = parse(id, req.params.id);
  const b = parse(productPatch, req.body);
  if (b.status === undefined && b.verified === undefined) {
    throw invalid('Nothing to update', [{ path: 'status', message: 'Send status and/or verified' }]);
  }
  if (b.status === 'rejected' && !b.reject_reason) {
    throw invalid('A reason is required when rejecting a product', [{ path: 'reject_reason', message: 'Required when status is rejected' }]);
  }
  const db = admin();
  const cur = must(await db.from('products').select('id, seller_id, name, status, verified').eq('id', productId).maybeSingle());
  if (!cur) throw notFound('Product not found');
  if (cur.status === 'sold') throw conflict('BAD_STATE', 'A sold product cannot be changed');

  const patch = {};
  if (b.status !== undefined) {
    patch.status = b.status;
    patch.reject_reason = b.status === 'rejected' ? b.reject_reason : null;
  }
  if (b.verified !== undefined) patch.verified = b.verified;

  const updated = must(await db.from('products').update(patch).eq('id', productId).neq('status', 'sold').select('id').maybeSingle());
  if (!updated) throw conflict('BAD_STATE', 'A sold product cannot be changed');

  const action = b.status === 'live' ? 'product.approve'
    : b.status === 'rejected' ? 'product.reject'
      : b.status === 'pending' ? 'product.unapprove'
        : b.verified ? 'product.verify' : 'product.unverify';
  await audit(req, action, 'product', productId, {
    name: cur.name,
    seller_id: cur.seller_id,
    from: cur.status,
    to: b.status ?? cur.status,
    ...(b.status === 'rejected' ? { reason: b.reject_reason } : {}),
    ...(b.verified !== undefined ? { verified: b.verified } : {}),
  });
  const row = must(await db.from('products').select(PRODUCT_SELECT).eq('id', productId).single());
  res.json({ product: (await toProducts([row], { priv: true }))[0] });
});

// ---------------------------------------------------------------- orders

router.get('/admin/orders', requireAdmin, async (req, res) => {
  const q = parse(pageQuery, req.query);
  const { data, count } = await selectPage(() => admin().from('orders').select(ORDER_SELECT, { count: 'exact' })
    .order('created_at', { ascending: false }).order('id', { ascending: false }), q);
  res.json(listResponse(await shapeOrders(data, { withBuyer: true }), count, q));
});

// ---------------------------------------------------------------- offers (every thread in the system)

router.get('/admin/offers', requireAdmin, async (req, res) => {
  const q = parse(offersQuery, req.query);
  res.json(await listThreads(req.user, q, { all: true }));
});

// ---------------------------------------------------------------- users

router.get('/admin/users', requireAdmin, async (req, res) => {
  const q = parse(pageQuery.extend({
    role: optional(z.enum(['customer', 'seller', 'admin'])),
    q: optional(z.string().trim().max(100)),
  }), req.query);
  const term = searchTerm(q.q);
  const { data, count } = await selectPage(() => {
    let qb = admin().from('profiles').select(USER_COLUMNS, { count: 'exact' });
    if (q.role) qb = qb.eq('role', q.role);
    if (term) qb = qb.or(`name.ilike."%${term}%",email.ilike."%${term}%"`);
    return qb.order('created_at', { ascending: false }).order('id', { ascending: false });
  }, q, { searching: !!term });
  res.json(listResponse(data.map(toUser), count, q));
});

router.patch('/admin/users/:id', requireAdmin, async (req, res) => {
  const userId = parse(id, req.params.id);
  const b = parse(z.object({ status: z.enum(['active', 'suspended']) }), req.body);
  const db = admin();
  const cur = must(await db.from('profiles').select(USER_COLUMNS).eq('id', userId).maybeSingle());
  if (!cur) throw notFound('User not found');
  if (cur.id === req.user.id) throw forbidden('You cannot change your own account status');
  if (cur.role === 'admin') throw forbidden('Admin accounts cannot be suspended or reactivated here');

  const row = must(await db.from('profiles').update({ status: b.status }).eq('id', userId).neq('role', 'admin').select(USER_COLUMNS).maybeSingle());
  if (!row) throw forbidden('Admin accounts cannot be suspended or reactivated here');
  // Suspending the owner of an approved store takes the store off the catalogue too (reactivating the user does NOT
  // reopen it: an admin re-approves the store deliberately from the Sellers page).
  let storeSuspended = false;
  if (b.status === 'suspended') {
    const store = must(await db.from('sellers').select('status').eq('user_id', userId).maybeSingle());
    if (store && store.status === 'approved') {
      await rpc('admin_set_seller_status', { p_admin: req.user.id, p_user: userId, p_status: 'suspended', p_verified: null });
      storeSuspended = true;
    }
  }
  await audit(req, b.status === 'suspended' ? 'user.suspend' : 'user.reactivate', 'user', userId, {
    email: cur.email,
    role: cur.role,
    from: cur.status,
    to: b.status,
    ...(storeSuspended ? { store_suspended: true } : {}),
  });
  res.json({ user: toUser(row) });
});

// ---------------------------------------------------------------- audit log

router.get('/admin/audit', requireAdmin, async (req, res) => {
  const q = parse(pageQuery, req.query);
  const { data, count } = await selectPage(() => admin().from('audit_log')
    .select('id, action, entity, entity_id, meta, created_at, actor:profiles(id, name)', { count: 'exact' })
    .order('created_at', { ascending: false }).order('id', { ascending: false }), q);
  const items = data.map((a) => ({
    id: a.id,
    actor: a.actor ? { id: a.actor.id, name: a.actor.name } : null,
    action: a.action,
    entity: a.entity,
    entity_id: a.entity_id,
    meta: a.meta,
    created_at: a.created_at,
  }));
  res.json(listResponse(items, count, q));
});

export default router;
