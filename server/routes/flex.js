// OWNER: Worker D (flex wall). Spec: docs/API_CONTRACT.md section 4.10.
//
//   GET    /api/flex                      community feed (public + active items of public profiles)
//   GET    /api/flex/top                  leaderboard ("Top collections"), ranked by the sum of est_value
//   GET    /api/flex/me                   my profile + ALL my items (private and removed included)
//   PUT    /api/flex/me                   create / update my wall profile
//   POST   /api/flex/items                add an item to my wall
//   PATCH  /api/flex/items/:id            edit my item (owner only)      DELETE: remove my item (owner only)
//   POST   /api/flex/items/:id/like       like   (shopper)               DELETE: unlike
//   POST   /api/flex/items/:id/quote      send the owner a price quote (becomes an offer thread of kind 'flex')
//   POST   /api/flex/follow/:handle       follow (shopper)               DELETE: unfollow
//   GET    /api/flex/:handle              a public wall (registered LAST: fixed paths above must win)
//
// Visibility rule used everywhere: an item is visible to the public only when visibility='public', status='active'
// AND its owner's profile is_public. Owners also see their own private/removed items; admins see everything but
// only through the /admin/flex routes (admin-flex.js, which re-uses the shapers exported from this file).
//
// Hidden queries: PostgREST embeds need an FK hint here (flex_items has two paths to profiles: owner_id and flex_likes),
// hence `profiles!owner_id`. Search text is never interpolated into a filter unquoted (see likePattern / dq).
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { config } from '../lib/config.js';
import { must, mustWithCount, rpc, fromPgError } from '../lib/rpc.js';
import { requireAuth, requireShopper } from '../lib/auth.js';
import { conflict, forbidden, invalid, notFound } from '../lib/errors.js';
import { parse, z, id, text, nonEmptyText, imageRef, optional } from '../lib/validate.js';
import { rateLimit } from '../lib/ratelimit.js';
import { THREAD_COLUMNS, toThreads, paging, listResponse } from '../lib/shape.js';

const router = Router();

// ====================================================================== constants and small helpers
export const HANDLE_RE = /^[a-z0-9_]{3,24}$/;
const RESERVED_HANDLES = new Set(['me', 'top', 'items', 'follow', 'admin', 'api', 'feed']);
const MAX_PAGE = 100_000;

export const one = (v) => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
const centsOf = (v) => Math.round(Number(v) * 100);

/** paging() from shape.js, with the page number capped so a hostile ?page=99999999999 cannot overflow the DB range. */
export function pageParams(q = {}) {
  const raw = Number.parseInt(q.page, 10);
  const page = Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_PAGE) : 1;
  return paging({ page, page_size: q.page_size });
}

/**
 * The hosted database sits behind a WAF that answers some SQL-looking search text (for example `' or 1=1 --`) with an
 * HTML 403 page instead of a PostgREST error (no error code). That is the caller's input, not a server fault: 422, not 500.
 */
export function rejectUpstream(error) {
  if (error && !error.code && /^\s*</.test(String(error.message ?? ''))) {
    throw invalid('That search text was rejected, please try different words', [{ path: 'q', message: 'rejected' }]);
  }
}
export const mustSearch = (res) => { rejectUpstream(res.error); return must(res); };

/** Run a counted + ranged query. An offset beyond the last row is an empty page (not an error) with the right total. */
export async function pageOf(query, pg) {
  const res = await query.range(pg.from, pg.to);
  if (res.error?.code === 'PGRST103') {
    const total = Number(/only (\d+) rows/.exec(res.error.details ?? '')?.[1] ?? 0);
    return { rows: [], total };
  }
  rejectUpstream(res.error);
  const { data, count } = mustWithCount(res);
  return { rows: data ?? [], total: count };
}

/**
 * Read EVERY row of a query (PostgREST caps one response, 1000 rows by default). `make(from, to)` must return a counted,
 * deterministically ordered select. Capped at maxRows as a safety net.
 */
async function fetchAll(make, { size = 1000, maxRows = 50_000 } = {}) {
  const out = [];
  let total = Infinity;
  while (out.length < total && out.length < maxRows) {
    const { data, count } = mustWithCount(await make(out.length, out.length + size - 1));
    total = count;
    if (!data?.length) break;
    out.push(...data);
  }
  return out;
}

