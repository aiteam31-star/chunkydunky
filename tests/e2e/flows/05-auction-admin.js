// Flow 05 (checklist 7): the admin creates an auction through the admin UI (title, start/end, pass amount, cover image, two lots with
// starting bid, base/reserve bid, increment), publishes it; it shows in the storefront Auctions section AND the homepage featured
// slide with a countdown and a "Reserve your pass" button. (The live part is flow 06.)
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, dashSignIn, sleep, rnd, ACCOUNTS, TEST_PREFIX, BASE, db, pngBuffer, call, waitFor } = lib;
  const title = `${TEST_PREFIX} Auction ${rnd()}`;
  const shortTitle = title.replace(TEST_PREFIX, '').trim();
  const adm = await actor(browser, 'admin');
  const guest = await actor(browser, 'guest');
  const ap = adm.page, gp = guest.page;
  let auctionId = null;
  const uploads = [];
  const pad = (n) => String(n).padStart(2, '0');
  const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const startAt = new Date(Date.now() + 3 * 60 * 1000), endAt = new Date(Date.now() + 30 * 60 * 1000);
  try {
    check('admin signs in through the admin dashboard gate', await dashSignIn(adm, 'admin', ACCOUNTS.admin));
    await ap.waitForSelector('.dash-nav');

    await step('admin creates the draft auction (with cover image) in the UI', async () => {
      await ap.goto(`${BASE}/admin/#/auctions`);
      await ap.waitForSelector('#aNewBtn', { timeout: 20000 });
      await shot(adm, '05-admin-auctions');
      await ap.click('#aNewBtn');
      await ap.waitForSelector('#aNew');
      await ap.fill('#af-title', title);
      await ap.fill('#af-desc', 'Created by the e2e suite. Two lots, simulated pass.');
      await ap.fill('#af-start', local(endAt)); await ap.fill('#af-end', local(startAt));
      await ap.click('#aNew .btn-primary');
      check('end before start is refused with a clear message', /end time must be after/i.test(await ap.locator('#aNewErr').innerText()), await ap.locator('#aNewErr').innerText());
      await ap.fill('#af-start', local(startAt)); await ap.fill('#af-end', local(endAt));
      await ap.fill('#af-pass', '750');
      await ap.setInputFiles('#af-cover', { name: 'cover.png', mimeType: 'image/png', buffer: pngBuffer() });
      await ap.waitForFunction(() => /Uploaded/i.test(document.querySelector('#coverMsg').innerText), null, { timeout: 30000 });
      await shot(adm, '05-admin-new-auction');
      await ap.click('#aNew .btn-primary');
      await ap.waitForURL(/#\/auctions\/[0-9a-f-]{36}/, { timeout: 20000 });
      auctionId = ap.url().match(/auctions\/([0-9a-f-]{36})/)[1];
      const r = (await db().from('auctions').select('*').eq('id', auctionId).single()).data;
      check('stored as a draft with pass 750 and the cover image', r.status === 'draft' && Number(r.pass_token_amount) === 750 && !!r.cover_image, JSON.stringify({ s: r.status, p: r.pass_token_amount, c: r.cover_image }));
      if (r.cover_image) uploads.push(r.cover_image);
      check('start/end are stored about 3 and 30 minutes ahead', Math.abs(Date.parse(r.starts_at) - startAt.getTime()) < 90e3 && Math.abs(Date.parse(r.ends_at) - endAt.getTime()) < 90e3, `${r.starts_at} ${r.ends_at}`);
      await ap.waitForSelector('#aHead h1');
      check('detail page shows the draft; Publish is disabled until a lot exists', await ap.locator('[data-life="publish"]').isDisabled());
    });
    await step('a draft auction is not visible to customers', async () => {
      const list = await call(null, 'GET', '/auctions');
      check('public /api/auctions does not list the draft', !list.body.items.some((x) => x.id === auctionId));
      check('public /api/auctions/:id answers 404 for the draft', (await call(null, 'GET', '/auctions/' + auctionId)).status === 404);
    });
    const addLot = async (t, brand, start, reserve, inc) => {
      await ap.click('#addLot');
      await ap.waitForSelector('#lotForm');
      await ap.fill('#lt', t); await ap.fill('#lb', brand); await ap.fill('#ld', 'Lot made by the e2e suite');
      await ap.fill('#ls', String(start)); await ap.fill('#lr', String(reserve)); await ap.fill('#li', String(inc));
      await ap.setInputFiles('#lotFile', { name: 'lot.png', mimeType: 'image/png', buffer: pngBuffer() });
      await ap.waitForFunction(() => /Uploaded/i.test(document.querySelector('#lotUp').innerText), null, { timeout: 30000 });
    };
    await step('admin adds two lots (validation, then saved)', async () => {
      await addLot(`${TEST_PREFIX} Lot A ${rnd()}`, 'ZZ Brand', 5000, 3000, 500);
      await ap.click('#lotForm .btn-primary');
      check('reserve below the starting bid is refused', /reserve cannot be lower/i.test(await ap.locator('#lotErr').innerText()), await ap.locator('#lotErr').innerText());
      await ap.fill('#lr', '9000');
      await shot(adm, '05-admin-add-lot');
      await ap.click('#lotForm .btn-primary');
      await ap.waitForFunction(() => document.querySelectorAll('#aLots tbody tr').length === 1, null, { timeout: 15000 });
      await addLot(`${TEST_PREFIX} Lot B ${rnd()}`, 'ZZ Brand', 8000, 12000, 1000);
      await ap.click('#lotForm .btn-primary');
      await ap.waitForFunction(() => document.querySelectorAll('#aLots tbody tr').length === 2, null, { timeout: 15000 });
      const lots = (await db().from('auction_lots').select('id,title,starting_bid,min_increment,images_json,position').eq('auction_id', auctionId).order('position')).data;
      check('two lots stored with their starting bids and increments', lots.length === 2 && Number(lots[0].starting_bid) === 5000 && Number(lots[1].min_increment) === 1000, JSON.stringify(lots.map((l) => [l.starting_bid, l.min_increment])));
      lots.forEach((l) => (l.images_json || []).forEach((u) => uploads.push(u)));
      const res = (await db().from('auction_lot_reserves').select('lot_id,base_bid').in('lot_id', lots.map((l) => l.id))).data;
      check('hidden reserves (base bids 9,000 and 12,000) are stored privately', res.length === 2 && res.map((x) => Number(x.base_bid)).sort((a, b) => a - b).join() === '9000,12000', JSON.stringify(res));
      const tbl = await ap.locator('#aLots').innerText();
      check('lot table shows the reserve to the admin', /9,000/.test(tbl) && /12,000/.test(tbl));
      await shot(adm, '05-admin-auction-lots');
    });
    await step('admin publishes the auction', async () => {
      await ap.click('[data-life="publish"]');
      await ap.waitForSelector('.dmodal');
      await ap.click('.dmodal [data-x="yes"]');
      await waitFor(async () => (await db().from('auctions').select('status').eq('id', auctionId).single()).data.status === 'scheduled', { what: 'scheduled' });
      check('auction is scheduled after Publish', true);
      await ap.waitForSelector('[data-life="start"]');
      await shot(adm, '05-admin-published');
    });
    await step('API: customers see the auction and never the reserve', async () => {
      const d = await call(null, 'GET', '/auctions/' + auctionId);
      check('public auction has 2 lots and status scheduled', d.status === 200 && d.body.lots.length === 2 && d.body.auction.status === 'scheduled', JSON.stringify(d.body && d.body.auction && d.body.auction.status));
      check('no reserve / base bid / identity fields leak in the public payload', !/base_bid|reserve_amount|winner_id|current_bidder_id|user_id/.test(JSON.stringify(d.body)));
      check('lot min_next_bid equals the starting bid', d.body.lots.every((l) => l.min_next_bid === l.starting_bid));
    });
    await step('storefront: Auctions section lists it and the homepage slide shows countdown + Reserve your pass', async () => {
      await gp.goto(store('#/auctions'));
      await gp.waitForSelector('#auction [data-bauc-feat], #auction .bauc-lots', { timeout: 30000 });
      await sleep(1500);
      const next = (await call(null, 'GET', '/auctions/next')).body.auction;
      const text = await gp.locator('#auction').innerText();
      if (next && next.id === auctionId) {
        check('the homepage slide features this auction (title)', text.toLowerCase().includes(shortTitle.toLowerCase()), text.slice(0, 300));
      } else {
        // another (shared-database) auction is earlier: open ours from the list
        check('the auction is listed under "More auctions" (another auction is featured)', text.toLowerCase().includes(shortTitle.toLowerCase()), text.slice(0, 300));
        await gp.locator('.bauc-ocard', { hasText: shortTitle }).locator('[data-bauc-act="feature"]').click();
        await sleep(1200);
      }
      const feat = await gp.locator('#auction [data-bauc-feat]').innerText();
      check('slide shows the auction title and both lot titles', feat.toLowerCase().includes(shortTitle.toLowerCase()) && /lot a/i.test(feat) && /lot b/i.test(feat), feat.slice(0, 300));
      check('slide has a countdown with seconds that ticks', await (async () => {
        const a = await gp.locator('#auction [data-cd] [data-u="s"]').innerText(); await sleep(2100); const b = await gp.locator('#auction [data-cd] [data-u="s"]').innerText(); return a !== b;
      })());
      const m = Number(await gp.locator('#auction [data-cd] [data-u="m"]').innerText());
      check('countdown reads about 2-3 minutes to the start', m >= 1 && m <= 3, String(m));
      check('"Reserve your pass" button with the pass price is shown', /Reserve your pass\s*·\s*₹750/i.test(await gp.locator('#auction .bauc-passbtn').innerText()), await gp.locator('#auction .bauc-passbtn').innerText());
      check('lots show starting bids (5,000 and 8,000) but not the reserves', /5,000/.test(feat) && /8,000/.test(feat) && !/9,000|12,000/.test(feat));
      check('cover image renders (naturalWidth > 0)', await gp.evaluate(() => { const i = document.querySelector('#auction .bauc-cover img'); return !!i && i.complete && i.naturalWidth > 0; }));
      await gp.evaluate(() => document.querySelector('#auction').scrollIntoView());
      await sleep(300);
      await shot(guest, '05-storefront-auction', { focus: '#auction .bauc-feat' });
      await gp.click('#auction .bauc-passbtn');
      await gp.waitForSelector('#authForm, .bauc-modal', { timeout: 15000 });
      check('guest clicking Reserve your pass is asked to sign in', (await gp.locator('#authForm').count()) > 0 || /sign in/i.test(await gp.locator('#modalCard').innerText()));
      await gp.keyboard.press('Escape');
    });
    adm.assertClean('admin'); guest.assertClean('storefront');
  } finally {
    try {
      for (const u of uploads) {
        const m = String(u).match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
        if (m) await db().storage.from(m[1]).remove([decodeURIComponent(m[2])]);
      }
    } catch { /* best effort */ }
    await adm.close(); await guest.close();
  }
}
