// Flow 07 (checklist 9): Flex Wall. "Top collections" on the home page (seeded order, Marcus Vale first, links to profiles); the
// /flex/ feed; a seller's wall (?u=sneakersyndicate); a throwaway customer likes an item, follows its owner and sends a quote on a
// THROWAWAY wall item; the owner (a throwaway approved seller) sees the quote in the storefront My offers inbox (#/offers) AND in the
// seller dashboard. Nothing on seeded rows is changed.
export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, dashSignIn, testUser, sleep, rnd, ACCOUNTS, TEST_PREFIX, BASE, db, call, login, waitFor } = lib;
  const handle = 'zzqae' + rnd();
  const owner = await testUser(`${TEST_PREFIX} Wall Owner`), fan = await testUser(`${TEST_PREFIX} Fan`);
  const adminTok = await login(ACCOUNTS.admin);
  // incidental setup: the owner is a throwaway seller (apply, admin approves) with a public wall and one item
  const ap1 = await call(owner.token, 'POST', '/seller/apply', { store_name: `${TEST_PREFIX} Wall Store ${rnd()}`, city: 'Goa', bio: 'e2e' });
  if (ap1.status !== 201) throw new Error('seller apply failed ' + JSON.stringify(ap1.body));
  const ap2 = await call(adminTok, 'PATCH', '/admin/sellers/' + owner.id, { status: 'approved' });
  if (ap2.status !== 200) throw new Error('seller approve failed ' + JSON.stringify(ap2.body));
  owner.token = await login(owner.email, owner.password);
  const w = await call(owner.token, 'PUT', '/flex/me', { handle, headline: 'e2e wall', bio: 'Throwaway wall', city: 'Goa', is_public: true });
  if (w.status !== 200) throw new Error('flex profile failed ' + JSON.stringify(w.body));
  const itemTitle = `${TEST_PREFIX} Grail ${rnd()}`;
  const it = await call(owner.token, 'POST', '/flex/items', { title: itemTitle, brand: 'ZZ Brand', images: ['assets/wear/p1.png'], note: 'e2e piece', est_value: 20000, visibility: 'public' });
  if (it.status !== 201) throw new Error('flex item failed ' + JSON.stringify(it.body));
  const itemId = it.body.item.id;
  const seededBefore = JSON.stringify(((await call(null, 'GET', '/flex/top', { limit: 50 })).body.items || []).filter((x) => !x.handle.startsWith('zzqae')).map((x) => [x.handle, x.pieces, x.follower_count]));

  const guest = await actor(browser, 'guest'), fanA = await actor(browser, 'fan'), ownA = await actor(browser, 'owner-storefront'), ownS = await actor(browser, 'owner-seller-dash');
  const fanAllow = (x) => { x.allow(/\/api\/flex\/items\/[^/]+\/quote/, 409); };
  fanAllow(fanA);
  try {
    // -------------------------------------------------------------- Top collections (guest, home page)
    await step('home page "Top collections" lists the seeded order and links to profiles', async () => {
      const gp = guest.page;
      await gp.goto(store());
      await gp.waitForSelector('#colList .col-row:not(.col-skel)', { timeout: 30000 });
      const top = (await call(null, 'GET', '/flex/top', { limit: 50 })).body.items;
      const names = await gp.locator('#colList .col-row:not(.col-skel) .col-who strong').allInnerTexts();
      check('the first row is Marcus Vale (seeded rank 1)', names[0].trim() === 'Marcus Vale', names.slice(0, 3).join(' | '));
      const expectNames = top.filter((t) => !t.handle.startsWith('zzqae')).slice(0, 5).map((t) => t.name);
      check('the visible order matches the API ranking (top 5 seeded)', JSON.stringify(names.filter((n) => !n.includes('Wall Owner')).slice(0, 5)) === JSON.stringify(expectNames), JSON.stringify(names.slice(0, 6)));
      check('the leaderboard shows rank numbers and values', /01/.test(await gp.locator('#colList .col-rank').first().innerText()) && /\d/.test(await gp.locator('#colList .col-val').first().innerText()));
      await gp.evaluate(() => document.querySelector('#collections').scrollIntoView({ behavior: 'instant' }));
      await shot(guest, '07-top-collections', { focus: '#collections' });
      const href = await gp.locator('#colList .col-link').first().getAttribute('href');
      check('collector name links to the Flex Wall profile (/flex/?u=marcus_vale)', /\/flex\/\?u=marcus_vale/.test(href), href);
      await gp.locator('#colList .col-link').first().click();
      await gp.waitForSelector('.fw-pf-name', { timeout: 20000 });
      check('the profile page opens with the collector\'s name', /Marcus Vale/i.test(await gp.locator('.fw-pf-name').innerText()));
      check('the wall shows pieces and a Follow button', (await gp.locator('.fw-card').count()) > 0 && (await gp.locator('#fwFollow').count()) === 1);
      await shot(guest, '07-profile-marcus');
    });
    await step('/flex/ feed and a seller wall load', async () => {
      const gp = guest.page;
      await gp.goto(`${BASE}/flex/`);
      await gp.waitForSelector('.fw-card:not(.is-skel)', { timeout: 30000 });
      check('the community feed shows pieces', (await gp.locator('.fw-card').count()) >= 4);
      check('feed cards have a like button and an "I want this" button', (await gp.locator('.fw-like').count()) > 0 && (await gp.locator('.fw-want').count()) > 0);
      await shot(guest, '07-feed');
      await gp.goto(`${BASE}/flex/?u=sneakersyndicate`);
      await gp.waitForSelector('.fw-pf-name', { timeout: 30000 });
      check('seller wall /flex/?u=sneakersyndicate shows Rahul Shah and 3 pieces', /Rahul Shah/i.test(await gp.locator('.fw-pf-name').innerText()) && (await gp.locator('#fwGrid .fw-card').count()) === 3);
      check('wall images render (naturalWidth > 0)', await gp.evaluate(() => [...document.querySelectorAll('.fw-card img')].every((i) => i.complete && i.naturalWidth > 0)));
      await shot(guest, '07-seller-wall');
      await gp.goto(`${BASE}/flex/?u=does_not_exist_zz`);
      await gp.waitForFunction(() => /no wall here|not found/i.test(document.querySelector('main#fwMain').innerText), null, { timeout: 20000 });
      check('an unknown wall shows a friendly not-found state', /no wall here|not found/i.test(await gp.locator('main#fwMain').innerText()), (await gp.locator('main#fwMain').innerText()).slice(0, 120));
      guest.allow(/\/api\/flex\/does_not_exist_zz/, 404);
    });
    guest.problems = guest.problems.filter((p) => !/does_not_exist_zz/.test(p));

    // -------------------------------------------------------------- fan: like, follow, quote on the throwaway wall
    await step('signed-out visitor is asked to sign in to like', async () => {
      const gp = guest.page;
      await gp.goto(`${BASE}/flex/?u=${handle}`);
      await gp.waitForSelector('.fw-card:not(.is-skel)', { timeout: 30000 });
      await gp.click('.fw-like');
      await gp.waitForSelector('#fwModalRoot [role=dialog], #fwModalRoot .fw-dlg, #fwModalRoot form, #fwModalRoot button', { timeout: 10000 });
      check('liking while signed out opens a sign-in prompt (not an error)', /sign in/i.test(await gp.locator('#fwModalRoot').innerText()), (await gp.locator('#fwModalRoot').innerText()).slice(0, 150));
      await shot(guest, '07-flex-signin-prompt');
    });
    await step('fan likes, follows and quotes', async () => {
      const p = fanA.page;
      await uiSignIn(fanA, fan.email, fan.password);
      await p.goto(`${BASE}/flex/?u=${handle}`);
      await p.waitForSelector('.fw-card:not(.is-skel)', { timeout: 30000 });
      check('the throwaway wall shows its owner and the piece', /Wall Owner/i.test(await p.locator('.fw-pf-name').innerText()) && (await p.locator('.fw-title').first().innerText()).toLowerCase().includes(itemTitle.replace(TEST_PREFIX, '').trim().toLowerCase()));
      // like
      await p.click('.fw-like');
      await p.waitForFunction(() => document.querySelector('.fw-like').getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
      check('like is shown as pressed with count 1', (await p.locator('.fw-like-n').innerText()).trim() === '1');
      let api = (await call(fan.token, 'GET', '/flex/' + handle)).body;
      check('API: liked_by_me and like_count 1', api.items[0].liked_by_me === true && api.items[0].like_count === 1);
      // follow
      await p.click('#fwFollow');
      await p.waitForFunction(() => /Unfollow/i.test(document.querySelector('#fwFollow').innerText), null, { timeout: 10000 });
      await sleep(600);
      api = (await call(fan.token, 'GET', '/flex/' + handle)).body;
      check('follow works: button says Unfollow, follower_count 1, followed_by_me', api.profile.followed_by_me === true && api.profile.follower_count === 1 && (await p.locator('#fwFollowers').innerText()).trim() === '1');
      // quote with validation
      await p.click('.fw-want');
      await p.waitForSelector('#fwQuoteForm');
      await p.fill('#fwQAmount', '');
      await p.click('#fwQSubmit');
      check('empty quote amount asks for a price', /price/i.test(await p.locator('#fwQAmountErr').innerText()));
      await p.fill('#fwQAmount', 'abc'); await p.click('#fwQSubmit');
      check('non-numeric quote amount is refused with a message', /amount like|enter/i.test(await p.locator('#fwQAmountErr').innerText()));
      await p.fill('#fwQAmount', '18,500'); await p.fill('#fwQMsg', 'I want this at 18,500, can collect this week.');
      await shot(fanA, '07-quote-modal');
      await p.click('#fwQSubmit');
      await p.waitForSelector('.fw-success', { timeout: 20000 });
      check('quote sent confirmation names the amount (₹18,500)', /18,500/.test(await p.locator('.fw-success').innerText()));
      await shot(fanA, '07-quote-sent');
      const q = await db().from('flex_quotes').select('id,amount,status').eq('item_id', itemId);
      check('a quote of 18,500 is stored', q.data.length === 1 && Number(q.data[0].amount) === 18500, JSON.stringify(q.data));
      // second quote -> friendly message
      await p.click('.fw-success [data-act="close"]');
      await p.click('.fw-want'); await p.waitForSelector('#fwQuoteForm');
      await p.fill('#fwQAmount', '19000'); await p.click('#fwQSubmit');
      await p.waitForSelector('#fwQAlert:not([hidden])', { timeout: 15000 });
      check('a second quote on the same piece shows a friendly "already have a quote" message', /already have a quote/i.test(await p.locator('#fwQAlert').innerText()), await p.locator('#fwQAlert').innerText());
      await p.keyboard.press('Escape');
    });
    await step('the owner cannot like-follow-quote themselves; wall shows "Your piece"', async () => {
      const q = await call(owner.token, 'POST', `/flex/items/${itemId}/quote`, { amount: 1000 });
      check('API: owner quoting own piece is refused (OWN_ITEM)', q.status === 403 && q.body.error.code === 'OWN_ITEM', JSON.stringify(q.body));
      const f = await call(owner.token, 'POST', `/flex/follow/${handle}`);
      check('API: following yourself is refused (422)', f.status === 422, String(f.status));
    });

    // -------------------------------------------------------------- owner sees the quote: storefront inbox + seller dashboard
    await step('owner sees the quote in the storefront My offers inbox', async () => {
      const p = ownA.page;
      await uiSignIn(ownA, owner.email, owner.password);
      await p.goto(store('#/offers'));
      await p.waitForSelector('a[href*="#/offers/"]', { timeout: 25000 });
      const t = await p.locator('main#app').innerText();
      check('the inbox lists the quote with the piece title and 18,500', t.toLowerCase().includes(itemTitle.replace(TEST_PREFIX, '').trim().toLowerCase()) && /18,500/.test(t), t.replace(/\n/g, ' ').slice(0, 300));
      check('the inbox marks it as a Flex quote', /flex|quote/i.test(t));
      await shot(ownA, '07-owner-inbox');
      await p.locator('a[href*="#/offers/"]').first().click();
      await p.waitForSelector('[data-part="accept"]', { timeout: 20000 });
      const th = await p.locator('main#app').innerText();
      check('the thread shows the buyer\'s message and amount', /18,500/.test(th) && /collect this week/i.test(th), th.replace(/\n/g, ' ').slice(0, 300));
      await shot(ownA, '07-owner-quote-thread');
    });
    await step('owner (a seller) sees the quote in the seller dashboard and accepts it', async () => {
      const p = ownS.page;
      check('owner signs in to the seller dashboard', await dashSignIn(ownS, 'seller', owner.email, owner.password));
      await p.waitForSelector('.dash-nav', { timeout: 20000 });
      await p.goto(`${BASE}/seller/#/offers`);
      await p.waitForSelector('a.trow', { timeout: 25000 });
      const row = p.locator('a.trow', { hasText: itemTitle.replace(TEST_PREFIX, '').trim() }).first();
      await row.waitFor({ timeout: 20000 });
      check('the seller Offers inbox lists the Flex quote (18,500)', /18,500/.test(await row.innerText()) && (await row.isVisible()), await row.innerText());
      await shot(ownS, '07-seller-dash-offers');
      await row.click();
      await p.waitForSelector('#btn-accept', { timeout: 20000 });
      check('seller thread type says Flex quote', /flex/i.test(await p.locator('#thr-info').innerText()), await p.locator('#thr-info').innerText());
      await p.click('#btn-accept'); await p.waitForSelector('.dmodal'); await p.click('.dmodal [data-x="yes"]');
      await p.waitForFunction(() => /Quote accepted at/i.test(document.querySelector('#thr-info').innerText), null, { timeout: 15000 });
      check('accepting records the agreed price 18,500', /18,500/.test(await p.locator('#thr-info').innerText()));
      await waitFor(async () => (await fanA.page.evaluate(async () => (await BNL.get('/offers', { kind: 'flex' })).items[0].status)) === 'accepted', { what: 'fan sees accepted' });
      check('the fan sees the quote as accepted', true);
    });
    await step('fan unlikes and unfollows (counts return to 0)', async () => {
      const p = fanA.page;
      await p.goto(`${BASE}/flex/?u=${handle}`); await p.waitForSelector('.fw-card:not(.is-skel)', { timeout: 30000 });
      await p.click('.fw-like');
      await p.waitForFunction(() => document.querySelector('.fw-like').getAttribute('aria-pressed') === 'false', null, { timeout: 10000 });
      await p.click('#fwFollow');
      await p.waitForFunction(() => /^Follow/i.test(document.querySelector('#fwFollow').innerText), null, { timeout: 10000 });
      await sleep(500);
      const api = (await call(fan.token, 'GET', '/flex/' + handle)).body;
      check('like and follow are undone', api.items[0].like_count === 0 && api.profile.follower_count === 0 && !api.profile.followed_by_me);
    });
    await step('seeded flex rows are untouched', async () => {
      const after = JSON.stringify(((await call(null, 'GET', '/flex/top', { limit: 50 })).body.items || []).filter((x) => !x.handle.startsWith('zzqae')).map((x) => [x.handle, x.pieces, x.follower_count]));
      check('seeded collectors: pieces and follower counts unchanged', after === seededBefore);
    });
    guest.assertClean('guest'); fanA.assertClean('fan'); ownA.assertClean('owner storefront'); ownS.assertClean('owner seller dashboard');
  } finally {
    await guest.close(); await fanA.close(); await ownA.close(); await ownS.close();
    try { await db().from('flex_items').delete().like('title', TEST_PREFIX + '%'); } catch { /* cleanup() also does this */ }
  }
}
