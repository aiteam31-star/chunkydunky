// Flow 03 (checklist 5): Negotiate opens an offer thread; the seller answers in the SELLER DASHBOARD (counter), the customer
// accepts, the accepted price shows a countdown + "Add to cart at <price>", cart and checkout use the negotiated price and the
// order stores it; a second thread is declined and shows closed on both sides; validation messages; seeded threads untouched.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, dashSignIn, testProduct, testUser, sleep, rnd, ACCOUNTS, SEED, db, BASE, waitFor } = lib;
  const p1 = await testProduct({ seller: ACCOUNTS.seller1, price: 10000, name: `Nego One ${rnd()}`, category: 'sneakers' });
  const p2 = await testProduct({ seller: ACCOUNTS.seller1, price: 8000, name: `Nego Two ${rnd()}`, category: 'accessories' });
  const user = await testUser();

  const seedState = async () => {
    const th = await db().from('offer_threads').select('id,status,agreed_price,last_offer_amount').in('id', [SEED.threadCustomer1Flyknit, SEED.threadCustomer2Shirt]).order('id');
    const ms = await db().from('offer_messages').select('id', { count: 'exact', head: true }).in('thread_id', [SEED.threadCustomer1Flyknit, SEED.threadCustomer2Shirt]);
    return JSON.stringify({ th: th.data, n: ms.count });
  };
  const seedBefore = await seedState();

  const buyer = await actor(browser, 'buyer');
  const seller = await actor(browser, 'seller1');
  buyer.allow(/\/api\/products\/[^/]+\/offers/, 409);
  const bp = buyer.page, sp = seller.page;
  let t1 = null, t2 = null;
  try {
    await uiSignIn(buyer, user.email, user.password);
    check('seller1 signs in through the seller dashboard form', await dashSignIn(seller, 'seller', ACCOUNTS.seller1));
    await sp.waitForSelector('.dash-nav');

    // -------------------------------------------------------------- offer validation + sending
    await step('Negotiate dialog validates the offer', async () => {
      await bp.goto(store(`#/product/${p1.id}`));
      await bp.waitForSelector('[data-action="negotiate"]');
      await bp.click('[data-action="negotiate"]');
      await bp.waitForSelector('#ofrAmount');
      const err = () => bp.locator('[data-o-err]').innerText();
      await bp.fill('#ofrAmount', ''); await bp.click('.ofr-modal button[type=submit]');
      check('empty offer asks for a number', /number/i.test(await err()), await err());
      await bp.fill('#ofrAmount', '1500'); await bp.click('.ofr-modal button[type=submit]');
      let e = await err();
      check('offer below 20% shows the minimum (2,000)', /2,000/.test(e) && /lowest|least|minimum/i.test(e), e);
      await bp.fill('#ofrAmount', '12000'); await bp.click('.ofr-modal button[type=submit]');
      e = await err();
      check('offer above the list price shows the list price (10,000)', /10,000/.test(e), e);
      await shot(buyer, '03-negotiate-error');
      await bp.fill('#ofrAmount', '6,000');
      await bp.fill('#ofrMsg', 'Is the box included? Cash today.');
      await bp.click('.ofr-modal button[type=submit]');
      await bp.waitForURL(/#\/offers\/[0-9a-f-]{36}/, { timeout: 20000 });
      t1 = bp.url().match(/offers\/([0-9a-f-]{36})/)[1];
      await bp.waitForSelector('.ofr-log .ofr-msg', { timeout: 15000 });
      const txt = await bp.locator('main#app').innerText();
      check('offer thread shows my 6,000 offer and the message', /6,000/.test(txt) && /box included/i.test(txt));
      check('thread says it is waiting for the seller', /Waiting for/i.test(txt));
      check('Accept/Counter are locked while it is the seller\'s turn', await bp.locator('[data-part="accept"]').isDisabled());
      await shot(buyer, '03-thread-buyer-offer');
      const dup = await bp.evaluate(async (id) => { try { await BNL.post('/products/' + id + '/offers', { amount: 5000 }); return 'ok'; } catch (e) { return e.code; } }, p1.id);
      check('a second offer on the same piece is refused (OFFER_EXISTS)', dup === 'OFFER_EXISTS', dup);
    });

    // -------------------------------------------------------------- seller counters in the dashboard
    await step('seller counters in the dashboard Offers page', async () => {
      await sp.goto(`${BASE}/seller/#/offers`);
      await sp.waitForSelector('a.trow', { timeout: 20000 });
      const row = sp.locator('a.trow', { hasText: p1.name.replace(/^ZZ TEST QAE: /, '') }).first();
      await row.waitFor({ timeout: 20000 });
      check('the new offer is listed in the seller Offers inbox with the buyer\'s 6,000 offer', /6,000/.test(await row.innerText()) && (await row.isVisible()), await row.innerText());
      await shot(seller, '03-seller-offers');
      await row.click();
      await sp.waitForSelector('#btn-counter');
      check('seller sees "Your move" and the 6,000 offer', /Your move/i.test(await sp.locator('#thr-info').innerText()) && /6,000/.test(await sp.locator('#thr-root').innerText()));
      await sp.fill('#cnt-amt', '1000'); await sp.click('#btn-counter');
      check('seller counter below 20% is refused with a message', /at least/i.test(await sp.locator('#cnt-err').innerText()), await sp.locator('#cnt-err').innerText());
      await sp.fill('#cnt-amt', '15000'); await sp.click('#btn-counter');
      check('seller counter above list price is refused with a message', /higher than/i.test(await sp.locator('#cnt-err').innerText()));
      await sp.fill('#cnt-amt', '8,000'); await sp.fill('#cnt-note', 'Best I can do, includes the box.');
      await sp.click('#btn-counter');
      await sp.waitForFunction(() => /Waiting for the buyer/i.test(document.querySelector('#thr-info').innerText), null, { timeout: 15000 });
      check('seller thread now waits for the buyer; counter shown', /8,000/.test(await sp.locator('#thr-log').innerText()));
      await shot(seller, '03-seller-thread');
    });

    // -------------------------------------------------------------- buyer accepts, price locked, cart + checkout
    await step('buyer sees the counter within a few seconds and accepts', async () => {
      await bp.waitForFunction(() => /counter-offer/i.test(document.querySelector('.ofr-log').innerText), null, { timeout: 20000 });
      await bp.waitForFunction(() => !document.querySelector('[data-part="accept"]').disabled, null, { timeout: 10000 });
      check('buyer sees "Accept at 8,000"', /Accept at ₹8,000/i.test(await bp.locator('[data-part="accept"]').innerText()));
      await shot(buyer, '03-thread-buyer-counter');
      await bp.click('[data-part="accept"]');
      await bp.waitForSelector('.ofr-deal .ofr-cd', { timeout: 15000 });
      const deal = await bp.locator('.ofr-deal').innerText();
      check('accepted price (8,000) is shown as locked', /8,000/.test(deal) && /locked/i.test(deal), deal.replace(/\n/g, ' '));
      const h1 = await bp.locator('[data-u="h"]').innerText(); const m1 = await bp.locator('[data-u="m"]').innerText();
      check('a 48h countdown is shown (hours > 40)', Number(h1) >= 40 && Number(h1) <= 48, `${h1}:${m1}`);
      const s1 = await bp.locator('[data-u="s"]').innerText(); await sleep(2200); const s2 = await bp.locator('[data-u="s"]').innerText();
      check('the countdown ticks', s1 !== s2, `${s1} -> ${s2}`);
      check('button "Add to cart at ₹8,000" is offered', /Add to cart at ₹8,000/i.test(await bp.locator('[data-part="addcart"]').innerText()));
      await shot(buyer, '03-thread-accepted');
    });
    await step('seller side shows accepted', async () => {
      await sp.waitForFunction(() => /Deal agreed at/i.test(document.querySelector('#thr-info').innerText), null, { timeout: 20000 });
      check('seller thread: Deal agreed at 8,000 with a countdown', /8,000/.test(await sp.locator('#thr-info').innerText()) && /left/.test(await sp.locator('#thr-info').innerText()));
    });
    await step('accepted price flows into the cart and checkout', async () => {
      await bp.click('[data-part="addcart"]');
      await bp.waitForSelector('.ofr-ok', { timeout: 15000 });
      await bp.waitForFunction(() => { const c = document.querySelector('#cartCount'); return c && !c.hidden && c.innerText.trim() === '1'; }, null, { timeout: 15000 });
      await bp.click('[data-action="open-cart"]'); await bp.waitForSelector('#cartDrawer.open');
      const cart = await bp.locator('#cartDrawer').innerText();
      check('cart drawer line and total use 8,000 (not the 10,000 list price)', /8,000/.test(cart) && !/Total\s*₹10,000/.test(cart.replace(/\n/g, ' ')), cart.replace(/\n/g, ' ').slice(0, 300));
      check('cart line is marked as a negotiated price', /negotiat|deal/i.test(cart), cart.slice(0, 200));
      await shot(buyer, '03-cart-negotiated');
      await bp.click('#cartDrawer [data-action="checkout"]'); await bp.waitForSelector('#checkoutForm');
      const co = await bp.locator('.co-sum').innerText();
      check('checkout summary total is 8,000 and says Negotiated', /8,000/.test(co) && /Negotiated/i.test(co) && !/10,000/.test(co), co.replace(/\n/g, ' '));
      check('Pay button says 8,000', /Pay ₹8,000/i.test(await bp.locator('#coSubmit').innerText()));
      await bp.fill('#coPhone', '9876543210'); await bp.fill('#coLine1', '1 Deal Road'); await bp.fill('#coCity', 'Pune'); await bp.fill('#coState', 'MH'); await bp.fill('#coPin', '411001');
      await bp.click('#coSubmit');
      await bp.waitForURL(/#\/orders\/[0-9a-f-]{36}/, { timeout: 30000 });
      await bp.waitForSelector('.order-item');
      const o = await bp.locator('main#app').innerText();
      check('order is charged 8,000 and flagged as a negotiated price', /8,000/.test(o) && /Negotiated price/i.test(o) && !/10,000/.test(o));
      const th = await db().from('offer_threads').select('status').eq('id', t1).single();
      check('the thread is completed after purchase', th.data && th.data.status === 'completed', JSON.stringify(th.data));
    });

    // -------------------------------------------------------------- second thread: declined by the seller
    await step('second negotiation is declined by the seller and shows closed on both sides', async () => {
      await bp.goto(store(`#/product/${p2.id}`)); await bp.waitForSelector('[data-action="negotiate"]');
      await bp.click('[data-action="negotiate"]'); await bp.waitForSelector('#ofrAmount');
      await bp.click('.ofr-qbtn >> nth=0');
      await bp.click('.ofr-modal button[type=submit]');
      await bp.waitForURL(/#\/offers\/[0-9a-f-]{36}/, { timeout: 20000 });
      t2 = bp.url().match(/offers\/([0-9a-f-]{36})/)[1];
      await bp.waitForSelector('.ofr-log .ofr-msg');
      await sp.goto(`${BASE}/seller/#/offers/${t2}`);
      await sp.waitForSelector('#btn-decline', { timeout: 20000 });
      await sp.click('#btn-decline');
      await sp.waitForSelector('.dmodal');
      await sp.fill('.dmodal textarea', 'Sorry, already promised to someone.');
      await sp.click('.dmodal button.btn-primary');
      await sp.waitForFunction(() => /Declined/i.test(document.querySelector('#thr-info').innerText), null, { timeout: 15000 });
      check('seller side shows Declined and the chat is closed', /closed/i.test(await sp.locator('#thr-chat').innerText()));
      await shot(seller, '03-seller-declined');
      await bp.waitForFunction(() => /Closed/i.test(document.querySelector('.ofr-deal') ? document.querySelector('.ofr-deal').innerText : ''), null, { timeout: 20000 });
      const bt = await bp.locator('main#app').innerText();
      check('buyer side shows the thread closed with the decline reason', /Closed/i.test(bt) && /already promised/i.test(bt), bt.replace(/\n/g, ' ').slice(0, 200));
      check('buyer can no longer send messages on the closed thread', await bp.locator('[data-part="msg"]').isDisabled());
      await shot(buyer, '03-thread-declined');
      await bp.goto(store('#/offers')); await bp.waitForSelector('a[href*="#/offers/"]');
      const inbox = await bp.locator('main#app').innerText();
      check('buyer inbox lists both negotiations', (await bp.locator('a[href*="#/offers/"]').count()) >= 2, inbox.slice(0, 200));
      await shot(buyer, '03-inbox-buyer');
    });
    await step('seeded offer threads are untouched', async () => {
      check('seeded threads (status, prices, message count) unchanged', (await seedState()) === seedBefore);
    });
    buyer.assertClean('buyer'); seller.assertClean('seller');
  } finally {
    await buyer.close(); await seller.close();
  }
}
