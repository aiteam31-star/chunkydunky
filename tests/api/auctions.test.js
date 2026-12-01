// QA-API: auctions end to end (admin create/lots/publish, passes, bidding rules, anti-sniping, settlement, winner deal, concurrency).
import { describe, it, before, after } from 'node:test';
import * as H from './helpers.js';

const { GET, POST, PATCH, DEL, ok, expectStatus, assert, rand, SHAPES, NIL, inSeconds } = H;
const T = { timeout: 400_000 };

describe('auctions', () => {
  let adminToken, bidders, S;
  before(async () => {
    adminToken = await H.loginDemo('admin');
    bidders = await H.makeUsers(5);
    S = await H.makeSeller(adminToken);
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  const bid = (u, lotId, amount) => POST(u.token, `/lots/${lotId}/bids`, { amount });
  const pass = (u, aId, payment) => POST(u.token, `/auctions/${aId}/pass`, payment ? { payment } : {});
  const timeShift = async (auctionId, seconds) => { // test-only: make the auction end `seconds` from now
    const ends = inSeconds(seconds);
    await H.admin().from('auction_lots').update({ ends_at: ends }).eq('auction_id', auctionId).eq('status', 'open');
    await H.admin().from('auctions').update({ ends_at: ends }).eq('id', auctionId);
  };

  describe('admin: create, lots, publish, visibility', () => {
    it('validates auction input (422) and creates a DRAFT that is invisible to the public', T, async () => {
      const base = { title: `${H.TEST_PREFIX} v ${rand(2)}`, starts_at: inSeconds(60), ends_at: inSeconds(3600), pass_token_amount: 100 };
      const bad = [{ title: '' }, { title: undefined }, { ends_at: base.starts_at }, { ends_at: inSeconds(10) }, { starts_at: 'tomorrow' }, { starts_at: '2026-13-45T00:00:00Z' },
        { starts_at: '2026-12-03T14:30:00' }, { pass_token_amount: -1 }, { pass_token_amount: 'abc' }, { pass_token_amount: undefined }, { pass_token_amount: 1.234 },
        { snipe_window_seconds: -1 }, { snipe_extension_seconds: 99999 }, { cover_image: 'https://evil.example/x.png' }, { title: 't'.repeat(121) }];
      for (const o of bad) expectStatus(await POST(adminToken, '/admin/auctions', { ...base, ...o }), 422, 'VALIDATION', JSON.stringify(o).slice(0, 60));
      for (const [tok, st] of [[null, 401], [bidders[0].token, 403], [S.token, 403]]) expectStatus(await POST(tok, '/admin/auctions', base), st);

      const a = ok(await POST(adminToken, '/admin/auctions', base), 'create', 201).body;
      assert.deepEqual(Object.keys(a).sort(), ['auction', 'server_time']);
      H.assertKeys(a.auction, [...SHAPES.auction, 'raw_status', 'snipe_window_seconds', 'snipe_extension_seconds', 'pass_count', 'bid_count', 'pass_revenue'], 'admin auction');
      assert.equal(a.auction.raw_status, 'draft');
      assert.equal(a.auction.pass_token_amount, 100);
      assert.equal(a.auction.lot_count, 0);
      const lot = ok(await POST(adminToken, `/admin/auctions/${a.auction.id}/lots`, { title: `${H.TEST_PREFIX} draft lot`, starting_bid: 500, base_bid: 900, min_increment: 50 }), 'lot', 201).body.lot;
      expectStatus(await GET(null, `/auctions/${a.auction.id}`), 404, 'NOT_FOUND', 'draft auction');
      expectStatus(await GET(null, `/lots/${lot.id}`), 404, 'NOT_FOUND', 'draft lot');
      assert.ok(!ok(await GET(null, '/auctions')).body.items.some((x) => x.id === a.auction.id));
      expectStatus(await pass(bidders[0], a.auction.id, H.PAY_OK), 404, 'NOT_FOUND', 'pass for a draft');
      expectStatus(await bid(bidders[0], lot.id, 500), 404, 'NOT_FOUND', 'bid on a draft');
      assert.ok(ok(await GET(adminToken, '/admin/auctions?status=draft&page_size=100')).body.items.some((x) => x.id === a.auction.id));
      // publish needs lots; ends in the past cannot be published
      const empty = ok(await POST(adminToken, '/admin/auctions', { ...base, title: `${H.TEST_PREFIX} empty ${rand(2)}` }), 'c2', 201).body.auction;
      expectStatus(await POST(adminToken, `/admin/auctions/${empty.id}/publish`), 409, 'NO_LOTS');
      const past = ok(await POST(adminToken, '/admin/auctions', { ...base, title: `${H.TEST_PREFIX} past ${rand(2)}`, starts_at: inSeconds(-100), ends_at: inSeconds(-10) }), 'c3', 201).body.auction;
      ok(await POST(adminToken, `/admin/auctions/${past.id}/lots`, { title: `${H.TEST_PREFIX} pl`, starting_bid: 5, base_bid: 5, min_increment: 1 }), 'lot', 201);
      expectStatus(await POST(adminToken, `/admin/auctions/${past.id}/publish`), 422, 'VALIDATION', 'ends_at in the past');
      // delete drafts
      assert.deepEqual(ok(await DEL(adminToken, `/admin/auctions/${empty.id}`)).body, { ok: true });
      expectStatus(await GET(adminToken, `/admin/auctions/${empty.id}`), 404, 'NOT_FOUND');
    });

    it('lot validation, product-linked lots, and the audit trail', T, async () => {
      const { auction } = await H.makeAuction(adminToken, { lots: [], publish: false, startsInSec: 3600, endsInSec: 7200 });
      const url = `/admin/auctions/${auction.id}/lots`;
      const okLot = { title: `${H.TEST_PREFIX} L`, starting_bid: 1000, base_bid: 1500, min_increment: 100 };
      for (const o of [{ base_bid: 999 }, { min_increment: 0 }, { starting_bid: 0 }, { starting_bid: 'x' }, { title: '' }, { title: undefined }, { images: ['javascript:alert(1)'] },
        { product_id: NIL }, { product_id: 'x' }, { base_bid: undefined }, { starting_bid: 10.555 }]) {
        expectStatus(await POST(adminToken, url, { ...okLot, ...o }), 422, 'VALIDATION', JSON.stringify(o).slice(0, 50));
      }
      const pend = await H.dbProduct({ sellerId: S.id, status: 'pending', name: `lotpend ${rand(2)}` });
      expectStatus(await POST(adminToken, url, { ...okLot, product_id: pend.id }), 422, 'VALIDATION', 'non-live product');
      const lp = await H.dbProduct({ sellerId: S.id, name: `lotlive ${rand(2)}`, price: 7000 });
      const lot = ok(await POST(adminToken, url, { starting_bid: 1000, base_bid: 1000, min_increment: 100, product_id: lp.id }), 'from product', 201).body.lot;
      assert.equal(lot.title, lp.name); assert.equal(lot.brand, lp.brand); assert.deepEqual(lot.images, ['assets/wear/p1.png']);
      H.assertKeys(lot, [...SHAPES.lot, 'base_bid', 'current_bidder', 'winner'], 'admin lot');
      assert.equal(lot.base_bid, 1000);
      expectStatus(await POST(adminToken, url, { ...okLot, product_id: lp.id }), 409, 'IN_AUCTION', 'same product twice');
      const up = ok(await PATCH(adminToken, `/admin/lots/${lot.id}`, { base_bid: 2500, min_increment: 250 })).body.lot;
      assert.equal(up.base_bid, 2500); assert.equal(up.min_increment, 250);
      expectStatus(await PATCH(adminToken, `/admin/lots/${lot.id}`, { base_bid: 10 }), 422, 'VALIDATION', 'reserve below starting bid');
      expectStatus(await PATCH(adminToken, `/admin/lots/${lot.id}`, {}), 422, 'VALIDATION');
      // publish: the product is now in an auction
      ok(await POST(adminToken, `/admin/auctions/${auction.id}/publish`));
      expectStatus(await POST(adminToken, `/admin/auctions/${auction.id}/publish`), 409, 'BAD_STATE', 'publish twice');
      assert.equal(ok(await GET(null, `/products/${lp.id}`)).body.product.in_auction, true);
      expectStatus(await POST(bidders[0].token, `/products/${lp.id}/offers`, { amount: 3000 }), 409, 'IN_AUCTION');
      expectStatus(await POST(bidders[0].token, '/cart', { product_id: lp.id }), 409, 'ITEM_UNAVAILABLE');
      expectStatus(await DEL(S.token, `/seller/products/${lp.id}`), 409, 'IN_AUCTION');
      ok(await pass(S, auction.id, H.PAY_OK), 'seller buys pass', 201);
      expectStatus(await PATCH(bidders[0].token, `/admin/lots/${lot.id}`, { base_bid: 1 }), 403, 'FORBIDDEN');
      expectStatus(await POST(adminToken, `/admin/auctions/${auction.id}/unpublish`), 409, 'HAS_PASSES');
      expectStatus(await DEL(adminToken, `/admin/auctions/${auction.id}`), 409, 'HAS_PASSES');
      expectStatus(await PATCH(adminToken, `/admin/auctions/${auction.id}`, { pass_token_amount: 999 }), 409, 'HAS_PASSES', 'price locked');
      ok(await PATCH(adminToken, `/admin/auctions/${auction.id}`, { pass_token_amount: 500, title: `${H.TEST_PREFIX} renamed ${rand(2)}` }), 'same price is fine');
      // go live: the seller of the piece cannot bid on it
      ok(await POST(adminToken, `/admin/auctions/${auction.id}/start`));
      expectStatus(await bid(S, lot.id, 1000), 403, 'OWN_ITEM');
      const acts = (await H.admin().from('audit_log').select('action').in('entity_id', [auction.id, lot.id])).data.map((x) => x.action);
      for (const a of ['auction.create', 'lot.create', 'lot.update', 'auction.publish', 'auction.update']) assert.ok(acts.includes(a), `audit ${a}`);
    });

    it('PATCH moves the lots with ends_at; lifecycle start/stop/unpublish states', T, async () => {
      const { auction, lots } = await H.makeAuction(adminToken, { startsInSec: 3600, endsInSec: 7200, pass: 0 });
      assert.equal(auction.status, 'scheduled');
      const newEnd = inSeconds(9000);
      ok(await PATCH(adminToken, `/admin/auctions/${auction.id}`, { ends_at: newEnd }));
      const d = ok(await GET(adminToken, `/admin/auctions/${auction.id}`)).body;
      assert.equal(new Date(d.lots[0].ends_at).getTime(), new Date(newEnd).getTime(), 'lot end follows the auction (DB trigger)');
      assert.deepEqual(Object.keys(d).sort(), ['auction', 'bids', 'lots', 'passes', 'server_time']);
      expectStatus(await PATCH(adminToken, `/admin/auctions/${auction.id}`, { ends_at: inSeconds(10) }), 422, 'VALIDATION', 'before starts_at');
      expectStatus(await POST(adminToken, `/admin/auctions/${auction.id}/stop`), 409, 'BAD_STATE', 'stop a scheduled auction');
      expectStatus(await POST(adminToken, `/admin/auctions/${NIL}/start`), 404, 'NOT_FOUND');
      const started = ok(await POST(adminToken, `/admin/auctions/${auction.id}/start`)).body.auction;
      assert.equal(started.raw_status, 'live'); assert.equal(started.status, 'live');
      assert.ok(new Date(started.starts_at) <= new Date(), 'starts_at moved to now');
      expectStatus(await PATCH(adminToken, `/admin/auctions/${auction.id}`, { title: 'x' }), 409, 'BAD_STATE', 'live auctions are frozen');
      expectStatus(await DEL(adminToken, `/admin/auctions/${auction.id}`), 409, 'BAD_STATE');
      expectStatus(await PATCH(adminToken, `/admin/lots/${lots[0].id}`, { title: 'x' }), 409, 'BAD_STATE');
      expectStatus(await POST(adminToken, `/admin/auctions/${auction.id}/unpublish`), 409, 'BAD_STATE');
      const stopped = ok(await POST(adminToken, `/admin/auctions/${auction.id}/stop`)).body;
      assert.deepEqual(stopped.result, { sold: 0, unsold: 1 });
      assert.equal(stopped.auction.status, 'ended');
      expectStatus(await POST(adminToken, `/admin/auctions/${auction.id}/stop`), 409, 'BAD_STATE');
      // unpublish a scheduled one without passes
      const b = await H.makeAuction(adminToken, { startsInSec: 3600, endsInSec: 7200 });
      assert.equal(ok(await POST(adminToken, `/admin/auctions/${b.auction.id}/unpublish`)).body.auction.raw_status, 'draft');
      expectStatus(await GET(null, `/auctions/${b.auction.id}`), 404, 'NOT_FOUND', 'unpublished = draft again');
    });

    it('a scheduled auction shows in /auctions (upcoming) with the documented shapes; /auctions/next is consistent', T, async () => {
      const { auction, lots } = await H.makeAuction(adminToken, { startsInSec: 7200, endsInSec: 10800, pass: 1500, lots: [{ starting_bid: 1000, base_bid: 3000, min_increment: 100 }, { starting_bid: 2000, base_bid: 2500, min_increment: 100 }] });
      const l = ok(await GET(null, '/auctions?status=upcoming')).body;
      assert.deepEqual(Object.keys(l).sort(), ['items', 'server_time']);
      assert.match(l.server_time, H.isoRe);
      const mine = l.items.find((x) => x.id === auction.id);
      H.assertKeys(mine, SHAPES.auction, 'auction');
      assert.equal(mine.status, 'scheduled'); assert.equal(mine.lot_count, 2); assert.equal(mine.pass_token_amount, 1500); assert.equal(mine.has_pass, false);
      assert.ok(Math.abs(new Date(l.server_time) - Date.now()) < 60_000, 'server_time is now');
      const starts = l.items.map((x) => x.starts_at);
      assert.deepEqual(starts, [...starts].sort(), 'ordered by starts_at');
      assert.ok(ok(await GET(null, '/auctions?status=scheduled')).body.items.every((x) => x.status === 'scheduled'));
      expectStatus(await GET(null, '/auctions?status=draft'), 422, 'VALIDATION');
      const d = ok(await GET(null, `/auctions/${auction.id}`)).body;
      assert.deepEqual(Object.keys(d).sort(), ['auction', 'lots', 'server_time']);
      assert.equal(d.lots.length, 2);
      for (const x of d.lots) { H.assertKeys(x, SHAPES.lot, 'lot'); assert.equal(x.live_state, 'upcoming'); assert.equal(x.min_next_bid, x.starting_bid); assert.equal(x.current_bid, null); assert.equal(x.reserve_met, false); assert.equal(x.status, 'open'); }
      assert.deepEqual(d.lots.map((x) => x.position), [...d.lots.map((x) => x.position)].sort((a, b) => a - b));
      // scheduled: bidding is not possible yet (before the pass check)
      ok(await pass(bidders[0], auction.id, H.PAY_OK), 'pass on a scheduled auction', 201);
      const early = await bid(bidders[0], lots[0].id, 1000);
      expectStatus(early, 409, 'AUCTION_NOT_LIVE');
      assert.ok(early.body.error.details.starts_at, 'details.starts_at');
      // next: the live auction if any, else the soonest scheduled
      const n = ok(await GET(null, '/auctions/next')).body;
      assert.deepEqual(Object.keys(n).sort(), ['auction', 'server_time']);
      const all = ok(await GET(null, '/auctions?status=upcoming')).body.items;
      const expected = all.find((x) => x.status === 'live') ?? all.find((x) => x.status === 'scheduled');
      if (n.auction && expected) assert.equal(n.auction.id, expected.id, 'next = live auction, else soonest scheduled');
      if (n.auction) { H.assertKeys(n.auction, [...SHAPES.auction, 'lots'], 'next.auction'); n.auction.lots.forEach((x) => H.assertKeys(x, SHAPES.lot, 'next lot')); }
    });
  });

  describe('passes', () => {
    let auction, lots;
    before(async () => { ({ auction, lots } = await H.makeAuction(adminToken, { pass: 300 })); }, T);

    it('payment rules: required, declines (402) leave no pass, admin cannot buy, ended auctions refuse', T, async () => {
      const [u] = bidders;
      expectStatus(await pass(u, auction.id), 422, 'VALIDATION', 'payment required for a paid pass');
      expectStatus(await pass(u, auction.id, H.PAY_FAIL), 402, 'PAYMENT_FAILED');
      expectStatus(await pass(u, auction.id, { method: 'simulated', card_number: '4000 0000 0000 0002' }), 402, 'PAYMENT_FAILED', 'decline card');
      assert.equal(ok(await GET(u.token, `/auctions/${auction.id}`)).body.auction.has_pass, false);
      expectStatus(await bid(u, lots[0].id, 1000), 403, 'NO_PASS');
      expectStatus(await POST(adminToken, `/auctions/${auction.id}/pass`, { payment: H.PAY_OK }), 403, 'FORBIDDEN', 'admin');
      expectStatus(await POST(null, `/auctions/${auction.id}/pass`, { payment: H.PAY_OK }), 401, 'UNAUTHENTICATED');
      expectStatus(await pass(u, NIL, H.PAY_OK), 404, 'NOT_FOUND');
      const r = ok(await pass(u, auction.id, H.PAY_OK), 'buy', 201).body;
      assert.deepEqual(Object.keys(r).sort(), ['auction', 'pass', 'server_time']);
      H.assertKeys(r.pass, ['id', 'auction_id', 'amount', 'created_at'], 'pass');
      assert.equal(r.pass.amount, 300);
      assert.equal(r.auction.has_pass, true);
      expectStatus(await pass(u, auction.id, H.PAY_OK), 409, 'ALREADY_HAS_PASS');
      expectStatus(await pass(u, auction.id, H.PAY_FAIL), 409, 'ALREADY_HAS_PASS', 'the duplicate is refused BEFORE charging (not a 402)');
      const a = ok(await GET(adminToken, `/admin/auctions/${auction.id}`)).body;
      assert.equal(a.passes.filter((p) => p.user.id === u.id).length, 1);
      assert.equal(a.auction.pass_count >= 1, true);
      assert.equal(a.auction.pass_revenue >= 300, true);
    });

    it('three parallel purchases by the same user create exactly ONE pass', T, async () => {
      const u = bidders[1];
      const rs = await Promise.all([pass(u, auction.id, H.PAY_OK), pass(u, auction.id, H.PAY_OK), pass(u, auction.id, H.PAY_OK)]);
      assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409], rs.map((r) => r.text.slice(0, 80)).join(' | '));
      for (const r of rs.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'ALREADY_HAS_PASS');
      const { data } = await H.admin().from('auction_passes').select('id').eq('auction_id', auction.id).eq('user_id', u.id);
      assert.equal(data.length, 1);
    });

    it('a free pass (amount 0) needs no payment block; an ended auction refuses passes', T, async () => {
      const f = await H.makeAuction(adminToken, { pass: 0 });
      const r = ok(await pass(bidders[2], f.auction.id), 'free pass', 201).body;
      assert.equal(r.pass.amount, 0);
      ok(await POST(adminToken, `/admin/auctions/${f.auction.id}/stop`));
      expectStatus(await pass(bidders[3], f.auction.id), 409, 'AUCTION_ENDED');
    });
  });

  describe('bidding rules and privacy', () => {
    let auction, lot, base;
    before(async () => {
      ({ auction, lots: [lot] } = await H.makeAuction(adminToken, { pass: 0, lots: [{ starting_bid: 1000, base_bid: 2000, min_increment: 100 }] }));
      await Promise.all(bidders.slice(0, 3).map((u) => pass(u, auction.id)));
    }, T);

    it('first bid >= starting bid; BID_TOO_LOW carries min_next_bid/current_bid; increments; ALREADY_LEADING; reserve flag', T, async () => {
      const [b1, b2] = bidders;
      const low = await bid(b1, lot.id, 999);
      expectStatus(low, 422, 'BID_TOO_LOW');
      assert.equal(low.body.error.details.min_next_bid, 1000);
      assert.equal(low.body.error.details.current_bid, null);
      const first = ok(await bid(b1, lot.id, 1000), 'first bid', 201).body;
      assert.deepEqual(Object.keys(first).sort(), ['bid', 'lot', 'server_time']);
      H.assertKeys(first.bid, SHAPES.bid, 'bid'); H.assertKeys(first.lot, SHAPES.lot, 'lot');
      assert.equal(first.bid.mine, true); assert.equal(first.lot.i_am_leading, true);
      assert.equal(first.lot.current_bid, 1000); assert.equal(first.lot.bid_count, 1);
      assert.equal(first.lot.min_next_bid, 1100);
      assert.equal(first.lot.reserve_met, false, 'reserve (2000) not met by 1000');
      assert.match(first.bid.bidder_label, /^Bidder [A-Z2-9]{5}$/);
      assert.equal(first.lot.current_bidder_label, first.bid.bidder_label);
      assert.equal(first.bid.bidder_label, ok(await GET(b1.token, '/auth/me')).body.profile.bidder_label);
      expectStatus(await bid(b1, lot.id, 1500), 409, 'ALREADY_LEADING');
      const tooLow = await bid(b2, lot.id, 1099);
      expectStatus(tooLow, 422, 'BID_TOO_LOW');
      assert.deepEqual([tooLow.body.error.details.min_next_bid, tooLow.body.error.details.current_bid], [1100, 1000]);
      expectStatus(await bid(b2, lot.id, 1000), 422, 'BID_TOO_LOW', 'equal to the current bid');
      const exact = ok(await bid(b2, lot.id, 1100), 'exact increment', 201).body;
      assert.equal(exact.lot.i_am_leading, true);
      assert.equal(ok(await GET(b1.token, `/lots/${lot.id}`)).body.lot.i_am_leading, false, 'outbid');
      const met = ok(await bid(b1, lot.id, 2000), 'reserve bid', 201).body;
      assert.equal(met.lot.reserve_met, true);
      ok(await bid(b2, lot.id, 2100), 'above the reserve', 201);
      assert.equal(ok(await GET(null, `/lots/${lot.id}`)).body.lot.reserve_met, true, 'reserve_met stays true');
    });

    it('amount validation, roles', T, async () => {
      const b3 = bidders[2];
      for (const a of [0, -5, 'abc', true, [5], null, {}, 1e12, 1500.123, '']) expectStatus(await bid(b3, lot.id, a), 422, 'VALIDATION', `amount ${JSON.stringify(a)}`);
      expectStatus(await POST(b3.token, `/lots/${lot.id}/bids`, {}), 422, 'VALIDATION');
      expectStatus(await bid({ token: null }, lot.id, 5000), 401, 'UNAUTHENTICATED');
      expectStatus(await bid({ token: adminToken }, lot.id, 5000), 403, 'FORBIDDEN', 'admin');
      expectStatus(await bid(b3, NIL, 5000), 404, 'NOT_FOUND');
      expectStatus(await bid(b3, 'nope', 5000), 422, 'VALIDATION');
      const noPass = await H.makeUser();
      expectStatus(await bid(noPass, lot.id, 9000), 403, 'NO_PASS');
    });

    it('GET /lots/:id: latest bids newest first, mine flags, public view; identities and the reserve never leak', T, async () => {
      const [b1, b2, b3] = bidders;
      const anon = ok(await GET(null, `/lots/${lot.id}`)).body;
      assert.deepEqual(Object.keys(anon).sort(), ['bids', 'lot', 'server_time']);
      assert.equal(anon.lot.i_am_leading, false);
      assert.ok(anon.bids.length >= 4);
      anon.bids.forEach((x) => { H.assertKeys(x, SHAPES.bid, 'bid'); assert.equal(x.mine, false); });
      const amounts = anon.bids.map((x) => x.amount);
      assert.deepEqual(amounts, [...amounts].sort((a, b) => b - a), 'newest (highest) first');
      const mine = ok(await GET(b1.token, `/lots/${lot.id}`)).body;
      assert.ok(mine.bids.some((x) => x.mine) && mine.bids.some((x) => !x.mine));
      const personal = [b1, b2, b3].map((u) => u.id);
      const adminLot = ok(await GET(adminToken, `/admin/auctions/${auction.id}`)).body;
      const reserveStr = '"base_bid"';
      for (const [label, r] of [['anon lot', anon], ['b1 lot', mine], ['b3 lot', ok(await GET(b3.token, `/lots/${lot.id}`)).body],
        ['auction', ok(await GET(b1.token, `/auctions/${auction.id}`)).body], ['list', ok(await GET(b1.token, '/auctions')).body], ['next', ok(await GET(b1.token, '/auctions/next')).body]]) {
        const text = JSON.stringify(r);
        for (const id of personal) assert.ok(!text.includes(id), `${label}: a bidder's user id appears in a public response`);
        for (const k of ['user_id', 'current_bidder_id', 'winner_id', 'bidder_id', 'base_bid', 'reserve', 'current_bidder', 'winner', 'email']) assert.ok(!H.allKeys(r).has(k), `${label}: key ${k} must not be public`);
        assert.ok(!text.includes(reserveStr));
      }
      assert.equal(adminLot.lots[0].base_bid, 2000, 'admins do see the reserve');
      assert.ok(adminLot.bids.every((x) => x.bidder?.email), 'admins see real bidder identities');
      expectStatus(await GET(b1.token, `/admin/auctions/${auction.id}`), 403, 'FORBIDDEN');
    });
  });

  describe('anti-sniping', () => {
    it('a bid inside the snipe window pushes the lot end out; a bid outside does not', T, async () => {
      const near = await H.makeAuction(adminToken, { pass: 0, endsInSec: 90, snipeWindow: 120, snipeExtension: 120 });
      const far = await H.makeAuction(adminToken, { pass: 0, endsInSec: 900, snipeWindow: 30, snipeExtension: 60 });
      const none = await H.makeAuction(adminToken, { pass: 0, endsInSec: 90, snipeWindow: 120, snipeExtension: 0 });
      const u = bidders[3];
      for (const x of [near, far, none]) ok(await pass(u, x.auction.id), 'pass', 201);
      const before = (x) => new Date(x.lots[0].ends_at).getTime();
      const r1 = ok(await bid(u, near.lots[0].id, 1000), 'near bid', 201).body.lot;
      assert.ok(new Date(r1.ends_at).getTime() >= before(near) + 20_000, `ends_at extended (was ${near.lots[0].ends_at}, now ${r1.ends_at})`);
      assert.ok(Math.abs(new Date(r1.ends_at).getTime() - (Date.now() + 120_000)) < 30_000, 'new end is about now + extension');
      const aNear = ok(await GET(null, `/auctions/${near.auction.id}`)).body.auction;
      assert.equal(new Date(aNear.ends_at).getTime(), new Date(r1.ends_at).getTime(), 'auction ends_at follows its last lot');
      const r2 = ok(await bid(u, far.lots[0].id, 1000), 'far bid', 201).body.lot;
      assert.equal(new Date(r2.ends_at).getTime(), before(far), 'outside the window: unchanged');
      const r3 = ok(await bid(u, none.lots[0].id, 1000), 'no extension configured', 201).body.lot;
      assert.equal(new Date(r3.ends_at).getTime(), before(none), 'extension 0 disables anti-sniping');
    });
  });

  describe('concurrency', () => {
    it('20 parallel bids from 5 bidders: the lot stays consistent and no bid below the minimum increment is accepted', T, async () => {
      const { auction, lots: [lot] } = await H.makeAuction(adminToken, { pass: 0, snipeWindow: 0, snipeExtension: 0, lots: [{ starting_bid: 1000, base_bid: 1000, min_increment: 100 }] });
      await Promise.all(bidders.map((u) => pass(u, auction.id)));
      const amounts = Array.from({ length: 20 }, (_, i) => 1000 + i * 100).sort(() => Math.random() - 0.5);
      const rs = await Promise.all(amounts.map((a, i) => bid(bidders[i % 5], lot.id, a).then((r) => ({ a, r }))));
      for (const { a, r } of rs) assert.ok([201, 422, 409].includes(r.status), `bid ${a} -> ${r.status} ${r.text.slice(0, 100)}`);
      for (const { a, r } of rs.filter((x) => x.r.status !== 201)) assert.ok(['BID_TOO_LOW', 'ALREADY_LEADING'].includes(r.body.error.code), `bid ${a}: ${r.text}`);
      const accepted = rs.filter((x) => x.r.status === 201);
      assert.ok(accepted.length >= 1, 'at least one bid wins');
      const detail = ok(await GET(adminToken, `/admin/auctions/${auction.id}`)).body;
      const stored = detail.bids.filter((b) => b.lot_id === lot.id).sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
      assert.equal(stored.length, accepted.length, 'one stored bid per accepted request');
      assert.deepEqual(stored.map((b) => b.amount).sort((x, y) => x - y), accepted.map((x) => x.a).sort((x, y) => x - y));
      stored.forEach((b, i) => assert.ok(b.amount >= (i === 0 ? 1000 : stored[i - 1].amount + 100), `bid ${b.amount} after ${stored[i - 1]?.amount}: below the minimum increment`));
      const final = ok(await GET(null, `/lots/${lot.id}`)).body.lot;
      assert.equal(final.current_bid, stored.at(-1).amount, 'current_bid is the last accepted bid');
      assert.equal(final.current_bid, Math.max(...accepted.map((x) => x.a)));
      assert.equal(final.bid_count, stored.length);
      assert.equal(final.current_bidder_label, ok(await GET(stored.at(-1).bidder.id === bidders[0].id ? bidders[0].token : bidders.find((u) => u.id === stored.at(-1).bidder.id).token, '/auth/me')).body.profile.bidder_label);
    });
  });

  describe('end of auction: settlement, winner deal thread, payment', () => {
    it('lots end by time; ended rule enforced; winner gets a deal thread; unsold lot has none; winner pays', T, async () => {
      const { auction, lots } = await H.makeAuction(adminToken, { pass: 0, snipeWindow: 0, snipeExtension: 0,
        lots: [{ starting_bid: 1000, base_bid: 2000, min_increment: 100 }, { starting_bid: 1000, base_bid: 5000, min_increment: 100 }] });
      const [w, l] = bidders;
      await Promise.all([w, l].map((u) => pass(u, auction.id)));
      ok(await bid(l, lots[0].id, 1500), 'loser bid on lot 1', 201);
      ok(await bid(w, lots[0].id, 2000), 'winning bid on lot 1', 201);
      ok(await bid(l, lots[1].id, 1200), 'reserve-not-met bid on lot 2', 201);
      await timeShift(auction.id, 4);
      const ended = await H.waitFor(async () => { const a = ok(await GET(null, `/auctions/${auction.id}`)).body; return a.auction.status === 'ended' ? a : null; }, { timeout: 60_000, interval: 1500, label: 'auction to end' });
      assert.deepEqual(ended.lots.map((x) => x.status), ['sold', 'unsold']);
      assert.equal(ended.lots[0].final_price, 2000);
      assert.equal(ended.lots[0].live_state, 'ended');
      assert.equal(ended.lots[1].final_price, null);
      expectStatus(await bid(l, lots[0].id, 9999), 409, 'LOT_ENDED', 'bid after the end');
      expectStatus(await bid(w, lots[1].id, 9999), 409, 'LOT_ENDED');
      expectStatus(await pass(bidders[4], auction.id), 409, 'AUCTION_ENDED');
      const threads = ok(await GET(w.token, '/offers?kind=auction&page_size=100')).body.items.filter((t) => t.subject.id === lots[0].id);
      assert.equal(threads.length, 1, 'winner has exactly one deal thread');
      const t = threads[0];
      H.assertKeys(t, SHAPES.thread, 'auction thread');
      assert.equal(t.kind, 'auction'); assert.equal(t.status, 'open'); assert.equal(t.agreed_price, 2000); assert.equal(t.my_role, 'buyer');
      assert.equal(t.seller.store_name, 'Chunky Dunky'); assert.equal(t.subject.type, 'lot');
      assert.equal(t.awaiting, null);
      assert.equal(ok(await GET(l.token, '/offers?kind=auction&page_size=100')).body.items.filter((x) => x.subject.id === lots[0].id || x.subject.id === lots[1].id).length, 0, 'the loser has no thread');
      expectStatus(await GET(l.token, `/offers/${t.id}`), 404, 'NOT_FOUND');
      assert.equal(ok(await GET(adminToken, `/offers/${t.id}`)).body.thread.id, t.id);
      const detail = ok(await GET(w.token, `/offers/${t.id}`)).body;
      assert.equal(detail.messages[0].kind, 'system'); assert.equal(detail.messages[0].sender_role, 'system'); assert.match(detail.messages[0].body, /won/i);
      // auction threads: chat yes, counter/accept no, pay
      ok(await POST(w.token, `/offers/${t.id}/messages`, { body: 'hello team' }), 'chat', 201);
      expectStatus(await POST(w.token, `/offers/${t.id}/counter`, { amount: 1500 }), 409, 'THREAD_NOT_NEGOTIABLE');
      expectStatus(await POST(w.token, `/offers/${t.id}/accept`), 409, 'THREAD_NOT_NEGOTIABLE');
      const payBody = (o = {}) => ({ shipping: H.SHIPPING, payment: H.PAY_OK, ...o });
      expectStatus(await POST(w.token, `/offers/${t.id}/pay`, payBody({ amount: 1999 })), 409, 'TOTAL_MISMATCH');
      const mm = await POST(w.token, `/offers/${t.id}/pay`, payBody({ amount: 1 }));
      assert.equal(mm.body.error.details.total, 2000);
      expectStatus(await POST(w.token, `/offers/${t.id}/pay`, payBody({ payment: H.PAY_FAIL })), 402, 'PAYMENT_FAILED');
      expectStatus(await POST(l.token, `/offers/${t.id}/pay`, payBody()), 404, 'NOT_FOUND', 'loser');
      expectStatus(await POST(adminToken, `/offers/${t.id}/pay`, payBody()), 403, 'FORBIDDEN', 'admin');
      expectStatus(await POST(w.token, `/offers/${t.id}/pay`, { shipping: { ...H.SHIPPING, pincode: '1' }, payment: H.PAY_OK }), 422, 'VALIDATION');
      const paid = ok(await POST(w.token, `/offers/${t.id}/pay`, payBody({ amount: 2000 })), 'pay', 201).body;
      assert.deepEqual(Object.keys(paid).sort(), ['messages', 'order', 'thread']);
      H.assertKeys(paid.order, SHAPES.order, 'pay order');
      assert.equal(paid.order.total, 2000);
      assert.equal(paid.order.items[0].lot_id, lots[0].id); assert.equal(paid.order.items[0].seller, null); assert.equal(paid.order.items[0].product_id, null);
      assert.equal(paid.thread.status, 'completed');
      assert.deepEqual(ok(await GET(w.token, `/orders/${paid.order.id}`)).body.order, paid.order, 'same Order shape from /orders/:id');
      expectStatus(await POST(w.token, `/offers/${t.id}/pay`, payBody()), 409, 'THREAD_CLOSED', 'double payment');
      const nonAuction = await H.dbProduct({ sellerId: S.id, name: `nap ${rand(2)}` });
      const pt = ok(await POST(w.token, `/products/${nonAuction.id}/offers`, { amount: 3000 }), 'product offer', 201).body.thread;
      expectStatus(await POST(w.token, `/offers/${pt.id}/pay`, payBody()), 409, 'NOT_AUCTION_DEAL');
      const summary = ok(await GET(adminToken, `/admin/auctions/${auction.id}`)).body;
      assert.equal(summary.lots[0].winner?.id, w.id);
    });

    it('admin stop settles at once: reserve met -> sold with a thread, linked product marked sold', T, async () => {
      const lp = await H.dbProduct({ sellerId: S.id, name: `stopprod ${rand(2)}`, price: 8000 });
      const { auction, lots } = await H.makeAuction(adminToken, { pass: 0, lots: [{ starting_bid: 1000, base_bid: 1000, min_increment: 100, product_id: lp.id }] });
      ok(await pass(bidders[2], auction.id), 'pass', 201);
      ok(await bid(bidders[2], lots[0].id, 1000), 'bid', 201);
      const stopped = ok(await POST(adminToken, `/admin/auctions/${auction.id}/stop`)).body;
      assert.deepEqual(stopped.result, { sold: 1, unsold: 0 });
      assert.equal((await H.admin().from('products').select('status').eq('id', lp.id).single()).data.status, 'sold');
      assert.equal(ok(await GET(bidders[2].token, '/offers?kind=auction&page_size=100')).body.items.some((x) => x.subject.id === lots[0].id), true);
      const audit = (await H.admin().from('audit_log').select('action').eq('entity_id', auction.id)).data.map((x) => x.action);
      assert.ok(audit.includes('auction.stop') && audit.includes('auction.settled'));
    });
  });
});
