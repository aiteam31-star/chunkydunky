// OWNER: Worker A (catalogue, cart, orders)
// Public catalogue (docs/API_CONTRACT.md section 4.2):
//   GET /api/products          filters, sort, paging
//   GET /api/products/facets   counts over the visible set (registered BEFORE /products/:id)
//   GET /api/products/:id      product + my_offer + in_wishlist (non-live products only for their seller / admins)
//   GET /api/sellers           approved stores with product_count
//   GET /api/sellers/:slug     one store + its visible products
//
// A product is VISIBLE when status = 'live', is_hidden = false and its seller is 'approved'.
// Every list goes through visible() so a hidden / pending / sold / suspended-seller product can never leak.
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must, mustWithCount } from '../lib/rpc.js';
import { notFound } from '../lib/errors.js';
import { parse, z, id } from '../lib/validate.js';
import { PRODUCT_SELECT, SELLER_COLUMNS, escapeLike, num, paging, listResponse, toProducts, toSeller } from '../lib/shape.js';

const router = Router();

const CATEGORIES = ['sneakers', 'jackets', 'hoodies', 'tshirts', 'watches', 'accessories'];
const CATEGORY_LABELS = {
  sneakers: 'Sneakers', jackets: 'Jackets', hoodies: 'Sweatshirts & Hoodies',
  tshirts: 'T-Shirts', watches: 'Watches', accessories: 'Bags & Accessories',
};
const CONDITIONS = ['Brand New', 'Like New', 'Gently Used', 'Used'];
const SORTS = ['newest', 'price_asc', 'price_desc', 'discount'];
const DISCOUNT_SORT_CAP = 500;   // contract: "sort in memory over the filtered set (cap 500 rows)"
const SELLER_PRODUCTS_CAP = 200; // GET /sellers/:slug returns at most this many (newest first)
const FACET_ROW_CAP = 10_000;    // facets are computed in memory over at most this many visible rows

/** Restrict a products query (selected with PRODUCT_SELECT or any select embedding `seller:sellers!inner(...)`) to the public set. */
export const visible = (qb) => qb.eq('status', 'live').eq('is_hidden', false).eq('seller.status', 'approved');

const isVisibleRow = (r) => r.status === 'live' && !r.is_hidden && r.seller?.status === 'approved';

/** The signed-in viewer for personalisation on public routes. Suspended accounts are treated as anonymous. */
const viewer = (req) => (req.user && req.user.status !== 'suspended' ? req.user : null);

/**
 * Run a counted, ranged query. `build(columns, opts)` must return a fresh, fully filtered + ordered builder.
 * A page past the end makes PostgREST answer 416 (PGRST103) without a count: turn that into an empty page.
 */
export async function pagedRows(build, columns, pg) {
  const res = await build(columns, { count: 'exact' }).range(pg.from, pg.to);
  if (res.error?.code === 'PGRST103') {
    // same select string on purpose: the filters may reference the embedded seller
    const head = mustWithCount(await build(columns, { count: 'exact', head: true }));
    return { rows: [], total: head.count };
  }
  const { data, count } = mustWithCount(res);
  return { rows: data, total: count };
}

