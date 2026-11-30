// Flow 01 (checklist 1, 4): register through the UI, browse/filter/search, product page, guest cart merged on sign-in,
// declined card keeps the cart, successful simulated checkout, order visible, sign-out/sign-in keeps the order.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, uiSignOut, dashSignIn, testProduct, testUser, sleep, rnd, TEST_PREFIX, ACCOUNTS, overflow, BASE, call } = lib;
  const pA = await testProduct({ seller: ACCOUNTS.seller2, price: 4100, name: `Journey A ${rnd()}`, category: 'sneakers' });
  const pB = await testProduct({ seller: ACCOUNTS.seller2, price: 2300, name: `Journey B ${rnd()}`, category: 'accessories' });
  const email = `zztest-qae-${rnd()}${rnd()}@bootnloot.demo`;
  const password = 'Journey#' + rnd();
  const name = `${TEST_PREFIX} Journey Buyer`;
  const a = await actor(browser, 'customer');
  const page = a.page;
  try {
    // ---------------------------------------------------------------- guest: browse, filter, search
    await step('home page loads with products and no errors', async () => {
      await page.goto(store());
      await page.waitForSelector('#grid .kcard', { timeout: 30000 });
      check('home renders the hero and the product grid', (await page.locator('#grid .kcard').count()) > 5);
      check('Top collections section is on the home page', (await page.locator('#collections, [id*=collection]').count()) > 0);
      await shot(a, '01-home');
    });
    await step('category chip + sort + brand filters change the grid', async () => {
      const count = async () => (await page.locator('#resultCount').innerText()).trim();
      const all = await count();
      await page.click('#catChips [data-cat="sneakers"]');
      await sleep(400);
      const sn = await count();
      check('filtering by Sneakers changes the result count', sn !== all, `${all} -> ${sn}`);
      const cards = await page.locator('#grid .kcard h3').allInnerTexts();
      check('sneakers grid is not empty', cards.length > 0);
      await page.selectOption('select[data-filter="sort"]', 'plh');
      await sleep(400);
      const prices = (await page.locator('#grid .kcard .kprice strong').allInnerTexts()).map((t) => Number(t.replace(/[^\d.]/g, '')));
      check('sort price low to high is ascending', prices.length > 1 && prices.every((p, i) => i === 0 || p >= prices[i - 1]), prices.slice(0, 10).join(','));
      const brandOpts = await page.locator('select[data-filter="brand"] option').allInnerTexts();
      check('brand filter lists brands', brandOpts.length > 3);
      const firstBrand = ((await page.locator('#grid .kcard small').first().textContent()) || '').trim();
      await page.selectOption('select[data-filter="brand"]', firstBrand);
      await sleep(400);
      const brandCards = await page.locator('#grid .kcard small').allTextContents();
      check('brand filter narrows the grid to that brand', brandCards.length > 0 && brandCards.every((b) => b.trim() === firstBrand), `${firstBrand}: ${brandCards.join(',')}`);
      await page.click('#catChips [data-cat=""]');
      await page.selectOption('select[data-filter="brand"]', '');
      await page.selectOption('select[data-filter="sort"]', 'featured');
    });
    await step('search finds the throwaway product', async () => {
      await page.click('[data-action="open-search"]');
      await page.fill('#searchInput', pA.name);
      await sleep(500);
      const rows = await page.locator('#searchResults .sr-row').count();
      check('search overlay lists the product by name', rows >= 1, `rows=${rows}`);
      await shot(a, '01-search');
      await page.click('#searchResults .sr-row >> nth=0');
      await page.waitForSelector('#pdActions .btn');
      check('clicking the result opens the product page', /#\/product\//.test(page.url()));
    });
    await step('product page has Add to cart and Negotiate, no Buy now', async () => {
      const t = await page.locator('#pdActions').innerText();
      check('product page offers "Add to cart"', /Add to cart/i.test(t), t);
      check('product page offers Negotiate / Talk to the seller', /Negotiate/i.test(await page.locator('.pd-nego').innerText()));
      check('product page shows the price', /4,100/.test(await page.locator('.pd-price').innerText()));
      await shot(a, '01-product');
    });
    await step('guest add to cart', async () => {
      await page.click('#pdActions [data-action="add-cart"]');
      await page.waitForFunction(() => document.querySelector('#cartCount') && !document.querySelector('#cartCount').hidden, null, { timeout: 10000 });
      check('cart badge shows 1', (await page.locator('#cartCount').innerText()).trim() === '1');
      await page.click('[data-action="open-cart"]');
      await page.waitForSelector('#cartDrawer.open');
      const t = await page.locator('#cartDrawer').innerText();
      check('guest cart drawer lists the product and offers "Sign in to check out"', t.includes(pA.name.replace(TEST_PREFIX, '').trim()) && /Sign in to check out/i.test(t), t.slice(0, 300));
      await shot(a, '01-cart-guest');
      await page.click('#cartDrawer [data-action="close-drawers"]');
    });

    await step('guest wishlist and removing an item from the bag', async () => {
      await page.goto(store(`#/product/${pB.id}`)); await page.waitForSelector('#pdActions .btn');
      await page.click('#pdActions .wbtn');
      await page.waitForFunction(() => { const b = document.querySelector('#wishCount'); return b && !b.hidden && b.innerText.trim() === '1'; }, null, { timeout: 8000 });
      check('the heart adds the piece to the wishlist (badge 1)', true);
      await page.click('[data-action="open-wishlist"]'); await page.waitForSelector('#wishDrawer.open');
      check('wishlist drawer lists it with "Add to bag"', /Journey B/i.test(await page.locator('#wishDrawer').innerText()) && /Add to bag/i.test(await page.locator('#wishDrawer').innerText()));
      await page.click('#wishDrawer [data-action="add-cart"]');
      await page.waitForFunction(() => document.querySelector('#cartCount').innerText.trim() === '2', null, { timeout: 8000 });
      await page.click('#wishDrawer [data-action="close-drawers"]');
      await page.click('[data-action="open-cart"]'); await page.waitForSelector('#cartDrawer.open');
      await page.locator('#cartDrawer .li-actions [data-action="cart-remove"]').last().click();
      await page.waitForFunction(() => document.querySelector('#cartCount').innerText.trim() === '1', null, { timeout: 8000 });
      check('removing an item from the bag updates the badge back to 1', true);
      await page.click('#cartDrawer [data-action="close-drawers"]');
      await page.reload(); await page.waitForSelector('#grid, #pdActions', { timeout: 20000 });
      await page.waitForFunction(() => document.querySelector('#cartCount') && document.querySelector('#cartCount').innerText.trim() === '1', null, { timeout: 8000 });
      check('the guest bag and wishlist survive a page reload', (await page.locator('#wishCount').innerText()).trim() === '1');
      await page.click('[data-action="open-wishlist"]'); await page.waitForSelector('#wishDrawer.open');
      await page.click('#wishDrawer [data-action="wish"]'); await sleep(400);
      await page.click('#wishDrawer [data-action="close-drawers"]');
    });

    // ---------------------------------------------------------------- register through the UI (guest cart must merge)
    await step('register a new customer via the UI', async () => {
      await page.click('#profileBtn');
      await page.click('#profilePop >> text=Create account');
      await page.waitForSelector('#authForm[data-mode="register"]');
      await sleep(1100);
      await page.click('#authSubmit');
      check('empty register form shows field errors', /name/i.test(await page.locator('#authName-err').innerText()) && (await page.locator('#authEmail-err').innerText()).length > 0);
      await page.fill('#authName', name);
      await page.fill('#authEmail', email);
      await page.fill('#authPass', 'short');
      await page.click('#authSubmit');
      check('short password is refused with a message', /8 characters/i.test(await page.locator('#authPass-err').innerText()));
      await shot(a, '01-register');
      await page.fill('#authPass', password);
      await page.click('#authSubmit');
      await page.waitForSelector('#authForm', { state: 'hidden', timeout: 25000 });
      await page.waitForFunction(() => window.BNL.auth.me, null, { timeout: 15000 });
      const me = await page.evaluate(() => window.BNL.auth.me);
      check('registered user is a signed-in customer', me && me.role === 'customer' && me.email === email, JSON.stringify(me && { role: me.role, email: me.email }));
    });
    await step('guest cart merged into the account', async () => {
      await page.waitForFunction(() => document.querySelector('#cartCount') && !document.querySelector('#cartCount').hidden, null, { timeout: 15000 });
      await sleep(800);
      const server = await page.evaluate(async () => (await BNL.get('/cart')).items.map((i) => i.product.id));
      check('server cart contains the guest item after sign-in', server.length === 1 && server[0] === pA.id, JSON.stringify(server));
    });
    await step('duplicate email registration is refused with a friendly message', async () => {
      const b = await actor(browser, 'dupe');
      await b.page.goto(store());
      await b.page.waitForSelector('#profileBtn');
      await b.page.click('#profileBtn'); await b.page.click('#profilePop >> text=Create account');
      await b.page.waitForSelector('#authForm'); await sleep(1100);
      await b.page.fill('#authName', 'Dupe'); await b.page.fill('#authEmail', email); await b.page.fill('#authPass', 'Another#Pass1');
      b.allow(/\/api\/auth\/register/, 409);
      await b.page.click('#authSubmit');
      await b.page.waitForFunction(() => /already has an account/i.test(document.querySelector('#authErr').innerText), null, { timeout: 15000 });
      check('EMAIL_TAKEN shows "already has an account"', true);
      b.assertClean('dupe register');
      await b.close();
    });

    // ---------------------------------------------------------------- second item, checkout (declined, then success)
    await step('open second product and add to cart', async () => {
      await page.goto(store(`#/product/${pB.id}`));
      await page.waitForSelector('#pdActions [data-action="add-cart"]');
      await page.click('#pdActions [data-action="add-cart"]');
      await page.waitForFunction(() => document.querySelector('#cartCount').innerText.trim() === '2', null, { timeout: 10000 });
      await page.click('[data-action="open-cart"]');
      await page.waitForSelector('#cartDrawer.open');
      const t = await page.locator('#cartDrawer').innerText();
      check('drawer total is 6,400', /6,400/.test(t), t.replace(/\n/g, ' ').slice(0, 300));
      await shot(a, '01-cart');
      await page.click('#cartDrawer [data-action="checkout"]');
      await page.waitForSelector('#checkoutForm');
      check('checkout page is shown', /#\/checkout/.test(page.url()));
    });
    await step('checkout validation messages', async () => {
      await page.fill('#coCard', '4242 4242 4242 4242');
      await page.click('#coSubmit');
      const e1 = await page.locator('#coPhone-err').innerText();
      check('empty delivery form shows field errors, nothing is sent', e1.length > 0 && /fix the highlighted/i.test(await page.locator('#coErr').innerText()));
      await page.fill('#coName', 'QAE Buyer'); await page.fill('#coPhone', '+91 98765 43210'); await page.fill('#coLine1', '12 Test Street');
      await page.fill('#coCity', 'Mumbai'); await page.fill('#coState', 'Maharashtra'); await page.fill('#coPin', '4000');
      await page.click('#coSubmit');
      check('5-digit pincode refused', /6 digits/i.test(await page.locator('#coPin-err').innerText()));
      await page.fill('#coPin', '400001');
      await shot(a, '01-checkout');
    });
    await step('declined card shows a friendly message and keeps the cart', async () => {
      a.allow(/\/api\/checkout/, 402);
      await page.click('[data-action="fill-card"][data-card^="4000"]');
      check('declined test card is filled in', (await page.inputValue('#coCard')).replace(/\s/g, '') === '4000000000000002');
      await page.click('#coSubmit');
      await page.waitForFunction(() => /declined/i.test(document.querySelector('#coErr').innerText), null, { timeout: 20000 });
      const msg = await page.locator('#coErr').innerText();
      check('decline message is friendly (declined, no money taken, bag unchanged)', /declined/i.test(msg) && /bag is unchanged|no money/i.test(msg) && !/\{|PAYMENT_FAILED|402/.test(msg), msg);
      check('still on the checkout page, button usable again', await page.locator('#coSubmit').isEnabled());
      const server = await page.evaluate(async () => (await BNL.get('/cart')).count);
      check('server cart is untouched after the decline (2 items)', server === 2, String(server));
      await shot(a, '01-checkout-declined');
    });
    let orderId = null;
    await step('successful simulated payment creates the order', async () => {
      await page.click('[data-action="fill-card"][data-card^="4242"]');
      await page.click('#coSubmit');
      await page.waitForURL(/#\/orders\/[0-9a-f-]{36}/, { timeout: 30000 });
      orderId = page.url().match(/orders\/([0-9a-f-]{36})/)[1];
      await page.waitForSelector('.order-item');
      const t = await page.locator('main#app').innerText();
      check('order confirmation banner is shown', /Order placed/i.test(t));
      check('order shows both items and the 6,400 total', t.includes('Journey A') && t.includes('Journey B') && /6,400/.test(t));
      check('order shows the delivery address', /12 Test Street/.test(t) && /400001/.test(t));
      await shot(a, '01-order');
      const cart = await page.evaluate(async () => (await BNL.get('/cart')).count);
      check('cart is empty after checkout', cart === 0);
      const sold = await lib.db().from('products').select('status').in('id', [pA.id, pB.id]);
      check('both products are marked sold', (sold.data || []).every((r) => r.status === 'sold'), JSON.stringify(sold.data));
    });
    await step('the seller ships and delivers the order in the seller dashboard; the customer sees each step', async () => {
      const sa = await actor(browser, 'seller2');
      try {
        sa.allow(/\/api\/seller\/orders\//, 409);
        await dashSignIn(sa, 'seller', ACCOUNTS.seller2);
        const sp = sa.page;
        await sp.waitForSelector('.dash-nav', { timeout: 20000 });
        await sp.goto(`${BASE}/seller/#/orders`);
        await sp.waitForSelector('.orow', { timeout: 25000 });
        const rowOf = (p) => sp.locator('.orow', { hasText: p.name.replace(TEST_PREFIX, '').trim() });
        const step1 = async (p, act) => {
          await rowOf(p).locator(`button[data-act="${act}"]`).click();
          await sp.waitForSelector('.dmodal'); await sp.click('.dmodal [data-x="yes"]');
          await sp.waitForFunction(([name, label]) => [...document.querySelectorAll('.orow')].some((r) => r.innerText.includes(name) && new RegExp(label, 'i').test(r.querySelector('.orow-act').innerText)), [p.name.replace(TEST_PREFIX, '').trim(), act === 'shipped' ? 'Shipped' : 'Delivered'], { timeout: 15000 });
        };
        check('seller2 sees both sold items with the buyer\'s address and the 10% fee', (await rowOf(pA).count()) === 1 && (await rowOf(pB).count()) === 1 && /12 Test Street/.test(await rowOf(pA).innerText()) && /410|₹/.test(await rowOf(pA).innerText()));
        await shot(sa, '01-seller-orders');
        const skip = await sp.evaluate(async (id) => { const items = (await BNL.get('/seller/orders')).items; const it = items.find((x) => x.product_id === id); return BNL.patch('/seller/orders/' + it.id, { fulfillment_status: 'delivered' }).then(() => 'ok', (e) => e.code); }, pA.id);
        check('skipping a step (placed -> delivered) is refused (BAD_STATE)', skip === 'BAD_STATE', skip);
        sa.allow(/\/api\/seller\/orders\//, 409);
        await step1(pA, 'shipped');
        await page.reload(); await page.waitForSelector('.order-item', { timeout: 20000 });
        check('customer sees item A shipped and the order still "Placed" (one item left)', /Shipped/i.test(await page.locator('.order-item', { hasText: 'Journey A' }).innerText()) && !/Shipped/i.test(await page.locator('.order-head .oc-pills').innerText()));
        await step1(pB, 'shipped');
        await page.reload(); await page.waitForSelector('.order-item', { timeout: 20000 });
        check('customer sees the whole order as Shipped', /Shipped/i.test(await page.locator('.order-head .oc-pills').innerText()));
        await step1(pA, 'delivered'); await step1(pB, 'delivered');
        await page.reload(); await page.waitForSelector('.order-item', { timeout: 20000 });
        check('customer sees the whole order as Delivered', /Delivered/i.test(await page.locator('.order-head .oc-pills').innerText()));
        await shot(a, '01-order-delivered');
        const rowsApi = (await sp.evaluate(async () => (await BNL.get('/seller/orders', { page_size: 100 })).items.map((x) => [x.product_id, x.price, x.fee, x.net, x.fulfillment_status])));
        const a1 = rowsApi.find((r) => r[0] === pA.id), b1 = rowsApi.find((r) => r[0] === pB.id);
        check('seller order items: fee is 10% (A 4,100 -> fee 410, net 3,690; B 2,300 -> fee 230, net 2,070) and both delivered', a1 && b1 && a1[1] === 4100 && a1[2] === 410 && a1[3] === 3690 && b1[2] === 230 && b1[3] === 2070 && a1[4] === 'delivered' && b1[4] === 'delivered', JSON.stringify([a1, b1]));
        sa.assertClean('seller2 fulfilment');
      } finally { await sa.close(); }
    });
    await step('My orders lists the order; sign out and back in keeps it', async () => {
      await page.click('#profileBtn');
      await page.click('#profilePop >> text=My orders');
      await page.waitForSelector('.order-card');
      check('My orders shows the new order', (await page.locator('.order-card').count()) === 1);
      await shot(a, '01-orders');
      await uiSignOut(a);
      await page.goto(store('#/orders'));
      await page.waitForSelector('.state, .order-card');
      check('signed out: orders page asks to sign in', /Sign in/i.test(await page.locator('main#app').innerText()));
      await uiSignIn(a, email, password, { hash: '#/orders' });
      await page.waitForSelector('.order-card', { timeout: 20000 });
      check('after signing in again the order is still there', (await page.locator('.order-card').count()) === 1);
      await page.click('.order-card');
      await page.waitForSelector('.order-item');
      check('order detail opens again', new RegExp(orderId).test(page.url()));
    });
    await step('a piece sold to someone else while it is in my bag is flagged and blocks checkout until removed', async () => {
      const pC = await testProduct({ seller: ACCOUNTS.seller2, price: 1700, name: `Journey C ${rnd()}` });
      await page.goto(store(`#/product/${pC.id}`)); await page.waitForSelector('#pdActions [data-action="add-cart"]');
      await page.click('#pdActions [data-action="add-cart"]');
      await page.waitForFunction(() => document.querySelector('#cartCount').innerText.trim() === '1', null, { timeout: 10000 });
      const rival = await testUser();
      await call(rival.token, 'POST', '/cart', { product_id: pC.id });
      const won = await call(rival.token, 'POST', '/checkout', { shipping: { name: 'Rival', phone: '9876543210', line1: '2 Rival Rd', city: 'Pune', state: 'MH', pincode: '411001' }, payment: { method: 'simulated' } });
      check('the rival buyer completed the purchase first', won.status === 201, JSON.stringify(won.body).slice(0, 150));
      await page.goto(store('#/checkout')); await page.waitForSelector('.pd-note.bad, #checkoutForm', { timeout: 20000 });
      const t = await page.locator('main#app').innerText();
      check('checkout says some pieces need attention and shows "No longer available"', /need your attention/i.test(t) && /No longer available/i.test(t), t.replace(/\n/g, ' ').slice(0, 250));
      check('there is no pay form while an item is unavailable', (await page.locator('#checkoutForm').count()) === 0);
      await shot(a, '01-checkout-unavailable');
      await page.click('[data-action="open-cart"]'); await page.waitForSelector('#cartDrawer.open');
      check('the bag drawer flags the item and disables Checkout', /No longer available/i.test(await page.locator('#cartDrawer').innerText()) && (await page.locator('#cartDrawer [data-action="checkout"]').isDisabled()));
      await page.click('#cartDrawer [data-action="cart-remove"]');
      await page.waitForFunction(() => /Your bag is empty/i.test(document.querySelector('#cartDrawer').innerText), null, { timeout: 8000 });
      check('removing the unavailable item empties the bag', true);
      await page.click('#cartDrawer [data-action="close-drawers"]');
      const direct = await page.evaluate(async (id) => BNL.post('/cart', { product_id: id }).then(() => 'ok', (e) => e.code), pC.id);
      check('adding a sold piece to the bag is refused (ITEM_UNAVAILABLE)', direct === 'ITEM_UNAVAILABLE', direct);
      a.allow(/\/api\/cart/, 409);
      a.problems = a.problems.filter((x) => !/HTTP 409 POST \/api\/cart/.test(x));
    });
    await step('wrong password is refused with a friendly message', async () => {
      const b = await actor(browser, 'wrongpw');
      b.allow(/supabase\.co\/auth\/v1\/token/, 400);
      await b.page.goto(store());
      await b.page.waitForSelector('#profileBtn');
      await b.page.waitForFunction(() => window.BNL && window.BNL.ready);
      await b.page.click('#profileBtn'); await b.page.click('#profilePop >> text=Sign in');
      await b.page.waitForSelector('#authForm'); await sleep(1100);
      await b.page.fill('#authEmail', email); await b.page.fill('#authPass', 'wrong-password-1');
      await b.page.click('#authSubmit');
      await b.page.waitForFunction(() => document.querySelector('#authErr').innerText.length > 0, null, { timeout: 15000 });
      const m = await b.page.locator('#authErr').innerText();
      check('wrong password shows "Wrong email or password"', /wrong email or password/i.test(m), m);
      await b.close();
    });
    a.assertClean('customer journey');
  } finally {
    await a.close();
  }
}