// ---- text safety: no NUL bytes and no lone surrogates (Postgres refuses them -> would be a 500)
const wellFormed = (s) => !s.includes('\u0000') && s.isWellFormed();
export const safeText = (max) => text(max).refine(wellFormed, 'Contains characters that are not allowed');
export const safeNonEmpty = (max) => nonEmptyText(max).refine(wellFormed, 'Contains characters that are not allowed');

// ---- search text for PostgREST filters: sanitise, LIKE-escape, then double-quote for the or() grammar
export const cleanSearch = (s) => (s ?? '').replace(/[\u0000-\u001f\u007f*]/g, '').trim().slice(0, 100);
export const likePattern = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
/** Double-quoted PostgREST value: commas, parens, dots and colons inside are then literal. */
export const dq = (s) => `"${s.replace(/[\\"]/g, '\\$&')}"`;
export const searchQuery = optional(z.string().max(300).refine((s) => s.isWellFormed(), 'Invalid text'));

// ---- numbers: JSON numbers or plain numeric strings only (z.coerce would accept true / [5] / null as numbers)
const numLike = (schema) => z.preprocess((v) => (typeof v === 'string' && /^\s*\d{1,12}(\.\d{1,2})?\s*$/.test(v) ? Number(v) : v), schema);
const twoDecimals = (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
const estValue = numLike(z.number().min(0).max(9_999_999_999.99).refine(twoDecimals, 'At most 2 decimal places'));
const quoteAmount = numLike(z.number().positive().max(1_000_000_000).refine(twoDecimals, 'At most 2 decimal places'));

/** Integer from a query string: digits only (z.coerce.number() would also accept ["1"], true, null...). */
const strictInt = (min) => z.preprocess((v) => (typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v), z.number().int().min(min));

/**
 * Rate limit that only counts requests which passed validation (so a burst of malformed input costs nothing but a 422
 * and cannot lock a user out of their own wall). Call as  throttle(limiter, req, res)  right after parse().
 */
const throttle = (limiter, req, res) => limiter(req, res, () => {});
const profileLimit = rateLimit({ name: 'flex-profile', windowMs: 600_000, max: 60 });
const itemCreateLimit = rateLimit({ name: 'flex-item-new', windowMs: 3_600_000, max: 120 });
const itemEditLimit = rateLimit({ name: 'flex-item-edit', windowMs: 600_000, max: 240 });
const quoteLimit = rateLimit({ name: 'flex-quote', windowMs: 600_000, max: 30 });

// ====================================================================== who may have a wall
function assertCanHaveWall(user) {
  if (user.role === 'admin') throw forbidden('Admin accounts do not have a Flex Wall');
  if (!config.flexCustomersEnabled && user.role !== 'seller') throw forbidden('Flex Wall is currently open to approved sellers only');
}

// ====================================================================== select strings
const PROFILE_COLS = 'user_id, handle, headline, bio, avatar_url, city, is_public, hidden_by_admin, follower_count, created_at';
const PROFILE_OWNER = (extra = '') => `owner:profiles!user_id!inner(name${extra}, following:flex_follows!follower_id(count))`;
export const PROFILE_SELECT = `${PROFILE_COLS}, ${PROFILE_OWNER()}`;
export const ADMIN_PROFILE_SELECT = `${PROFILE_COLS}, ${PROFILE_OWNER(', email')}`;

const ITEM_COLS = 'id, owner_id, title, brand, images_json, note, est_value, visibility, status, like_count, created_at';
const ITEM_OWNER = (extra = '') => `owner:profiles!owner_id!inner(name${extra}, flex_profiles!inner(handle, avatar_url, is_public))`;
export const ITEM_SELECT = `${ITEM_COLS}, ${ITEM_OWNER()}, quotes:flex_quotes(count)`;
export const ADMIN_ITEM_SELECT = `${ITEM_COLS}, ${ITEM_OWNER(', email')}, quotes:flex_quotes(count)`;

/** Query builder for the public feed rule: public + active items of public profiles. */
const publicItems = (db, select) => db.from('flex_items').select(select, { count: 'exact' })
  .eq('visibility', 'public').eq('status', 'active').eq('owner.flex_profiles.is_public', true);

// ====================================================================== shapers
/**
 * Shape item rows (selected with ITEM_SELECT / ADMIN_ITEM_SELECT) into FlexItem objects.
 *   viewer: req.user or null   -> liked_by_me, and quote_count for the owner's own items
 *   asAdmin: moderation view   -> also owner_id / owner_name / owner_email and quote_count on every row
 * One extra query (likes) for the whole page, no per-row queries.
 */
export async function shapeItems(rows, viewer = null, { asAdmin = false } = {}) {
  if (!rows.length) return [];
  let liked = new Set();
  if (viewer) {
    const likes = must(await admin().from('flex_likes').select('item_id').eq('user_id', viewer.id).in('item_id', rows.map((r) => r.id)));
    liked = new Set(likes.map((l) => l.item_id));
  }
  return rows.map((r) => {
    const owner = one(r.owner);
    const fp = one(owner?.flex_profiles);
    const images = Array.isArray(r.images_json) ? r.images_json : [];
    const showQuotes = asAdmin || (viewer != null && r.owner_id === viewer.id);
    return {
      id: r.id,
      owner: { handle: fp?.handle ?? null, name: owner?.name ?? '', avatar_url: fp?.avatar_url ?? null },
      title: r.title,
      brand: r.brand,
      images,
      image: images[0] ?? null,
      note: r.note,
      est_value: Number(r.est_value),
      visibility: r.visibility,
      status: r.status,
      like_count: r.like_count,
      liked_by_me: liked.has(r.id),
      quote_count: showQuotes ? Number(one(r.quotes)?.count ?? 0) : null,
      created_at: r.created_at,
      ...(asAdmin ? { owner_id: r.owner_id, owner_name: owner?.name ?? '', owner_email: owner?.email ?? '' } : {}),
    };
  });
}

/** Load items by id (any visibility; the caller has already decided the viewer may see them) in the order given. */
export async function loadItems(ids, viewer, opts = {}) {
  if (!ids.length) return [];
  const rows = must(await admin().from('flex_items').select(opts.asAdmin ? ADMIN_ITEM_SELECT : ITEM_SELECT).in('id', ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return shapeItems(ids.map((i) => byId.get(i)).filter(Boolean), viewer, opts);
}

/** public+active piece count and total value per owner. Reads narrow rows only (no per-profile queries). */
async function itemStats(userIds) {
  const stats = new Map(userIds.map((u) => [u, { count: 0, cents: 0 }]));
  if (!userIds.length) return stats;
  const rows = await fetchAll((from, to) => admin().from('flex_items').select('owner_id, est_value', { count: 'exact' })
    .in('owner_id', userIds).eq('visibility', 'public').eq('status', 'active').order('id').range(from, to));
  for (const r of rows) {
    const s = stats.get(r.owner_id);
    if (s) { s.count += 1; s.cents += centsOf(r.est_value); }
  }
  return stats;
}

/**
 * Shape flex_profiles rows (selected with PROFILE_SELECT / ADMIN_PROFILE_SELECT) into FlexProfile objects.
 * item_count and total_value count the PUBLIC, ACTIVE items (what the community and the leaderboard see).
 */
export async function shapeProfiles(rows, viewer = null, { asAdmin = false } = {}) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.user_id);
  const [stats, follows] = await Promise.all([
    itemStats(ids),
    viewer
      ? admin().from('flex_follows').select('followee_id').eq('follower_id', viewer.id).in('followee_id', ids).then(must)
      : Promise.resolve([]),
  ]);
  const followed = new Set(follows.map((f) => f.followee_id));
  return rows.map((r) => {
    const owner = one(r.owner);
    const s = stats.get(r.user_id);
    return {
      handle: r.handle,
      name: owner?.name ?? '',
      headline: r.headline,
      bio: r.bio,
      avatar_url: r.avatar_url ?? null,
      city: r.city,
      is_public: r.is_public,
      hidden_by_admin: !!r.hidden_by_admin, // true: moderators hid this wall; the owner cannot undo it (DB trigger)
      follower_count: r.follower_count,
      following_count: Number(one(owner?.following)?.count ?? 0),
      item_count: s.count,
      total_value: s.cents / 100,
      followed_by_me: followed.has(r.user_id),
      is_me: viewer != null && viewer.id === r.user_id,
      created_at: r.created_at,
      ...(asAdmin ? { user_id: r.user_id, email: owner?.email ?? '' } : {}),
    };
  });
}

async function loadProfile(userId, viewer) {
  const row = must(await admin().from('flex_profiles').select(PROFILE_SELECT).eq('user_id', userId).maybeSingle());
  return row ? (await shapeProfiles([row], viewer))[0] : null;
}

// ====================================================================== validation schemas
const handleSchema = z.string()
  .regex(HANDLE_RE, 'Use 3 to 24 lowercase letters, numbers or underscores')
  .refine((h) => !RESERVED_HANDLES.has(h), 'That handle is reserved');

const profileBody = z.object({
  handle: handleSchema,
  headline: safeText(120).optional(),
  bio: safeText(1000).optional(),
  avatar_url: z.preprocess((v) => (v === '' ? null : v), imageRef.nullable()).optional(),
  city: safeText(60).optional(),
  is_public: z.boolean().optional(),
});

const itemFields = {
  title: safeNonEmpty(120),
  brand: safeText(60),
  images: z.array(imageRef).max(8),
  note: safeText(500),
  est_value: estValue,
  visibility: z.enum(['public', 'private']),
};
const createItemBody = z.object({
  title: itemFields.title,
  brand: itemFields.brand.default(''),
  images: itemFields.images.default([]),
  note: itemFields.note.default(''),
  est_value: itemFields.est_value.default(0),
  visibility: itemFields.visibility.default('public'),
});
// PATCH: the same fields, all optional, and NO defaults (a default would silently reset untouched fields)
const patchItemBody = z.object(Object.fromEntries(Object.entries(itemFields).map(([k, v]) => [k, v.optional()])));

const quoteBody = z.object({ amount: quoteAmount, message: safeText(1000).optional() });

const handleParam = (raw) => {
  const h = String(raw ?? '');
  if (!HANDLE_RE.test(h)) throw notFound('No such wall');
  return h;
};

// ====================================================================== GET /flex (feed)
router.get('/flex', async (req, res) => {
  const pg = pageParams(req.query);
  const { rows, total } = await pageOf(
    publicItems(admin(), ITEM_SELECT).order('created_at', { ascending: false }).order('id'), pg);
  res.json(listResponse(await shapeItems(rows, req.user), total, pg));
});

// ====================================================================== GET /flex/top (leaderboard)
router.get('/flex/top', async (req, res) => {
  const q = parse(z.object({ limit: optional(strictInt(1)) }), req.query);
  const limit = Math.min(q.limit ?? 20, 50);

  // ONE query for every public+active item of every public profile (plus the owner's card data), aggregated here.
  const rows = await fetchAll((from, to) => admin().from('flex_items')
    .select('owner_id, est_value, images_json, created_at, owner:profiles!owner_id!inner(name, flex_profiles!inner(handle, headline, city, avatar_url, follower_count, is_public))', { count: 'exact' })
    .eq('visibility', 'public').eq('status', 'active').eq('owner.flex_profiles.is_public', true)
    .order('id').range(from, to));

  const byOwner = new Map();
  for (const r of rows) {
    const owner = one(r.owner);
    const fp = one(owner?.flex_profiles);
    if (!fp) continue;
    let e = byOwner.get(r.owner_id);
    if (!e) byOwner.set(r.owner_id, (e = { fp, name: owner.name, cents: 0, pieces: 0, items: [] }));
    e.cents += centsOf(r.est_value);
    e.pieces += 1;
    e.items.push({ cents: centsOf(r.est_value), created_at: r.created_at, images: Array.isArray(r.images_json) ? r.images_json : [] });
  }

  const ranked = [...byOwner.values()]
    .filter((e) => e.cents > 0) // a collector needs some declared value to be ranked
    .sort((a, b) => b.cents - a.cents || b.pieces - a.pieces || a.fp.handle.localeCompare(b.fp.handle))
    .slice(0, limit);

  const items = ranked.map((e, i) => {
    // thumbnails: the first image of the three most valuable pieces; top up with their extra images if needed
    const best = e.items.sort((a, b) => b.cents - a.cents || String(b.created_at).localeCompare(String(a.created_at)));
    const thumbs = best.map((it) => it.images[0]).filter(Boolean);
    if (thumbs.length < 3) for (const it of best) for (const img of it.images.slice(1)) if (thumbs.length < 3) thumbs.push(img);
    return {
      rank: i + 1,
      handle: e.fp.handle,
      name: e.name,
      city: e.fp.city,
      headline: e.fp.headline,
      avatar_url: e.fp.avatar_url ?? null,
      pieces: e.pieces,
      value: e.cents / 100,
      thumbs: thumbs.slice(0, 3),
      follower_count: e.fp.follower_count,
    };
  });
  res.json({ items });
});

// ====================================================================== GET /flex/me, PUT /flex/me
router.get('/flex/me', requireAuth, async (req, res) => {
  const profile = await loadProfile(req.user.id, req.user);
  if (!profile) return res.json({ profile: null, items: [] });
  const rows = must(await admin().from('flex_items').select(ITEM_SELECT)
    .eq('owner_id', req.user.id).order('created_at', { ascending: false }).order('id').limit(500));
  res.json({ profile, items: await shapeItems(rows, req.user) });
});

async function saveMyProfile(userId, b) {
  const db = admin();
  const fields = Object.fromEntries(Object.entries({
    handle: b.handle, headline: b.headline, bio: b.bio, avatar_url: b.avatar_url, city: b.city, is_public: b.is_public,
  }).filter(([, v]) => v !== undefined));

  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = must(await db.from('flex_profiles').select('user_id').eq('user_id', userId).maybeSingle());
    const res = existing
      ? await db.from('flex_profiles').update(fields).eq('user_id', userId)
      : await db.from('flex_profiles').insert({ user_id: userId, headline: '', bio: '', avatar_url: null, city: '', is_public: true, ...fields });
    if (!res.error) return;
    if (res.error.code === '23505') {
      // The unique constraint is the arbiter (race-safe). "handle" in the message = somebody else owns it.
      if (/handle/i.test(`${res.error.message} ${res.error.details ?? ''}`)) throw conflict('HANDLE_TAKEN', 'That handle is taken');
      continue; // two simultaneous first-time saves by the SAME user: the second one retries as an update
    }
    throw fromPgError(res.error);
  }
  throw conflict('CONFLICT', 'Could not save your profile, please try again');
}