// ---------------------------------------------------------------- query parsing
// '' (an empty query-string value) behaves like "not provided".
const blank = (schema) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema);
const str = (max) => blank(z.string().trim().max(max).optional());
const flag = blank(z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1').optional());
const priceParam = blank(z.coerce.number().min(0).max(9_999_999_999).optional());

const listQuery = z.object({
  page: blank(z.coerce.number().int().min(1).max(10_000).default(1)),
  page_size: blank(z.coerce.number().int().min(1).max(100).default(24)),
  q: str(100),
  category: blank(z.enum(CATEGORIES).optional()),
  brand: str(80),
  size: str(40),
  condition: blank(z.enum(CONDITIONS).optional()),
  min_price: priceParam,
  max_price: priceParam,
  seller: str(60),
  verified: flag,
  sort: blank(z.enum(SORTS).default('newest')),
});

/**
 * Make user text safe for a LIKE pattern inside a PostgREST filter.
 *  - control characters are dropped (NUL would make Postgres error out);
 *  - '*' is dropped: PostgREST turns '*' into '%' for like/ilike, which would widen the match;
 *  - escapeLike() then neutralises \ % _ , ( ).
 * Returns null when nothing searchable is left.
 */
function likeTerm(raw) {
  const cleaned = String(raw).replace(/[\u0000-\u001f\u007f*]/g, '').trim();
  return cleaned ? escapeLike(cleaned) : null;
}

/** A value for a PostgREST logic-tree filter (or=(...)): double-quoted so , ( ) . : " cannot end the value or add conditions. */
const quoteForOr = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** True when a text filter has no searchable character left (e.g. q="*"): the result is empty rather than "everything". */
const matchesNothing = (f) => ['brand', 'size', 'q'].some((k) => f[k] && !likeTerm(f[k]));

/** Apply the public-visibility rule and the user's filters (call matchesNothing(f) first). */
function applyFilters(qb, f) {
  qb = visible(qb);
  if (f.category) qb = qb.eq('category', f.category);
  if (f.condition) qb = qb.eq('condition', f.condition);
  if (f.verified) qb = qb.eq('verified', true);
  if (f.min_price !== undefined) qb = qb.gte('price', f.min_price);
  if (f.max_price !== undefined) qb = qb.lte('price', f.max_price);
  if (f.seller) qb = qb.eq('seller.slug', f.seller.toLowerCase());
  for (const col of ['brand', 'size']) {
    if (!f[col]) continue;
    qb = qb.ilike(col, likeTerm(f[col])); // no % wildcards added: case-insensitive exact match
  }
  if (f.q) {
    const pat = quoteForOr(`%${likeTerm(f.q)}%`);
    qb = qb.or(`brand.ilike.${pat},name.ilike.${pat}`);
  }
  return qb;
}

const discountRatio = (r) => {
  const price = Number(r.price), retail = num(r.retail);
  return retail && retail > price ? 1 - price / retail : 0;
};

// ---------------------------------------------------------------- GET /products
router.get('/products', async (req, res) => {
  const f = parse(listQuery, req.query);
  const pg = paging(f);
  if (matchesNothing(f)) return res.json(listResponse([], 0, pg));
  const filtered = (columns, opts) => applyFilters(admin().from('products').select(columns, opts), f);

  if (f.sort === 'discount') {
    // newest first, capped, then sorted by discount in memory (ties keep newest first: Array.sort is stable)
    const { data, count } = mustWithCount(await filtered(PRODUCT_SELECT, { count: 'exact' })
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(0, DISCOUNT_SORT_CAP - 1));
    const sorted = [...data].sort((a, b) => discountRatio(b) - discountRatio(a));
    const pageRows = sorted.slice(pg.from, pg.to + 1);
    return res.json(listResponse(await toProducts(pageRows), count, pg));
  }

  const build = (columns, opts) => {
    const qb = filtered(columns, opts);
    if (f.sort === 'price_asc') return qb.order('price', { ascending: true }).order('id', { ascending: true });
    if (f.sort === 'price_desc') return qb.order('price', { ascending: false }).order('id', { ascending: true });
    return qb.order('created_at', { ascending: false }).order('id', { ascending: false });
  };
  const { rows, total } = await pagedRows(build, PRODUCT_SELECT, pg);
  res.json(listResponse(await toProducts(rows), total, pg));
});

// ---------------------------------------------------------------- GET /products/facets
/** All visible rows (only `columns`), read in chunks of 1000 (the PostgREST row limit). */
async function allVisibleRows(columns) {
  const out = [];
  for (let from = 0; from < FACET_ROW_CAP; from += 1000) {
    const rows = must(await visible(admin().from('products').select(`${columns}, seller:sellers!inner(status)`))
      .order('id').range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/** Group by case-insensitive key; the display name is the most common spelling. Sorted by count desc, then name. */
function groupNames(values) {
  const groups = new Map();
  for (const v of values) {
    const name = String(v ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const g = groups.get(key) ?? { count: 0, spellings: new Map() };
    g.count += 1;
    g.spellings.set(name, (g.spellings.get(name) ?? 0) + 1);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({ name: [...g.spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], count: g.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

router.get('/products/facets', async (_req, res) => {
  const rows = await allVisibleRows('category, brand, size, condition, price');
  const catCounts = {}, condCounts = {};
  for (const r of rows) {
    catCounts[r.category] = (catCounts[r.category] ?? 0) + 1;
    condCounts[r.condition] = (condCounts[r.condition] ?? 0) + 1;
  }
  const prices = rows.map((r) => Number(r.price));
  res.json({
    categories: CATEGORIES.filter((k) => catCounts[k]).map((k) => ({ key: k, label: CATEGORY_LABELS[k], count: catCounts[k] })),
    brands: groupNames(rows.map((r) => r.brand)),
    sizes: groupNames(rows.map((r) => r.size)),
    conditions: CONDITIONS.filter((c) => condCounts[c]).map((c) => ({ name: c, count: condCounts[c] })),
    price: prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : { min: 0, max: 0 },
  });
});

// ---------------------------------------------------------------- GET /products/:id
router.get('/products/:id', async (req, res) => {
  const pid = parse(id, req.params.id);
  const row = must(await admin().from('products').select(PRODUCT_SELECT).eq('id', pid).maybeSingle());
  const me = viewer(req);
  const privileged = !!me && (me.role === 'admin' || me.id === row?.seller_id); // the product's own seller, or an admin
  if (!row || !(privileged || isVisibleRow(row))) throw notFound('Product not found');

  const db = admin();
  const [[product], offer, wished] = await Promise.all([
    toProducts([row], { priv: privileged }),
    me && me.role !== 'admin'
      ? db.from('offer_threads').select('id, status, agreed_price, expires_at')
        .eq('kind', 'product').eq('product_id', pid).eq('buyer_id', me.id).in('status', ['open', 'accepted'])
        .order('created_at', { ascending: false }).limit(1).then(must)
      : [],
    me && me.role !== 'admin'
      ? db.from('wishlist_items').select('product_id').eq('user_id', me.id).eq('product_id', pid).limit(1).then(must)
      : [],
  ]);
  const t = offer[0];
  const expired = t && t.status === 'accepted' && t.expires_at && new Date(t.expires_at).getTime() <= Date.now();
  res.json({
    product,
    my_offer: t ? { thread_id: t.id, status: t.status, effective_status: expired ? 'expired' : t.status, agreed_price: num(t.agreed_price), expires_at: t.expires_at } : null,
    in_wishlist: wished.length > 0,
  });
});

// ---------------------------------------------------------------- stores
/** seller user_id -> number of visible products */
async function productCounts() {
  const rows = await allVisibleRows('seller_id');
  const counts = new Map();
  for (const r of rows) counts.set(r.seller_id, (counts.get(r.seller_id) ?? 0) + 1);
  return counts;
}

router.get('/sellers', async (_req, res) => {
  const [sellers, counts] = await Promise.all([
    admin().from('sellers').select(SELLER_COLUMNS).eq('status', 'approved')
      .order('rating', { ascending: false }).order('store_name', { ascending: true }).limit(500).then(must),
    productCounts(),
  ]);
  res.json({ items: sellers.map((s) => ({ ...toSeller(s), product_count: counts.get(s.user_id) ?? 0 })) });
});

router.get('/sellers/:slug', async (req, res) => {
  const slug = String(req.params.slug).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw notFound('Store not found');
  const seller = must(await admin().from('sellers').select(SELLER_COLUMNS).eq('slug', slug).eq('status', 'approved').maybeSingle());
  if (!seller) throw notFound('Store not found');

  const { data, count } = mustWithCount(await visible(admin().from('products').select(PRODUCT_SELECT, { count: 'exact' }))
    .eq('seller_id', seller.user_id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(0, SELLER_PRODUCTS_CAP - 1));
  res.json({ seller: { ...toSeller(seller), product_count: count }, products: await toProducts(data) });
});

export default router;
