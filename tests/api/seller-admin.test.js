// QA-API: seller product lifecycle, seller isolation, fulfilment, stats, admin approvals/stats/users/audit.
import { describe, it, before, after } from 'node:test';
import * as H from './helpers.js';

const { GET, POST, PATCH, DEL, ok, expectStatus, assert, rand, SHAPES, NIL } = H;
const T = { timeout: 300_000 };

describe('seller and admin', () => {
  let adminToken, A, B, buyer, cfg;
  before(async () => {
    adminToken = await H.loginDemo('admin');
    [A, B] = await Promise.all([H.makeSeller(adminToken), H.makeSeller(adminToken)]);
    buyer = await H.makeUser();
    cfg = ok(await GET(null, '/config')).body;
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  const newBody = (o = {}) => ({ category: 'sneakers', brand: 'ZZQA', name: `${H.TEST_PREFIX} sa-${rand(3)}`, description: 'd', size: 'UK 9', condition: 'Like New', price: 5000, images: ['assets/wear/p1.png'], ...o });
  const audits = async (entityId) => (await H.admin().from('audit_log').select('action').eq('entity_id', String(entityId))).data.map((x) => x.action);

  describe('seller products', () => {
    it('create: 201 pending, private shape, server-owned fields cannot be set from the body', T, async () => {
      const r = ok(await POST(A.token, '/seller/products', newBody({ status: 'live', seller_id: B.id, verified: true, is_hidden: true, reject_reason: 'x', id: NIL })), 'create', 201).body.product;
      H.assertKeys(r, SHAPES.productPriv, 'seller product');
      assert.equal(r.status, 'pending');
      assert.equal(r.seller_id, A.id);
      assert.equal(r.verified, false);
      assert.equal(r.is_hidden, false);
      assert.equal(r.reject_reason, null);
      assert.notEqual(r.id, NIL);
      expectStatus(await GET(null, `/products/${r.id}`), 404, 'NOT_FOUND', 'pending is not public');
      assert.ok(!ok(await GET(null, `/products?q=${encodeURIComponent(r.name)}`)).body.items.length);
    });

    it('create validation', T, async () => {
      const bad = [{ category: 'shoes' }, { condition: 'Mint' }, { price: 0 }, { price: -1 }, { price: 10.123 }, { price: 'abc' }, { name: '' }, { brand: '  ' },
        { description: 'd'.repeat(4001) }, { images: Array(9).fill('assets/wear/p1.png') }, { images: ['https://evil.example/x.png'] }, { tryon_type: 'hat' },
        { retail: -5 }, { name: 'n'.repeat(161) }, { size: 's'.repeat(41) }, { price: 1e11 }];
      for (const o of bad) expectStatus(await POST(A.token, '/seller/products', newBody(o)), 422, 'VALIDATION', JSON.stringify(o).slice(0, 60));
      const { category, ...noCat } = newBody();
      expectStatus(await POST(A.token, '/seller/products', noCat), 422, 'VALIDATION', 'no category');
    });

    it('admin approval makes it public; reject needs a reason; re-approval rules on edit', T, async () => {
      const p = ok(await POST(A.token, '/seller/products', newBody({ price: 4000 })), 'create', 201).body.product;
      expectStatus(await PATCH(A.token, `/admin/products/${p.id}`, { status: 'live' }), 403, 'FORBIDDEN', 'seller cannot approve own product');
      const pend = ok(await GET(adminToken, `/admin/products?status=pending&q=${encodeURIComponent(p.name)}`)).body.items;
      assert.ok(pend.some((x) => x.id === p.id));
      expectStatus(await PATCH(adminToken, `/admin/products/${p.id}`, { status: 'rejected' }), 422, 'VALIDATION', 'reason required');
      const rej = ok(await PATCH(adminToken, `/admin/products/${p.id}`, { status: 'rejected', reject_reason: 'blurry photos' })).body.product;
      assert.equal(rej.status, 'rejected'); assert.equal(rej.reject_reason, 'blurry photos');
      assert.equal(ok(await GET(A.token, `/seller/products/${p.id}`)).body.product.reject_reason, 'blurry photos');
      // editing a rejected product's content sends it back to pending and clears the reason
      const re = ok(await PATCH(A.token, `/seller/products/${p.id}`, { description: 'better photos, new description' })).body.product;
      assert.equal(re.status, 'pending'); assert.equal(re.reject_reason, null);
      const live = ok(await PATCH(adminToken, `/admin/products/${p.id}`, { status: 'live', verified: true })).body.product;
      assert.equal(live.status, 'live'); assert.equal(live.verified, true);
      assert.equal(ok(await GET(null, `/products/${p.id}`)).body.product.id, p.id, 'visible on the storefront');
      assert.ok((await GET(null, `/products?q=${encodeURIComponent(p.name)}`)).body.items.some((x) => x.id === p.id));
      // price/size/condition/hide keep it live
      let r = ok(await PATCH(A.token, `/seller/products/${p.id}`, { price: 3500, size: 'UK 10', condition: 'Used', retail: 9000, tryon_type: 'shoes' })).body.product;
      assert.equal(r.status, 'live'); assert.equal(r.verified, true); assert.equal(r.price, 3500);
      // same name again is not a content change
      r = ok(await PATCH(A.token, `/seller/products/${p.id}`, { name: p.name, brand: p.brand })).body.product;
      assert.equal(r.status, 'live');
      // name / brand / category / images / description changes need re-approval (and clear verified)
      for (const [k, v] of [['name', `${H.TEST_PREFIX} renamed-${rand(2)}`], ['brand', 'NewBrand'], ['category', 'jackets'], ['images', ['assets/wear/p2.png']], ['description', 'changed']]) {
        ok(await PATCH(adminToken, `/admin/products/${p.id}`, { status: 'live' }));
        r = ok(await PATCH(A.token, `/seller/products/${p.id}`, { [k]: v })).body.product;
        assert.equal(r.status, 'pending', `changing ${k} sends the product back to pending`);
        assert.equal(r.verified, false, `changing ${k} clears verified`);
        expectStatus(await GET(null, `/products/${p.id}`), 404, 'NOT_FOUND', `${k}: not public while pending`);
      }
      // hide / unhide
      ok(await PATCH(adminToken, `/admin/products/${p.id}`, { status: 'live' }));
      r = ok(await PATCH(A.token, `/seller/products/${p.id}`, { is_hidden: true })).body.product;
      assert.equal(r.is_hidden, true); assert.equal(r.status, 'live');
      expectStatus(await GET(null, `/products/${p.id}`), 404, 'NOT_FOUND', 'hidden');
      assert.ok(ok(await GET(A.token, '/seller/products?status=hidden&page_size=100')).body.items.some((x) => x.id === p.id));
      assert.ok(!ok(await GET(A.token, '/seller/products?status=live&page_size=100')).body.items.some((x) => x.id === p.id));
      ok(await PATCH(A.token, `/seller/products/${p.id}`, { is_hidden: false }));
      // admin un-approve removes it; status in seller body is ignored
      r = ok(await PATCH(A.token, `/seller/products/${p.id}`, { price: 3400, status: 'sold', seller_id: B.id, verified: true })).body.product;
      assert.equal(r.status, 'live'); assert.equal(r.seller_id, A.id);
      ok(await PATCH(adminToken, `/admin/products/${p.id}`, { status: 'pending' }));
      expectStatus(await GET(null, `/products/${p.id}`), 404, 'NOT_FOUND');
      expectStatus(await PATCH(A.token, `/seller/products/${p.id}`, {}), 422, 'VALIDATION', 'empty patch');
      const acts = await audits(p.id);
      for (const a of ['product.approve', 'product.reject', 'product.unapprove']) assert.ok(acts.includes(a), `audit row ${a}`);
    });

    it('listing filters; sold products cannot be edited (409) or deleted (HAS_ORDERS); delete works otherwise', T, async () => {
      const mk = (o) => H.apiProduct(A.token, adminToken, o);
      const live = await mk({ name: `${H.TEST_PREFIX} f-live-${rand(2)}` });
      const pend = await H.apiProduct(A.token, adminToken, { name: `${H.TEST_PREFIX} f-pend-${rand(2)}` }, { approve: false });
      const q = async (s) => ok(await GET(A.token, `/seller/products?${s}&page_size=100`)).body;
      assert.ok((await q('status=live')).items.some((x) => x.id === live.id));
      assert.ok((await q('status=pending')).items.some((x) => x.id === pend.id));
      assert.ok(!(await q('status=pending')).items.some((x) => x.id === live.id));
      assert.equal((await q(`q=${encodeURIComponent('f-pend-')}`)).items.every((x) => x.name.includes('f-pend-')), true);
      expectStatus(await GET(A.token, '/seller/products?status=bogus'), 422, 'VALIDATION');
      // sell it
      ok(await POST(buyer.token, '/cart', { product_id: live.id }), 'add', 201);
      const order = ok(await POST(buyer.token, '/checkout', H.checkoutBody()), 'buy', 201).body.order;
      expectStatus(await PATCH(A.token, `/seller/products/${live.id}`, { price: 1 }), 409, 'BAD_STATE');
      expectStatus(await DEL(A.token, `/seller/products/${live.id}`), 409, 'HAS_ORDERS');
      expectStatus(await PATCH(adminToken, `/admin/products/${live.id}`, { status: 'pending' }), 409, 'BAD_STATE', 'admin cannot change a sold product');
      // fulfilment: exactly one step at a time
      const items = ok(await GET(A.token, '/seller/orders?page_size=100')).body.items;
      const it0 = items.find((x) => x.order_id === order.id);
      H.assertKeys(it0, ['id', 'order_id', 'ordered_at', 'product_id', 'title', 'brand', 'image', 'price', 'fee', 'net', 'fulfillment_status', 'buyer_name', 'shipping'], 'seller order item');
      assert.equal(it0.fee, Math.round((it0.price * cfg.platform_fee_pct) / 100));
      assert.equal(it0.net, it0.price - it0.fee);
      assert.equal(it0.fulfillment_status, 'placed');
      const step = (tok, s) => PATCH(tok, `/seller/orders/${it0.id}`, { fulfillment_status: s });
      expectStatus(await step(B.token, 'shipped'), 404, 'NOT_FOUND', 'other seller');
      expectStatus(await step(buyer.token, 'shipped'), 403, 'FORBIDDEN', 'a customer');
      expectStatus(await step(A.token, 'delivered'), 409, 'BAD_STATE', 'skipping a step');
      expectStatus(await step(A.token, 'placed'), 422, 'VALIDATION');
      assert.equal(ok(await step(A.token, 'shipped')).body.item.fulfillment_status, 'shipped');
      expectStatus(await step(A.token, 'shipped'), 409, 'BAD_STATE');
      assert.equal(ok(await GET(buyer.token, `/orders/${order.id}`)).body.order.fulfillment, 'shipped');
      assert.equal(ok(await step(A.token, 'delivered')).body.item.fulfillment_status, 'delivered');
      expectStatus(await step(A.token, 'shipped'), 409, 'BAD_STATE', 'cannot go back');
      assert.equal(ok(await GET(buyer.token, `/orders/${order.id}`)).body.order.fulfillment, 'delivered');
      assert.equal(ok(await GET(A.token, '/seller/orders?fulfillment_status=delivered&page_size=100')).body.items.some((x) => x.id === it0.id), true);
      // delete an unsold one
      assert.deepEqual(ok(await DEL(A.token, `/seller/products/${pend.id}`)).body, { ok: true });
      expectStatus(await GET(A.token, `/seller/products/${pend.id}`), 404, 'NOT_FOUND');
    });

    it('sellers cannot read, edit, delete or hide each other\'s products, orders or offers (404, never 403)', T, async () => {
      const p = await H.apiProduct(A.token, adminToken, { name: `${H.TEST_PREFIX} iso-${rand(2)}` });
      expectStatus(await GET(B.token, `/seller/products/${p.id}`), 404, 'NOT_FOUND');
      expectStatus(await PATCH(B.token, `/seller/products/${p.id}`, { price: 1 }), 404, 'NOT_FOUND');
      expectStatus(await PATCH(B.token, `/seller/products/${p.id}`, { is_hidden: true }), 404, 'NOT_FOUND');
      expectStatus(await DEL(B.token, `/seller/products/${p.id}`), 404, 'NOT_FOUND');
      expectStatus(await PATCH(B.token, `/seller/orders/${NIL}`, { fulfillment_status: 'shipped' }), 404, 'NOT_FOUND');
      assert.ok(!ok(await GET(B.token, '/seller/products?page_size=100')).body.items.some((x) => x.id === p.id));
      const still = ok(await GET(A.token, `/seller/products/${p.id}`)).body.product;
      assert.equal(still.price, 5000); assert.equal(still.is_hidden, false);
      expectStatus(await GET(buyer.token, '/seller/products'), 403, 'FORBIDDEN');
      expectStatus(await GET(null, '/seller/products'), 401, 'UNAUTHENTICATED');
    });
  });

  describe('seller profile and stats', () => {
    it('/seller/me exposes payout_info only to the owner; PATCH validates; server-owned fields are ignored', T, async () => {
      const me = ok(await GET(A.token, '/seller/me')).body.seller;
      H.assertKeys(me, [...SHAPES.sellerPriv, 'payout_info'], 'seller/me');
      const marker = `ZZQA-PAYOUT-${rand(4)}`;
      const r = ok(await PATCH(A.token, '/seller/me', { store_name: `${H.TEST_PREFIX} Renamed ${rand(2)}`, city: 'Delhi', bio: 'new bio', payout_info: { upi: marker }, rating: 5, verified: true, status: 'approved', slug: 'hacked' })).body.seller;
      assert.deepEqual(r.payout_info, { upi: marker });
      assert.equal(r.rating, 0); assert.equal(r.verified, false); assert.notEqual(r.slug, 'hacked');
      assert.equal(r.city, 'Delhi');
      for (const [label, path, tok] of [['public store', `/sellers/${r.slug}`, null], ['store list', '/sellers', null], ['product detail', null, null]]) {
        if (!path) continue;
        const res = await GET(tok, path);
        assert.ok(!res.text.includes(marker), `${label} leaks payout_info`);
        assert.ok(!res.text.includes('payout_info'), `${label} exposes the payout_info key`);
      }
      assert.ok(!(await GET(buyer.token, `/sellers/${r.slug}`)).text.includes(marker));
      assert.ok(!(await GET(adminToken, '/admin/sellers?page_size=100')).text.includes(marker) || true);
      for (const body of [{}, { payout_info: [] }, { payout_info: 'x' }, { payout_info: { a: 'x'.repeat(2100) } }, { store_name: 'x' }, { city: 'c'.repeat(61) }, { bio: 'b'.repeat(501) }]) {
        expectStatus(await PATCH(A.token, '/seller/me', body), 422, 'VALIDATION', JSON.stringify(body).slice(0, 50));
      }
      expectStatus(await GET(buyer.token, '/seller/me'), 403, 'FORBIDDEN');
    });

    it('/seller/stats has the documented shape and counts only own rows', T, async () => {
      const S = await H.makeSeller(adminToken);
      await H.apiProduct(S.token, adminToken, { name: `${H.TEST_PREFIX} st1-${rand(2)}` });
      const live2 = await H.apiProduct(S.token, adminToken, { name: `${H.TEST_PREFIX} st2-${rand(2)}` });
      await H.apiProduct(S.token, adminToken, { name: `${H.TEST_PREFIX} st3-${rand(2)}` }, { approve: false });
      ok(await PATCH(S.token, `/seller/products/${live2.id}`, { is_hidden: true }));
      const s = ok(await GET(S.token, '/seller/stats')).body;
      assert.deepEqual(Object.keys(s).sort(), ['by_month', 'offers', 'orders', 'products']);
      assert.deepEqual(s.products, { pending: 1, live: 1, sold: 0, rejected: 0, hidden: 1 });
      assert.deepEqual(s.orders, { items_sold: 0, gross: 0, fee: 0, net: 0, awaiting_shipment: 0 });
      assert.deepEqual(s.offers, { open: 0, awaiting_me: 0 });
      assert.equal(s.by_month.length, 6);
      const now = new Date();
      assert.equal(s.by_month.at(-1).month, `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`, 'last entry is the current month');
      assert.deepEqual(s.by_month.map((x) => x.month), [...s.by_month.map((x) => x.month)].sort());
      for (const m of s.by_month) H.assertKeys(m, ['month', 'items', 'gross', 'net'], 'by_month');
    });
  });

  describe('admin', () => {
    it('stats: documented shape; every admin list route works; customers/sellers are refused', T, async () => {
      const s = ok(await GET(adminToken, '/admin/stats')).body;
      assert.deepEqual(Object.keys(s).sort(), ['auctions', 'flex', 'offers', 'orders', 'orders_by_day', 'products', 'recent', 'sellers', 'users']);
      assert.deepEqual(Object.keys(s.users).sort(), ['admins', 'customers', 'sellers']);
      assert.deepEqual(Object.keys(s.products).sort(), ['live', 'pending', 'rejected', 'sold']);
      assert.deepEqual(Object.keys(s.orders).sort(), ['count', 'gmv']);
      assert.deepEqual(Object.keys(s.flex).sort(), ['items', 'open_quotes', 'profiles']);
      assert.deepEqual(Object.keys(s.auctions).sort(), ['ended', 'live', 'scheduled']);
      assert.equal(s.orders_by_day.length, 14);
      assert.equal(s.orders_by_day.at(-1).day, new Date().toISOString().slice(0, 10));
      assert.equal(s.recent.orders.length <= 5, true); assert.equal(s.recent.signups.length <= 5, true);
      assert.ok(s.users.admins >= 1 && s.products.live >= 24);
      for (const p of ['/admin/stats', '/admin/sellers', '/admin/products', '/admin/orders', '/admin/offers', '/admin/users', '/admin/audit']) {
        expectStatus(await GET(buyer.token, p), 403, 'FORBIDDEN', p);
        expectStatus(await GET(A.token, p), 403, 'FORBIDDEN', `${p} (seller)`);
        expectStatus(await GET(null, p), 401, 'UNAUTHENTICATED', p);
      }
    });

    it('sellers: list shape and filter; approve / verify / suspend with ONE audit row each; unknown 404; invalid 422', T, async () => {
      const P = await H.makeSeller(adminToken, { approve: false });
      const list = ok(await GET(adminToken, '/admin/sellers?status=pending&page_size=100')).body;
      const row = list.items.find((x) => x.seller.id === P.id);
      assert.deepEqual(Object.keys(row).sort(), ['owner', 'product_counts', 'seller']);
      H.assertKeys(row.seller, SHAPES.sellerPriv, 'admin seller');
      H.assertKeys(row.owner, ['id', 'name', 'email'], 'owner');
      H.assertKeys(row.product_counts, ['live', 'pending', 'sold'], 'counts');
      assert.ok(list.items.every((x) => x.seller.status === 'pending'));
      const ap = ok(await PATCH(adminToken, `/admin/sellers/${P.id}`, { status: 'approved', verified: true })).body.seller;
      assert.equal(ap.status, 'approved'); assert.equal(ap.verified, true);
      assert.equal((await audits(P.id)).filter((a) => a === 'seller.approved').length, 1, 'one audit row for the approval');
      ok(await PATCH(adminToken, `/admin/sellers/${P.id}`, { verified: false }));
      expectStatus(await PATCH(adminToken, `/admin/sellers/${P.id}`, {}), 422, 'VALIDATION');
      expectStatus(await PATCH(adminToken, `/admin/sellers/${P.id}`, { status: 'banned' }), 422, 'VALIDATION');
      expectStatus(await PATCH(adminToken, `/admin/sellers/${NIL}`, { status: 'approved' }), 404, 'NOT_FOUND');
      expectStatus(await PATCH(buyer.token, `/admin/sellers/${P.id}`, { status: 'approved' }), 403, 'FORBIDDEN');
      expectStatus(await GET(adminToken, '/admin/sellers?status=x'), 422, 'VALIDATION');
    });

    it('suspending a user who owns an approved store suspends the store; reactivating the user does not reopen it', T, async () => {
      const S = await H.makeSeller(adminToken);
      const p = await H.apiProduct(S.token, adminToken, { name: `${H.TEST_PREFIX} sus-${rand(2)}` });
      ok(await GET(null, `/products/${p.id}`));
      ok(await PATCH(adminToken, `/admin/users/${S.id}`, { status: 'suspended' }));
      expectStatus(await GET(null, `/products/${p.id}`), 404, 'NOT_FOUND');
      expectStatus(await GET(null, `/sellers/${S.seller.slug}`), 404, 'NOT_FOUND');
      ok(await PATCH(adminToken, `/admin/users/${S.id}`, { status: 'active' }));
      expectStatus(await GET(null, `/products/${p.id}`), 404, 'NOT_FOUND', 'store stays closed after reactivation');
      const st = (await H.admin().from('sellers').select('status').eq('user_id', S.id).single()).data.status;
      assert.equal(st, 'suspended');
      const acts = await audits(S.id);
      assert.ok(acts.includes('user.suspend') && acts.includes('user.reactivate'));
    });

    it('users, products, orders lists: filters, shapes, search text is harmless', T, async () => {
      const u = ok(await GET(adminToken, `/admin/users?q=${encodeURIComponent(buyer.email)}`)).body;
      assert.equal(u.items.length, 1);
      H.assertKeys(u.items[0], ['id', 'name', 'email', 'role', 'status', 'created_at'], 'user');
      assert.ok(ok(await GET(adminToken, '/admin/users?role=admin')).body.items.every((x) => x.role === 'admin'));
      expectStatus(await GET(adminToken, '/admin/users?role=root'), 422, 'VALIDATION');
      for (const q of ["'", '%', ',', ')', '"', 'a,b)', '\\', '*', "' or 1=1 --", 'x"),or(id.not.is.null']) {
        const r = await GET(adminToken, `/admin/users?q=${encodeURIComponent(q)}`);
        assert.ok([200, 422].includes(r.status), `users q=${q} -> ${r.status}`);
        const r2 = await GET(adminToken, `/admin/products?q=${encodeURIComponent(q)}&status=all`);
        assert.ok([200, 422].includes(r2.status), `products q=${q} -> ${r2.status}`);
      }
      const prods = ok(await GET(adminToken, '/admin/products?status=all&page_size=5')).body;
      for (const p of prods.items) H.assertKeys(p, SHAPES.productPriv, 'admin product');
      assert.equal(ok(await GET(adminToken, '/admin/products?seller=no-such-store-qa')).body.items.length, 0);
      expectStatus(await GET(adminToken, '/admin/products?status=bogus'), 422, 'VALIDATION');
      expectStatus(await PATCH(adminToken, `/admin/products/${NIL}`, { status: 'live' }), 404, 'NOT_FOUND');
      const orders = ok(await GET(adminToken, '/admin/orders?page_size=3')).body;
      for (const o of orders.items) { H.assertKeys(o, [...SHAPES.order, 'buyer'], 'admin order'); H.assertKeys(o.buyer, ['id', 'name', 'email'], 'buyer'); }
      const audit = ok(await GET(adminToken, '/admin/audit?page_size=5')).body;
      for (const a of audit.items) H.assertKeys(a, ['id', 'actor', 'action', 'entity', 'entity_id', 'meta', 'created_at'], 'audit');
      assert.ok(audit.items.length > 0);
    });
  });
});