router.put('/flex/me', requireAuth, async (req, res) => {
  assertCanHaveWall(req.user);
  const b = parse(profileBody, req.body);
  throttle(profileLimit, req, res);
  await saveMyProfile(req.user.id, b);
  res.json({ profile: await loadProfile(req.user.id, req.user) });
});

// ====================================================================== items: create / edit / delete (owner only)
router.post('/flex/items', requireAuth, async (req, res) => {
  assertCanHaveWall(req.user);
  const b = parse(createItemBody, req.body);
  throttle(itemCreateLimit, req, res);
  const prof = must(await admin().from('flex_profiles').select('user_id').eq('user_id', req.user.id).maybeSingle());
  if (!prof) throw conflict('BAD_STATE', 'Create your Flex Wall profile first');
  const row = must(await admin().from('flex_items').insert({
    owner_id: req.user.id, title: b.title, brand: b.brand, images_json: b.images, note: b.note, est_value: b.est_value, visibility: b.visibility,
  }).select('id').single());
  const [item] = await loadItems([row.id], req.user);
  res.status(201).json({ item });
});

router.patch('/flex/items/:id', requireAuth, async (req, res) => {
  const itemId = parse(id, req.params.id);
  const b = parse(patchItemBody, req.body);
  throttle(itemEditLimit, req, res);
  const changes = {};
  for (const [k, v] of Object.entries(b)) if (v !== undefined) changes[k === 'images' ? 'images_json' : k] = v;
  if (!Object.keys(changes).length) throw invalid('Nothing to update', [{ path: '', message: 'Send at least one of: title, brand, images, note, est_value, visibility' }]);

  const db = admin();
  const cur = must(await db.from('flex_items').select('id, status').eq('id', itemId).eq('owner_id', req.user.id).maybeSingle());
  if (!cur) throw notFound('Item not found');
  const removedMsg = 'This item was removed by a moderator and can no longer be edited or published';
  if (cur.status === 'removed') throw conflict('BAD_STATE', removedMsg);
  // status='active' in the WHERE closes the race with an admin removing the item between the check above and this write
  const upd = must(await db.from('flex_items').update(changes).eq('id', itemId).eq('owner_id', req.user.id).eq('status', 'active').select('id'));
  if (!upd.length) throw conflict('BAD_STATE', removedMsg);
  const [item] = await loadItems([itemId], req.user);
  res.json({ item });
});

