// QA-API: negotiation (offers, counters, accept/decline, chat, polling), deal price into cart, privacy of threads.
import { describe, it, before, after } from 'node:test';
import * as H from './helpers.js';

const { GET, POST, PATCH, ok, expectStatus, assert, rand, SHAPES, NIL } = H;
const T = { timeout: 300_000 };

describe('offers', () => {
  let adminToken, sellerA, sellerB, b1, b2, b3;
  before(async () => {
    adminToken = await H.loginDemo('admin');
    [sellerA, sellerB] = await Promise.all([H.makeSeller(adminToken), H.makeSeller(adminToken)]);
    [b1, b2, b3] = await H.makeUsers(3);
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  const prod = (o = {}) => H.dbProduct({ sellerId: sellerA.id, price: 10000, brand: 'ZZQA', name: `off-${rand(3)}`, ...o });
  const offer = (tok, p, amount, message) => POST(tok, `/products/${p.id}/offers`, { amount, ...(message !== undefined ? { message } : {}) });

  describe('creating an offer', () => {
    it('201 { thread, messages } with the contract shapes; awaiting the seller', T, async () => {
      const p = await prod();
      const r = ok(await offer(b1.token, p, 6000, 'Hello there'), 'offer', 201).body;
      assert.deepEqual(Object.keys(r).sort(), ['messages', 'thread']);
      H.assertKeys(r.thread, SHAPES.thread, 'thread');
      assert.equal(r.thread.kind, 'product');
      assert.equal(r.thread.status, 'open');
      assert.equal(r.thread.list_price, 10000);
      assert.equal(r.thread.last_offer_amount, 6000);
      assert.equal(r.thread.last_offer_by, b1.id);
      assert.equal(r.thread.awaiting, 'seller');
      assert.equal(r.thread.my_role, 'buyer');
      assert.equal(r.thread.my_turn, false);
      assert.equal(r.thread.buyer.id, b1.id);
      assert.equal(r.thread.seller.id, sellerA.id);
      assert.equal(r.thread.subject.type, 'product');
      assert.equal(r.thread.subject.id, p.id);
      assert.equal(r.messages.length, 1);
      H.assertKeys(r.messages[0], SHAPES.message, 'message');
      assert.equal(r.messages[0].kind, 'offer');
      assert.equal(r.messages[0].amount, 6000);
      assert.equal(r.messages[0].sender_role, 'buyer');
      assert.equal(r.messages[0].mine, true);
      assert.equal(r.messages[0].body, 'Hello there');
      // the product page shows my_offer
      const d = ok(await GET(b1.token, `/products/${p.id}`)).body;
      assert.equal(d.my_offer.thread_id, r.thread.id);
      assert.equal(ok(await GET(b2.token, `/products/${p.id}`)).body.my_offer, null);
    });

    it('price rules: 20 percent floor (boundary ok), above list price, zero/negative/garbage, decimals', T, async () => {
      const p = await prod();
      const low = await offer(b1.token, p, 1999);
      expectStatus(low, 422, 'OFFER_TOO_LOW');
      assert.equal(low.body.error.details.min_amount, 2000);
      const hi = await offer(b1.token, p, 10001);
      expectStatus(hi, 422, 'OFFER_ABOVE_PRICE');
      assert.equal(hi.body.error.details.list_price, 10000);
      for (const a of [0, -5, 'abc', null, '', 1.234, 1e12]) expectStatus(await offer(b1.token, p, a), 422, undefined, `amount ${a}`);
      ok(await offer(b1.token, p, 2000), 'exactly 20 percent', 201);
      const p2 = await prod();
      ok(await offer(b2.token, p2, 10000), 'exactly the list price', 201);
      const p3 = await prod({ price: 999 });
      expectStatus(await offer(b3.token, p3, 199), 422, 'OFFER_TOO_LOW', 'ceil(20 percent of 999) = 200');
      ok(await offer(b3.token, p3, 200), 'ceil boundary', 201);
      expectStatus(await offer(b1.token, p, 5000, 'm'.repeat(2001)), 422, 'VALIDATION', 'message too long');
    });

    it('who can offer: not anonymous, not admin, not the seller; unavailable and unknown products', T, async () => {
      const p = await prod();
      expectStatus(await offer(null, p, 5000), 401, 'UNAUTHENTICATED');
      expectStatus(await offer(adminToken, p, 5000), 403, 'FORBIDDEN');
      expectStatus(await offer(sellerA.token, p, 5000), 403, 'OWN_ITEM');
      for (const bad of [await prod({ status: 'pending' }), await prod({ hidden: true }), await prod({ status: 'sold' }), await prod({ status: 'rejected' })]) {
        expectStatus(await offer(b1.token, bad, 5000), 409, 'ITEM_UNAVAILABLE', bad.status);
      }
      expectStatus(await POST(b1.token, `/products/${NIL}/offers`, { amount: 5 }), 404, 'NOT_FOUND');
      expectStatus(await POST(b1.token, '/products/x/offers', { amount: 5 }), 422, 'VALIDATION');
    });

    it('OFFER_EXISTS with details.thread_id; another buyer may still offer; after a decline a new offer is possible', T, async () => {
      const p = await prod();
      const t = ok(await offer(b1.token, p, 5000), 'first', 201).body.thread;
      const dup = await offer(b1.token, p, 6000);
      expectStatus(dup, 409, 'OFFER_EXISTS');
      assert.equal(dup.body.error.details.thread_id, t.id);
      ok(await offer(b2.token, p, 5500), 'other buyer', 201);
      ok(await POST(b1.token, `/offers/${t.id}/decline`, {}));
      ok(await offer(b1.token, p, 5200), 'after decline', 201);
    });

    it('two simultaneous offers by the same buyer: exactly one thread', T, async () => {
      const p = await prod();
      const rs = await Promise.all([offer(b3.token, p, 5000), offer(b3.token, p, 5100), offer(b3.token, p, 5200)]);
      assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
      for (const r of rs.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'OFFER_EXISTS');
    });
  });

  describe('turn taking, accept, decline, chat', () => {
    let p, t;
    before(async () => { p = await prod(); t = ok(await offer(b1.token, p, 5000), 'offer', 201).body.thread; }, T);
    const act = (tok, a, body) => POST(tok, `/offers/${t.id}/${a}`, body ?? {});

    it('turns are enforced (NOT_YOUR_TURN) and counter amounts are validated', T, async () => {
      expectStatus(await act(b1.token, 'counter', { amount: 4000 }), 409, 'NOT_YOUR_TURN', 'buyer counters own offer');
      expectStatus(await act(b1.token, 'accept'), 409, 'NOT_YOUR_TURN', 'buyer accepts own offer');
      expectStatus(await act(sellerA.token, 'counter', { amount: 10001 }), 422, 'OFFER_ABOVE_PRICE');
      expectStatus(await act(sellerA.token, 'counter', { amount: 1999 }), 422, 'OFFER_TOO_LOW');
      expectStatus(await act(sellerA.token, 'counter', { amount: 0 }), 422);
      expectStatus(await act(sellerA.token, 'counter', {}), 422, 'VALIDATION');
      const c = ok(await act(sellerA.token, 'counter', { amount: 8000, body: 'Best price' }), 'counter');
      assert.equal(c.body.thread.last_offer_amount, 8000);
      assert.equal(c.body.thread.awaiting, 'buyer');
      assert.equal(c.body.thread.my_role, 'seller');
      assert.equal(c.body.thread.my_turn, false);
      const last = c.body.messages.at(-1);
      assert.equal(last.kind, 'counter'); assert.equal(last.sender_role, 'seller'); assert.equal(last.mine, true);
      expectStatus(await act(sellerA.token, 'counter', { amount: 7500 }), 409, 'NOT_YOUR_TURN', 'seller counters twice');
      expectStatus(await act(sellerA.token, 'accept'), 409, 'NOT_YOUR_TURN', 'seller accepts own counter');
      const mine = ok(await GET(b1.token, `/offers/${t.id}`)).body.thread;
      assert.equal(mine.my_turn, true);
      const buyerCounter = ok(await act(b1.token, 'counter', { amount: 7000 }), 'buyer counters');
      assert.equal(buyerCounter.body.thread.awaiting, 'seller');
    });

    it('chat: trimmed, validated, stored unchanged; polling with after_seq returns only newer messages', T, async () => {
      expectStatus(await act(b1.token, 'messages', { body: '' }), 422, 'VALIDATION');
      expectStatus(await act(b1.token, 'messages', { body: '   ' }), 422, 'VALIDATION');
      expectStatus(await act(b1.token, 'messages', { body: 'x'.repeat(2001) }), 422, 'VALIDATION');
      expectStatus(await act(b1.token, 'messages', {}), 422, 'VALIDATION');
      const xss = '<img src=x onerror=alert(1)> & "q" \'s\'';
      const before = ok(await GET(b1.token, `/offers/${t.id}`)).body.messages;
      const lastSeq = before.at(-1).seq;
      const r = ok(await act(sellerA.token, 'messages', { body: `  ${xss}  ` }), 'chat', 201);
      assert.equal(r.body.messages.at(-1).body, xss);
      assert.equal(r.body.messages.at(-1).kind, 'text');
      const poll = ok(await GET(b1.token, `/offers/${t.id}/messages?after_seq=${lastSeq}`)).body;
      assert.deepEqual(Object.keys(poll), ['items']);
      assert.equal(poll.items.length, 1);
      assert.equal(poll.items[0].body, xss);
      assert.equal(poll.items[0].mine, false);
      assert.ok(poll.items[0].seq > lastSeq);
      assert.equal(ok(await GET(b1.token, `/offers/${t.id}/messages?after_seq=${poll.items[0].seq}`)).body.items.length, 0);
      assert.ok(ok(await GET(b1.token, `/offers/${t.id}/messages`)).body.items.length >= before.length + 1, 'no cursor: all messages');
      for (const q of ['after_seq=-1', 'after_seq=abc', 'after_seq=1.5']) expectStatus(await GET(b1.token, `/offers/${t.id}/messages?${q}`), 422, 'VALIDATION', q);
      const seqs = ok(await GET(b1.token, `/offers/${t.id}`)).body.messages.map((m) => m.seq);
      assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'messages oldest first');
    });

    it('thread privacy: non-participants (other buyer, other seller, anonymous) get 404/401; admin may read but not act', T, async () => {
      for (const tok of [b2.token, sellerB.token]) {
        expectStatus(await GET(tok, `/offers/${t.id}`), 404, 'NOT_FOUND');
        expectStatus(await GET(tok, `/offers/${t.id}/messages`), 404, 'NOT_FOUND');
        expectStatus(await act(tok, 'messages', { body: 'hi' }), 404, 'NOT_FOUND');
        expectStatus(await act(tok, 'counter', { amount: 5000 }), 404, 'NOT_FOUND');
        expectStatus(await act(tok, 'accept'), 404, 'NOT_FOUND');
        expectStatus(await act(tok, 'decline'), 404, 'NOT_FOUND');
        expectStatus(await act(tok, 'pay', { shipping: H.SHIPPING, payment: H.PAY_OK }), 404, 'NOT_FOUND', 'pay');
        assert.ok(!ok(await GET(tok, '/offers?page_size=100')).body.items.some((x) => x.id === t.id), 'not listed');
      }
      expectStatus(await GET(null, `/offers/${t.id}`), 401, 'UNAUTHENTICATED');
      const a = ok(await GET(adminToken, `/offers/${t.id}`)).body;
      assert.equal(a.thread.my_role, null);
      assert.equal(a.thread.my_turn, false);
      expectStatus(await act(adminToken, 'accept'), 404, 'NOT_FOUND', 'admin is not a participant');
      expectStatus(await act(adminToken, 'messages', { body: 'x' }), 404, 'NOT_FOUND');
      expectStatus(await GET(b1.token, '/offers/nope'), 422, 'VALIDATION');
      expectStatus(await GET(b1.token, `/offers/${NIL}`), 404, 'NOT_FOUND');
    });

    it('accept locks the price for 48 h; chat still works; counter after accept is THREAD_CLOSED; decline of an accepted deal works', T, async () => {
      // it is the seller's turn (buyer countered 7000)
      const [x, y] = await Promise.all([act(sellerA.token, 'accept'), act(sellerA.token, 'accept')]);
      assert.deepEqual([x.status, y.status].sort(), [200, 409], 'two simultaneous accepts: exactly one wins');
      const loser = x.status === 409 ? x : y;
      assert.ok(['THREAD_CLOSED', 'NOT_YOUR_TURN'].includes(loser.body.error.code), loser.text);
      const th = ok(await GET(b1.token, `/offers/${t.id}`)).body;
      assert.equal(th.thread.status, 'accepted');
      assert.equal(th.thread.agreed_price, 7000);
      assert.equal(th.thread.awaiting, null);
      const hours = (new Date(th.thread.expires_at) - Date.now()) / 3.6e6;
      assert.ok(hours > 47.8 && hours <= 48.01, `expires in ${hours} h`);
      assert.equal(th.thread.effective_status, 'accepted');
      const sys = th.messages.filter((m) => m.kind === 'system');
      assert.equal(sys.length, 1, 'exactly one system message for the accept');
      assert.equal(sys[0].sender_role, 'system');
      assert.match(sys[0].body, /7,000/);
      expectStatus(await act(b1.token, 'counter', { amount: 6000 }), 409, 'THREAD_CLOSED');
      expectStatus(await act(sellerA.token, 'accept'), 409, 'THREAD_CLOSED');
      ok(await act(b1.token, 'messages', { body: 'thanks' }), 'chat after accept', 201);
      // seller sees it in the inbox filters
      const inbox = ok(await GET(sellerA.token, '/offers?role=seller&status=accepted&page_size=100')).body.items;
      assert.ok(inbox.some((x2) => x2.id === t.id));
      ok(await act(b1.token, 'decline', { body: 'changed my mind' }), 'decline accepted');
      const d = ok(await GET(b1.token, `/offers/${t.id}`)).body;
      assert.equal(d.thread.status, 'declined');
      assert.equal(d.messages.at(-1).body, 'changed my mind');
      expectStatus(await act(b1.token, 'messages', { body: 'x' }), 409, 'THREAD_CLOSED');
      expectStatus(await act(b1.token, 'decline'), 409, 'THREAD_CLOSED');
    });
  });

  describe('accepted price flows into the cart and checkout', () => {
    it('add to cart at the deal price, checkout charges it, thread completes, rival offers are closed', T, async () => {
      const p = await prod({ price: 9000 });
      const t = ok(await offer(b1.token, p, 5000), 'offer', 201).body.thread;
      const rival = ok(await offer(b2.token, p, 4000), 'rival', 201).body.thread;
      ok(await POST(sellerA.token, `/offers/${t.id}/accept`));
      const c = ok(await POST(b1.token, '/cart', { product_id: p.id, deal_id: t.id }), 'add with deal', 201).body;
      const line = c.items[0];
      assert.equal(line.price, 5000);
      assert.equal(line.list_price, 9000);
      assert.equal(line.locked_price, 5000);
      assert.equal(line.deal.id, t.id);
      assert.ok(line.deal.expires_at);
      assert.equal(c.subtotal, 5000);
      // someone else cannot use my deal; wrong product cannot use it
      const other = await prod();
      expectStatus(await POST(b2.token, '/cart', { product_id: p.id, deal_id: t.id }), 409, 'DEAL_INVALID', 'other buyer');
      expectStatus(await POST(b1.token, '/cart', { product_id: other.id, deal_id: t.id }), 409, 'DEAL_INVALID', 'other product');
      const o = ok(await POST(b1.token, '/checkout', H.checkoutBody()), 'checkout', 201).body.order;
      assert.equal(o.total, 5000);
      assert.equal(o.items[0].price, 5000);
      assert.equal(o.items[0].deal_id, t.id);
      assert.equal(ok(await GET(b1.token, `/offers/${t.id}`)).body.thread.status, 'completed');
      const r = ok(await GET(b2.token, `/offers/${rival.id}`)).body;
      assert.equal(r.thread.status, 'declined');
      assert.ok(r.messages.some((m) => m.kind === 'system' && /sold/i.test(m.body)));
    });

    it('an open (not accepted) thread cannot be used as a deal; an expired deal shows DEAL_EXPIRED and blocks checkout until removed', T, async () => {
      const p = await prod({ price: 9000 });
      const t = ok(await offer(b3.token, p, 5000), 'offer', 201).body.thread;
      expectStatus(await POST(b3.token, '/cart', { product_id: p.id, deal_id: t.id }), 409, 'DEAL_EXPIRED', 'open thread as deal');
      ok(await POST(sellerA.token, `/offers/${t.id}/accept`));
      ok(await POST(b3.token, '/cart', { product_id: p.id, deal_id: t.id }), 'add', 201);
      await H.admin().from('offer_threads').update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', t.id); // 48 h have passed
      const cart = ok(await GET(b3.token, '/cart')).body;
      assert.equal(cart.items[0].issue, 'DEAL_EXPIRED');
      assert.equal(cart.has_issues, true);
      assert.equal(cart.subtotal, 0);
      const co = await POST(b3.token, '/checkout', H.checkoutBody());
      expectStatus(co, 409, 'CART_INVALID');
      assert.deepEqual(co.body.error.details.items, [{ product_id: p.id, issue: 'DEAL_EXPIRED' }]);
      const th = ok(await GET(b3.token, `/offers/${t.id}`)).body;
      assert.equal(th.thread.status, 'expired');
      assert.equal(th.thread.effective_status, 'expired');
      expectStatus(await POST(b3.token, '/cart', { product_id: p.id, deal_id: t.id }), 409, 'DEAL_EXPIRED');
      // re-adding the plain piece clears the stale lock: back to list price
      const re = ok(await POST(b3.token, '/cart', { product_id: p.id }), 'plain re-add', 201).body;
      assert.equal(re.items[0].price, 9000);
      assert.equal(re.items[0].issue, null);
      assert.equal(re.items[0].locked_price, null);
      expectStatus(await POST(sellerA.token, `/offers/${t.id}/accept`), 409, undefined, 'expired thread cannot be accepted');
      // and the buyer may negotiate again
      ok(await offer(b3.token, p, 6000), 'new offer after expiry', 201);
    });

    it('a seller hiding the piece blocks counter/accept (ITEM_UNAVAILABLE)', T, async () => {
      const p = await prod();
      const t = ok(await offer(b2.token, p, 5000), 'offer', 201).body.thread;
      ok(await PATCH(sellerA.token, `/seller/products/${p.id}`, { is_hidden: true }));
      expectStatus(await POST(sellerA.token, `/offers/${t.id}/accept`), 409, 'ITEM_UNAVAILABLE');
      expectStatus(await POST(sellerA.token, `/offers/${t.id}/counter`, { amount: 8000 }), 409, 'ITEM_UNAVAILABLE');
    });

    it('deleting the product closes its open threads with a system message', T, async () => {
      const p = await prod();
      const t = ok(await offer(b2.token, p, 5000), 'offer', 201).body.thread;
      ok(await H.req(sellerA.token, 'DELETE', `/seller/products/${p.id}`));
      const d = ok(await GET(b2.token, `/offers/${t.id}`)).body;
      assert.equal(d.thread.status, 'declined');
      assert.ok(d.messages.some((m) => m.kind === 'system' && /removed/i.test(m.body)));
    });
  });

  describe('inbox, filters and summary', () => {
    it('GET /offers filters (role, status, kind, paging) and validates them; summary counts per role', T, async () => {
      const u = await H.makeUser();
      const [p1, p2] = [await prod(), await prod()];
      const t1 = ok(await offer(u.token, p1, 5000), 'o1', 201).body.thread;
      const t2 = ok(await offer(u.token, p2, 5000), 'o2', 201).body.thread;
      ok(await POST(sellerA.token, `/offers/${t2.id}/accept`));
      const all = ok(await GET(u.token, '/offers')).body;
      assert.deepEqual(Object.keys(all).sort(), ['items', 'page', 'page_size', 'total']);
      assert.equal(all.total, 2);
      for (const x of all.items) H.assertKeys(x, SHAPES.thread, 'inbox thread');
      assert.equal(all.items[0].id, t2.id, 'newest activity first');
      assert.deepEqual(ok(await GET(u.token, '/offers?status=open')).body.items.map((x) => x.id), [t1.id]);
      assert.deepEqual(ok(await GET(u.token, '/offers?status=accepted')).body.items.map((x) => x.id), [t2.id]);
      assert.equal(ok(await GET(u.token, '/offers?status=active')).body.total, 2);
      assert.equal(ok(await GET(u.token, '/offers?status=declined')).body.total, 0);
      assert.equal(ok(await GET(u.token, '/offers?kind=product')).body.total, 2);
      assert.equal(ok(await GET(u.token, '/offers?kind=flex')).body.total, 0);
      assert.equal(ok(await GET(u.token, '/offers?role=buyer')).body.total, 2);
      assert.equal(ok(await GET(u.token, '/offers?role=seller')).body.total, 0);
      const pg = ok(await GET(u.token, '/offers?page_size=1&page=2')).body;
      assert.equal(pg.items.length, 1); assert.equal(pg.total, 2); assert.equal(pg.items[0].id, t1.id);
      for (const q of ['role=x', 'status=x', 'kind=x', 'page=0', 'page_size=1000']) expectStatus(await GET(u.token, `/offers?${q}`), 422, 'VALIDATION', q);
      expectStatus(await GET(null, '/offers'), 401, 'UNAUTHENTICATED');
      expectStatus(await GET(null, '/offers/summary'), 401, 'UNAUTHENTICATED');
      // summary: buyer awaiting nothing; seller (A) has awaiting_me >= 1 as seller
      const sb = ok(await GET(u.token, '/offers/summary')).body;
      assert.deepEqual(sb, { awaiting_me: 0, open: 1, accepted: 1 });
      const ss = ok(await GET(sellerA.token, '/offers/summary?role=seller')).body;
      assert.deepEqual(Object.keys(ss).sort(), ['accepted', 'awaiting_me', 'open']);
      assert.ok(ss.awaiting_me >= 1 && ss.open >= 1);
      assert.deepEqual(ok(await GET(sellerA.token, '/offers/summary?role=buyer')).body, { awaiting_me: 0, open: 0, accepted: 0 });
      expectStatus(await GET(u.token, '/offers/summary?role=bogus'), 422, 'VALIDATION');
      // seller dashboard feed and admin feed
      const sellerFeed = ok(await GET(sellerA.token, '/seller/offers?page_size=100')).body.items;
      assert.ok(sellerFeed.some((x) => x.id === t1.id) && sellerFeed.every((x) => x.my_role === 'seller'));
      assert.ok(!ok(await GET(sellerB.token, '/seller/offers?page_size=100')).body.items.some((x) => x.id === t1.id), 'seller B cannot see seller A threads');
      const adminFeed = ok(await GET(adminToken, '/admin/offers?page_size=100')).body.items;
      assert.ok(adminFeed.every((x) => x.my_role === null));
      expectStatus(await GET(u.token, '/admin/offers'), 403, 'FORBIDDEN');
    });
  });
});
