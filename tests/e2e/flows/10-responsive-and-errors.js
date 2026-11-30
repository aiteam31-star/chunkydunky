// Flow 10: (a) at 375x812 every major view has no horizontal overflow (scrollWidth <= innerWidth) and its primary action is reachable
// (inside the viewport, not covered); (b) API failures (forced 500 and offline via page.route / setOffline) show friendly error states
// with a working retry instead of blank screens or raw JSON.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, dashSignIn, testUser, testProduct, sleep, rnd, ACCOUNTS, TEST_PREFIX, BASE, db, call, SEED } = lib;
  const buyer = await testUser();
  const pBuy = await testProduct({ seller: ACCOUNTS.seller2, price: 3100, name: `Resp Buy ${rnd()}` });
  const pOffer = await testProduct({ seller: ACCOUNTS.seller2, price: 9000, name: `Resp Offer ${rnd()}` });
  const pCart = await testProduct({ seller: ACCOUNTS.seller2, price: 2100, name: `Resp Cart ${rnd()}` });
  // incidental setup through the API: an order, an offer thread and a cart item for the signed-in views
  await call(buyer.token, 'POST', '/cart', { product_id: pBuy.id });
  const order = (await call(buyer.token, 'POST', '/checkout', { shipping: { name: 'Resp Buyer', phone: '9876543210', line1: '1 Road', city: 'Pune', state: 'MH', pincode: '411001' }, payment: { method: 'simulated' } })).body.order;
  const offer = (await call(buyer.token, 'POST', `/products/${pOffer.id}/offers`, { amount: 5000, message: 'responsive check' })).body;
  await call(buyer.token, 'POST', '/cart', { product_id: pCart.id });
  const threadId = offer.thread.id;

  const C = await actor(browser, 'customer-375'), S = await actor(browser, 'seller-375'), A = await actor(browser, 'admin-375');
  const overflowDetail = (p) => p.evaluate(() => {
    const iw = window.innerWidth, out = [];
    document.querySelectorAll('body *').forEach((e) => {
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.right > iw + 1 && getComputedStyle(e).position !== 'fixed') {
        // ignore content that is deliberately clipped/scrolled by an ancestor with overflow auto/hidden
        let a = e.parentElement, clipped = false;
        while (a && a !== document.body) { const o = getComputedStyle(a).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') { const ar = a.getBoundingClientRect(); if (ar.right <= iw + 1) { clipped = true; break; } } a = a.parentElement; }
        if (!clipped && out.length < 4) out.push(`${e.tagName.toLowerCase()}${e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : ''}(${Math.round(r.right)})`);
      }
    });
    return { sw: document.documentElement.scrollWidth, iw, bw: document.body.scrollWidth, off: out };
  });
  const noOverflow = async (a, label) => {
    const d = await overflowDetail(a.page);
    check(`375px: no horizontal overflow: ${label}`, d.sw <= d.iw && d.bw <= d.iw + 1, `scrollWidth=${d.sw} innerWidth=${d.iw} body=${d.bw} offenders=${d.off.join(', ')}`);
  };
  const reachable = async (a, sel, label) => {
    const p = a.page;
    const loc = p.locator(sel).first();
    try { await loc.waitFor({ state: 'visible', timeout: 15000 }); } catch { check(`375px: primary action reachable: ${label}`, false, `${sel} not visible`); return; }
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(250);
    const r = await loc.evaluate((e) => {
      const b = e.getBoundingClientRect(), iw = window.innerWidth, ih = window.innerHeight;
      const cx = Math.min(Math.max(b.left + b.width / 2, 1), iw - 1), cy = Math.min(Math.max(b.top + b.height / 2, 1), ih - 1);
      const top = document.elementFromPoint(cx, cy);
      return { inX: b.left >= -1 && b.right <= iw + 1, inY: b.bottom > 0 && b.top < ih, covered: !(top && (top === e || e.contains(top) || top.contains(e))), w: Math.round(b.width), h: Math.round(b.height), cover: top ? top.tagName + '.' + top.className : null };
    });
    check(`375px: primary action reachable: ${label}`, r.inX && r.inY && !r.covered && r.w >= 30 && r.h >= 24, JSON.stringify(r));
  };
  const goStore = async (a, hash, wait) => { await a.page.goto(store(hash)); if (wait) await a.page.waitForSelector(wait, { timeout: 30000 }); await sleep(900); };
  try {
    await uiSignIn(C, buyer.email, buyer.password);
    await C.page.setViewportSize({ width: 375, height: 812 });
    await Promise.all([dashSignIn(S, 'seller', ACCOUNTS.seller1), dashSignIn(A, 'admin', ACCOUNTS.admin)]);
    await S.page.setViewportSize({ width: 375, height: 812 }); await A.page.setViewportSize({ width: 375, height: 812 });

    // ---------------------------------------------------------------- (a) storefront views at 375
    await step('storefront views at 375x812', async () => {
      const p = C.page;
      await p.reload({ waitUntil: 'load' }); await p.waitForSelector('#grid .kcard', { timeout: 30000 }); await sleep(1200);
      await noOverflow(C, 'home'); await reachable(C, '[data-action="go-shop"]', 'home: Explore collection'); await shot(C, '10-home');
      await p.evaluate(() => document.querySelector('#shop').scrollIntoView({ behavior: 'instant' })); await sleep(400);
      await noOverflow(C, 'shop grid'); await reachable(C, '#grid .kcard .kplus', 'shop: add-to-bag button on a card'); await shot(C, '10-shop', { focus: '#shop' });
      await p.evaluate(() => document.querySelector('#collections') && document.querySelector('#collections').scrollIntoView({ behavior: 'instant' })); await sleep(400);
      await noOverflow(C, 'top collections'); await shot(C, '10-collections', { focus: '#collections' });
      await p.evaluate(() => document.querySelector('#auction').scrollIntoView({ behavior: 'instant' })); await sleep(1500);
      await noOverflow(C, 'auction section (home)'); await reachable(C, '#auction [data-bauc-act="pass"], #auction [data-bauc-act="bid"], #auction .bauc-passbtn', 'auctions: Reserve your pass / Place a bid'); await shot(C, '10-auction', { focus: '#auction' });
      await p.evaluate(() => document.querySelector('#sellers') && document.querySelector('#sellers').scrollIntoView({ behavior: 'instant' })); await sleep(400);
      await noOverflow(C, 'sellers section');
      await goStore(C, `#/product/${pCart.id}`, '#pdActions .btn');
      await noOverflow(C, 'product page'); await reachable(C, '#pdActions .btn', 'product: In your bag / Add to cart'); await reachable(C, '[data-action="negotiate"]', 'product: Negotiate / Talk to the seller'); await shot(C, '10-product');
      await goStore(C, `#/product/${pOffer.id}`, '#pdActions .btn');
      await reachable(C, '#pdActions [data-action="add-cart"]', 'product: Add to cart');
      await p.click('[data-action="negotiate"]'); await p.waitForSelector('.ofr-modal #ofrAmount, .ofr-modal [data-o="open-thread"]', { timeout: 15000 });
      await noOverflow(C, 'negotiate dialog'); await shot(C, '10-negotiate-dialog'); await p.keyboard.press('Escape');
      await p.click('[data-action="open-cart"]'); await p.waitForSelector('#cartDrawer.open'); await sleep(800);
      await noOverflow(C, 'cart drawer'); await reachable(C, '#cartDrawer [data-action="checkout"]', 'cart: Checkout'); await shot(C, '10-cart');
      await p.click('#cartDrawer [data-action="close-drawers"]');
      await goStore(C, '#/checkout', '#checkoutForm');
      await noOverflow(C, 'checkout'); await reachable(C, '#coSubmit', 'checkout: Pay'); await shot(C, '10-checkout');
      await goStore(C, '#/orders', '.order-card');
      await noOverflow(C, 'My orders'); await reachable(C, '.order-card', 'orders: an order card'); await shot(C, '10-orders');
      await goStore(C, `#/orders/${order.id}`, '.order-item');
      await noOverflow(C, 'order detail'); await shot(C, '10-order-detail');
      await goStore(C, '#/offers', 'a[href*="#/offers/"]');
      await noOverflow(C, 'offers inbox'); await reachable(C, 'a[href*="#/offers/"]', 'offers: a negotiation'); await shot(C, '10-offers');
      await goStore(C, `#/offers/${threadId}`, '.ofr-log .ofr-msg');
      await noOverflow(C, 'offer thread'); await reachable(C, '[data-part="send"]', 'thread: Send message'); await shot(C, '10-thread');
      await goStore(C, '#/auctions', '#auction .bauc-lot, #auction .bauc-empty');
      await noOverflow(C, '#/auctions view');
      await C.page.click('#profileBtn'); await sleep(400); await noOverflow(C, 'account menu open'); await shot(C, '10-account-menu'); await C.page.keyboard.press('Escape');
      await C.page.click('.burger'); await sleep(600); await noOverflow(C, 'mobile menu open'); await reachable(C, '#mobileMenu a[data-action="go-auction"]', 'mobile menu: Auctions link'); await shot(C, '10-mobile-menu'); await C.page.click('#mobileMenu .close');
      await goStore(C, '#/store/sneaker-syndicate', '.store-hero');
      await noOverflow(C, 'store page'); await shot(C, '10-store');
      await goStore(C, '#/students', null); await noOverflow(C, 'students market');
    });
    await step('flex pages at 375x812', async () => {
      const p = C.page;
      await p.goto(`${BASE}/flex/`); await p.waitForSelector('.fw-card:not(.is-skel)', { timeout: 30000 }); await sleep(900);
      await noOverflow(C, 'flex feed'); await reachable(C, '.fw-want', 'flex feed: I want this'); await shot(C, '10-flex-feed');
      await p.goto(`${BASE}/flex/?u=sneakersyndicate`); await p.waitForSelector('.fw-card:not(.is-skel)', { timeout: 30000 }); await sleep(600);
      await noOverflow(C, 'flex profile'); await reachable(C, '#fwFollow', 'flex profile: Follow'); await shot(C, '10-flex-profile');
      await p.click('.fw-want'); await p.waitForSelector('#fwQuoteForm'); await noOverflow(C, 'flex quote dialog'); await reachable(C, '#fwQSubmit', 'flex quote: Send quote'); await shot(C, '10-flex-quote'); await p.keyboard.press('Escape');
      await p.goto(`${BASE}/flex/?me=1`); await sleep(2000); await noOverflow(C, 'flex "my wall" manager'); await shot(C, '10-flex-me');
    });
    await step('seller and admin dashboards at 375x812', async () => {
      const sp = S.page, ap = A.page;
      for (const [hash, label, prim] of [['/overview', 'seller overview', 'a.btn-primary'], ['/products', 'seller products', 'a[href="#/products/new"]'], ['/products/new', 'seller new product form', '#pf-save'], ['/orders', 'seller orders', null], ['/offers', 'seller offers', null], ['/store', 'seller store profile', null], ['/flex', 'seller flex page', null]]) {
        await sp.goto(`${BASE}/seller/#${hash}`); await sp.waitForSelector('main#dMain', { timeout: 20000 }); await sleep(1800);
        await noOverflow(S, label); if (prim) await reachable(S, prim, `${label}: primary action`); await shot(S, '10-' + label.replace(/\W+/g, '-'));
      }
      await sp.goto(`${BASE}/seller/#/offers`); await sp.waitForSelector('a.trow', { timeout: 20000 });
      await sp.locator('a.trow').first().click(); await sp.waitForSelector('#thr-root', { timeout: 15000 }); await sleep(800);
      await noOverflow(S, 'seller offer thread'); await shot(S, '10-seller-thread');
      check('375px: seller dashboard navigation is reachable', (await sp.locator('.dash-nav a').count()) >= 5 && await sp.locator('.dash-nav a').first().isVisible());
      for (const [hash, label, prim] of [['/overview', 'admin overview', null], ['/sellers', 'admin sellers', null], ['/products', 'admin products', '#pSearch button'], ['/auctions', 'admin auctions', '#aNewBtn'], ['/orders', 'admin orders', null], ['/offers', 'admin offers', null], ['/users', 'admin users', null], ['/flex', 'admin flex', null], ['/audit', 'admin audit log', '#auRefresh']]) {
        await ap.goto(`${BASE}/admin/#${hash}`); await ap.waitForSelector('main#dMain', { timeout: 20000 }); await sleep(2000);
        await noOverflow(A, label); if (prim) await reachable(A, prim, `${label}: primary action`); await shot(A, '10-' + label.replace(/\W+/g, '-'));
      }
      await ap.goto(`${BASE}/admin/#/auctions`); await ap.waitForSelector('#aNewBtn'); await sleep(1500); await ap.click('#aNewBtn'); await ap.waitForSelector('#aNew'); await sleep(500);
      await noOverflow(A, 'admin new-auction dialog'); await shot(A, '10-admin-new-auction'); await ap.keyboard.press('Escape');
      await ap.goto(`${BASE}/admin/#/auctions/${SEED.auction}`); await ap.waitForSelector('#aHead h1', { timeout: 20000 }); await sleep(1200);
      await noOverflow(A, 'admin auction detail (seeded, read only)'); await shot(A, '10-admin-auction-detail');
    });
    for (const a of [C, S, A]) a.assertClean(a.label + ' layout views');

    // ---------------------------------------------------------------- (b) API failures
    const E = await actor(browser, 'errors');
    const p = E.page;
    E.allowedConsole = [/./];                                  // the app logs caught failures with console.error: expected here, we only fail on uncaught page errors
    E.allow(/\/api\//, 500); E.allow(/\/api\//, 0); E.allow(/\/api\//, 503);
    const boom = (re) => p.route(re, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Something went wrong on our side' } }) }));
    const friendly = async (label, { retry = /try again|retry/i, text = null } = {}) => {
      await sleep(1500);
      const t = (await p.locator('body').innerText());
      const main = t.length;
      check(`error state: ${label}: friendly message, no raw JSON, stack or internal text`, /couldn.?t|could not|can.?t reach|went wrong|try again|unavailable/i.test(t) && !/\{\s*"error"|INTERNAL|undefined|\[object/i.test(t), t.replace(/\n/g, ' ').slice(0, 400));
      check(`error state: ${label}: not a blank screen`, main > 200);
      const btn = p.getByRole('button', { name: retry }).or(p.getByRole('link', { name: retry })).first();
      check(`error state: ${label}: a retry control is offered`, await btn.isVisible().catch(() => false));
      return btn;
    };
    await step('forced 500s and offline show friendly states with working retry', async () => {
      // --- home / catalogue
      await boom(/\/api\/products(\?|$)/);
      await p.goto(store()); const b1 = await friendly('home (products 500)');
      await p.unroute(/\/api\/products(\?|$)/);
      await b1.click(); await p.waitForSelector('#grid .kcard', { timeout: 30000 });
      check('error state: home recovers after Try again', true);
      await shot(E, '10-error-home');
      // --- product page
      await boom(new RegExp(`/api/products/${pCart.id}`));
      await p.goto(store(`#/product/${pCart.id}`)); await p.reload(); const b2 = await friendly('product page (product 500)');
      await p.unroute(new RegExp(`/api/products/${pCart.id}`)); await b2.click(); await p.waitForSelector('#pdActions .btn', { timeout: 20000 });
      check('error state: product page recovers after Try again', true);
      // --- auctions section
      await boom(/\/api\/auctions/);
      await p.goto(store('#/auctions')); await p.reload(); await p.waitForSelector('#auction', { timeout: 30000 });
      const b3 = await friendly('auction section (auctions 500)');
      await p.unroute(/\/api\/auctions/); await b3.click(); await p.waitForSelector('#auction .bauc-title, #auction .bauc-empty', { timeout: 20000 });
      check('error state: auctions recover after Try again', !/Could not load/i.test(await p.locator('#auction').innerText()));
      // --- signed-in views: orders and offers (sign in first, online)
      await uiSignIn(E, buyer.email, buyer.password);
      await boom(/\/api\/orders/);
      await p.goto(store('#/orders')); await p.reload(); const b4 = await friendly('My orders (orders 500)');
      await p.unroute(/\/api\/orders/); await b4.click(); await p.waitForSelector('.order-card', { timeout: 20000 });
      check('error state: My orders recovers after Try again', true);
      await boom(/\/api\/offers/);
      await p.goto(store('#/offers')); await p.reload(); const b5 = await friendly('My offers (offers 500)');
      await p.unroute(/\/api\/offers/); await b5.click(); await p.waitForSelector('a[href*="#/offers/"]', { timeout: 20000 });
      check('error state: My offers recovers after Try again', true);
      await shot(E, '10-error-offers');
      // --- offline
      await p.goto(store('#/')); await p.waitForSelector('#grid .kcard');
      await E.ctx.setOffline(true);
      await p.evaluate(() => { location.hash = '#/orders'; });
      const b6 = await friendly('My orders (offline)');
      await shot(E, '10-error-offline');
      await E.ctx.setOffline(false); await b6.click(); await p.waitForSelector('.order-card', { timeout: 25000 });
      check('error state: recovers when the connection returns', true);
      // --- checkout: server error while paying keeps the form + shows a message
      await p.goto(store('#/checkout')); await p.waitForSelector('#checkoutForm');
      await p.fill('#coPhone', '9876543210'); await p.fill('#coLine1', '1 Road'); await p.fill('#coCity', 'Pune'); await p.fill('#coState', 'MH'); await p.fill('#coPin', '411001');
      await boom(/\/api\/checkout/);
      await p.click('#coSubmit'); await p.waitForFunction(() => /something went wrong|try again/i.test(document.querySelector('#coErr').innerText), null, { timeout: 15000 });
      const ce = await p.locator('#coErr').innerText();
      check('error state: checkout 500 shows a friendly message and keeps the form', !/INTERNAL|exploded|\{/.test(ce) && (await p.locator('#coSubmit').isEnabled()) && (await p.inputValue('#coLine1')) === '1 Road', ce);
      await p.unroute(/\/api\/checkout/);
      // --- negotiate dialog with the offers API down
      await p.goto(store(`#/product/${pCart.id}`)); await p.waitForSelector('[data-action="negotiate"]');
    });
    await step('forced 500s in flex and the dashboards', async () => {
      await boom(/\/api\/flex/);
      await p.goto(`${BASE}/flex/`); const b1 = await friendly('flex feed (flex 500)');
      await p.unroute(/\/api\/flex/); await b1.click(); await p.waitForSelector('.fw-card:not(.is-skel)', { timeout: 25000 });
      check('error state: flex feed recovers after Try again', true);
      await boom(/\/api\/flex\/sneakersyndicate/);
      await p.goto(`${BASE}/flex/?u=sneakersyndicate`); const b2 = await friendly('flex profile (500)');
      await p.unroute(/\/api\/flex\/sneakersyndicate/); await b2.click(); await p.waitForSelector('.fw-pf-name', { timeout: 20000 });
      check('error state: flex profile recovers after Try again', true);
      const SP = S.page; S.allowedConsole = [/./]; S.allow(/\/api\//, 500);
      await SP.route(/\/api\/seller\/stats/, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"Boom"}}' }));
      await SP.goto(`${BASE}/seller/#/products`); await SP.goto(`${BASE}/seller/#/overview`); await SP.reload(); await SP.waitForSelector('#dRetry', { timeout: 20000 });
      const st = await SP.locator('main#dMain').innerText();
      check('error state: seller dashboard shows "Could not load this page" with Try again, no raw JSON', /Could not load/i.test(st) && !/\{\s*"error"|INTERNAL/.test(st), st.slice(0, 200));
      await SP.unroute(/\/api\/seller\/stats/); await SP.click('#dRetry'); await SP.waitForSelector('main#dMain .stat, main#dMain .stats, main#dMain .card', { timeout: 20000 });
      check('error state: seller dashboard recovers after Try again', !(await SP.locator('#dRetry').count()));
      const AP = A.page; A.allowedConsole = [/./]; A.allow(/\/api\//, 500);
      await AP.route(/\/api\/admin\/stats/, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"Boom"}}' }));
      await AP.goto(`${BASE}/admin/#/users`); await AP.goto(`${BASE}/admin/#/overview`); await AP.reload(); await AP.waitForSelector('#dRetry, .error-text', { timeout: 20000 });
      const at = await AP.locator('main#dMain').innerText();
      check('error state: admin dashboard shows a friendly error, no raw JSON', /Could not|try again|went wrong/i.test(at) && !/\{\s*"error"|INTERNAL/.test(at), at.slice(0, 200));
      await shot(A, '10-error-admin');
      await AP.unroute(/\/api\/admin\/stats/);
    });
    check('no uncaught page errors while APIs failed', !E.problems.some((x) => /^pageerror/.test(x)) && !S.problems.some((x) => /^pageerror/.test(x)) && !A.problems.some((x) => /^pageerror/.test(x)), [...E.problems, ...S.problems, ...A.problems].filter((x) => /^pageerror/.test(x)).join(' | '));
    await E.close();
  } finally {
    for (const a of [C, S, A]) await a.close();
  }
}
