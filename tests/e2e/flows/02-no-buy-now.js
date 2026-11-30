// Flow 02 (checklist 5, first half): there is NO "Buy now" anywhere: visible text and every button/link label on every storefront
// view, and in the application source files. The product page offers Add to cart and Negotiate / Talk to the seller.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, testProduct, testUser, sleep, rnd, ACCOUNTS, BASE } = lib;
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const RE = /buy[\s _-]*now/i;

  // ---------------------------------------------------------------- source scan
  await step('source files contain no "Buy now"', async () => {
    const files = ['index.html', 'app.js', 'data.js', 'offers-ui.js', 'auction-ui.js', 'collections.js', 'bnl-client.js', 'styles.css', 'extra.css', 'tryon.js', 'pricetrend.js'];
    const walk = (d) => (fs.existsSync(path.join(ROOT, d)) ? fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
    for (const d of ['flex', 'seller', 'admin', 'shared']) files.push(...walk(d));
    let scanned = 0; const hits = [];
    for (const f of files) {
      if (/(^|\/)(vendor|node_modules)\//.test(f)) continue;
      const fp = path.join(ROOT, f); if (!fs.existsSync(fp)) continue;
      const t = fs.readFileSync(fp, 'utf8'); scanned++;
      t.split('\n').forEach((line, i) => { if (RE.test(line)) hits.push(`${f}:${i + 1}`); });
    }
    check(`scanned ${scanned} source files (index.html, app.js, data.js, offers-ui.js, auction-ui.js, collections.js, flex/*, seller/*, admin/*)`, scanned >= 15);
    check('no source file contains "buy now"', hits.length === 0, hits.join(', '));
  });

  const product = await testProduct({ seller: ACCOUNTS.seller1, price: 7700, name: `NoBuy ${rnd()}`, category: 'sneakers' });
  const user = await testUser();
  const a = await actor(browser, 'scan');
  const page = a.page;
  /** scan what the user can see + all labels (button/link text, aria-label, title, alt, value, placeholder) */
  const scan = async (label) => {
    const r = await page.evaluate(() => {
      const labels = [];
      document.querySelectorAll('button,a,[role=button],[role=link],input[type=submit],input[type=button],img,[aria-label],[title],input,textarea').forEach((el) => {
        labels.push(el.innerText || '', el.getAttribute('aria-label') || '', el.getAttribute('title') || '', el.getAttribute('alt') || '', el.getAttribute('value') || '', el.getAttribute('placeholder') || '', el.textContent || '');
      });
      return { text: document.body.innerText, labels: labels.join('\n'), html: document.documentElement.outerHTML.replace(/<script[\s\S]*?<\/script>/g, '') };
    });
    const hit = RE.test(r.text) || RE.test(r.labels);
    const hitHtml = RE.test(r.html);
    check(`no "Buy now" in visible text or labels: ${label}`, !hit, hit ? (r.text.match(RE) || r.labels.match(RE) || [''])[0] : '');
    check(`no "Buy now" in the rendered markup: ${label}`, !hitHtml);
  };
  try {
    await step('guest views', async () => {
      await page.goto(store()); await page.waitForSelector('#grid .kcard', { timeout: 30000 });
      await scan('home page (guest)');
      await page.evaluate(() => document.querySelector('#shop').scrollIntoView());
      await scan('shop grid');
      await page.click('[data-action="open-search"]'); await page.fill('#searchInput', 'Nike'); await sleep(400);
      check('search shows results', (await page.locator('#searchResults .sr-row').count()) > 0);
      await scan('search results');
      await page.keyboard.press('Escape');
      await page.goto(store(`#/product/${product.id}`));
      await page.waitForSelector('#pdActions .btn');
      await scan('product page');
      const acts = await page.locator('#pdActions, .pd-nego').allInnerTexts();
      check('product page: Add to cart present', /Add to cart/i.test(acts.join(' ')));
      check('product page: Negotiate / Talk to the seller present', /Negotiate \/ Talk to the seller/i.test(acts.join(' ')));
      await page.click('[data-action="negotiate"]');
      await page.waitForSelector('#modal:not([hidden]) #authForm, #modal:not([hidden]) .ofr-modal', { timeout: 15000 });
      await scan('negotiate / sign-in dialog (guest)');
      await page.keyboard.press('Escape');
      await page.click('#pdActions [data-action="add-cart"]');
      await page.click('[data-action="open-cart"]'); await page.waitForSelector('#cartDrawer.open');
      await scan('cart drawer');
      await page.click('#cartDrawer [data-action="close-drawers"]');
      await page.goto(store('#/store/sneaker-syndicate')); await page.waitForSelector('.store-hero', { timeout: 20000 });
      await scan('seller store page');
      await page.goto(store('#/auctions')); await page.waitForSelector('#auction', { timeout: 20000 }); await sleep(1500);
      await scan('auctions section');
      await page.goto(store('#/students')); await sleep(800);
      await scan('students market');
      await page.goto(store('#/offers')); await page.waitForSelector('main#app .state, main#app .ofr-empty', { timeout: 15000 });
      await scan('offers page (signed-out gate)');
    });
    await step('signed-in customer views (checkout, offers inbox, thread)', async () => {
      await uiSignIn(a, user.email, user.password);
      await page.goto(store(`#/product/${product.id}`)); await page.waitForSelector('#pdActions [data-action="add-cart"]');
      await scan('product page (signed in)');
      await page.click('[data-action="negotiate"]');
      await page.waitForSelector('.ofr-modal #ofrAmount', { timeout: 15000 });
      await scan('negotiate dialog (signed in)');
      await shot(a, '02-negotiate-dialog');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('#cartCount') && document.querySelector('#cartCount').innerText.trim() === '1', null, { timeout: 15000 });   // the guest item was merged on sign-in
      await page.goto(store('#/checkout')); await page.waitForSelector('#checkoutForm');
      await scan('checkout');
      await page.goto(store('#/offers')); await sleep(1500);
      await scan('offers inbox (empty)');
    });
    await step('seeded customer sees inbox + thread (read only)', async () => {
      const b = await actor(browser, 'c1');
      await uiSignIn(b, ACCOUNTS.customer1);
      await b.page.goto(store('#/offers')); await b.page.waitForSelector('.ofr-thread, .ofr-row, a[href*="#/offers/"]', { timeout: 20000 });
      const ts = b.page; const scan2 = async (label) => {
        const r = await ts.evaluate(() => document.body.innerText + '\n' + [...document.querySelectorAll('button,a')].map((e) => e.innerText + (e.getAttribute('aria-label') || '')).join('\n'));
        check(`no "Buy now": ${label}`, !RE.test(r));
      };
      await scan2('offers inbox (customer1)');
      await shot(b, '02-offers-inbox');
      await ts.locator('a[href*="#/offers/"]').first().click();
      await ts.waitForSelector('[data-part="msg"], .ofr-thread, .ofr-chat', { timeout: 20000 });
      await sleep(800);
      await scan2('offer thread (customer1)');
      await shot(b, '02-offers-thread');
      b.assertClean('customer1 offers read-only');
      await b.close();
    });
    a.assertClean('no-buy-now scan');
  } finally {
    await a.close();
  }
}