router.delete('/flex/items/:id', requireAuth, async (req, res) => {
  const itemId = parse(id, req.params.id);
  throttle(itemEditLimit, req, res);
  const del = must(await admin().from('flex_items').delete().eq('id', itemId).eq('owner_id', req.user.id).select('id'));
  if (!del.length) throw notFound('Item not found');
  res.json({ ok: true });
});

// ====================================================================== like / unlike (shopper)
const likeLimit = rateLimit({ name: 'flex-like', windowMs: 60_000, max: 120 });
async function setLike(req, res, like) {
  const itemId = parse(id, req.params.id);
  const out = await rpc('flex_toggle_like', { p_user: req.user.id, p_item: itemId, p_like: like });
  res.json({ liked: !!out.liked, like_count: out.like_count });
}
router.post('/flex/items/:id/like', requireShopper, likeLimit, (req, res) => setLike(req, res, true));
router.delete('/flex/items/:id/like', requireShopper, likeLimit, (req, res) => setLike(req, res, false));

// ====================================================================== quote (shopper)
router.post('/flex/items/:id/quote', requireShopper, async (req, res) => {
  const itemId = parse(id, req.params.id);
  const b = parse(quoteBody, req.body);
  throttle(quoteLimit, req, res);
  // flex_send_quote enforces: item public+active on a public wall (else NOT_FOUND), not your own item (OWN_ITEM),
  // one active quote per buyer and item (OFFER_EXISTS + details.thread_id). rpc() maps those codes to HttpError.
  const out = await rpc('flex_send_quote', { p_buyer: req.user.id, p_item: itemId, p_amount: b.amount, p_message: b.message ?? '' });
  const db = admin();
  const [quote, threadRow] = await Promise.all([
    db.from('flex_quotes').select('id, item_id, amount, message, status, created_at').eq('id', out.quote_id).single().then(must),
    db.from('offer_threads').select(THREAD_COLUMNS).eq('id', out.thread_id).single().then(must),
  ]);
  const [thread] = await toThreads([threadRow], req.user.id);
  res.status(201).json({ quote: { ...quote, amount: Number(quote.amount) }, thread });
});

