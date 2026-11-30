// QA-API: catalogue (filters, facets, paging, visibility), wishlist, cart, checkout, orders, checkout concurrency.
import { describe, it, before, after } from 'node:test';
import * as H from './helpers.js';

const { GET, POST, PUT, PATCH, DEL, ok, expectStatus, assert, rand, SHAPES, SHIPPING, NIL } = H;
const T = { timeout: 300_000 };

describe('catalogue and cart', () => {
  const X = `ZZQA${rand(3)}`;           // unique brand: isolates this run's products from the seeded catalogue and other agents
  let adminToken, sellerA, sellerB, sellerC, b1, b2, b3;
  let P = {};                            // fixture products by role in the tests

  before(async () => {
    adminToken = await H.loginDemo('admin');
    [sellerA, sellerB, sellerC] = await Promise.all([H.makeSeller(adminToken), H.makeSeller(adminToken), H.makeSeller(adminToken)]);
    [b1, b2, b3] = await H.makeUsers(3);
    const mk = (o) => H.dbProduct({ brand: X, ...o });
    P.p1 = await mk({ sellerId: sellerA.id, name: `p1-${X}`, category: 'sneakers', size: 'UK 8', condition: 'Brand New', price: 1000, retail: 2000, verified: true });
    P.p2 = await mk({ sellerId: sellerA.id, name: `p2-${X}`, category: 'jackets', size: 'M', condition: 'Like New', price: 3000, retail: 3300 });
    P.p3 = await mk({ sellerId: sellerB.id, name: `p3-${X}`, category: 'watches', size: 'One size', condition: 'Gently Used', price: 2000, retail: null });
    P.p4 = await mk({ sellerId: sellerB.id, name: `p4-${X}`, category: 'hoodies', size: 'L', condition: 'Used', price: 500, retail: 1000 });
    P.hidden = await mk({ sellerId: sellerA.id, name: `hidden-${X}`, hidden: true });
    P.pending = await mk({ sellerId: sellerA.id, name: `pending-${X}`, status: 'pending' });
    P.rejected = await mk({ sellerId: sellerA.id, name: `rejected-${X}`, status: 'rejected' });
    P.sold = await mk({ sellerId: sellerA.id, name: `sold-${X}`, status: 'sold' });
    P.susp = await mk({ sellerId: sellerC.id, name: `susp-${X}` });
    ok(await PATCH(adminToken, `/admin/sellers/${sellerC.id}`, { status: 'suspended' }), 'suspend sellerC');
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  const listIds = async (qs, token = null) => (ok(await GET(token, `/products?brand=${X}&page_size=100${qs ? '&' + qs : ''}`)).body.items.map((p) => p.id));
  const visibleIds = () => [P.p1.id, P.p2.id, P.p3.id, P.p4.id];

  describe('GET /products visibility', () => {
    it('lists exactly the live, not hidden, approved-seller products; shape matches the contract', T, async () => {
      const r = ok(await GET(null, `/products?brand=${X}`)).body;
      assert.deepEqual(Object.keys(r).sort(), ['items', 'page', 'page_size', 'total']);
      assert.equal(r.total, 4);
      assert.equal(r.page, 1);
      assert.equal(r.page_size, 24);
      assert.deepEqual(r.items.map((p) => p.id).sort(), visibleIds().sort(), 'hidden/pending/rejected/sold/suspended-seller products must not be listed');
      for (const p of r.items) {
        H.assertKeys(p, SHAPES.product, 'public product');
        H.assertKeys(p.seller, SHAPES.sellerPublic, 'product.seller');
        assert.equal(typeof p.price, 'number');
        assert.ok(p.retail === null || typeof p.retail === 'number');
        assert.equal(p.status, 'live');
        assert.equal(p.in_auction, false);
        assert.equal(p.image, p.images[0] ?? null);
        assert.match(p.created_at, H.isoRe);
        assert.ok(Number.isInteger(p.days_ago) && p.days_ago >= 0);
      }
      const p1 = r.items.find((p) => p.id === P.p1.id);
      assert.equal(p1.discount_pct, 50);
      assert.equal(p1.verified, true);
      assert.equal(r.items.find((p) => p.id === P.p3.id).discount_pct, 0, 'no retail -> 0% discount');
      assert.equal(p1.seller.id, sellerA.id);
    });

    it('does not expose non-public products anywhere: detail, store page, facets', T, async () => {
      for (const [label, p] of [['hidden', P.hidden], ['pending', P.pending], ['rejected', P.rejected], ['sold', P.sold], ['suspended seller', P.susp]]) {
        expectStatus(await GET(null, `/products/${p.id}`), 404, 'NOT_FOUND', `${label}: anonymous`);
        expectStatus(await GET(b1.token, `/products/${p.id}`), 404, 'NOT_FOUND', `${label}: other customer`);
        expectStatus(await GET(sellerB.token, `/products/${p.id}`), 404, 'NOT_FOUND', `${label}: other seller`);
      }
      const store = ok(await GET(null, `/sellers/${sellerA.seller.slug}`)).body;
      assert.deepEqual(store.products.map((p) => p.id).sort(), [P.p1.id, P.p2.id].sort());
      const facets = ok(await GET(null, '/products/facets')).body;
      const brand = facets.brands.find((b) => b.name.toLowerCase() === X.toLowerCase());
      assert.equal(brand?.count, 4, 'facet brand count counts visible products only');
    });

    it('the owner sees their own non-live products (with the private fields); admins see all', T, async () => {
      for (const p of [P.hidden, P.pending, P.rejected, P.sold]) {
        const own = ok(await GET(sellerA.token, `/products/${p.id}`), `owner ${p.status}`).body;
        H.assertKeys(own.product, SHAPES.productPriv, 'owner product');
        assert.equal(own.product.id, p.id);
        const adm = ok(await GET(adminToken, `/products/${p.id}`), 'admin').body;
        H.assertKeys(adm.product, SHAPES.productPriv, 'admin product');
        assert.equal(adm.my_offer, null);
        assert.equal(adm.in_wishlist, false);
      }
      assert.equal(ok(await GET(sellerA.token, `/products/${P.hidden.id}`)).body.product.is_hidden, true);
      assert.equal(ok(await GET(sellerA.token, `/products/${P.hidden.id}`)).body.in_wishlist, false);
    });

    it('detail: public shape for a visible product, anonymous my_offer/in_wishlist are null/false; unknown 404; malformed id 422', T, async () => {
      const r = ok(await GET(null, `/products/${P.p1.id}`)).body;
      assert.deepEqual(Object.keys(r).sort(), ['in_wishlist', 'my_offer', 'product']);
      H.assertKeys(r.product, SHAPES.product, 'detail product');
      assert.equal(r.my_offer, null);
      assert.equal(r.in_wishlist, false);
      expectStatus(await GET(null, `/products/${NIL}`), 404, 'NOT_FOUND');
      expectStatus(await GET(null, '/products/not-a-uuid'), 422, 'VALIDATION');
      expectStatus(await GET(null, '/products/1'), 422, 'VALIDATION');
    });

    it('products of a suspended seller disappear from the catalogue and from /sellers', T, async () => {
      expectStatus(await GET(null, `/sellers/${sellerC.seller.slug}`), 404, 'NOT_FOUND');
      assert.ok(!ok(await GET(null, '/sellers')).body.items.some((s) => s.id === sellerC.id));
      assert.ok(!(await listIds('')).includes(P.susp.id));
    });
  });

  describe('GET /products filters, sort and paging', () => {
    it('q matches brand or name, case-insensitively', T, async () => {
      assert.equal((await listIds(`q=${X.toLowerCase()}`)).length, 4, 'q by brand (lower-case)');
      const byName = ok(await GET(null, `/products?q=P1-${X.toUpperCase()}`)).body;
      assert.deepEqual(byName.items.map((p) => p.id), [P.p1.id], 'q by name (upper-case)');
      assert.equal(ok(await GET(null, `/products?q=nothing-matches-${rand(4)}`)).body.total, 0);
    });

    it('category, brand (case-insensitive exact), size, condition, price range, seller, verified', T, async () => {
      assert.deepEqual(await listIds('category=jackets'), [P.p2.id]);
      expectStatus(await GET(null, `/products?brand=${X}&category=sneakers,watches`), 422, 'VALIDATION', 'a comma list is not a valid category');
      assert.equal(ok(await GET(null, `/products?brand=${X.toLowerCase()}`)).body.total, 4, 'brand is case-insensitive');
      assert.equal(ok(await GET(null, `/products?brand=${X.slice(0, -1)}`)).body.total, 0, 'brand is an exact match, not a prefix');
      assert.deepEqual(await listIds('size=uk%208'), [P.p1.id], 'size is a case-insensitive exact match');
      assert.deepEqual(await listIds('condition=Used'), [P.p4.id], 'condition "Used" is exact (not "Gently Used")');
      assert.deepEqual((await listIds('min_price=1000&max_price=2000')).sort(), [P.p1.id, P.p3.id].sort(), 'price range is inclusive');
      assert.deepEqual((await listIds('min_price=2001')).sort(), [P.p2.id]);
      assert.deepEqual((await listIds('max_price=499')).length, 0);
      assert.deepEqual((await listIds(`seller=${sellerA.seller.slug}`)).sort(), [P.p1.id, P.p2.id].sort());
      assert.deepEqual((await listIds(`seller=${sellerA.seller.slug.toUpperCase()}`)).sort(), [P.p1.id, P.p2.id].sort(), 'store slug is case-insensitive');
      assert.deepEqual(await listIds('verified=true'), [P.p1.id]);
      assert.equal((await listIds('verified=false')).length, 4, 'verified=false does not filter');
      assert.deepEqual((await listIds('category=jackets&condition=Used')).length, 0, 'filters combine with AND');
      expectStatus(await GET(null, `/products?category=shoes`), 422, 'VALIDATION', 'unknown category');
      expectStatus(await GET(null, `/products?condition=Mint`), 422, 'VALIDATION', 'unknown condition');
      expectStatus(await GET(null, `/products?sort=cheapest`), 422, 'VALIDATION', 'unknown sort');
    });

    it('sort: newest (default), price_asc, price_desc, discount', T, async () => {
      const price = async (sort) => ok(await GET(null, `/products?brand=${X}&sort=${sort}`)).body.items.map((p) => p.price);
      assert.deepEqual(await price('price_asc'), [500, 1000, 2000, 3000]);
      assert.deepEqual(await price('price_desc'), [3000, 2000, 1000, 500]);
      const newest = ok(await GET(null, `/products?brand=${X}`)).body.items;
      for (let i = 1; i < newest.length; i++) assert.ok(newest[i - 1].created_at >= newest[i].created_at, 'newest first');
      assert.deepEqual(newest.map((p) => p.id), [P.p4.id, P.p3.id, P.p2.id, P.p1.id]);
      const disc = ok(await GET(null, `/products?brand=${X}&sort=discount`)).body.items.map((p) => p.discount_pct);
      assert.deepEqual(disc, [50, 50, 9, 0], 'highest discount first');
    });

    it('paging: page, page_size, total, empty page past the end, invalid values', T, async () => {
      const p1 = ok(await GET(null, `/products?brand=${X}&page_size=3&page=1&sort=price_asc`)).body;
      const p2 = ok(await GET(null, `/products?brand=${X}&page_size=3&page=2&sort=price_asc`)).body;
      assert.equal(p1.items.length, 3); assert.equal(p2.items.length, 1);
      assert.equal(p1.total, 4); assert.equal(p2.total, 4);
      assert.equal(p2.page, 2); assert.equal(p2.page_size, 3);
      assert.equal(new Set([...p1.items, ...p2.items].map((p) => p.id)).size, 4, 'pages do not overlap');
      const past = ok(await GET(null, `/products?brand=${X}&page_size=3&page=9`)).body;
      assert.deepEqual(past.items, []);
      assert.equal(past.total, 4, 'total is still reported on an empty page');
      assert.equal(ok(await GET(null, '/products?page_size=100')).body.items.length <= 100, true);
      for (const qs of ['page_size=101', 'page_size=0', 'page=0', 'page=-1', 'page=abc', 'page_size=abc', 'page=1.5']) {
        const r = await GET(null, `/products?brand=${X}&${qs}`);
        assert.ok([200, 422].includes(r.status), `${qs}: ${r.status}`);
        if (r.status === 200) assert.ok(r.body.items.length <= 100 && r.body.page >= 1, `${qs} must be clamped, not honoured`);
      }
    });
  });

  describe('GET /products/facets', () => {
    it('has the documented shape, labels and counts that agree with the product list', T, async () => {
      const f = ok(await GET(null, '/products/facets')).body;
      assert.deepEqual(Object.keys(f).sort(), ['brands', 'categories', 'conditions', 'price', 'sizes']);
      const labels = { sneakers: 'Sneakers', jackets: 'Jackets', hoodies: 'Sweatshirts & Hoodies', tshirts: 'T-Shirts', watches: 'Watches', accessories: 'Bags & Accessories' };
      for (const c of f.categories) {
        H.assertKeys(c, ['key', 'label', 'count'], 'category facet');
        assert.equal(c.label, labels[c.key], `label for ${c.key}`);
        assert.ok(Number.isInteger(c.count) && c.count > 0);
      }
      for (const b of f.brands) H.assertKeys(b, ['name', 'count'], 'brand facet');
      for (const s of f.sizes) H.assertKeys(s, ['name', 'count'], 'size facet');
      for (const c of f.conditions) H.assertKeys(c, ['name', 'count'], 'condition facet');
      H.assertKeys(f.price, ['min', 'max'], 'price facet');
      assert.ok(f.price.min <= f.price.max);
      assert.ok(f.price.min <= 500 && f.price.max >= 3000, 'price range covers the fixtures');
      for (const c of f.conditions) assert.ok(['Brand New', 'Like New', 'Gently Used', 'Used'].includes(c.name));
      // counts equal the number of listed products (read twice: other agents may add rows in between)
      let agree = false;
      for (let i = 0; i < 3 && !agree; i++) {
        const [fa, list] = await Promise.all([GET(null, '/products/facets'), GET(null, '/products?page_size=1')]);
        const sum = (a) => a.reduce((n, x) => n + x.count, 0);
        agree = sum(fa.body.categories) === list.body.total && sum(fa.body.conditions) === list.body.total;
      }
      assert.ok(agree, 'sum of category counts and of condition counts must equal /products total');
      const mine = f.brands.find((b) => b.name.toLowerCase() === X.toLowerCase());
      assert.equal(mine.count, 4);
    });
  });

  describe('GET /sellers and /sellers/:slug', () => {
    it('public seller shape (no status / payout_info), product_count, sorted by rating desc', T, async () => {
      const r = ok(await GET(null, '/sellers')).body;
      assert.deepEqual(Object.keys(r), ['items']);
      assert.ok(r.items.length >= 6, 'six seeded approved stores');
      for (const s of r.items) {
        H.assertKeys(s, [...SHAPES.sellerPublic, 'product_count'], 'seller list item');
        assert.equal(typeof s.rating, 'number');
        assert.ok(Number.isInteger(s.product_count));
      }
      for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].rating >= r.items[i].rating, 'rating desc');
      const a = r.items.find((s) => s.id === sellerA.id);
      assert.equal(a.product_count, 2);
      const names = r.items.map((s) => s.store_name);
      assert.ok(names.includes('Sneaker Syndicate') && names.includes('The Luxury Rack'));
    });

    it('/sellers/:slug returns the store and its visible products; bad slugs are 404', T, async () => {
      const r = ok(await GET(null, `/sellers/${sellerB.seller.slug}`)).body;
      assert.deepEqual(Object.keys(r).sort(), ['products', 'seller']);
      H.assertKeys(r.seller, [...SHAPES.sellerPublic, 'product_count'], 'store');
      assert.equal(r.seller.product_count, 2);
      assert.equal(r.products.length, 2);
      for (const p of r.products) { H.assertKeys(p, SHAPES.product, 'store product'); assert.equal(p.seller_id, sellerB.id); }
      assert.equal(ok(await GET(null, `/sellers/${sellerB.seller.slug.toUpperCase()}`)).body.seller.id, sellerB.id, 'slug is case-insensitive');
      for (const s of ['no-such-store-qa', 'x', 'bad slug', 'a'.repeat(60), '-bad', 'ünïcode']) {
        expectStatus(await GET(null, `/sellers/${encodeURIComponent(s)}`), 404, 'NOT_FOUND', `slug ${s}`);
      }
      assert.equal(ok(await GET(null, '/sellers/sneaker-syndicate')).body.seller.store_name, 'Sneaker Syndicate');
    });
  });

  describe('wishlist', () => {
    it('add (idempotent), list, remove; only visible products; per-user isolation', T, async () => {
      expectStatus(await GET(null, '/wishlist'), 401, 'UNAUTHENTICATED');
      const a = ok(await PUT(b1.token, `/wishlist/${P.p1.id}`)).body;
      assert.deepEqual(a, { ids: [P.p1.id] });
      const again = ok(await PUT(b1.token, `/wishlist/${P.p1.id}`)).body;
      assert.deepEqual(again.ids, [P.p1.id], 'second add is a no-op');
      ok(await PUT(b1.token, `/wishlist/${P.p2.id}`));
      const w = ok(await GET(b1.token, '/wishlist')).body;
      assert.deepEqual(Object.keys(w).sort(), ['ids', 'items']);
      assert.deepEqual(w.ids.slice().sort(), [P.p1.id, P.p2.id].sort());
      assert.deepEqual(w.items.map((p) => p.id), w.ids, 'items and ids agree (same order)');
      for (const p of w.items) H.assertKeys(p, SHAPES.product, 'wishlist product');
      assert.equal(ok(await GET(b1.token, `/products/${P.p1.id}`)).body.in_wishlist, true);
      assert.deepEqual(ok(await GET(b2.token, '/wishlist')).body.ids, [], 'another user has an empty wishlist');
      assert.equal(ok(await GET(b2.token, `/products/${P.p1.id}`)).body.in_wishlist, false);
      const del = ok(await DEL(b1.token, `/wishlist/${P.p1.id}`)).body;
      assert.deepEqual(del.ids, [P.p2.id]);
      assert.deepEqual(ok(await DEL(b1.token, `/wishlist/${P.p1.id}`)).body.ids, [P.p2.id], 'delete is idempotent');
      ok(await DEL(b1.token, `/wishlist/${P.p2.id}`));
    });

    it('rejects non-visible / unknown / malformed products (404 / 422)', T, async () => {
      for (const p of [P.hidden, P.pending, P.rejected, P.sold, P.susp]) expectStatus(await PUT(b1.token, `/wishlist/${p.id}`), 404, 'NOT_FOUND', `PUT ${p.status}`);
      expectStatus(await PUT(b1.token, `/wishlist/${NIL}`), 404, 'NOT_FOUND');
      expectStatus(await PUT(b1.token, '/wishlist/nope'), 422, 'VALIDATION');
      expectStatus(await DEL(b1.token, '/wishlist/nope'), 422, 'VALIDATION');
    });

    it('merge: adds visible ids, ignores unknown / hidden / malformed ones; validates the list', T, async () => {
      const r = ok(await POST(b2.token, '/wishlist/merge', { product_ids: [P.p3.id, P.p4.id.toUpperCase(), P.hidden.id, P.sold.id, NIL, 'p1', 'garbage', P.p3.id] })).body;
      assert.deepEqual(r.ids.slice().sort(), [P.p3.id, P.p4.id].sort());
      expectStatus(await POST(b2.token, '/wishlist/merge', { product_ids: Array.from({ length: 101 }, () => NIL) }), 422, 'VALIDATION', '101 ids');
      expectStatus(await POST(b2.token, '/wishlist/merge', { product_ids: 'x' }), 422, 'VALIDATION');
      expectStatus(await POST(b2.token, '/wishlist/merge', {}), 422, 'VALIDATION');
      assert.deepEqual(ok(await POST(b2.token, '/wishlist/merge', { product_ids: [] })).body.ids.length, 2, 'empty merge changes nothing');
      ok(await DEL(b2.token, `/wishlist/${P.p3.id}`)); ok(await DEL(b2.token, `/wishlist/${P.p4.id}`));
    });

    it('a wishlisted product that becomes hidden drops out of the list', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `wl-${rand(2)}` });
      ok(await PUT(b3.token, `/wishlist/${prod.id}`));
      assert.ok(ok(await GET(b3.token, '/wishlist')).body.ids.includes(prod.id));
      ok(await PATCH(sellerA.token, `/seller/products/${prod.id}`, { is_hidden: true }), 'hide');
      const w = ok(await GET(b3.token, '/wishlist')).body;
      assert.ok(!w.ids.includes(prod.id) && !w.items.some((p) => p.id === prod.id));
      ok(await PATCH(sellerA.token, `/seller/products/${prod.id}`, { is_hidden: false }), 'unhide');
      assert.ok(ok(await GET(b3.token, '/wishlist')).body.ids.includes(prod.id), 'visible again');
      ok(await DEL(b3.token, `/wishlist/${prod.id}`));
    });
  });

  describe('cart', () => {
    let cp;      // a fresh product for the cart tests
    before(async () => { cp = await H.dbProduct({ sellerId: sellerB.id, brand: X, name: `cart-${rand(2)}`, price: 1500, retail: 3000 }); }, T);

    it('GET /cart: documented body and CartItem shape; empty cart; auth required', T, async () => {
      expectStatus(await GET(null, '/cart'), 401, 'UNAUTHENTICATED');
      const empty = ok(await GET(b1.token, '/cart')).body;
      assert.deepEqual(empty, { items: [], count: 0, subtotal: 0, has_issues: false });
      const r = ok(await POST(b1.token, '/cart', { product_id: cp.id }), 'add', 201).body;
      assert.deepEqual(Object.keys(r).sort(), ['count', 'has_issues', 'items', 'subtotal']);
      assert.equal(r.count, 1);
      assert.equal(r.subtotal, 1500);
      assert.equal(r.has_issues, false);
      const it0 = r.items[0];
      H.assertKeys(it0, ['id', 'product', 'price', 'list_price', 'locked_price', 'deal', 'issue'], 'cart item');
      H.assertKeys(it0.product, SHAPES.product, 'cart product');
      assert.equal(it0.price, 1500); assert.equal(it0.list_price, 1500);
      assert.equal(it0.locked_price, null); assert.equal(it0.deal, null); assert.equal(it0.issue, null);
      assert.equal(it0.product.id, cp.id);
      assert.deepEqual(ok(await GET(b1.token, '/cart')).body, r, 'GET /cart returns the same body as POST /cart');
    });

    it('adding the same piece twice keeps ONE line (quantity is always 1)', T, async () => {
      const r = ok(await POST(b1.token, '/cart', { product_id: cp.id }), 'add again', 201).body;
      assert.equal(r.count, 1);
      assert.equal(r.subtotal, 1500);
      assert.equal(r.items.length, 1);
      const rows = (await H.admin().from('cart_items').select('qty').eq('user_id', b1.id)).data;
      assert.deepEqual(rows.map((x) => x.qty), [1]);
    });

    it('carts are private: another user sees none of it, and deleting through another account removes nothing', T, async () => {
      assert.equal(ok(await GET(b2.token, '/cart')).body.count, 0);
      const r = ok(await DEL(b2.token, `/cart/${cp.id}`)).body;
      assert.equal(r.count, 0);
      assert.equal(ok(await GET(b1.token, '/cart')).body.count, 1, 'b1 cart untouched by b2 delete');
      ok(await DEL(b2.token, '/cart'));
      assert.equal(ok(await GET(b1.token, '/cart')).body.count, 1, 'b1 cart untouched by b2 clear');
    });

    it('cannot add: own item (403 OWN_ITEM), hidden/pending/rejected/sold/suspended-seller (409 ITEM_UNAVAILABLE), unknown (404), bad input (422)', T, async () => {
      expectStatus(await POST(sellerB.token, '/cart', { product_id: cp.id }), 403, 'OWN_ITEM');
      for (const p of [P.hidden, P.pending, P.rejected, P.sold, P.susp]) expectStatus(await POST(b2.token, '/cart', { product_id: p.id }), 409, 'ITEM_UNAVAILABLE', p.status);
      expectStatus(await POST(b2.token, '/cart', { product_id: NIL }), 404, 'NOT_FOUND');
      for (const body of [{}, { product_id: 'x' }, { product_id: cp.id, deal_id: 'x' }, { product_id: 5 }, { product_id: null }]) {
        expectStatus(await POST(b2.token, '/cart', body), 422, 'VALIDATION', JSON.stringify(body));
      }
      expectStatus(await POST(b2.token, '/cart', { product_id: cp.id, deal_id: NIL }), 409, 'DEAL_INVALID', 'unknown deal');
      expectStatus(await POST(null, '/cart', { product_id: cp.id }), 401, 'UNAUTHENTICATED');
      expectStatus(await POST(adminToken, '/cart', { product_id: cp.id }), 403, 'FORBIDDEN', 'admin cannot shop');
      assert.equal(ok(await GET(b2.token, '/cart')).body.count, 0, 'nothing was added by the failed attempts');
    });

    it('the cart follows the live price; a hidden item becomes UNAVAILABLE and is excluded from the subtotal', T, async () => {
      ok(await PATCH(sellerB.token, `/seller/products/${cp.id}`, { price: 1200 }), 'seller lowers the price');
      let c = ok(await GET(b1.token, '/cart')).body;
      assert.equal(c.items[0].price, 1200, 'cart price follows the list price (no locked price)');
      assert.equal(c.subtotal, 1200);
      ok(await PATCH(sellerB.token, `/seller/products/${cp.id}`, { is_hidden: true }), 'hide');
      c = ok(await GET(b1.token, '/cart')).body;
      assert.equal(c.has_issues, true);
      assert.equal(c.items[0].issue, 'UNAVAILABLE');
      assert.equal(c.subtotal, 0, 'items with an issue are not part of the subtotal');
      assert.equal(c.count, 1, 'but the line stays visible so the shopper can remove it');
      const co = await POST(b1.token, '/checkout', H.checkoutBody());
      expectStatus(co, 409, 'CART_INVALID', 'checkout with an unavailable line');
      assert.deepEqual(co.body.error.details.items, [{ product_id: cp.id, issue: 'UNAVAILABLE' }]);
      ok(await PATCH(sellerB.token, `/seller/products/${cp.id}`, { is_hidden: false }), 'unhide');
      assert.equal(ok(await GET(b1.token, '/cart')).body.has_issues, false);
    });

    it('DELETE /cart/:productId and DELETE /cart return the cart body', T, async () => {
      const r1 = ok(await DEL(b1.token, `/cart/${cp.id}`)).body;
      assert.deepEqual(r1, { items: [], count: 0, subtotal: 0, has_issues: false });
      ok(await POST(b1.token, '/cart', { product_id: cp.id }), 'add', 201);
      ok(await POST(b1.token, '/cart', { product_id: P.p1.id }), 'add 2', 201);
      assert.equal(ok(await GET(b1.token, '/cart')).body.count, 2);
      const r2 = ok(await DEL(b1.token, '/cart')).body;
      assert.deepEqual(r2, { items: [], count: 0, subtotal: 0, has_issues: false });
      assert.deepEqual(ok(await DEL(b1.token, '/cart')).body, r2, 'clearing an empty cart is fine');
      expectStatus(await DEL(b1.token, '/cart/nope'), 422, 'VALIDATION');
    });
  });

  describe('checkout and orders', () => {
    it('validates the body before anything else (422), including the payment block', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `co-val-${rand(2)}`, price: 700 });
      const v = await H.makeUser(); // own user: every POST /checkout (even an invalid one) counts towards the 20 per 10 minutes limit
      ok(await POST(v.token, '/cart', { product_id: prod.id }), 'add', 201);
      const bad = [
        ['no body', {}], ['no shipping', { payment: H.PAY_OK }], ['no payment', { shipping: SHIPPING }],
        ['method card', { shipping: SHIPPING, payment: { method: 'card' } }], ['no method', { shipping: SHIPPING, payment: {} }],
        ['outcome maybe', { shipping: SHIPPING, payment: { method: 'simulated', outcome: 'maybe' } }],
        ['card letters', { shipping: SHIPPING, payment: { method: 'simulated', card_number: '4242abcd' } }],
        ['card 33 chars', { shipping: SHIPPING, payment: { method: 'simulated', card_number: '1'.repeat(33) } }],
        ['pincode 5', { shipping: { ...SHIPPING, pincode: '12345' }, payment: H.PAY_OK }], ['pincode 7', { shipping: { ...SHIPPING, pincode: '1234567' }, payment: H.PAY_OK }],
        ['pincode letters', { shipping: { ...SHIPPING, pincode: 'abcdef' }, payment: H.PAY_OK }],
        ['phone letters', { shipping: { ...SHIPPING, phone: 'call me' }, payment: H.PAY_OK }], ['phone short', { shipping: { ...SHIPPING, phone: '123' }, payment: H.PAY_OK }],
        ['blank name', { shipping: { ...SHIPPING, name: '  ' }, payment: H.PAY_OK }], ['no line1', { shipping: { ...SHIPPING, line1: '' }, payment: H.PAY_OK }],
        ['no city', { shipping: { ...SHIPPING, city: '' }, payment: H.PAY_OK }], ['no state', { shipping: { ...SHIPPING, state: '' }, payment: H.PAY_OK }],
        ['line1 201', { shipping: { ...SHIPPING, line1: 'x'.repeat(201) }, payment: H.PAY_OK }],
        ['shipping string', { shipping: 'home', payment: H.PAY_OK }],
      ];
      for (const [label, body] of bad) expectStatus(await POST(v.token, '/checkout', body), 422, 'VALIDATION', label);
      assert.equal(ok(await GET(v.token, '/cart')).body.count, 1, 'cart untouched by invalid checkouts');
    });

    it('EMPTY_CART (409) comes before the payment is attempted; auth/role gates', T, async () => {
      expectStatus(await POST(b3.token, '/checkout', H.checkoutBody()), 409, 'EMPTY_CART');
      expectStatus(await POST(b3.token, '/checkout', H.checkoutBody(H.PAY_FAIL)), 409, 'EMPTY_CART', 'decline outcome on an empty cart is still EMPTY_CART');
      expectStatus(await POST(null, '/checkout', H.checkoutBody()), 401, 'UNAUTHENTICATED');
      expectStatus(await POST(adminToken, '/checkout', H.checkoutBody()), 403, 'FORBIDDEN');
    });

    it('CART_INVALID (409, details.items) comes before the payment: a decline outcome does not turn it into 402', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `co-inv-${rand(2)}`, price: 800 });
      ok(await POST(b3.token, '/cart', { product_id: prod.id }), 'add', 201);
      await H.admin().from('products').update({ status: 'sold' }).eq('id', prod.id); // sold elsewhere meanwhile
      const r = await POST(b3.token, '/checkout', H.checkoutBody(H.PAY_FAIL));
      expectStatus(r, 409, 'CART_INVALID');
      assert.deepEqual(r.body.error.details, { items: [{ product_id: prod.id, issue: 'UNAVAILABLE' }] });
      ok(await DEL(b3.token, `/cart/${prod.id}`));
    });

    it('a declined payment (outcome fail, or the decline card with spaces/dashes) answers 402 and leaves the cart and the product untouched', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `co-decl-${rand(2)}`, price: 900 });
      ok(await POST(b1.token, '/cart', { product_id: prod.id }), 'add', 201);
      const ordersBefore = ok(await GET(b1.token, '/orders')).body.total;
      for (const [label, payment] of [['outcome fail', H.PAY_FAIL], ['card 4000 0000 0000 0002', { method: 'simulated', card_number: '4000 0000 0000 0002' }],
        ['card with dashes', { method: 'simulated', card_number: '4000-0000-0000-0002' }], ['card plain', { method: 'simulated', card_number: '4000000000000002' }]]) {
        const r = await POST(b1.token, '/checkout', H.checkoutBody(payment));
        expectStatus(r, 402, 'PAYMENT_FAILED', label);
        const cart = ok(await GET(b1.token, '/cart')).body;
        assert.equal(cart.count, 1, `${label}: cart intact`);
        assert.equal(cart.items[0].product.id, prod.id);
      }
      assert.equal(ok(await GET(b1.token, '/orders')).body.total, ordersBefore, 'no order was created');
      assert.equal((await H.admin().from('products').select('status').eq('id', prod.id).single()).data.status, 'live', 'product still live');
      // a different test card is a success
      const good = ok(await POST(b1.token, '/checkout', H.checkoutBody({ method: 'simulated', card_number: '4242 4242 4242 4242' })), 'success card', 201);
      assert.equal(good.body.order.items[0].product_id, prod.id);
    });

    it('success: 201 { order } with the documented Order shape; server price wins over any client total; product sold; cart cleared', T, async () => {
      const [pa, pb] = await Promise.all([
        H.dbProduct({ sellerId: sellerA.id, brand: X, name: `co-a-${rand(2)}`, price: 1111.5 }),
        H.dbProduct({ sellerId: sellerB.id, brand: X, name: `co-b-${rand(2)}`, price: 2222 }),
      ]);
      ok(await POST(b2.token, '/cart', { product_id: pa.id }), 'add a', 201);
      ok(await POST(b2.token, '/cart', { product_id: pb.id }), 'add b', 201);
      const cartBefore = ok(await GET(b2.token, '/cart')).body;
      assert.equal(cartBefore.subtotal, 3333.5);
      const { line2: _omit, ...shippingNoLine2 } = SHIPPING;
      const body = { shipping: shippingNoLine2, payment: H.PAY_OK, total: 1, amount: 1, items: [], user_id: b1.id, price: 1 };
      const r = ok(await POST(b2.token, '/checkout', body), 'checkout', 201).body;
      assert.deepEqual(Object.keys(r), ['order']);
      const o = r.order;
      H.assertKeys(o, SHAPES.order, 'order');
      assert.equal(o.status, 'paid');
      assert.equal(o.fulfillment, 'placed');
      assert.equal(o.total, 3333.5, 'server-side total (the client total is ignored)');
      assert.equal(o.payment_provider, 'simulated');
      assert.match(o.payment_ref, /^sim_pay_[0-9a-f]+$/);
      assert.match(o.created_at, H.isoRe);
      assert.equal(o.shipping.pincode, '400001');
      assert.equal(o.shipping.city, 'Mumbai');
      assert.equal(o.shipping.line2, '', 'optional line2 defaults to an empty string');
      assert.equal(o.items.length, 2);
      for (const i of o.items) {
        H.assertKeys(i, SHAPES.orderItem, 'order item');
        assert.equal(i.fulfillment_status, 'placed');
        assert.equal(i.deal_id, null);
        assert.equal(i.lot_id, null);
        H.assertKeys(i.seller, ['id', 'store_name', 'slug'], 'order item seller');
      }
      const ia = o.items.find((i) => i.product_id === pa.id);
      assert.equal(ia.price, 1111.5); assert.equal(ia.title, pa.name); assert.equal(ia.brand, X); assert.equal(ia.image, 'assets/wear/p1.png');
      assert.equal(ia.seller.id, sellerA.id); assert.equal(ia.seller.slug, sellerA.seller.slug);
      // side effects
      assert.equal(ok(await GET(b2.token, '/cart')).body.count, 0, 'cart cleared');
      for (const p of [pa, pb]) {
        expectStatus(await GET(null, `/products/${p.id}`), 404, 'NOT_FOUND', 'sold products leave the storefront');
        assert.equal((await H.admin().from('products').select('status').eq('id', p.id).single()).data.status, 'sold');
      }
      // orders
      const list = ok(await GET(b2.token, '/orders')).body;
      assert.deepEqual(Object.keys(list).sort(), ['items', 'page', 'page_size', 'total']);
      assert.equal(list.items[0].id, o.id, 'newest first');
      assert.deepEqual(list.items[0], o, 'GET /orders item equals the checkout order');
      const one = ok(await GET(b2.token, `/orders/${o.id}`)).body;
      assert.deepEqual(Object.keys(one), ['order']);
      assert.deepEqual(one.order, o);
      expectStatus(await GET(b2.token, '/orders?page_size=1&page=999'), 200);
    });

    it('orders are private: other buyers, the selling seller and admins cannot read them; unknown/malformed ids', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `ord-${rand(2)}`, price: 650 });
      ok(await POST(b1.token, '/cart', { product_id: prod.id }), 'add', 201);
      const o = ok(await POST(b1.token, '/checkout', H.checkoutBody()), 'checkout', 201).body.order;
      expectStatus(await GET(b2.token, `/orders/${o.id}`), 404, 'NOT_FOUND', 'other customer');
      expectStatus(await GET(sellerA.token, `/orders/${o.id}`), 404, 'NOT_FOUND', 'the seller is not the buyer');
      expectStatus(await GET(adminToken, `/orders/${o.id}`), 403, 'FORBIDDEN', 'admins use /admin/orders');
      expectStatus(await GET(null, `/orders/${o.id}`), 401, 'UNAUTHENTICATED');
      expectStatus(await GET(b1.token, `/orders/${H.NIL}`), 404, 'NOT_FOUND');
      expectStatus(await GET(b1.token, '/orders/nope'), 422, 'VALIDATION');
      assert.ok(!ok(await GET(b2.token, '/orders?page_size=100')).body.items.some((x) => x.id === o.id), 'not in the other customer list');
      assert.ok(!ok(await GET(sellerA.token, '/orders?page_size=100')).body.items.some((x) => x.id === o.id));
    });

    it('a seller can buy another seller\'s piece, but not their own', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `sellerbuy-${rand(2)}`, price: 400 });
      expectStatus(await POST(sellerA.token, '/cart', { product_id: prod.id }), 403, 'OWN_ITEM');
      ok(await POST(sellerB.token, '/cart', { product_id: prod.id }), 'add', 201);
      const o = ok(await POST(sellerB.token, '/checkout', H.checkoutBody()), 'seller checkout', 201).body.order;
      assert.ok(ok(await GET(sellerB.token, '/orders')).body.items.some((x) => x.id === o.id), 'sellers see their purchases in /orders');
    });
  });

  describe('concurrency', () => {
    it('three buyers check out the same one-of-one piece at once: exactly one order, the others get 409 CART_INVALID', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `race-${rand(2)}`, price: 1234 });
      const [c1, c2, c3] = await H.makeUsers(3);
      await Promise.all([c1, c2, c3].map((c) => POST(c.token, '/cart', { product_id: prod.id })));
      const results = await Promise.all([c1, c2, c3].map((c) => POST(c.token, '/checkout', H.checkoutBody())));
      const statuses = results.map((r) => r.status).sort();
      assert.deepEqual(statuses, [201, 409, 409], `statuses: ${statuses}`);
      for (const r of results.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'CART_INVALID');
      const { data: items } = await H.admin().from('order_items').select('id, order_id').eq('product_id', prod.id);
      assert.equal(items.length, 1, 'the piece was sold exactly once');
      assert.equal((await H.admin().from('products').select('status').eq('id', prod.id).single()).data.status, 'sold');
      const winnerIdx = results.findIndex((r) => r.status === 201);
      assert.equal(results[winnerIdx].body.order.id, items[0].order_id);
    });

    it('the same buyer double-clicking Pay: one order only', T, async () => {
      const prod = await H.dbProduct({ sellerId: sellerA.id, brand: X, name: `dbl-${rand(2)}`, price: 777 });
      const c = await H.makeUser();
      ok(await POST(c.token, '/cart', { product_id: prod.id }), 'add', 201);
      const results = await Promise.all([POST(c.token, '/checkout', H.checkoutBody()), POST(c.token, '/checkout', H.checkoutBody()), POST(c.token, '/checkout', H.checkoutBody())]);
      const wins = results.filter((r) => r.status === 201);
      assert.equal(wins.length, 1, `exactly one order, got statuses ${results.map((r) => r.status)}`);
      for (const r of results.filter((x) => x.status !== 201)) assert.ok([409].includes(r.status), `loser status ${r.status} ${r.text}`);
      const { data } = await H.admin().from('orders').select('id').eq('user_id', c.id);
      assert.equal(data.length, 1);
    });
  });
});
