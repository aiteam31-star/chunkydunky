// Flow 09 (checklist 10, security): XSS and open redirect in the browser.
// Throwaway users create (via the API) a product name/brand/description, flex item title/note/bio, offer + chat messages, a store name,
// an auction title and lot titles containing <img src=x onerror=window.__xss=1> and <script>window.__xss=1</script>. Every page that
// renders them is opened (storefront, offers, seller + admin dashboards, flex, auctions); window.__xss must never be set and the text
// must appear as plain text. Malicious #/login?next= values must never navigate away from the site.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, dashSignIn, testUser, sleep, rnd, ACCOUNTS, TEST_PREFIX, BASE, db, call, login, waitFor } = lib;
  const P1 = '<img src=x onerror=window.__xss=1>';
  const P2 = '<script>window.__xss=1</script>';
  const P3 = '"><svg onload=window.__xss=1>';
  const adminTok = await login(ACCOUNTS.admin);
  const handle = 'zzqae' + rnd();
  const seller = await testUser(`${TEST_PREFIX} ${P1}`);
  const buyer = await testUser(`${TEST_PREFIX} ${P2}`);
  const must = (r, what, code = [200, 201]) => { if (!code.includes(r.status)) throw new Error(`${what} failed: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };

  // ---------------------------------------------------------------- hostile data (setup through the API)
  must(await call(seller.token, 'POST', '/seller/apply', { store_name: `${TEST_PREFIX} ${P1}`, city: P3, bio: P2 }), 'apply');
  must(await call(adminTok, 'PATCH', '/admin/sellers/' + seller.id, { status: 'approved' }), 'approve seller');
  seller.token = await login(seller.email, seller.password);
  const sellerMe = must(await call(seller.token, 'GET', '/seller/me'), 'seller me').seller;
  const mkProduct = async (name, price) => {
    const p = must(await call(seller.token, 'POST', '/seller/products', { category: 'sneakers', brand: P1, name: `${TEST_PREFIX} ${name}`, description: `${P2} ${P3}`, size: P3, condition: 'Like New', price, images: ['assets/wear/p1.png'] }), 'product').product;
    must(await call(adminTok, 'PATCH', '/admin/products/' + p.id, { status: 'live' }), 'approve product');
    return p;
  };
  const prod = await mkProduct(P1, 5000);
  const prod2 = await mkProduct(`${P2} bought`, 1500);
  must(await call(seller.token, 'PUT', '/flex/me', { handle, headline: P1, bio: P2, city: P3, is_public: true }), 'flex profile');
  const fitem = must(await call(seller.token, 'POST', '/flex/items', { title: `${TEST_PREFIX} ${P1}`, brand: P2, images: ['assets/wear/p1.png'], note: `${P3} ${P1}`, est_value: 20000, visibility: 'public' }), 'flex item').item;
  const offer = must(await call(buyer.token, 'POST', `/products/${prod.id}/offers`, { amount: 3000, message: `${P1} ${P2}` }), 'offer');
  const threadId = offer.thread.id;
  must(await call(buyer.token, 'POST', `/offers/${threadId}/messages`, { body: `${P2} chat ${P3}` }), 'chat');
  must(await call(seller.token, 'POST', `/offers/${threadId}/counter`, { amount: 4000, body: `${P1} counter` }), 'counter');
  const quote = must(await call(buyer.token, 'POST', `/flex/items/${fitem.id}/quote`, { amount: 15000, message: `${P1} ${P2}` }), 'quote');
  const auction = must(await call(adminTok, 'POST', '/admin/auctions', { title: `${TEST_PREFIX} ${P1}`, description: `${P2} ${P3}`, starts_at: new Date(Date.now() + 2 * 864e5).toISOString(), ends_at: new Date(Date.now() + 2 * 864e5 + 36e5).toISOString(), pass_token_amount: 100 }), 'auction').auction;
  must(await call(adminTok, 'POST', `/admin/auctions/${auction.id}/lots`, { title: `${TEST_PREFIX} ${P1}`, brand: P2, description: P3, images: ['assets/wear/p1.png'], starting_bid: 1000, base_bid: 2000, min_increment: 100 }), 'lot');
  must(await call(adminTok, 'POST', `/admin/auctions/${auction.id}/publish`), 'publish');
  const pend2 = await testUser(`${TEST_PREFIX} ${P1}`);
  must(await call(pend2.token, 'POST', '/seller/apply', { store_name: `${TEST_PREFIX} ${P1}`, city: P3, bio: P2 }), 'apply pending');
  // an order with hostile shipping data: buyer buys product 2
  must(await call(buyer.token, 'POST', '/cart', { product_id: prod2.id }), 'cart');
  const order = must(await call(buyer.token, 'POST', '/checkout', { shipping: { name: P1, phone: '9876543210', line1: P2, line2: P3, city: P1, state: P2, pincode: '400001' }, payment: { method: 'simulated' } }), 'checkout').order;
  must(await call(buyer.token, 'POST', '/cart', { product_id: prod.id }), 'cart2');   // product 1 in the cart drawer

  const dialogs = [];
  const mk = async (label) => { const a = await actor(browser, label); a.page.on('dialog', (d) => { dialogs.push(`${label}: ${d.type()} ${d.message()}`); d.dismiss().catch(() => {}); }); return a; };
  const G = await mk('guest'), B = await mk('buyer'), S = await mk('seller'), A = await mk('admin');
  const pageLog = [];
  /** open a URL (hash change or full), wait for content, then assert nothing executed and the text is plain */
  const visit = async (a, url, label, { wait = null, expect = [P1.toLowerCase()], full = false, settle = 1200 } = {}) => {
    const p = a.page;
    if (full || !/^https?:\/\/[^#]*#/.test(url) || p.url().split('#')[0] !== url.split('#')[0]) await p.goto(url); else { await p.evaluate((u) => { location.href = u; }, url); await p.reload(); }
    if (wait) await p.waitForSelector(wait, { timeout: 25000 }).catch(() => {});
    await sleep(settle);
    const r = await p.evaluate(() => ({
      xss: window.__xss, bad: document.querySelectorAll('img[src="x"], svg[onload], [onload*="__xss"]').length,
      inlineScript: [...document.querySelectorAll('script:not([src])')].filter((s) => /__xss/.test(s.textContent)).length,
      text: document.body.innerText.toLowerCase(),
    }));
    const fails = [];
    if (r.xss !== undefined) fails.push('window.__xss was SET');
    if (r.bad) fails.push(`${r.bad} injected element(s) (img src=x / svg onload)`);
    if (r.inlineScript) fails.push('an injected <script> element exists');
    for (const e of expect) if (!r.text.includes(e)) fails.push(`expected plain text not visible: ${e}`);
    check(`XSS: ${label}`, fails.length === 0, fails.join('; '));
    pageLog.push(label);
  };
  const dash = async (a, which, hash, label, opts = {}) => visit(a, `${BASE}/${which}/#${hash}`, label, { wait: 'main#dMain', settle: 1800, ...opts });
  try {
    await Promise.all([uiSignIn(B, buyer.email, buyer.password), dashSignIn(S, 'seller', seller.email, seller.password), dashSignIn(A, 'admin', ACCOUNTS.admin)]);
    await S.page.waitForSelector('.dash-nav'); await A.page.waitForSelector('.dash-nav');

    await step('storefront pages (guest)', async () => {
      await visit(G, store(), 'home page: product grid + auction section + collections', { wait: '#grid .kcard', expect: [] });
      await G.page.click('[data-action="open-search"]'); await G.page.fill('#searchInput', 'onerror'); await sleep(700);
      const rt = (await G.page.locator('#searchResults').innerText()).toLowerCase();
      check('XSS: search overlay shows the hostile name as plain text', rt.includes('onerror=window.__xss=1') && (await G.page.evaluate(() => window.__xss)) === undefined && (await G.page.locator('#searchResults img[src="x"]').count()) === 0, rt.slice(0, 150));
      await G.page.keyboard.press('Escape');
      await visit(G, store(`#/product/${prod.id}`), 'product page (name, brand, description, size)', { wait: '#pdActions .btn', expect: [P1.toLowerCase(), '<script>window.__xss=1</script>'] });
      await shot(G, '09-xss-product');
      await visit(G, store(`#/store/${sellerMe.slug}`), 'seller store page (store name, bio, products)', { wait: '.store-hero', expect: [P1.toLowerCase()] });
      await visit(G, store('#/auctions'), 'auctions section (title, description, lot title)', { wait: '#auction .bauc-title, #auction .bauc-ocard', expect: [], settle: 2000 });
      const al = (await G.page.locator('#auction').innerText()).toLowerCase();
      if (!al.includes('onerror=window.__xss=1')) await G.page.locator('.bauc-ocard', { hasText: 'onerror' }).first().locator('[data-bauc-act="feature"]').click().catch(() => {});
      await sleep(1200);
      check('XSS: the hostile auction title and lot title are visible as plain text', (await G.page.locator('#auction').innerText()).toLowerCase().includes('onerror=window.__xss=1') && (await G.page.evaluate(() => window.__xss)) === undefined);
      await shot(G, '09-xss-auction', { focus: '#auction' });
    });
    await step('storefront pages (signed-in buyer): cart, checkout, orders, offers', async () => {
      await visit(B, store(), 'buyer home (account menu with hostile name)', { wait: '#grid .kcard', expect: [] });
      await B.page.click('#profileBtn');
      check('XSS: the account menu shows the hostile user name as plain text', (await B.page.locator('#profilePop').innerText()).toLowerCase().includes('<script>window.__xss=1</script>') && (await B.page.evaluate(() => window.__xss)) === undefined);
      await B.page.keyboard.press('Escape');
      await B.page.click('[data-action="open-cart"]'); await sleep(800);
      check('XSS: the cart drawer shows the hostile product name as plain text', (await B.page.locator('#cartDrawer').innerText()).toLowerCase().includes('onerror=window.__xss=1') && (await B.page.evaluate(() => window.__xss)) === undefined);
      await B.page.click('#cartDrawer [data-action="close-drawers"]');
      await visit(B, store('#/checkout'), 'checkout page', { wait: '#checkoutForm', expect: [P1.toLowerCase()] });
      await visit(B, store('#/orders'), 'My orders', { wait: '.order-card', expect: [] });
      await visit(B, store(`#/orders/${order.id}`), 'order page (hostile shipping address + item names)', { wait: '.order-item', expect: ['<script>window.__xss=1</script>'] });
      await visit(B, store('#/offers'), 'offers inbox', { wait: 'a[href*="#/offers/"]', expect: [P1.toLowerCase()] });
      await visit(B, store(`#/offers/${threadId}`), 'offer thread (offer message, chat, seller counter)', { wait: '.ofr-log .ofr-msg', expect: [P1.toLowerCase(), '<script>window.__xss=1</script>'] });
      await shot(B, '09-xss-thread');
    });
    await step('seller dashboard (hostile seller)', async () => {
      await dash(S, 'seller', '/overview', 'seller overview', { expect: [] });
      await dash(S, 'seller', '/products', 'seller product list', { expect: [P1.toLowerCase()] });
      await dash(S, 'seller', `/products/${prod.id}`, 'seller product edit form (values stay inert in inputs)', { expect: [] });
      const vals = await S.page.evaluate(() => ['#pf-name', '#pf-brand', '#pf-description'].map((s) => document.querySelector(s) && document.querySelector(s).value));
      check('XSS: the edit form holds the hostile text as plain values', vals.every((v) => v && /onerror|__xss/.test(v)), JSON.stringify(vals));
      await dash(S, 'seller', '/orders', 'seller orders (buyer name + hostile shipping)', { expect: [] });
      await dash(S, 'seller', '/offers', 'seller offers inbox', { expect: [P1.toLowerCase()] });
      await dash(S, 'seller', `/offers/${threadId}`, 'seller offer thread', { expect: [P1.toLowerCase(), '<script>window.__xss=1</script>'] });
      await dash(S, 'seller', '/store', 'seller store profile form', { expect: [] });
      await dash(S, 'seller', '/flex', 'seller flex wall page', { expect: [] });
      await shot(S, '09-xss-seller-offers');
    });
    await step('admin dashboard (every list that shows user content)', async () => {
      for (const [hash, label, exp] of [
        ['/overview', 'admin overview', []], ['/sellers', 'admin sellers: pending tab', []], ['/products', 'admin products: pending tab', []],
        ['/auctions', 'admin auctions list', [P1.toLowerCase()]], ['/orders', 'admin orders (buyer name, items)', []], ['/offers', 'admin offers (buyer/seller names)', []], ['/users', 'admin users (hostile names)', []],
        ['/flex', 'admin flex moderation', []], ['/audit', 'admin audit log', []],
      ]) await dash(A, 'admin', hash, label, { expect: exp });
      await A.page.goto(`${BASE}/admin/#/sellers`); await A.page.waitForSelector('table.dtable, .empty', { timeout: 20000 }); await sleep(1500);
      const st = (await A.page.locator('main#dMain').innerText()).toLowerCase();
      check('XSS: admin sellers (pending tab) shows a hostile store + owner name as plain text', st.includes('onerror=window.__xss=1') && (await A.page.evaluate(() => window.__xss)) === undefined, st.replace(/\n/g, ' ').slice(0, 200));
      // products: search the hostile product so it is listed, in the live tab
      await A.page.goto(`${BASE}/admin/#/products`); await A.page.waitForSelector('#pSearch');
      await A.page.waitForFunction(() => !/loading/i.test(document.querySelector('#list').innerText), null, { timeout: 20000 }); await sleep(500);
      await A.page.click('[data-tab="live"]'); await sleep(800); await A.page.fill('#pq', 'onerror'); await A.page.click('#pSearch button'); await sleep(1500);
      const mt = (await A.page.locator('main#dMain').innerText()).toLowerCase();
      check('XSS: admin product list shows the hostile product name as plain text', mt.includes('onerror=window.__xss=1') && (await A.page.evaluate(() => window.__xss)) === undefined, mt.replace(/\n/g, ' ').slice(0, 300));
      await A.page.click('[data-pview]'); await sleep(900);
      check('XSS: the admin product review dialog is inert', (await A.page.evaluate(() => window.__xss)) === undefined && (await A.page.locator('.dmodal img[src="x"]').count()) === 0 && /onerror/i.test(await A.page.locator('.dmodal').innerText()));
      await shot(A, '09-xss-admin-review');
      await A.page.keyboard.press('Escape');
      await dash(A, 'admin', `/auctions/${auction.id}`, 'admin auction detail (title, description, lots)', { expect: [P1.toLowerCase()] });
      await dash(A, 'admin', `/offers/${threadId}`, 'admin offer thread view', { expect: [P1.toLowerCase()] });
      await A.page.goto(`${BASE}/admin/#/users`); await A.page.waitForSelector('#uq'); await A.page.fill('#uq', 'zztest-qae'); await A.page.keyboard.press('Enter'); await sleep(1500);
      check('XSS: admin users list shows hostile display names as plain text', (await A.page.locator('main#dMain').innerText()).toLowerCase().includes('onerror=window.__xss=1') && (await A.page.evaluate(() => window.__xss)) === undefined);
    });
    await step('flex pages', async () => {
      await visit(G, `${BASE}/flex/`, 'flex feed', { wait: '.fw-card:not(.is-skel)', expect: [] });
      await visit(G, `${BASE}/flex/?u=${handle}`, 'flex profile (name, headline, bio, city, item)', { wait: '.fw-card:not(.is-skel)', expect: [P1.toLowerCase()], full: true });
      await G.page.click('.fw-media'); await sleep(900);
      check('XSS: flex item dialog (title, brand, note) is inert and visible as text', (await G.page.evaluate(() => window.__xss)) === undefined && /onerror=window\.__xss=1/i.test(await G.page.locator('#fwModalRoot').innerText()), (await G.page.locator('#fwModalRoot').innerText()).slice(0, 150));
      await shot(G, '09-xss-flex-item');
      await G.page.keyboard.press('Escape');
      await visit(S, `${BASE}/flex/?me=1`, 'flex "my wall" manager (inputs hold hostile text)', { wait: '#fwMain .fw-wrap', expect: [], full: true, settle: 2000 });
      await visit(B, `${BASE}/flex/`, 'flex feed (signed in buyer)', { wait: '.fw-card:not(.is-skel)', expect: [], full: true });
      await visit(S, store(), 'home page as the hostile seller: Top collections', { wait: '#colList .col-row:not(.col-skel)', expect: [] });
      const t = await S.page.evaluate(() => { document.querySelector('#colMore') && document.querySelector('#colMore').click(); return document.body.innerText.toLowerCase(); });
      check('XSS: leaderboard (expanded) never executes script', (await S.page.evaluate(() => window.__xss)) === undefined);
    });
    check(`all ${pageLog.length} hostile pages rendered without any script, alert() or dialog`, dialogs.length === 0, dialogs.join(' | '));

    // -------------------------------------------------------------- open redirect
    await step('malicious #/login?next= values never leave the site (guest)', async () => {
      const evil = [['//evil.example', 'protocol-relative //evil.example'], ['https://evil.example', 'absolute https://evil.example'], ['javascript:alert(1)', 'javascript:alert(1)'], ['/\\evil.example', 'backslash /\\evil.example'], ['%2F%2Fevil.example', 'encoded //evil.example']];
      let n = 0;
      for (const [next, label] of evil) {
        const a = await mk('redirect-' + (++n));
        const hits = [];
        await a.ctx.route(/evil\.example/, (route) => { hits.push(route.request().url()); route.abort(); });
        a.page.on('framenavigated', (f) => { if (f === a.page.mainFrame() && !f.url().startsWith(BASE) && f.url() !== 'about:blank') hits.push('nav:' + f.url()); });
        try {
          await a.page.goto(store(`#/login?next=${encodeURIComponent(next)}`));
          await a.page.waitForSelector('#authForm', { timeout: 20000 });
          await sleep(1100);
          await a.page.fill('#authEmail', ACCOUNTS.customer2); await a.page.fill('#authPass', lib.DEMO_PASSWORD);
          await a.page.click('#authSubmit');
          await a.page.waitForSelector('#authForm', { state: 'hidden', timeout: 25000 });
          await sleep(1800);
          const u = new URL(a.page.url());
          check(`open redirect: next=${label} stays on this site after sign-in`, u.origin === new URL(BASE).origin && hits.length === 0 && !/^javascript:/i.test(a.page.url()), `${a.page.url()} ${hits.join(',')}`);
          check(`open redirect: next=${label}: no dialog / script ran`, (await a.page.evaluate(() => window.__xss)) === undefined && dialogs.length === 0, dialogs.join('|'));
        } finally { await a.close(); }
      }
    });
    await step('malicious next while already signed in, and a valid next still works', async () => {
      const p = B.page; const hits = [];
      await B.ctx.route(/evil\.example/, (route) => { hits.push(route.request().url()); route.abort(); });
      for (const next of ['//evil.example', 'https://evil.example', 'javascript:alert(1)', '/\\evil.example']) {
        await p.goto(store('#/')); await p.goto(store(`#/login?next=${encodeURIComponent(next)}`)); await sleep(1500);
        check(`signed-in visit of #/login?next=${next} stays on the site`, new URL(p.url()).origin === new URL(BASE).origin && hits.length === 0 && !/login/.test(p.url().split('#')[1] || ''), p.url());
      }
      await p.goto(store('#/')); await p.goto(store(`#/login?next=${encodeURIComponent('/#/orders')}`)); await sleep(1500);
      check('a same-site next (/#/orders) is honoured', /#\/orders/.test(p.url()), p.url());
      await p.goto(store('#/')); await p.goto(store(`#/login?next=${encodeURIComponent('/flex/')}`)); await p.waitForURL(/\/flex\//, { timeout: 15000 }).catch(() => {});
      check('a same-site next (/flex/) is honoured', /\/flex\//.test(p.url()), p.url());
    });
    // images of OTHER agents' throwaway products (shared database) may be missing: not a finding about this build
    G.problems = G.problems.filter((x) => !(/HTTP 404 GET \/api\/auctions\//.test(x) && !x.includes(auction.id)));   // another agent's auction deleted while it was featured
    A.problems = A.problems.filter((x) => !/\/assets\/wear\/p2\.png|product\/x\/1\.png/.test(x));
    for (const a of [G, B, S, A]) a.assertClean(a.label);
  } finally {
    for (const a of [G, B, S, A]) await a.close();
  }
}
