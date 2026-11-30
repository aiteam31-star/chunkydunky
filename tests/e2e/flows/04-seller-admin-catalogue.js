// Flow 04 (checklist 6): a seller creates a product with an uploaded PNG in the seller dashboard (pending, NOT on the storefront),
// edits price (stays live) and name (back to pending), hides/unhides; the admin approves in the admin dashboard; it shows on the
// storefront; hidden products disappear; rejected products show the reason to the seller; admin approves a throwaway seller.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, dashSignIn, testUser, sleep, rnd, ACCOUNTS, TEST_PREFIX, BASE, db, pngBuffer, call, waitFor } = lib;
  const nm = `Catalogue ${rnd()}`;
  const fullName = `${TEST_PREFIX} ${nm}`;
  const seller = await actor(browser, 'seller1');
  const adm = await actor(browser, 'admin');
  const guest = await actor(browser, 'guest');
  const sp = seller.page, ap = adm.page, gp = guest.page;
  let pid = null, uploaded = [];
  const publicHas = async (q) => (await call(null, 'GET', '/products', { q, page_size: 50 })).body.items.map((p) => p.id);
  const prodRow = async () => (await db().from('products').select('id,status,is_hidden,price,name,reject_reason,images_json').eq('id', pid).single()).data;
  const adminRow = (page) => page.locator('table.dtable tbody tr', { hasText: nm });
  try {
    check('seller1 signs in through the seller dashboard gate', await dashSignIn(seller, 'seller', ACCOUNTS.seller1));
    check('admin signs in through the admin dashboard gate', await dashSignIn(adm, 'admin', ACCOUNTS.admin));
    await sp.waitForSelector('.dash-nav'); await ap.waitForSelector('.dash-nav');
    await shot(seller, '04-seller-overview');
    await shot(adm, '04-admin-overview');

    // -------------------------------------------------------------- create with an uploaded PNG
    await step('seller creates a product with an uploaded PNG image', async () => {
      await sp.goto(`${BASE}/seller/#/products/new`);
      await sp.waitForSelector('#pf');
      await sp.click('#pf-save');
      check('empty form shows field errors and is not submitted', /fix the highlighted/i.test(await sp.locator('#pf-formerr').innerText()) && (await sp.locator('#err-images').innerText()).length > 0);
      await sp.selectOption('#pf-category', 'sneakers');
      await sp.selectOption('#pf-condition', 'Like New');
      await sp.fill('#pf-brand', 'ZZ Brand');
      await sp.fill('#pf-size', 'UK 9');
      await sp.fill('#pf-name', fullName);
      await sp.fill('#pf-description', 'Throwaway listing made by the e2e suite.');
      await sp.fill('#pf-price', 'abc'); await sp.click('#pf-save');
      check('a non-numeric price is refused with a message', (await sp.locator('#err-price').innerText()).length > 0, await sp.locator('#err-price').innerText());
      await sp.fill('#pf-price', '3,333'); await sp.fill('#pf-retail', '5000');
      await sp.setInputFiles('#pf-file', { name: 'e2e.png', mimeType: 'image/png', buffer: pngBuffer() });
      await sp.waitForSelector('#pf-imgs .img-card:not(.is-uploading)', { timeout: 30000 });
      check('uploaded photo is ready (no error state)', (await sp.locator('#pf-imgs .img-card.is-error').count()) === 0 && (await sp.locator('#pf-imgs .img-card').count()) === 1);
      await shot(seller, '04-seller-new-product');
      await sp.click('#pf-save');
      await sp.waitForURL(/#\/products\/pending/, { timeout: 30000 });
      const r = await waitFor(async () => (await db().from('products').select('id,status,images_json,price,seller_id').eq('name', fullName).maybeSingle()).data, { what: 'product row' });
      pid = r.id; uploaded = r.images_json || [];
      check('product saved as pending with price 3333', r.status === 'pending' && Number(r.price) === 3333, JSON.stringify({ s: r.status, p: r.price }));
      check('the uploaded image is stored in Supabase Storage (public https URL)', uploaded.length === 1 && /^https:\/\/.+supabase\.co\/storage\//.test(uploaded[0]), JSON.stringify(uploaded));
      const img = await fetch(uploaded[0]);
      check('the stored image is publicly readable as image/png', img.ok && /image\/png/.test(img.headers.get('content-type') || ''), `${img.status} ${img.headers.get('content-type')}`);
      await sp.waitForSelector('.prow, table', { timeout: 15000 });
      check('seller sees it under "Pending approval"', (await sp.locator('main#dMain').innerText()).includes(nm));
      await shot(seller, '04-seller-pending');
    });
    await step('a pending product is NOT on the storefront', async () => {
      check('public API does not list the pending product', !(await publicHas(nm)).includes(pid));
      const direct = await call(null, 'GET', '/products/' + pid);
      check('public product URL answers 404 for anonymous visitors', direct.status === 404, String(direct.status));
      await gp.goto(store()); await gp.waitForSelector('#grid .kcard', { timeout: 30000 });
      await gp.click('[data-action="open-search"]'); await gp.fill('#searchInput', nm); await sleep(500);
      check('storefront search does not show it', (await gp.locator('#searchResults .sr-row').count()) === 0);
      await gp.keyboard.press('Escape');
    });

    // -------------------------------------------------------------- admin approves in the dashboard
    await step('admin sees it in the pending queue and approves it', async () => {
      await ap.goto(`${BASE}/admin/#/products`);
      await ap.waitForSelector('#pSearch', { timeout: 20000 });
      await ap.fill('#pq', nm); await ap.click('#pSearch button');
      await adminRow(ap).waitFor({ timeout: 15000 });
      await shot(adm, '04-admin-pending-queue');
      await adminRow(ap).locator('[data-pview]').first().click();
      await ap.waitForSelector('.dmodal');
      check('review dialog shows name, seller and the photo', /Review product/i.test(await ap.locator('.dmodal').innerText()) && (await ap.locator('.dmodal .gallery img').count()) === 1 && /Sneaker Syndicate/.test(await ap.locator('.dmodal').innerText()));
      await shot(adm, '04-admin-review');
      await ap.click('.dmodal [data-pact="approve"]');
      await waitFor(async () => (await prodRow()).status === 'live', { what: 'live' });
      check('approving makes the product live', true);
    });
    await step('approved product appears on the storefront', async () => {
      check('public API lists it', (await publicHas(nm)).includes(pid));
      await gp.reload(); await gp.waitForSelector('#grid .kcard', { timeout: 30000 });
      await gp.click('[data-action="open-search"]'); await gp.fill('#searchInput', nm); await sleep(500);
      check('storefront search shows it', (await gp.locator('#searchResults .sr-row').count()) === 1);
      await gp.click('#searchResults .sr-row'); await gp.waitForSelector('#pdActions .btn');
      const t = await gp.locator('main#app').innerText();
      check('product page shows name, price 3,333 and the uploaded image', t.toLowerCase().includes(nm.toLowerCase()) && /3,333/.test(t) && (await gp.locator('#pdImg img').first().getAttribute('src')).includes('supabase.co'));
      check('uploaded image really renders (naturalWidth > 0)', await gp.evaluate(() => { const i = document.querySelector('#pdImg img'); return i && i.complete && i.naturalWidth > 0; }));
      await shot(guest, '04-storefront-approved');
    });

    // -------------------------------------------------------------- edit: price keeps it live, name sends it back to pending
    await step('editing the price keeps the product live', async () => {
      await sp.goto(`${BASE}/seller/#/products/${pid}`);
      await sp.waitForSelector('#pf-price');
      check('edit form is pre-filled', (await sp.inputValue('#pf-name')) === fullName && /3333|3,333/.test(await sp.inputValue('#pf-price')));
      await sp.fill('#pf-price', '3500');
      check('price-only change shows no re-approval notice', await sp.locator('#pf-review').isHidden());
      await sp.click('#pf-save');
      await sp.waitForURL(/#\/products\/live/, { timeout: 20000 });
      const r = await prodRow();
      check('price is 3500 and status is still live', Number(r.price) === 3500 && r.status === 'live', JSON.stringify(r));
      check('storefront API shows the new price immediately', (await call(null, 'GET', '/products/' + pid)).body.product.price === 3500);
    });
    await step('editing the name sends the product back to pending', async () => {
      await sp.goto(`${BASE}/seller/#/products/${pid}`);
      await sp.waitForSelector('#pf-name');
      await sp.fill('#pf-name', fullName + ' v2');
      await sp.waitForSelector('#pf-review:not([hidden])');
      check('a re-approval notice appears when the name changes', /needs approval/i.test(await sp.locator('#pf-review').innerText()));
      await sp.click('#pf-save');
      await sp.waitForURL(/#\/products\/pending/, { timeout: 20000 });
      const r = await prodRow();
      check('status is pending again after a name change', r.status === 'pending', r.status);
      check('it disappeared from the storefront', !(await publicHas(nm)).includes(pid));
    });
    await step('admin re-approves; seller hides and unhides', async () => {
      await ap.goto(`${BASE}/admin/#/products`); await ap.waitForSelector('#pSearch');
      await ap.fill('#pq', nm); await ap.click('#pSearch button');
      await adminRow(ap).waitFor();
      await adminRow(ap).locator('[data-pact="approve"]').click();
      await waitFor(async () => (await prodRow()).status === 'live', { what: 'live again' });
      await sp.goto(`${BASE}/seller/#/products/live`);
      await sp.waitForSelector(`button[data-act="hide"][data-id="${pid}"]`, { timeout: 20000 });
      await sp.click(`button[data-act="hide"][data-id="${pid}"]`);
      await waitFor(async () => (await prodRow()).is_hidden === true, { what: 'hidden' });
      check('hiding removes it from the public catalogue', !(await publicHas(nm)).includes(pid));
      check('a hidden product answers 404 publicly', (await call(null, 'GET', '/products/' + pid)).status === 404);
      await sp.goto(`${BASE}/seller/#/products/hidden`);
      await sp.waitForSelector(`button[data-act="unhide"][data-id="${pid}"]`, { timeout: 20000 });
      await shot(seller, '04-seller-hidden');
      await sp.click(`button[data-act="unhide"][data-id="${pid}"]`);
      await waitFor(async () => (await prodRow()).is_hidden === false, { what: 'unhidden' });
      check('unhiding puts it back in the public catalogue', (await publicHas(nm)).includes(pid));
    });
    await step('rejected product shows the reason to the seller', async () => {
      await sp.goto(`${BASE}/seller/#/products/${pid}`); await sp.waitForSelector('#pf-name');
      await sp.fill('#pf-description', 'Updated description to trigger review.');
      await sp.click('#pf-save'); await sp.waitForURL(/#\/products\/pending/, { timeout: 20000 });
      await ap.goto(`${BASE}/admin/#/products`); await ap.waitForSelector('#pSearch');
      await ap.fill('#pq', nm); await ap.click('#pSearch button');
      await adminRow(ap).waitFor();
      await adminRow(ap).locator('[data-pact="reject"]').click();
      await ap.waitForSelector('.dmodal textarea');
      await ap.click('.dmodal button.btn-primary');
      check('rejecting without a reason is refused', /reason is required/i.test(await ap.locator('.toasts').innerText().catch(() => '')) || (await ap.locator('.dmodal').count()) > 0);
      await ap.fill('.dmodal textarea', 'Photos are too dark. Add a clear front view.');
      await ap.click('.dmodal button.btn-primary');
      await waitFor(async () => (await prodRow()).status === 'rejected', { what: 'rejected' });
      check('stored reject_reason', /too dark/.test((await prodRow()).reject_reason || ''));
      await sp.goto(`${BASE}/seller/#/products/rejected`);
      await sp.waitForSelector('.prow, table', { timeout: 15000 });
      check('seller list shows the rejection reason', /too dark/i.test(await sp.locator('main#dMain').innerText()), (await sp.locator('main#dMain').innerText()).slice(0, 200));
      await sp.goto(`${BASE}/seller/#/products/${pid}`); await sp.waitForSelector('#pf-name');
      check('seller edit page explains the rejection', /Rejected:.*too dark/is.test(await sp.locator('main#dMain').innerText()));
      await shot(seller, '04-seller-rejected');
      check('rejected product is not public', !(await publicHas(nm)).includes(pid));
    });

    // -------------------------------------------------------------- admin approves a throwaway seller application
    await step('admin approves a throwaway seller application', async () => {
      const u = await testUser();
      const store_name = `${TEST_PREFIX} Store ${rnd()}`;
      const ap1 = await call(u.token, 'POST', '/seller/apply', { store_name, city: 'Delhi', bio: 'e2e' });
      check('customer applied (pending)', ap1.status === 201 && ap1.body.seller.status === 'pending', JSON.stringify(ap1.body));
      await ap.goto(`${BASE}/admin/#/sellers`); await ap.waitForSelector('main#dMain table, main#dMain .empty', { timeout: 20000 });
      await ap.click('[data-tab="pending"]');
      const row = ap.locator('table.dtable tbody tr', { hasText: store_name });
      await row.waitFor({ timeout: 15000 });
      check('the pending queue also keeps the seeded application untouched (not approved here)', (await ap.locator('table.dtable tbody tr').count()) >= 2);
      await shot(adm, '04-admin-sellers-pending');
      await row.locator('[data-act="approve"]').click();
      await waitFor(async () => (await db().from('sellers').select('status').eq('user_id', u.id).maybeSingle()).data?.status === 'approved', { what: 'seller approved' });
      const prof = await db().from('profiles').select('role').eq('id', u.id).single();
      check('approval promotes the profile to role seller', prof.data.role === 'seller', JSON.stringify(prof.data));
      const me = await call(u.token, 'GET', '/auth/me');
      check('the new seller can now call /api/seller/me', (await call(u.token, 'GET', '/seller/me')).status === 200, JSON.stringify(me.body && me.body.profile && me.body.profile.role));
    });
    seller.assertClean('seller dashboard'); adm.assertClean('admin dashboard'); guest.assertClean('storefront');
  } finally {
    // storage objects uploaded by the test
    try {
      const refs = uploaded.map((u) => u.match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/)).filter(Boolean);
      for (const [, bucket, p] of refs) await db().storage.from(bucket).remove([decodeURIComponent(p)]);
    } catch { /* best effort */ }
    await seller.close(); await adm.close(); await guest.close();
  }
}
