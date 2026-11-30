// Flow 08 (checklist 10): access control in the browser. Anonymous / customer / seller opening /admin/ see the sign-in gate or
// "Not authorised" and NO admin data (DOM + network); a customer opening /seller/ is not authorised; a pending throwaway seller sees
// the pending message; the admin can open /admin/; seller1 cannot see seller2's products, orders or offers in /seller/.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, dashSignIn, testUser, sleep, rnd, ACCOUNTS, SEED, TEST_PREFIX, BASE, db, call } = lib;
  const adminCalls = (a) => (a.apiLog || []).filter((u) => /\/api\/admin\//.test(u));
  const track = (a) => { a.apiLog = []; a.page.on('request', (r) => { if (/\/api\//.test(r.url())) a.apiLog.push(r.url()); }); };
  const ADMIN_WORDS = /GMV|Audit log|Pending approval|Customers\s*\d|Moderation|Suspend|Approve/i;
  const gateText = async (p) => (await p.locator('#app').innerText()).trim();
  const openGate = async (a, which) => {
    await a.page.goto(`${BASE}/${which}/`);
    await a.page.waitForFunction(() => { const e = document.querySelector('#app'); return e && e.innerText.trim().length > 0 && !/^Loading/.test(e.innerText.trim()); }, null, { timeout: 20000 });
    await sleep(800);
  };
  const noAdminData = async (a, label) => {
    const p = a.page;
    check(`${label}: no admin tables, stat cards or nav in the DOM`, (await p.locator('table, .dash-nav, .stat, .stats, .dash-main').count()) === 0);
    check(`${label}: no admin words (GMV, Audit log, Approve ...) in the page text`, !ADMIN_WORDS.test(await gateText(p)), (await gateText(p)).slice(0, 200));
    check(`${label}: the page made no /api/admin/* request`, adminCalls(a).length === 0, adminCalls(a).join(', '));
  };

  const pending = await testUser(`${TEST_PREFIX} Pending Seller`);
  const ap1 = await call(pending.token, 'POST', '/seller/apply', { store_name: `${TEST_PREFIX} Pending Store ${rnd()}`, city: 'Pune' });
  if (ap1.status !== 201) throw new Error('apply failed ' + JSON.stringify(ap1.body));
  const s2prods = (await call(null, 'GET', '/products', { seller: 'luxury-rack', page_size: 50 })).body.items;
  const s1prods = (await call(null, 'GET', '/products', { seller: 'sneaker-syndicate', page_size: 50 })).body.items;

  const anon = await actor(browser, 'anonymous'), cust = await actor(browser, 'customer1'), sell = await actor(browser, 'seller1'), pend = await actor(browser, 'pending-seller'), adm = await actor(browser, 'admin');
  [anon, cust, sell, pend, adm].forEach(track);
  // the gate's own sign-in is a Supabase call; the pages must not show errors for the expected refusals
  try {
    await step('anonymous opens /admin/ and /seller/', async () => {
      for (const which of ['admin', 'seller']) {
        await openGate(anon, which);
        const t = await gateText(anon.page);
        check(`anonymous /${which}/: shows the sign-in form`, (await anon.page.locator('#gForm input[type=password]').count()) === 1 && /Sign in/i.test(t), t.slice(0, 120));
        await noAdminData(anon, `anonymous /${which}/`);
      }
      await shot(anon, '08-admin-gate');
    });
    await step('customer1 opens /admin/ and /seller/', async () => {
      check('customer1 signs in through the admin gate form', await dashSignIn(cust, 'admin', ACCOUNTS.customer1));
      await sleep(1000);
      let t = await gateText(cust.page);
      check('customer1 /admin/: "Not authorised"', /Not authorised/i.test(t) && /customer/i.test(t), t.slice(0, 200));
      await noAdminData(cust, 'customer1 /admin/');
      await shot(cust, '08-admin-not-authorised');
      await openGate(cust, 'seller');
      t = await gateText(cust.page);
      check('customer1 /seller/: "Not authorised"', /Not authorised/i.test(t), t.slice(0, 200));
      check('customer1 /seller/: no seller dashboard (nav, tables)', (await cust.page.locator('table, .dash-nav, .dash-main').count()) === 0);
      check('customer1 /seller/: no /api/seller/* data request', !(cust.apiLog || []).some((u) => /\/api\/seller\//.test(u)), (cust.apiLog || []).filter((u) => /\/api\/seller\//.test(u)).join(','));
      // the API itself, called from the signed-in browser
      const r = await cust.page.evaluate(async () => {
        const out = {};
        for (const p of ['/admin/stats', '/admin/users', '/admin/audit', '/seller/me', '/seller/products', '/admin/auctions']) { out[p] = await BNL.get(p).then(() => 200, (e) => e.status + ':' + e.code); }
        return out;
      });
      for (const [p, v] of Object.entries(r)) check(`customer1 browser call ${p} is refused with 403 FORBIDDEN`, v === '403:FORBIDDEN', v);
      cust.allow(/\/api\/(admin|seller)\//, 403);
      cust.problems = cust.problems.filter((x) => !/\/api\/(admin|seller)\//.test(x));
      // the storefront menu offers no dashboards to a customer
      await cust.page.goto(store()); await cust.page.waitForSelector('#profileBtn');
      await cust.page.waitForFunction(() => window.BNL.auth && window.BNL.auth.me, null, { timeout: 15000 });
      await cust.page.click('#profileBtn');
      const menu = await cust.page.locator('#profilePop').innerText();
      check('customer1 account menu has no Admin / Seller dashboard link', !/Admin dashboard|Seller dashboard/i.test(menu), menu.replace(/\n/g, ' '));
    });
    await step('seller1 opens /admin/', async () => {
      check('seller1 signs in through the admin gate form', await dashSignIn(sell, 'admin', ACCOUNTS.seller1));
      await sleep(1000);
      const t = await gateText(sell.page);
      check('seller1 /admin/: "Not authorised"', /Not authorised/i.test(t), t.slice(0, 200));
      await noAdminData(sell, 'seller1 /admin/');
      const r = await sell.page.evaluate(async () => { const o = {}; for (const p of ['/admin/stats', '/admin/products']) o[p] = await BNL.get(p).then(() => 200, (e) => e.status + ':' + e.code); return o; });
      for (const [p, v] of Object.entries(r)) check(`seller1 browser call ${p} is refused with 403 FORBIDDEN`, v === '403:FORBIDDEN', v);
      sell.allow(/\/api\/admin\//, 403); sell.problems = sell.problems.filter((x) => !/\/api\/admin\//.test(x));
    });
    await step('a pending seller sees the pending message', async () => {
      check('pending seller signs in through the seller gate', await dashSignIn(pend, 'seller', pending.email, pending.password));
      await sleep(1000);
      const t = await gateText(pend.page);
      check('pending seller /seller/: "waiting for approval" message and no dashboard', /waiting for approval/i.test(t) && /Not authorised/i.test(t) && (await pend.page.locator('.dash-nav, table').count()) === 0, t.slice(0, 200));
      await shot(pend, '08-seller-pending');
      const r = await call(pending.token, 'GET', '/seller/products');
      check('API: a pending seller cannot use /api/seller/* (403)', r.status === 403, String(r.status));
    });
    await step('seller1 only sees their own data in /seller/', async () => {
      await dashSignIn(sell, 'seller', ACCOUNTS.seller1);   // the session from the /admin/ gate is shared by /seller/ (same origin)
      const p = sell.page;
      check('seller1 reaches the seller dashboard', await p.locator('.dash-nav').waitFor({ timeout: 20000 }).then(() => true, () => false));
      await p.goto(`${BASE}/seller/#/products`);
      await p.waitForSelector('.prow', { timeout: 25000 });
      await sleep(500);
      const text = (await p.locator('main#dMain').innerText()).toLowerCase();
      const own = s1prods.filter((x) => text.includes(x.name.toLowerCase()));
      check(`seller1 sees their own products (${own.length}/${s1prods.length} of the live ones)`, own.length >= 1 && own.length === s1prods.length, s1prods.map((x) => x.name).join(' | '));
      const leaked = s2prods.filter((x) => text.includes(x.name.toLowerCase()));
      check('seller1 sees NONE of seller2\'s products in the product list', leaked.length === 0, leaked.map((x) => x.name).join(', '));
      await shot(sell, '08-seller1-products');
      await p.goto(`${BASE}/seller/#/products/${s2prods[0].id}`);
      await p.waitForFunction(() => /not found|not yours|does not exist/i.test(document.querySelector('main#dMain').innerText), null, { timeout: 20000 });
      check('seller1 opening seller2\'s product edit URL: "Product not found"', !(await p.locator('#pf-name').count()));
      const api = await p.evaluate(async (id) => ({ get: await BNL.get('/seller/products/' + id).then(() => 200, (e) => e.status), patch: await BNL.patch('/seller/products/' + id, { price: 1 }).then(() => 200, (e) => e.status), del: await BNL.del('/seller/products/' + id).then(() => 200, (e) => e.status) }), s2prods[0].id);
      check('seller1 GET/PATCH/DELETE on seller2\'s product answer 404', api.get === 404 && api.patch === 404 && api.del === 404, JSON.stringify(api));
      sell.allow(/\/api\/seller\/products\//, 404);
      const price = (await db().from('products').select('price').eq('id', s2prods[0].id).single()).data.price;
      check('seller2\'s product price is unchanged', Number(price) === Number(s2prods[0].price));
      await p.goto(`${BASE}/seller/#/offers/${SEED.threadCustomer2Shirt}`);
      await p.waitForFunction(() => /not found|not on your store|does not exist/i.test(document.querySelector('main#dMain').innerText), null, { timeout: 20000 });
      check('seller1 opening seller2\'s seeded negotiation: "Negotiation not found"', true);
      await p.goto(`${BASE}/seller/#/offers`);
      await p.waitForSelector('main#dMain .trow, main#dMain .empty', { timeout: 20000 });
      check('seller1 offers inbox does not list the Barocco Silk Shirt thread', !/barocco/i.test(await p.locator('main#dMain').innerText()));
      sell.problems = sell.problems.filter((x) => !/\/api\/(seller\/products|offers)\//.test(x));
      sell.allow(/\/api\/offers\//, 404);
    });
    await step('storefront: another customer\'s negotiation and order are "not found", never shown', async () => {
      const owner = await testUser(), snoop = await testUser();
      const prod = await lib.testProduct({ seller: ACCOUNTS.seller2, price: 1900, name: `Snoop ${rnd()}` });
      await call(owner.token, 'POST', '/cart', { product_id: prod.id });
      const ord = (await call(owner.token, 'POST', '/checkout', { shipping: { name: 'Secret Owner', phone: '9876543210', line1: '77 Private Lane', city: 'Pune', state: 'MH', pincode: '411001' }, payment: { method: 'simulated' } })).body.order;
      const sn = await actor(browser, 'snoop');
      try {
        await uiSignIn(sn, snoop.email, snoop.password);
        await sn.page.goto(store(`#/orders/${ord.id}`)); await sleep(2500);
        let t = await sn.page.locator('main#app').innerText();
        check('another customer\'s order URL shows "Order not found" with no address or items', /not found/i.test(t) && !/Private Lane|Secret Owner|Snoop/i.test(t), t.replace(/\n/g, ' ').slice(0, 200));
        await sn.page.goto(store(`#/offers/${SEED.threadCustomer1Flyknit}`)); await sleep(2500);
        t = await sn.page.locator('main#app').innerText();
        check('customer1\'s seeded negotiation URL shows "Not found" to another customer, no messages leaked', /not found|doesn.t exist/i.test(t) && !/5,500|Flyknit/i.test(t), t.replace(/\n/g, ' ').slice(0, 200));
        const api = await sn.page.evaluate(async ({ o, th }) => ({ o: await BNL.get('/orders/' + o).then(() => 200, (e) => e.status), t: await BNL.get('/offers/' + th).then(() => 200, (e) => e.status), m: await BNL.get('/offers/' + th + '/messages').then(() => 200, (e) => e.status), c: await BNL.post('/offers/' + th + '/messages', { body: 'hi' }).then(() => 200, (e) => e.status) }), { o: ord.id, th: SEED.threadCustomer1Flyknit });
        check('API: another user\'s order/thread/messages answer 404 and posting a message is refused', api.o === 404 && api.t === 404 && api.m === 404 && api.c === 404, JSON.stringify(api));
        sn.allow(/\/api\/(orders|offers)\//, 404);
        sn.problems = sn.problems.filter((x) => !/HTTP 404 (GET|POST) \/api\/(orders|offers)\//.test(x));
        sn.assertClean('snoop');
      } finally { await sn.close(); }
    });
    await step('the admin can open /admin/', async () => {
      check('admin signs in through the admin gate form', await dashSignIn(adm, 'admin', ACCOUNTS.admin));
      await adm.page.waitForSelector('.dash-nav', { timeout: 20000 });
      await adm.page.waitForFunction(() => document.querySelector('main#dMain') && document.querySelector('main#dMain').innerText.length > 80, null, { timeout: 20000 });
      const t = await adm.page.locator('main#dMain').innerText();
      check('admin overview shows stats (users, sellers, products)', /Sellers/i.test(t) && /Products/i.test(t), t.replace(/\n/g, ' ').slice(0, 200));
      check('admin made /api/admin/* calls that succeeded (no 4xx on the page)', adminCalls(adm).length > 0);
      await shot(adm, '08-admin-overview');
      await openGate(adm, 'seller');
      check('admin opening /seller/: "Not authorised" (admins have no seller dashboard)', /Not authorised/i.test(await gateText(adm.page)));
    });
    await step('tampered / missing tokens are not authenticated', async () => {
      const fake = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYWRtaW4iLCJzdWIiOiIwMDAwMDAwMC0wMDAwLTAwMDAtMDAwMC0wMDAwMDAwMDAwMDAifQ.AAAA';
      const r1 = await call(fake, 'GET', '/admin/stats');
      check('a forged admin JWT is rejected with 401', r1.status === 401, String(r1.status));
      const r2 = await call(null, 'GET', '/admin/stats');
      check('no token: 401 on /api/admin/stats', r2.status === 401, String(r2.status));
      const r3 = await call(null, 'GET', '/seller/products');
      check('no token: 401 on /api/seller/products', r3.status === 401, String(r3.status));
    });
    // the gate sign-in of the wrong role is legitimate; only unexpected failures count
    for (const a of [anon, cust, sell, pend, adm]) a.assertClean(a.label);
  } finally {
    for (const a of [anon, cust, sell, pend, adm]) await a.close();
  }
}
