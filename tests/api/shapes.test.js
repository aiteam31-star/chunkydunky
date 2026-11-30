// QA-API: response-shape parity. The same object must have the same keys (and types) wherever it appears.
import { describe, it, before, after } from 'node:test';
import * as H from './helpers.js';

const { GET, POST, PATCH, PUT, ok, assert, rand, SHAPES } = H;
const T = { timeout: 600_000 };
const keys = (o) => Object.keys(o).sort();

describe('shape parity', () => {
  let adminToken, S, U, prod, order, thread, deal;
  before(async () => {
    adminToken = await H.loginDemo('admin');
    S = await H.makeSeller(adminToken);
    U = await H.makeUser();
    prod = await H.apiProduct(S.token, adminToken, { name: `${H.TEST_PREFIX} shape ${rand(2)}`, price: 8000, retail: 12000 });
    const p2 = await H.dbProduct({ sellerId: S.id, price: 4000, name: `shape2 ${rand(2)}` });
    thread = ok(await POST(U.token, `/products/${p2.id}/offers`, { amount: 3000 }), 'offer', 201).body;
    ok(await POST(U.token, '/cart', { product_id: prod.id }), 'cart', 201);
    order = ok(await POST(U.token, '/checkout', H.checkoutBody()), 'checkout', 201).body.order;
    // an auction deal (winner pays)
    const { auction, lots } = await H.makeAuction(adminToken, { pass: 0 });
    ok(await POST(U.token, `/auctions/${auction.id}/pass`, {}), 'pass', 201);
    ok(await POST(U.token, `/lots/${lots[0].id}/bids`, { amount: 2000 }), 'bid', 201);
    ok(await POST(adminToken, `/admin/auctions/${auction.id}/stop`));
    const t = ok(await GET(U.token, '/offers?kind=auction&page_size=50')).body.items.find((x) => x.subject.id === lots[0].id);
    deal = ok(await POST(U.token, `/offers/${t.id}/pay`, { shipping: H.SHIPPING, payment: H.PAY_OK }), 'pay', 201).body;
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  it('Seller: same public keys in product.seller, /sellers, /sellers/:slug; private keys add status only (payout_info only on /seller/me)', T, async () => {
    const fresh = await H.apiProduct(S.token, adminToken, { name: `${H.TEST_PREFIX} shape-v ${rand(2)}` });
    const sellers = ok(await GET(null, '/sellers')).body.items;
    const mine = sellers.find((s) => s.id === S.id);
    H.assertKeys(mine, [...SHAPES.sellerPublic, 'product_count'], '/sellers item');
    const store = ok(await GET(null, `/sellers/${S.seller.slug}`)).body;
    H.assertKeys(store.seller, [...SHAPES.sellerPublic, 'product_count'], '/sellers/:slug');
    for (const [label, s] of [['list product', ok(await GET(null, `/products?q=${encodeURIComponent(fresh.name)}`)).body.items[0].seller], ['detail product', ok(await GET(null, `/products/${fresh.id}`)).body.product.seller],
      ['store product', store.products[0].seller], ['cart product', ok(await POST(U.token, '/cart', { product_id: fresh.id }), 'add', 201).body.items[0].product.seller]]) H.assertKeys(s, SHAPES.sellerPublic, label);
    const priv = [['auth/me', ok(await GET(S.token, '/auth/me')).body.profile.seller], ['admin list', ok(await GET(adminToken, '/admin/sellers?page_size=100')).body.items.find((x) => x.seller.id === S.id).seller],
      ['admin patch', ok(await PATCH(adminToken, `/admin/sellers/${S.id}`, { verified: false })).body.seller]];
    for (const [label, s] of priv) H.assertKeys(s, SHAPES.sellerPriv, label);
    H.assertKeys(ok(await GET(S.token, '/seller/me')).body.seller, [...SHAPES.sellerPriv, 'payout_info'], 'seller/me');
    assert.equal(typeof mine.rating, 'number'); assert.equal(typeof mine.verified, 'boolean');
    await H.req(U.token, 'DELETE', '/cart');
  });

  it('Product: identical keys in list, detail, cart, wishlist, store, seller list/create, admin list/patch (private extras only for owner/admin)', T, async () => {
    const p = await H.apiProduct(S.token, adminToken, { name: `${H.TEST_PREFIX} shape-p ${rand(2)}` }, { approve: false });
    H.assertKeys(p, SHAPES.productPriv, 'seller create');
    const live = ok(await PATCH(adminToken, `/admin/products/${p.id}`, { status: 'live' })).body.product;
    H.assertKeys(live, SHAPES.productPriv, 'admin patch');
    const name = encodeURIComponent(live.name);
    const pub = [['list', ok(await GET(null, `/products?q=${name}`)).body.items[0]], ['detail', ok(await GET(null, `/products/${live.id}`)).body.product],
      ['detail as buyer', ok(await GET(U.token, `/products/${live.id}`)).body.product], ['store', ok(await GET(null, `/sellers/${S.seller.slug}`)).body.products.find((x) => x.id === live.id)]];
    ok(await PUT(U.token, `/wishlist/${live.id}`));
    ok(await POST(U.token, '/cart', { product_id: live.id }), 'cart', 201);
    pub.push(['wishlist', ok(await GET(U.token, '/wishlist')).body.items.find((x) => x.id === live.id)], ['cart', ok(await GET(U.token, '/cart')).body.items.find((x) => x.product.id === live.id).product]);
    for (const [label, x] of pub) H.assertKeys(x, SHAPES.product, `public ${label}`);
    const priv = [['seller list', ok(await GET(S.token, '/seller/products?page_size=100')).body.items.find((x) => x.id === live.id)], ['seller detail', ok(await GET(S.token, `/seller/products/${live.id}`)).body.product],
      ['owner public detail', ok(await GET(S.token, `/products/${live.id}`)).body.product], ['admin list', ok(await GET(adminToken, `/admin/products?status=live&q=${name}`)).body.items[0]],
      ['admin public detail', ok(await GET(adminToken, `/products/${live.id}`)).body.product], ['seller patch', ok(await PATCH(S.token, `/seller/products/${live.id}`, { price: 4999 })).body.product]];
    for (const [label, x] of priv) H.assertKeys(x, SHAPES.productPriv, `private ${label}`);
    assert.deepEqual(keys(pub[0][1]), keys(pub[1][1]));
    for (const [, x] of [...pub, ...priv]) { assert.equal(typeof x.price, 'number'); assert.ok(x.retail === null || typeof x.retail === 'number'); assert.ok(Array.isArray(x.images)); assert.match(x.created_at, H.isoRe); }
    await H.req(U.token, 'DELETE', '/cart'); await H.req(U.token, 'DELETE', `/wishlist/${live.id}`);
  });

  it('Order: identical keys from checkout, /orders, /orders/:id, POST /offers/:id/pay; /admin/orders adds only buyer', T, async () => {
    const all = [['checkout', order], ['list', ok(await GET(U.token, '/orders?page_size=100')).body.items.find((o) => o.id === order.id)], ['detail', ok(await GET(U.token, `/orders/${order.id}`)).body.order],
      ['pay', deal.order], ['pay via /orders', ok(await GET(U.token, `/orders/${deal.order.id}`)).body.order]];
    for (const [label, o] of all) {
      H.assertKeys(o, SHAPES.order, `order from ${label}`);
      for (const i of o.items) H.assertKeys(i, SHAPES.orderItem, `order item from ${label}`);
      assert.equal(typeof o.total, 'number'); o.items.forEach((i) => assert.equal(typeof i.price, 'number'));
      assert.match(o.created_at, H.isoRe);
    }
    assert.deepEqual(all[0][1], all[2][1]); assert.deepEqual(all[3][1], all[4][1]);
    const adm = ok(await GET(adminToken, '/admin/orders?page_size=100')).body.items;
    const a1 = adm.find((o) => o.id === order.id), a2 = adm.find((o) => o.id === deal.order.id);
    for (const a of [a1, a2]) { H.assertKeys(a, [...SHAPES.order, 'buyer'], 'admin order'); a.items.forEach((i) => H.assertKeys(i, SHAPES.orderItem, 'admin order item')); }
    assert.deepEqual({ ...a1, buyer: undefined }, { ...order, buyer: undefined }, 'admin order equals the buyer order apart from buyer');
    assert.equal(deal.order.items[0].seller, null, 'auction win: seller null');
    assert.ok(deal.order.items[0].lot_id && deal.order.items[0].product_id === null);
  });

  it('Thread and Message: identical keys from every endpoint that returns them', T, async () => {
    const tid = thread.thread.id;
    const q = await (async () => {
      const owner = await H.makeUser();
      ok(await PUT(owner.token, '/flex/me', { handle: `qa_${rand(4)}` }));
      const item = ok(await POST(owner.token, '/flex/items', { title: `${H.TEST_PREFIX} shape flex` }), 'item', 201).body.item;
      return ok(await POST(U.token, `/flex/items/${item.id}/quote`, { amount: 10 }), 'quote', 201).body.thread;
    })();
    const threads = [['offer create', thread.thread], ['detail', ok(await GET(U.token, `/offers/${tid}`)).body.thread], ['list', ok(await GET(U.token, '/offers?page_size=100')).body.items.find((x) => x.id === tid)],
      ['seller/offers', ok(await GET(S.token, '/seller/offers?page_size=100')).body.items.find((x) => x.id === tid)], ['admin/offers', ok(await GET(adminToken, '/admin/offers?page_size=100')).body.items.find((x) => x.id === tid)],
      ['admin detail', ok(await GET(adminToken, `/offers/${tid}`)).body.thread], ['flex quote', q], ['pay', deal.thread], ['counter', ok(await POST(S.token, `/offers/${tid}/counter`, { amount: 3500 })).body.thread],
      ['chat', ok(await POST(U.token, `/offers/${tid}/messages`, { body: 'hi' }), 'chat', 201).body.thread], ['accept', ok(await POST(U.token, `/offers/${tid}/accept`)).body.thread]];
    for (const [label, t] of threads) {
      H.assertKeys(t, SHAPES.thread, `thread from ${label}`);
      H.assertKeys(t.buyer, ['id', 'name'], `${label}.buyer`); H.assertKeys(t.seller, ['id', 'name', 'store_name', 'slug'], `${label}.seller`); H.assertKeys(t.subject, ['type', 'id', 'title', 'brand', 'image'], `${label}.subject`);
      for (const k of ['list_price', 'agreed_price', 'last_offer_amount']) assert.ok(t[k] === null || typeof t[k] === 'number', `${label}.${k} is a number or null`);
      assert.equal(typeof t.my_turn, 'boolean'); assert.ok(['buyer', 'seller', null].includes(t.awaiting)); assert.ok(['buyer', 'seller', null].includes(t.my_role));
    }
    assert.equal(threads.find(([l]) => l === 'admin/offers')[1].my_role, null);
    const msgs = [...ok(await GET(U.token, `/offers/${tid}`)).body.messages, ...ok(await GET(U.token, `/offers/${tid}/messages`)).body.items, ...deal.messages];
    assert.ok(msgs.length >= 5);
    for (const m of msgs) { H.assertKeys(m, SHAPES.message, 'message'); assert.ok(['buyer', 'seller', 'system'].includes(m.sender_role)); assert.ok(m.amount === null || typeof m.amount === 'number'); assert.equal(typeof m.seq, 'number'); }
    assert.ok(msgs.some((m) => m.kind === 'system' && m.sender_role === 'system'));
  });

  it('Auction, Lot, Bid: public shapes equal across endpoints; admin shapes are supersets with the documented extras', T, async () => {
    const { auction, lots } = await H.makeAuction(adminToken, { pass: 0 });
    ok(await POST(U.token, `/auctions/${auction.id}/pass`, {}), 'pass', 201);
    const placed = ok(await POST(U.token, `/lots/${lots[0].id}/bids`, { amount: 1000 }), 'bid', 201).body;
    const a = [['list', ok(await GET(U.token, '/auctions')).body.items.find((x) => x.id === auction.id)], ['detail', ok(await GET(U.token, `/auctions/${auction.id}`)).body.auction]];
    for (const [l, x] of a) H.assertKeys(x, SHAPES.auction, `auction ${l}`);
    const lotsSeen = [['detail', ok(await GET(U.token, `/auctions/${auction.id}`)).body.lots[0]], ['lot', ok(await GET(U.token, `/lots/${lots[0].id}`)).body.lot], ['bid response', placed.lot]];
    for (const [l, x] of lotsSeen) { H.assertKeys(x, SHAPES.lot, `lot ${l}`); for (const k of ['starting_bid', 'min_increment', 'min_next_bid']) assert.equal(typeof x[k], 'number'); }
    H.assertKeys(placed.bid, SHAPES.bid, 'bid'); H.assertKeys(ok(await GET(U.token, `/lots/${lots[0].id}`)).body.bids[0], SHAPES.bid, 'bid list');
    const adm = ok(await GET(adminToken, `/admin/auctions/${auction.id}`)).body;
    for (const l of adm.lots) H.assertKeys(l, [...SHAPES.lot, 'base_bid', 'current_bidder', 'winner'], 'admin lot');
    assert.deepEqual(keys(ok(await GET(adminToken, '/admin/auctions?page_size=5')).body.items[0]), keys(adm.auction), 'admin auction: list and detail agree');
    H.assertKeys(adm.bids[0], ['id', 'lot_id', 'amount', 'bidder', 'created_at'], 'admin bid');
    H.assertKeys(adm.bids[0].bidder, ['id', 'name', 'email'], 'admin bidder');
    const next = ok(await GET(null, '/auctions/next')).body;
    if (next.auction) next.auction.lots.forEach((l) => H.assertKeys(l, SHAPES.lot, 'next lot'));
  });

  it('FlexItem and FlexProfile: identical keys across feed, wall, /flex/me, create/patch, admin (+owner_*/user_id extras)', T, async () => {
    const o = await H.makeUser();
    const handle = `qa_${rand(4)}`;
    const prof = ok(await PUT(o.token, '/flex/me', { handle })).body.profile;
    const it0 = ok(await POST(o.token, '/flex/items', { title: `${H.TEST_PREFIX} shape ${rand(2)}`, est_value: 5 }), 'item', 201).body.item;
    const patched = ok(await PATCH(o.token, `/flex/items/${it0.id}`, { note: 'n' })).body.item;
    const items = [['create', it0], ['patch', patched], ['wall', ok(await GET(U.token, `/flex/${handle}`)).body.items[0]], ['me', ok(await GET(o.token, '/flex/me')).body.items[0]],
      ['feed', ok(await GET(U.token, '/flex?page_size=100')).body.items.find((x) => x.id === it0.id)]];
    for (const [l, x] of items) H.assertKeys(x, SHAPES.flexItem, `flex item ${l}`);
    const adm = ok(await GET(adminToken, `/admin/flex/items?q=${encodeURIComponent(it0.title)}`)).body.items[0];
    H.assertKeys(adm, [...SHAPES.flexItem, 'owner_id', 'owner_name', 'owner_email'], 'admin flex item');
    const profiles = [['PUT', prof], ['wall', ok(await GET(U.token, `/flex/${handle}`)).body.profile], ['me', ok(await GET(o.token, '/flex/me')).body.profile]];
    for (const [l, x] of profiles) H.assertKeys(x, SHAPES.flexProfile, `flex profile ${l}`);
    H.assertKeys(ok(await GET(adminToken, `/admin/flex/profiles?q=${handle}`)).body.items[0], [...SHAPES.flexProfile, 'user_id', 'email'], 'admin flex profile');
    assert.equal(typeof prof.total_value, 'number');
  });

  it('list envelopes: { items, total, page, page_size } on every paged endpoint; the documented exceptions have their own shape', T, async () => {
    const paged = [['/products', null], ['/orders', U.token], ['/offers', U.token], ['/seller/products', S.token], ['/seller/orders', S.token], ['/seller/offers', S.token], ['/admin/sellers', adminToken],
      ['/admin/products', adminToken], ['/admin/orders', adminToken], ['/admin/offers', adminToken], ['/admin/users', adminToken], ['/admin/audit', adminToken], ['/flex', null],
      ['/admin/flex/items', adminToken], ['/admin/flex/profiles', adminToken], ['/admin/flex/quotes', adminToken]];
    for (const [p, tok] of paged) {
      const b = ok(await GET(tok, `${p}?page_size=2`)).body;
      H.assertKeys(b, ['items', 'total', 'page', 'page_size'], p);
      assert.ok(Array.isArray(b.items) && b.items.length <= 2, `${p} honours page_size`);
      assert.ok(Number.isInteger(b.total) && b.page === 1 && b.page_size === 2, p);
    }
    H.assertKeys(ok(await GET(null, '/sellers')).body, ['items'], '/sellers');
    H.assertKeys(ok(await GET(null, '/auctions')).body, ['items', 'server_time'], '/auctions');
    H.assertKeys(ok(await GET(adminToken, '/admin/auctions')).body, ['items', 'server_time'], '/admin/auctions');
    H.assertKeys(ok(await GET(null, '/flex/top')).body, ['items'], '/flex/top');
  });

  it('money fields are JSON numbers (never strings) and timestamps are ISO strings everywhere sampled', T, async () => {
    const samples = [ok(await GET(U.token, '/cart')).body, ok(await GET(U.token, '/orders')).body, ok(await GET(U.token, '/offers')).body, ok(await GET(null, '/products?page_size=5')).body,
      ok(await GET(null, '/auctions/next')).body, ok(await GET(S.token, '/seller/stats')).body, ok(await GET(S.token, '/seller/orders')).body, ok(await GET(adminToken, '/admin/stats')).body];
    const MONEY = /^(price|retail|total|subtotal|list_price|agreed_price|last_offer_amount|amount|fee|net|gross|gmv|starting_bid|min_increment|current_bid|min_next_bid|final_price|pass_token_amount|est_value|value|pass_revenue|base_bid)$/;
    const bad = [];
    const walk = (v, path) => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
        if (MONEY.test(k) && x !== null && typeof x !== 'number') bad.push(`${path}.${k} = ${JSON.stringify(x)} (${typeof x})`);
        if (/_at$/.test(k) && x !== null && !(typeof x === 'string' && H.isoRe.test(x))) bad.push(`${path}.${k} = ${JSON.stringify(x)} is not ISO 8601`);
        walk(x, `${path}.${k}`);
      }
    };
    samples.forEach((s, i) => walk(s, `sample${i}`));
    assert.deepEqual(bad, []);
  });
});
