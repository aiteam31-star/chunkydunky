// Flow 11 (checklist 1, 2, 3, 11): acceptance smoke. Verifies the README demo logins (all five really sign in on the storefront and open
// their dashboards per role), deploy readiness (api/index.js is a plain handler: no listen() at import, no filesystem writes, no .env
// dependency when the variables come from the environment), `npm run dev` itself, then prints the acceptance checklist table built
// from the flows that ran in THIS invocation plus the fast checks below. Run last (name order) so it can summarise everything.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export default async function run({ browser, lib }) {
  const { check, step, actor, shot, store, uiSignIn, uiSignOut, sleep, rnd, ACCOUNTS, SEED, DEMO_PASSWORD, BASE, db, call, login, results, waitFor } = lib;
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

  // ---------------------------------------------------------------- checklist 3: README demo logins
  await step('README demo logins are listed correctly and all five sign in', async () => {
    const readme = read('README.md');
    const pw = (readme.match(/Password for all five:\s*`([^`]+)`/) || [])[1];
    check('README states the demo password and it is BootDemo#2026', pw === DEMO_PASSWORD, String(pw));
    const rows = [...readme.matchAll(/\|\s*([A-Za-z0-9 ]+?)\s*\|\s*`([a-z0-9]+@bootnloot\.demo)`\s*\|\s*([^|]*)\|/g)].map((m) => ({ role: m[1].trim(), email: m[2], notes: m[3].trim() }));
    check('README lists exactly five demo accounts (admin, seller1, seller2, customer1, customer2)', rows.length === 5 && Object.values(ACCOUNTS).every((e) => rows.some((r) => r.email === e)), JSON.stringify(rows.map((r) => r.email)));
    const prof = async (email) => (await db().from('profiles').select('id,role,name,status').eq('email', email).single()).data;
    const sellerStore = async (id) => (await db().from('sellers').select('store_name,status').eq('user_id', id).single()).data;
    const a = await prof(ACCOUNTS.admin), s1 = await prof(ACCOUNTS.seller1), s2 = await prof(ACCOUNTS.seller2), c1 = await prof(ACCOUNTS.customer1), c2 = await prof(ACCOUNTS.customer2);
    check('README roles match the database (admin, seller, seller, customer, customer)', a.role === 'admin' && s1.role === 'seller' && s2.role === 'seller' && c1.role === 'customer' && c2.role === 'customer', JSON.stringify([a.role, s1.role, s2.role, c1.role, c2.role]));
    check('README: Seller 1 owns "Sneaker Syndicate", Seller 2 owns "The Luxury Rack"', (await sellerStore(s1.id)).store_name === 'Sneaker Syndicate' && (await sellerStore(s2.id)).store_name === 'The Luxury Rack');
    const th = async (id) => (await db().from('offer_threads').select('buyer_id,seller_id,subject_title,status,kind').eq('id', id).single()).data;
    const t1 = await th(SEED.threadCustomer1Flyknit), t2 = await th(SEED.threadCustomer2Shirt);
    check('README: Customer 1 has an open offer on the Free Run Flyknit', t1.buyer_id === c1.id && /Flyknit/i.test(t1.subject_title) && t1.status === 'open', JSON.stringify(t1));
    check('README: Customer 2 has an open offer on the Barocco Silk Shirt', t2.buyer_id === c2.id && /Barocco/i.test(t2.subject_title) && t2.status === 'open', JSON.stringify(t2));
  });
  const A = {};
  const loginPlan = [
    ['admin', ACCOUNTS.admin, /Admin dashboard/i, '/admin/', /Overview/i],
    ['seller1', ACCOUNTS.seller1, /Seller dashboard/i, '/seller/', /Sneaker Syndicate/i],
    ['seller2', ACCOUNTS.seller2, /Seller dashboard/i, '/seller/', /Luxury Rack/i],
    ['customer1', ACCOUNTS.customer1, null, null, null],
    ['customer2', ACCOUNTS.customer2, null, null, null],
  ];
  for (const [key, email, menuRe, dashPath, dashRe] of loginPlan) {
    await step(`${key} signs in on the storefront and opens the right place`, async () => {
      const a = await actor(browser, key); A[key] = a;
      await uiSignIn(a, email);
      const me = await a.page.evaluate(() => ({ role: window.BNL.auth.me.role, email: window.BNL.auth.me.email }));
      check(`${key}: signed in through the UI form as ${me.role}`, me.email === email, JSON.stringify(me));
      await a.page.click('#profileBtn');
      const menu = await a.page.locator('#profilePop').innerText();
      if (menuRe) {
        check(`${key}: account menu shows the dashboard link`, menuRe.test(menu), menu.replace(/\n/g, ' '));
        await a.page.click(`#profilePop a[href="${dashPath}"]`);
        await a.page.waitForURL(new RegExp(dashPath), { timeout: 20000 });
        await a.page.waitForSelector('.dash-nav', { timeout: 20000 });
        await sleep(1500);
        check(`${key}: the ${dashPath} dashboard opens signed in (no second login)`, dashRe.test(await a.page.locator('body').innerText()), (await a.page.locator('body').innerText()).slice(0, 150));
        await shot(a, `11-${key}-dashboard`);
      } else {
        check(`${key}: account menu has My orders and My offers (no dashboards)`, /My orders/.test(menu) && /My offers/.test(menu) && !/dashboard/i.test(menu));
        await a.page.keyboard.press('Escape');
        await a.page.goto(store('#/offers')); await a.page.waitForSelector('a[href*="#/offers/"]', { timeout: 25000 });
        const t = await a.page.locator('main#app').innerText();
        check(`${key}: My offers shows the seeded negotiation (${key === 'customer1' ? 'Flyknit' : 'Barocco'})`, key === 'customer1' ? /Flyknit/i.test(t) : /Barocco/i.test(t), t.replace(/\n/g, ' ').slice(0, 200));
        await a.page.goto(store('#/orders')); await a.page.waitForSelector('.state, .order-card', { timeout: 20000 });
        await shot(a, `11-${key}-offers`);
      }
      a.assertClean(key);
      await a.close();
    });
  }

  await step('first visit WITHOUT ?nointro: the intro plays and the shop becomes usable', async () => {
    const a = await actor(browser, 'intro');
    try {
      await a.page.goto(BASE + '/');
      const locked = await a.page.evaluate(() => document.documentElement.classList.contains('intro-lock'));
      check('the cinematic intro gate is active on a normal first visit', locked === true);
      await a.page.waitForFunction(() => !document.documentElement.classList.contains('intro-lock'), null, { timeout: 40000 });
      await a.page.waitForSelector('#grid .kcard', { timeout: 30000 });
      await sleep(800);
      const hit = await a.page.evaluate(() => { const e = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2); const i = document.querySelector('#intro'); return { coveredByIntro: !!(e && e.closest('#intro')), introDisplay: i ? getComputedStyle(i).display + '/' + getComputedStyle(i).visibility + '/' + getComputedStyle(i).opacity : 'removed', bodyOverflow: getComputedStyle(document.body).overflow, htmlOverflow: getComputedStyle(document.documentElement).overflow }; });
      check('after the intro the storefront is visible and interactive (not covered by the intro, scrolling allowed)', !hit.coveredByIntro && hit.htmlOverflow !== 'hidden' && hit.bodyOverflow !== 'hidden', JSON.stringify(hit));
      await shot(a, '11-after-intro');
      a.assertClean('intro');
    } finally { await a.close(); }
  });
  await step('unknown routes show friendly "not found" states', async () => {
    const a = await actor(browser, 'notfound');
    a.allow(/\/api\/(products|sellers|orders|offers)\//, 404); a.allow(/\/api\/(products|sellers|orders|offers)\//, 422);
    try {
      await a.page.goto(store('#/product/not-a-real-id')); await a.page.waitForSelector('main#app .state, main#app h2', { timeout: 20000 });
      check('#/product/<garbage> shows "This piece is gone"', /gone/i.test(await a.page.locator('main#app').innerText()));
      await a.page.goto(store('#/product/00000000-0000-0000-0000-000000000000')); await a.page.reload(); await a.page.waitForFunction(() => /gone|not found/i.test(document.querySelector('main#app').innerText), null, { timeout: 20000 });
      check('#/product/<unknown uuid> shows "This piece is gone"', true);
      await a.page.goto(store('#/store/no-such-store')); await a.page.reload(); await a.page.waitForFunction(() => /not found/i.test(document.querySelector('main#app').innerText), null, { timeout: 20000 });
      check('#/store/<unknown> shows "Store not found" with a way back', /See all sellers|Back to home/i.test(await a.page.locator('main#app').innerText()));
      await a.page.goto(store('#/totally/unknown')); await a.page.reload(); await a.page.waitForSelector('#grid .kcard', { timeout: 30000 });
      check('an unknown hash route falls back to the home page', true);
      const r = await fetch(BASE + '/api/nope'); const j = await r.json();
      check('an unknown API route answers a JSON 404 with the contract error shape', r.status === 404 && j.error && j.error.code === 'NOT_FOUND');
      const bad = await fetch(BASE + '/api/products/%E0%A4%A'); 
      check('a malformed percent-encoding answers 400 (not 500)', bad.status === 400, String(bad.status));
      a.problems = a.problems.filter((x) => !/HTTP (404|422)/.test(x));
      a.assertClean('not-found routes');
    } finally { await a.close(); }
  });

  // ---------------------------------------------------------------- checklist 2: deploy readiness (what Vercel runs)
  await step('deploy readiness: api/index.js is a plain handler, no listen/fs/.env/SQLite', async () => {
    const idx = read('api/index.js');
    check('api/index.js exports the Express app as the default export', /export default app/.test(idx) && /from '\.\.\/server\/app\.js'/.test(idx));
    const files = [...walk('server').filter((f) => f.endsWith('.js')), 'api/index.js'];
    const src = (f) => read(f);
    const devOnly = new Set(['server/dev.js']);
    const offenders = (re, skip = []) => files.filter((f) => !devOnly.has(f) && !skip.includes(f) && !f.startsWith('server/db/') && re.test(src(f)));
    check('no .listen( outside server/dev.js (nothing listens at import)', offenders(/\.listen\s*\(/).length === 0, offenders(/\.listen\s*\(/).join(','));
    check('no filesystem writes (writeFile/appendFile/createWriteStream/mkdir) in the API code', offenders(/writeFile|appendFile|createWriteStream|mkdirSync|\.mkdir\(|rmSync|unlinkSync/).length === 0, offenders(/writeFile|appendFile|createWriteStream|mkdirSync|\.mkdir\(|rmSync|unlinkSync/).join(','));
    check('no SQLite / local database / dotenv dependency in the API code or package.json', offenders(/sqlite|better-sqlite|dotenv|nedb|lowdb/i).length === 0 && !/sqlite|dotenv/i.test(read('package.json')));
    check('the API code imports no fs module (cannot read a .env file or touch the disk)', offenders(/from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs/).length === 0, offenders(/from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs/).join(','));
    const vj = JSON.parse(read('vercel.json'));
    check('vercel.json rewrites /api/* to the function and sets framework null', vj.framework === null && (vj.rewrites || []).some((r) => /\/api/.test(r.source) && r.destination === '/api'));
    const vi = read('.vercelignore');
    check('.vercelignore keeps .env, tests, docs and server/db out of the deployment', /\.env/.test(vi) && /^tests$/m.test(vi) && /^docs$/m.test(vi) && /server\/db/.test(vi));
    // run it like a function host: NO --env-file, the variables only through the environment, handler used as (req,res)
    const envOnly = { PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY, VERCEL: '1' };
    const code = `
      import http from 'node:http';
      const t0 = Date.now();
      const m = await import(${JSON.stringify(path.join(ROOT, 'api/index.js'))});
      const handles = process._getActiveHandles().length;
      if (typeof m.default !== 'function') { console.log(JSON.stringify({ ok: false, why: 'default export is not a function' })); process.exit(1); }
      // plain (req,res) invocation through a throwaway server created by THIS script (as the platform does)
      const srv = http.createServer(m.default);
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const base = 'http://127.0.0.1:' + srv.address().port;
      const h = await (await fetch(base + '/api/health')).json();
      const p = await (await fetch(base + '/api/products?page_size=3')).json();
      const cfg = await (await fetch(base + '/api/config')).json();
      srv.close();
      console.log(JSON.stringify({ ok: true, handlesAtImport: handles, configured: h.configured, items: (p.items || []).length, currency: cfg.currency, leaksSecret: JSON.stringify([h, p, cfg]).includes(process.env.SUPABASE_SECRET_KEY) }));
      setTimeout(() => { console.log('STILL_RUNNING'); process.exit(2); }, 4000).unref();
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: '/private/tmp', env: envOnly, encoding: 'utf8', timeout: 60000 });
    const out = (r.stdout || '').trim().split('\n').filter(Boolean);
    let j = {}; try { j = JSON.parse(out.find((l) => l.startsWith('{')) || '{}'); } catch { /* ignore */ }
    check('the handler imports and serves with the variables supplied only through the environment (no .env, no --env-file)', j.ok === true && j.configured === true && j.items === 3 && j.currency === 'INR', (r.stdout + r.stderr).slice(0, 300));
    check('importing api/index.js opens no listeners / long-lived handles and the process exits by itself', j.handlesAtImport <= 3 && r.status === 0 && !/STILL_RUNNING/.test(r.stdout), `handles=${j.handlesAtImport} status=${r.status}`);
    check('the secret key never appears in /api/health, /api/config or /api/products', j.leaksSecret === false);
    // the dev server's static allowlist must not serve secrets
    for (const f of ['/.env', '/package.json', '/server/lib/config.js', '/server/db/seed.sql', '/vercel.json']) {
      const res = await fetch(BASE + f);
      check(`dev server does not serve ${f}`, res.status === 404, String(res.status));
    }
    const hdr = await fetch(BASE + '/api/health');
    check('API responses are Cache-Control: no-store and nosniff', /no-store/.test(hdr.headers.get('cache-control') || '') && hdr.headers.get('x-content-type-options') === 'nosniff');
    // Static exposure on Vercel: it serves every file that is not in .vercelignore. Report what would be reachable.
    const exposed = ['package.json', 'vercel.json', 'server/app.js', 'server/lib/config.js', 'server/routes/admin.js'].filter((f) => !new RegExp('^' + f.replace(/[./]/g, '\\$&') + '$|^' + f.split('/')[0] + '$', 'm').test(vi));
    check('INFO: files that .vercelignore does NOT exclude and that Vercel would therefore serve as static files: ' + exposed.join(', '), true);
  });
  await step('npm run dev starts the whole site', async () => {
    const port = 3319;
    const env = { ...process.env, PORT: String(port) };
    const child = spawn('npm', ['run', 'dev'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    try {
      const h = await waitFor(async () => { try { const r = await fetch(`http://localhost:${port}/api/health`); return r.ok ? r.json() : null; } catch { return null; } }, { timeout: 30000, what: 'npm run dev' });
      check('`npm run dev` (node --watch --env-file=.env server/dev.js) serves /api/health configured:true', h.ok && h.configured === true);
      const html = await (await fetch(`http://localhost:${port}/`)).text();
      check('`npm run dev` serves the storefront index.html', /<title>Chunky Dunky/.test(html));
      const items = (await (await fetch(`http://localhost:${port}/api/products?page_size=1`)).json());
      check('`npm run dev` serves the seeded catalogue (>= 24 live products)', items.total >= 24, String(items.total));
      for (const p of ['/admin/', '/seller/', '/flex/', '/shared/dash.js', '/vendor/supabase.js', '/offers-ui.js', '/auction-ui.js', '/collections.js']) {
        const r = await fetch(`http://localhost:${port}${p}`);
        check(`static ${p} is served`, r.status === 200, String(r.status));
      }
      check('startup log says the environment is OK and never prints the secret key', /Environment OK/.test(log) && !(process.env.SUPABASE_SECRET_KEY && log.includes(process.env.SUPABASE_SECRET_KEY)), log.slice(0, 200));
    } finally {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* ignore */ }
      await sleep(1200);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  });

  // ---------------------------------------------------------------- seed integrity (the shared database must be untouched)
  await step('seed data is intact', async () => {
    const prods = await db().from('products').select('id,status,is_hidden').in('id', ['p1', 'p4', 'p5', 'p7', 'p9', 'p14', 'p15', 'p16', 'p17', 'p18', 'p19', 'p20', 'p21', 'p23', 'p25', 'p26', 'p27', 'p28', 'p29', 'p30', 'p31', 'p32', 'p33', 'p34'].map((p) => SEED.product(p)));
    check('all 24 seeded products exist and are live and visible', prods.data.length === 24 && prods.data.every((p) => p.status === 'live' && !p.is_hidden), `${prods.data.length}: ${JSON.stringify(prods.data.filter((p) => p.status !== 'live' || p.is_hidden))}`);
    const th = await db().from('offer_threads').select('id,status').in('id', [SEED.threadCustomer1Flyknit, SEED.threadCustomer2Shirt]);
    check('both seeded offer threads are open', th.data.length === 2 && th.data.every((t) => t.status === 'open'));
    const au = await db().from('auctions').select('status').eq('id', SEED.auction).single();
    check('the seeded auction is scheduled', au.data.status === 'scheduled', JSON.stringify(au.data));
    const lots = await db().from('auction_lots').select('id,current_bid,bid_count,status').eq('auction_id', SEED.auction);
    check('the seeded auction has its 3 lots with no bids', lots.data.length === 3 && lots.data.every((l) => !l.bid_count && l.current_bid == null && l.status === 'open'), JSON.stringify(lots.data));
    const left = await db().from('products').select('id', { count: 'exact', head: true }).like('name', 'ZZ TEST QAE:%');
    check('no ZZ TEST QAE: products are left behind (before this run\'s final cleanup)', left.count === 0, String(left.count));
  });

  // ---------------------------------------------------------------- the acceptance checklist table
  const flowResults = (re) => {
    const lines = results.lines.filter((l) => re.test(l));
    return { n: lines.length, fail: lines.filter((l) => l.startsWith('FAIL')) };
  };
  const status = (re, extraFails = 0) => { const r = flowResults(re); if (!r.n) return 'untested (flow not run in this invocation)'; return r.fail.length + extraFails === 0 ? `pass (${r.n} assertions)` : `FAIL (${r.fail.length}/${r.n}): ${r.fail[0].slice(0, 120)}`; };
  const rows = [
    ['1  npm install && npm run dev runs the site against Supabase with seeded data', status(/\[(01|11)-/)],
    ['2  Deploy readiness (no SQLite/local disk/long-lived connections, handler export)', status(/\[11-.*\] (api\/index|no \.listen|no filesystem|no SQLite|the API code|vercel\.json|\.vercelignore|the handler|importing|the secret|dev server does not)/)],
    ['3  Demo logins listed in README and all five sign in', status(/\[11-.*\] (README|admin:|admin |seller1|seller2|customer1|customer2)/)],
    ['4  Customer registers, carts, checks out (simulated), sees the order', status(/\[01-/)],
    ['5  No "Buy now"; Negotiate -> offer thread; accept/counter/decline; price into cart', status(/\[(02|03)-/)],
    ['6  Seller creates/edits/hides product; admin approves; appears on storefront', status(/\[04-/)],
    ['7  Admin creates auction (lots, start, reserve, pass); Auctions section + homepage slide', status(/\[05-/)],
    ['8  Pass unlocks bidding; live updates; increment + ended rules; winner deal thread', status(/\[06-/)],
    ['9  Flex Wall: profile, like, follow, quote lands in owner inbox', status(/\[07-/)],
    ['10 Customers cannot use /admin or /seller; sellers cannot touch others\' data', status(/\[(08|09)-/)],
    ['11 API tests + browser flow tests pass', status(/\[\d\d-/) + ' (browser flows; API tests are run by `npm test`)'],
  ];
  console.log('\n===== ACCEPTANCE CHECKLIST (from the flows run in this invocation) =====');
  for (const [k, v] of rows) console.log(` ${v.startsWith('pass') ? 'PASS' : v.startsWith('FAIL') ? 'FAIL' : 'N/A '}  ${k}  ->  ${v}`);
  console.log('=======================================================================\n');
  check('the checklist table was printed', true);
}
