// Flow 06 (checklist 8): live auction with two customers in two separate browser contexts. A throwaway auction that starts ~90 s
// after setup (created through the admin API, incidental setup). Bidding is locked before the pass and before the start; the pass is
// bought through the UI (a declined card first); live bid updates reach the other browser without reload; the minimum increment,
// leader-cannot-outbid-self, anti-sniping and ended-lot rules are enforced; the winner gets an "auction deal" thread and pays it.
// Never touches the seeded auction.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, testUser, sleep, rnd, ACCOUNTS, TEST_PREFIX, db, call, login, waitFor } = lib;
  const title = `${TEST_PREFIX} Live ${rnd()}`;
  const shortTitle = title.replace(TEST_PREFIX, '').trim();
  const c1u = await testUser(), c2u = await testUser();
  const adminTok = await login(ACCOUNTS.admin);
  const T0 = Date.now() + 90 * 1000;
  const END = T0 + 85 * 1000;
  const mk = await call(adminTok, 'POST', '/admin/auctions', { title, description: 'e2e live auction', starts_at: new Date(T0).toISOString(), ends_at: new Date(END).toISOString(), pass_token_amount: 500, snipe_window_seconds: 25, snipe_extension_seconds: 25 });
  if (mk.status !== 201) throw new Error('could not create the auction: ' + JSON.stringify(mk.body));
  const auctionId = mk.body.auction.id;
  const lotA = (await call(adminTok, 'POST', `/admin/auctions/${auctionId}/lots`, { title: `${TEST_PREFIX} Live Lot A ${rnd()}`, brand: 'ZZ Brand', images: ['assets/wear/p1.png'], starting_bid: 1000, base_bid: 1200, min_increment: 100 })).body.lot;
  const lotB = (await call(adminTok, 'POST', `/admin/auctions/${auctionId}/lots`, { title: `${TEST_PREFIX} Live Lot B ${rnd()}`, brand: 'ZZ Brand', images: ['assets/wear/p1.png'], starting_bid: 2000, base_bid: 3000, min_increment: 100 })).body.lot;
  const pub = await call(adminTok, 'POST', `/admin/auctions/${auctionId}/publish`);
  if (!lotA || !lotB || pub.status !== 200) throw new Error('auction setup failed: ' + JSON.stringify({ lotA, lotB, pub: pub.body }));
  const A = await actor(browser, 'customer-1'), B = await actor(browser, 'customer-2');
  const ap = A.page, bp = B.page;
  A.allow(/\/api\/auctions\/[^/]+\/pass/, 402);
  for (const x of [A, B]) { x.allow(/\/api\/lots\/[^/]+\/bids/, 422); x.allow(/\/api\/lots\/[^/]+\/bids/, 409); x.allow(/\/api\/lots\/[^/]+\/bids/, 403); x.allow(/\/api\/auctions\/[^/]+\/pass/, 409); }   // refusals the flow provokes on purpose
  const ws = { A: [], B: [] };
  ap.on('websocket', (w) => ws.A.push(w.url())); bp.on('websocket', (w) => ws.B.push(w.url()));
  const lotSel = (id) => `#auction .bauc-lot[data-lot="${id}"]`;
  const serverNow = async () => Date.parse((await call(null, 'GET', '/auctions/' + auctionId)).body.server_time);
  const apiLot = async (id) => (await call(null, 'GET', '/lots/' + id)).body.lot;
  const waitUntil = async (ms, what) => { await waitFor(async () => (await serverNow()) >= ms, { timeout: 200000, every: 700, what }); };
  /** make sure the featured auction on the home page is OUR throwaway one (another auction may be "next") */
  const openMine = async (a) => {
    await a.page.goto(store('#/auctions'));
    await a.page.waitForSelector('#auction .bauc-title', { timeout: 30000 });
    await sleep(800);
    const t = await a.page.locator('#auction .bauc-title').innerText();
    if (!t.toLowerCase().includes(shortTitle.toLowerCase())) {
      await a.page.locator('.bauc-ocard', { hasText: shortTitle }).locator('[data-bauc-act="feature"]').click();
      await a.page.waitForFunction((s) => { const e = document.querySelector('#auction .bauc-title'); return !!e && e.innerText.toLowerCase().includes(s.toLowerCase()); }, shortTitle, { timeout: 20000 });
    }
    await a.page.waitForSelector(lotSel(lotA.id));
  };
  const lotText = (page, id, part = '') => page.locator(lotSel(id) + part).innerText();
  try {
    await Promise.all([uiSignIn(A, c1u.email, c1u.password), uiSignIn(B, c2u.email, c2u.password)]);
    await Promise.all([openMine(A), openMine(B)]);

    await step('before the pass: no bid controls, API refuses a bid', async () => {
      const t = await lotText(ap, lotA.id);
      check('lot A shows its starting bid (1,000) and no bids yet', /1,000/.test(t) && /No bids yet/i.test(t), t.replace(/\n/g, ' '));
      check('no "Place a bid" button before the start', (await ap.locator('#auction [data-bauc-act="bid"]').count()) === 0);
      const e = await ap.evaluate((id) => BNL.post('/lots/' + id + '/bids', { amount: 1000 }).then(() => 'ok', (x) => x.code), lotA.id);
      check('API refuses a bid without a pass / before the start', ['NO_PASS', 'AUCTION_NOT_LIVE'].includes(e), e);
    });
    await step('declined card does not buy a pass; then both customers buy a pass through the UI', async () => {
      await ap.click('#auction .bauc-passbtn');
      await ap.waitForSelector('#baucCard');
      await sleep(300);
      await ap.fill('#baucCard', '4000 0000 0000 0002');
      await ap.click('.bauc-modal button[type=submit]');
      await ap.waitForFunction(() => { const e = document.querySelector('.bauc-modal [data-bm-err]'); return e && !e.hidden && e.innerText.length > 0; }, null, { timeout: 20000 });
      const msg = await ap.locator('.bauc-modal [data-bm-err]').innerText();
      check('a declined card shows a friendly message (no raw JSON / code)', /declin|card|payment/i.test(msg) && !/\{|PAYMENT_FAILED/.test(msg), msg);
      check('no pass was created by the declined payment', (await db().from('auction_passes').select('id', { count: 'exact', head: true }).eq('auction_id', auctionId).eq('user_id', c1u.id)).count === 0);
      await shot(A, '06-pass-modal');
      await ap.fill('#baucCard', '4242 4242 4242 4242');
      await ap.click('.bauc-modal button[type=submit]');
      await ap.waitForSelector('#auction .bauc-have', { timeout: 20000 });
      check('customer 1 now has a pass (chip shown)', /You have a pass/i.test(await ap.locator('#auction .bauc-have').innerText()));
      // customer 2: empty card field (accepted)
      await bp.click('#auction .bauc-passbtn'); await bp.waitForSelector('#baucCard'); await sleep(300);
      await bp.click('.bauc-modal button[type=submit]');
      await bp.waitForSelector('#auction .bauc-have', { timeout: 20000 });
      check('customer 2 now has a pass', true);
      const passes = (await db().from('auction_passes').select('user_id,amount').eq('auction_id', auctionId)).data;
      check('exactly two passes at 500 each were recorded', passes.length === 2 && passes.every((p) => Number(p.amount) === 500), JSON.stringify(passes));
      const dup = await ap.evaluate((id) => BNL.post('/auctions/' + id + '/pass', { payment: { method: 'simulated' } }).then(() => 'ok', (x) => x.code), auctionId);
      check('buying a second pass is refused (ALREADY_HAS_PASS)', dup === 'ALREADY_HAS_PASS', dup);
      B.allow(/\/auctions\/[^/]+\/pass/, 409); A.allow(/\/auctions\/[^/]+\/pass/, 409);
    });
    await step('with a pass but before the start, bidding is still locked', async () => {
      const now = await serverNow();
      if (now >= T0 - 2000) { check('test was fast enough to check the pre-start lock', false, 'the auction already started'); return; }
      check('lots say bidding opens soon, no bid button', /Bidding opens soon/i.test(await lotText(ap, lotA.id)) && (await ap.locator('#auction [data-bauc-act="bid"]').count()) === 0);
      const e = await ap.evaluate((id) => BNL.post('/lots/' + id + '/bids', { amount: 1000 }).then(() => 'ok', (x) => x.code), lotA.id);
      check('API refuses a bid before the start (AUCTION_NOT_LIVE)', e === 'AUCTION_NOT_LIVE', e);
      check('a Realtime websocket to Supabase is open in both browsers (live updates)', ws.A.some((u) => /realtime/.test(u)) && ws.B.some((u) => /realtime/.test(u)), JSON.stringify(ws));
    });

    await step('auction goes live: bids appear in the other browser without reload', async () => {
      await waitUntil(T0 + 500, 'auction start');
      await ap.evaluate(() => { window.__noReload = 1; }); await bp.evaluate(() => { window.__noReload = 1; });
      await ap.waitForSelector(`${lotSel(lotA.id)} [data-bauc-act="bid"]`, { timeout: 20000 });
      await bp.waitForSelector(`${lotSel(lotA.id)} [data-bauc-act="bid"]`, { timeout: 20000 });
      check('both browsers show "Place a bid" once the auction is live (no reload)', true);
      check('lot has a live countdown', (await lotText(ap, lotA.id)).match(/\d\d:\d\d:\d\d/) !== null);
      await ap.click(`${lotSel(lotA.id)} [data-bauc-act="bid"]`);
      await ap.waitForSelector('#baucBid');
      check('the bid dialog is prefilled with the minimum (1,000)', (await ap.inputValue('#baucBid')).replace(/\D/g, '') === '1000', await ap.inputValue('#baucBid'));
      await shot(A, '06-bid-modal');
      const t1 = Date.now();
      await ap.click('.bauc-modal button[type=submit]');
      await ap.waitForFunction((s) => /You are leading|leading/i.test(document.querySelector(s).innerText), lotSel(lotA.id), { timeout: 15000 });
      check('customer 1 sees "You are leading"', true);
      await bp.waitForFunction((s) => /1,000/.test(document.querySelector(s + ' [data-f="current"]').innerText), lotSel(lotA.id), { timeout: 15000 });
      const dt = Date.now() - t1;
      check(`customer 2 sees the new bid 1,000 within 8 s without reload (took ${dt} ms)`, dt < 8000, String(dt));
      check('customer 2 sees the bid as someone else\'s (not leading)', !/You are leading/i.test(await lotText(bp, lotA.id)));
      check('neither page was reloaded', (await ap.evaluate(() => window.__noReload)) === 1 && (await bp.evaluate(() => window.__noReload)) === 1);
      await shot(B, '06-live-bid-seen');
    });
    await step('minimum increment is enforced with a clear message; the next valid bid goes through', async () => {
      await bp.click(`${lotSel(lotA.id)} [data-bauc-act="bid"]`);
      await bp.waitForSelector('#baucBid');
      check('minimum next bid is shown as 1,100', /1,100/.test(await bp.locator('.bauc-modal [data-bf="min"]').innerText()));
      await bp.fill('#baucBid', '1050');
      await bp.click('.bauc-modal button[type=submit]');
      await bp.waitForFunction(() => { const e = document.querySelector('.bauc-modal [data-bm-err]'); return e && !e.hidden && e.innerText.length > 0; }, null, { timeout: 15000 });
      const msg = await bp.locator('.bauc-modal [data-bm-err]').innerText();
      check('a bid below the minimum increment is refused: message names ₹1,100', /1,100/.test(msg) && !/\{|BID_TOO_LOW/.test(msg), msg);
      check('the current bid is unchanged (1,000)', Number((await apiLot(lotA.id)).current_bid) === 1000);
      await shot(B, '06-bid-too-low');
      await bp.fill('#baucBid', '1,100');
      await bp.click('.bauc-modal button[type=submit]');
      await bp.waitForFunction((s) => /leading/i.test(document.querySelector(s).innerText), lotSel(lotA.id), { timeout: 15000 });
      await ap.waitForFunction((s) => /1,100/.test(document.querySelector(s + ' [data-f="current"]').innerText), lotSel(lotA.id), { timeout: 15000 });
      check('customer 1 sees customer 2\'s bid (1,100) live and is told they were outbid', /outbid/i.test(await lotText(ap, lotA.id)));
      check('bidder identities are pseudonymous in the bid list (no names / emails)', await (async () => {
        const r = await call(null, 'GET', '/lots/' + lotA.id);
        return r.body.bids.length === 2 && r.body.bids.every((b) => /^Bidder [A-Z0-9]{5}$/.test(b.bidder_label)) && !JSON.stringify(r.body).includes('zztest');
      })());
    });
    await step('the leader cannot outbid themselves', async () => {
      const e = await bp.evaluate((id) => BNL.post('/lots/' + id + '/bids', { amount: 1300 }).then(() => 'ok', (x) => x.code), lotA.id);
      check('API: ALREADY_LEADING for the current leader', e === 'ALREADY_LEADING', e);
      B.allow(/\/api\/lots\/[^/]+\/bids/, 409); A.allow(/\/api\/lots\/[^/]+\/bids/, 409);
      const btn = bp.locator(`${lotSel(lotA.id)} .bauc-lot-act button`);
      check('UI: the leader\'s button is the disabled "Highest bidder"', /Highest bidder/i.test(await btn.innerText()) && (await btn.isDisabled()));
      check('current bid is still 1,100', Number((await apiLot(lotA.id)).current_bid) === 1100);
    });
    await step('anti-sniping: a bid in the final window extends the lot and shows a notice', async () => {
      const before = await apiLot(lotA.id);
      const endsMs = Date.parse(before.ends_at);
      await waitUntil(endsMs - 20 * 1000, 'final window');
      await ap.click(`${lotSel(lotA.id)} [data-bauc-act="bid"]`);
      await ap.waitForSelector('#baucBid');
      await ap.fill('#baucBid', '1,200');
      await ap.click('.bauc-modal button[type=submit]');
      await ap.waitForSelector(`${lotSel(lotA.id)} .bauc-ext`, { timeout: 15000 });
      check('the "Time extended" notice is shown to the bidder', /Time extended/i.test(await lotText(ap, lotA.id, ' .bauc-ext')));
      const after = await apiLot(lotA.id);
      check('the lot\'s end time moved later', Date.parse(after.ends_at) > endsMs + 3000, `${before.ends_at} -> ${after.ends_at}`);
      check('reserve is now met (1,200 >= hidden reserve)', after.reserve_met === true);
      await shot(A, '06-extended', { focus: '#auction .bauc-feat' });
      await bp.waitForFunction((s) => /1,200/.test(document.querySelector(s + ' [data-f="current"]').innerText), lotSel(lotA.id), { timeout: 15000 });
      check('customer 2 sees the 1,200 bid and the later end time live', true);
    });
    let dealId = null;
    await step('after the end: result shown, bidding refused, winner gets a deal thread', async () => {
      await waitFor(async () => (await apiLot(lotA.id)).status === 'sold', { timeout: 120000, every: 1500, what: 'lot A sold' });
      await ap.waitForFunction((s) => /Sold/i.test(document.querySelector(s).innerText), lotSel(lotA.id), { timeout: 30000 });
      const ta = await lotText(ap, lotA.id);
      check('winner sees Sold for 1,200 and "You won"', /Sold for/i.test(ta) && /1,200/.test(ta) && /You won/i.test(ta), ta.replace(/\n/g, ' '));
      await bp.waitForFunction((s) => /Sold/i.test(document.querySelector(s).innerText), lotSel(lotA.id), { timeout: 30000 });
      check('the losing bidder sees the lot as Sold (not "You won")', !/You won/i.test(await lotText(bp, lotA.id)));
      await bp.waitForFunction((s) => /Unsold/i.test(document.querySelector(s).innerText), lotSel(lotB.id), { timeout: 30000 });
      check('lot B (no bids) shows Unsold', true);
      check('no "Place a bid" button remains on an ended auction', (await ap.locator('#auction [data-bauc-act="bid"]').count()) === 0 && (await bp.locator('#auction [data-bauc-act="bid"]').count()) === 0);
      const late = await bp.evaluate((id) => BNL.post('/lots/' + id + '/bids', { amount: 5000 }).then(() => 'ok', (x) => x.code), lotA.id);
      check('API refuses a bid on the ended lot', ['LOT_ENDED', 'AUCTION_ENDED', 'AUCTION_NOT_LIVE'].includes(late), late);
      B.allow(/\/api\/lots\/[^/]+\/bids/, 409);
      await shot(A, '06-ended', { focus: '#auction .bauc-feat' });
      const deals = (await call(c1u.token, 'GET', '/offers', { kind: 'auction' })).body.items;
      check('the winner has exactly one auction deal thread (agreed price 1,200)', deals.length === 1 && Number(deals[0].agreed_price ?? deals[0].list_price) === 1200, JSON.stringify(deals.map((d) => [d.kind, d.agreed_price, d.list_price, d.status])));
      dealId = deals[0] && deals[0].id;
      check('the losing bidder has no auction deal thread', (await call(c2u.token, 'GET', '/offers', { kind: 'auction' })).body.items.length === 0);
    });
    await step('winner finds the deal in My offers and pays it with the simulated payment', async () => {
      await ap.click(`${lotSel(lotA.id)} [data-bauc-act="deal"]`);
      await ap.waitForURL(new RegExp(`#/offers/${dealId}`), { timeout: 20000 });
      await ap.waitForSelector('[data-o="pay"]', { timeout: 20000 });
      const t = await ap.locator('main#app').innerText();
      check('deal thread shows "You won this lot" and the 1,200 price', /won this lot/i.test(t) && /1,200/.test(t), t.replace(/\n/g, ' ').slice(0, 300));
      await shot(A, '06-deal-thread');
      await ap.goto(store('#/offers')); await ap.waitForSelector('a[href*="#/offers/"]');
      check('My offers inbox lists it as an auction deal', /auction/i.test(await ap.locator('main#app').innerText()));
      await shot(A, '06-offers-inbox');
      await ap.goto(store(`#/offers/${dealId}`)); await ap.waitForSelector('[data-o="pay"]');
      await ap.click('[data-o="pay"]');
      await ap.waitForSelector('#payName');
      await sleep(200);
      await ap.click('.ofr-modal button[type=submit]');
      check('payment form validates the address', (await ap.locator('#payPhone-e').innerText()).length > 0);
      await ap.fill('#payPhone', '9876543210'); await ap.fill('#payL1', '9 Auction Lane'); await ap.fill('#payCity', 'Chennai'); await ap.fill('#payState', 'TN'); await ap.fill('#payPin', '600001');
      await ap.click('.ofr-modal button[type=submit]');
      await ap.waitForFunction(() => /Completed|Paid|order has been placed/i.test(document.querySelector('main#app').innerText), null, { timeout: 25000 });
      check('thread shows the deal as paid / completed', true);
      await ap.goto(store('#/orders')); await ap.waitForSelector('.order-card', { timeout: 20000 });
      const o = await ap.locator('main#app').innerText();
      check('the order appears in My orders with the lot and 1,200', /Live Lot A/i.test(o) && /1,200/.test(o), o.replace(/\n/g, ' ').slice(0, 200));
      await ap.locator('.order-card').first().click(); await ap.waitForSelector('.order-item');
      check('order says "Sold by Chunky Dunky"', /Sold by Chunky Dunky/i.test(await ap.locator('main#app').innerText()));
      await shot(A, '06-order');
      const l = await db().from('auction_lots').select('status,final_price').eq('id', lotA.id).single();
      check('lot is marked sold at 1,200', l.data.status === 'sold' && Number(l.data.final_price) === 1200, JSON.stringify(l.data));
      const again = await call(c1u.token, 'POST', `/offers/${dealId}/pay`, { shipping: { name: 'x', phone: '9876543210', line1: 'a', city: 'c', state: 's', pincode: '600001' }, payment: { method: 'simulated' } });
      check('paying the same deal twice is refused', again.status >= 400 && again.status < 500, String(again.status));
    });
    A.assertClean('customer 1'); B.assertClean('customer 2');
  } finally {
    await A.close(); await B.close();
  }
}