// ====================================================================== follow / unfollow (shopper)
const followLimit = rateLimit({ name: 'flex-follow', windowMs: 60_000, max: 60 });

async function setFollow(req, res, follow) {
  const handle = handleParam(req.params.handle);
  const db = admin();
  const prof = must(await db.from('flex_profiles').select('user_id, is_public').eq('handle', handle).maybeSingle());
  if (!prof) throw notFound('No such wall');
  if (prof.user_id === req.user.id) throw invalid('You cannot follow yourself', [{ path: 'handle', message: 'You cannot follow yourself' }]);

  if (follow) {
    if (!prof.is_public) throw notFound('No such wall');
    // ON CONFLICT DO NOTHING: following twice is a no-op, and the counter trigger only fires for a real insert
    must(await db.from('flex_follows').upsert({ follower_id: req.user.id, followee_id: prof.user_id }, { onConflict: 'follower_id,followee_id', ignoreDuplicates: true }));
  } else {
    if (!prof.is_public) {
      // a wall that was hidden after I followed it: let me leave, but reveal nothing about walls I never followed
      const mine = must(await db.from('flex_follows').select('followee_id').eq('follower_id', req.user.id).eq('followee_id', prof.user_id).maybeSingle());
      if (!mine) throw notFound('No such wall');
    }
    must(await db.from('flex_follows').delete().eq('follower_id', req.user.id).eq('followee_id', prof.user_id));
  }
  const fresh = must(await db.from('flex_profiles').select('follower_count').eq('user_id', prof.user_id).single());
  res.json({ following: follow, follower_count: fresh.follower_count });
}
router.post('/flex/follow/:handle', requireShopper, followLimit, (req, res) => setFollow(req, res, true));
router.delete('/flex/follow/:handle', requireShopper, followLimit, (req, res) => setFollow(req, res, false));

// ====================================================================== GET /flex/:handle (LAST: fixed paths above win)
router.get('/flex/:handle', async (req, res) => {
  const handle = handleParam(req.params.handle);
  const db = admin();
  const row = must(await db.from('flex_profiles').select(PROFILE_SELECT).eq('handle', handle).maybeSingle());
  if (!row) throw notFound('No such wall');
  const isOwner = req.user?.id === row.user_id;
  const isAdmin = req.user?.role === 'admin';
  if (!row.is_public && !isOwner && !isAdmin) throw notFound('No such wall');

  let q = db.from('flex_items').select(ITEM_SELECT).eq('owner_id', row.user_id);
  if (!isOwner) q = q.eq('visibility', 'public').eq('status', 'active'); // admins use /admin/flex for the rest
  const items = must(await q.order('created_at', { ascending: false }).order('id').limit(500));
  const [profile] = await shapeProfiles([row], req.user);
  res.json({ profile, items: await shapeItems(items, req.user) });
});

export default router;
