// QA-API: deploy readiness (Vercel), demo logins, "Buy now" source scan, local dev server, seed integrity.
import { describe, it, before, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as H from './helpers.js';

const { assert, ok, GET, ENV } = H;
const T = { timeout: 300_000 };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const walk = (dir, accept = /\.(js|mjs)$/) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), accept) : accept.test(e.name) ? [path.join(dir, e.name)] : []));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });

/** Run a child node process with ONLY the given environment (no --env-file). Resolves { code, stdout, ms, timedOut }. */
function runChild(env, { timeout = 90_000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const c = spawn(process.execPath, [path.join(ROOT, 'tests/api/_child-deploy.mjs'), path.join(ROOT, 'api/index.js')], { cwd: os.tmpdir(), env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false;
    c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => { timedOut = true; c.kill('SIGKILL'); }, timeout);
    c.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, ms: Date.now() - t0, timedOut }); });
  });
}
const result = (r) => JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('RESULT '))?.slice(7) ?? 'null');

describe('deploy readiness', () => {
  after(async () => { await H.safeCleanup(); }, T);

  describe('Vercel entry and configuration', () => {
    it('api/index.js default-exports the Express app as a plain (req, res) handler; vercel.json is valid with framework null and the /api rewrite', T, async () => {
      const mod = await import('../../api/index.js');
      assert.equal(typeof mod.default, 'function');
      assert.ok(mod.default.length >= 2, 'a (req, res, next) handler');
      assert.equal(typeof mod.default.handle, 'function', 'it is an Express application');
      const v = JSON.parse(read('vercel.json'));
      assert.equal(v.framework, null);
      assert.ok(v.rewrites.some((r) => r.source === '/api/:path*' && r.destination === '/api'), 'rewrite /api/:path* -> /api');
      assert.ok(v.functions?.['api/index.js']?.maxDuration >= 10);
      assert.ok(fs.existsSync(path.join(ROOT, 'api/index.js')));
      assert.ok(!fs.existsSync(path.join(ROOT, 'public')), 'no public/ folder (it would hide the storefront on Vercel)');
      assert.match(read('.vercelignore'), /^\.env/m, '.env is excluded from the deployment');
      assert.match(read('.gitignore'), /^\.env$/m, '.env is git-ignored');
      const ex = read('.env.example');
      assert.match(ex, /^SUPABASE_SECRET_KEY=\s*$/m, '.env.example holds no secret value');
      const pkg = JSON.parse(read('package.json'));
      const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).join(' ');
      assert.ok(!/sqlite|\bpg\b|\bws\b|mysql|mongodb|redis|socket\.io/.test(deps), `unexpected datastore/socket dependency: ${deps}`);
    });

    it('runtime server code has no SQLite, no filesystem writes, no long-lived connections, no listen() at import, no .env reader', T, async () => {
      const runtime = [...walk('server/lib'), ...walk('server/routes'), ...walk('server/payments'), 'server/app.js', 'api/index.js'];
      const bad = [];
      const rules = [[/sqlite/i, 'sqlite'], [/better-sqlite3/, 'better-sqlite3'], [/\bfs\.(writeFile|appendFile|createWriteStream|mkdir|rm|unlink|rename|copyFile)/, 'fs write'],
        [/\b(writeFileSync|appendFileSync|createWriteStream|writeFile|appendFile)\b/, 'file write'], [/from ['"](node:)?fs(\/promises)?['"]/, 'imports fs'], [/from ['"]pg['"]|require\(['"]pg['"]\)/, 'pg'],
        [/WebSocketServer|from ['"]ws['"]|socket\.io/, 'websocket server'], [/^setInterval\(|^\s{0,1}setInterval\(/m, 'top-level setInterval'], [/\.listen\(/, 'listen()'],
        [/dotenv|readFileSync|process\.chdir/, 'env/file reader'], [/process\.env\.SUPABASE_SECRET_KEY[^\n]*(console|res\.)/, 'secret echo'], [/express\.static|sendFile/, 'static file serving in the function']];
      for (const f of runtime) {
        const src = read(f);
        for (const [re, label] of rules) if (re.test(src)) bad.push(`${f}: ${label}`);
        if (/^(?:const|let|var)\s+\w+\s*=\s*setInterval|^setTimeout\(/m.test(src)) bad.push(`${f}: top-level timer`);
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
      assert.match(read('server/dev.js'), /\.listen\(/, 'listen() lives only in server/dev.js');
    });

    it('a bare child process with ONLY environment variables (no --env-file, other cwd) serves /api/health and an authenticated /api/auth/me, then exits by itself', T, async () => {
      const token = await H.login(H.ACCOUNTS.customer1);
      const env = { SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY, QA_BEARER: token };
      const r = await runChild(env);
      assert.equal(r.timedOut, false, `the child did not exit on its own within 90 s (something keeps the event loop alive)\n${r.stderr.slice(-300)}`);
      assert.equal(r.code, 0, r.stderr.slice(-400));
      const out = result(r);
      assert.equal(out.isFunction, true);
      assert.equal(out.health.status, 200); assert.equal(out.health.body.ok, true); assert.equal(out.health.body.configured, true);
      assert.equal(out.config.status, 200);
      assert.equal(out.products.status, 200);
      assert.deepEqual(out.me, { status: 200, email: H.ACCOUNTS.customer1, role: 'customer' });
      assert.equal(out.noAuth.status, 401);
      assert.ok(!r.stdout.includes(process.env.SUPABASE_SECRET_KEY) && !r.stderr.includes(process.env.SUPABASE_SECRET_KEY), 'the secret is never printed');
      assert.ok(r.ms < 60_000, `child took ${r.ms} ms`);
    });

    it('without the secret key the function does not crash: /api/health says configured:false and data routes answer a JSON 500 SERVER_MISCONFIGURED', T, async () => {
      const r = await runChild({ SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY });
      assert.equal(r.timedOut, false); assert.equal(r.code, 0, r.stderr.slice(-300));
      const out = result(r);
      assert.equal(out.health.status, 200); assert.equal(out.health.body.configured, false);
      assert.equal(out.config.status, 200);
      assert.equal(out.products.status, 500); assert.equal(out.products.body.error.code, 'SERVER_MISCONFIGURED');
    });
  });

  describe('demo logins (README.md)', () => {
    const readme = read('README.md');
    it('README lists the five demo accounts and the password exactly as the seed has them', T, async () => {
      const pw = readme.match(/Password for all five: `([^`]+)`/)?.[1];
      assert.equal(pw, H.DEMO_PASSWORD);
      const rows = Object.fromEntries([...readme.matchAll(/\|\s*(Admin|Seller 1|Seller 2|Customer 1|Customer 2)\s*\|\s*`([^`]+)`/g)].map((m) => [m[1], m[2]]));
      assert.deepEqual(rows, { Admin: H.ACCOUNTS.admin, 'Seller 1': H.ACCOUNTS.seller1, 'Seller 2': H.ACCOUNTS.seller2, 'Customer 1': H.ACCOUNTS.customer1, 'Customer 2': H.ACCOUNTS.customer2 });
      assert.match(readme, /Sneaker Syndicate/); assert.match(readme, /The Luxury Rack/);
      assert.match(readme, /Free Run Flyknit/); assert.match(readme, /Barocco Silk Shirt/);
    });

    it('all five really sign in (password grant) and have the documented role and store; the two customers hold the documented open offers', T, async () => {
      const want = { admin: ['admin', null], seller1: ['seller', 'Sneaker Syndicate'], seller2: ['seller', 'The Luxury Rack'], customer1: ['customer', null], customer2: ['customer', null] };
      const tokens = {};
      for (const [k, [role, store]] of Object.entries(want)) {
        tokens[k] = await H.login(H.ACCOUNTS[k], H.DEMO_PASSWORD);
        const me = ok(await GET(tokens[k], '/auth/me')).body.profile;
        assert.equal(me.email, H.ACCOUNTS[k]); assert.equal(me.role, role, k); assert.equal(me.status, 'active');
        assert.equal(me.seller?.store_name ?? null, store, k);
        if (role === 'seller') assert.equal(me.seller.status, 'approved');
      }
      const c1 = ok(await GET(tokens.customer1, '/offers?kind=product&page_size=50')).body.items.find((t) => t.id === H.SEED.threadCustomer1Flyknit);
      const c2 = ok(await GET(tokens.customer2, '/offers?kind=product&page_size=50')).body.items.find((t) => t.id === H.SEED.threadCustomer2Shirt);
      assert.match(c1.subject.title, /Free Run Flyknit/); assert.equal(c1.status, 'open'); assert.equal(c1.last_offer_amount, 5500);
      assert.match(c2.subject.title, /Barocco Silk Shirt/); assert.equal(c2.status, 'open'); assert.equal(c2.last_offer_amount, 20000);
      ok(await GET(tokens.admin, '/admin/stats'));
      ok(await GET(tokens.seller1, '/seller/stats'));
      ok(await GET(tokens.seller2, '/seller/stats'));
    });
  });

  describe('"Buy now" must not exist (source files)', () => {
    it('no "Buy now" (any spelling) in the storefront and dashboard sources; Negotiate and Reserve-your-pass exist', T, async () => {
      const files = ['index.html', 'app.js', 'offers-ui.js', 'auction-ui.js', 'data.js', 'collections.js', 'bnl-client.js', 'pricetrend.js', 'tryon.js',
        ...walk('flex', /\.(js|html|css)$/), ...walk('seller', /\.(js|html|css)$/), ...walk('admin', /\.(js|html|css)$/), ...walk('shared', /\.(js|html|css)$/)];
      const hits = [];
      for (const f of files) { const src = read(f); const m = src.match(/buy[\s_\-&nbsp;]*now/i); if (m) hits.push(`${f}: ...${src.slice(Math.max(0, m.index - 30), m.index + 40).replace(/\s+/g, ' ')}...`); }
      assert.deepEqual(hits, [], `"Buy now" found:\n  ${hits.join('\n  ')}`);
      assert.match(read('app.js') + read('offers-ui.js'), /Negotiate/i);
      assert.match(read('auction-ui.js'), /Reserve your pass/i);
      assert.match(read('auction-ui.js'), /countdown|BNL\.clock/i);
    });
  });

  describe('local dev server (npm run dev equivalent)', () => {
    let child, base, port, log = '';
    before(async () => {
      port = await freePort();
      child = spawn(process.execPath, ['--env-file=.env', 'server/dev.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
      base = `http://127.0.0.1:${port}`;
      await H.waitFor(() => /Chunky Dunky running/.test(log) || child.exitCode !== null, { timeout: 30_000, interval: 300, label: 'dev server to start' });
    }, T);
    after(() => { child?.kill('SIGTERM'); });

    it('serves the storefront, dashboards, vendor bundle and the API from one process; reports the environment as OK without printing secrets', T, async () => {
      assert.match(log, /Environment OK/);
      assert.ok(!log.includes(process.env.SUPABASE_SECRET_KEY), 'secret not printed');
      for (const p of ['/', '/index.html', '/app.js', '/styles.css', '/offers-ui.js', '/auction-ui.js', '/bnl-client.js', '/vendor/supabase.js', '/shared/dash.js', '/admin/', '/seller/', '/flex/', '/admin/index.html']) {
        const r = await fetch(base + p); assert.equal(r.status, 200, p); await r.arrayBuffer();
      }
      const home = await (await fetch(base + '/')).text();
      assert.match(home, /\/vendor\/supabase\.js/); assert.match(home, /bnl-client\.js/);
      assert.ok(!/cdn\.jsdelivr|unpkg\.com\/@supabase/.test(home), 'supabase-js is served locally, not from a CDN');
      const h = await (await fetch(base + '/api/health')).json();
      assert.equal(h.configured, true);
      const prods = await (await fetch(base + '/api/products?page_size=3')).json();
      assert.ok(prods.total >= 24);
    });

    it('never serves .env, package files, server code, SQL, docs or tests (static allow-list), also not through traversal tricks', T, async () => {
      const bad = [];
      for (const p of ['/.env', '/.env.example', '/package.json', '/package-lock.json', '/vercel.json', '/README.md', '/server/app.js', '/server/dev.js', '/server/lib/config.js', '/server/db/seed.sql', '/server/db/schema.sql',
        '/docs/API_CONTRACT.md', '/tests/api/helpers.js', '/node_modules/express/package.json', '/.vercelignore', '/api/index.js', '/assets/%2e%2e/.env', '/assets/..%2f.env', '/admin/..%2f.env',
        '/%2e%2e/.env', '/vendor/%2e%2e/%2e%2e/.env', '/shared/%2e%2e/package.json', '/index.html%00.js', '/.env%00.js', '//etc/passwd']) {
        const r = await fetch(base + p, { redirect: 'manual' });
        const t = await r.text();
        if (r.status === 200 && !/Chunky Dunky|<!doctype html/i.test(t.slice(0, 400)) || t.includes(process.env.SUPABASE_SECRET_KEY) || /SUPABASE_SECRET_KEY\s*=|"name":\s*"boot-nloot"/.test(t)) bad.push(`${p} -> ${r.status} ${t.slice(0, 60)}`);
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });
  });

  describe('seed integrity and cleanup', () => {
    it('24 seeded products live, both seeded threads open, the seeded auction scheduled, no QA throwaway rows left behind', T, async () => {
      await H.safeCleanup();
      const db = H.admin();
      const ids = ['p1', 'p4', 'p5', 'p7', 'p9', 'p14', 'p15', 'p16', 'p17', 'p18', 'p19', 'p20', 'p21', 'p23', 'p25', 'p26', 'p27', 'p28', 'p29', 'p30', 'p31', 'p32', 'p33', 'p34'].map(H.SEED.product);
      const prods = (await db.from('products').select('id,status,is_hidden').in('id', ids)).data;
      assert.equal(prods.length, 24); assert.ok(prods.every((p) => p.status === 'live' && !p.is_hidden), 'all 24 seeded products live and visible');
      const th = (await db.from('offer_threads').select('id,status').in('id', [H.SEED.threadCustomer1Flyknit, H.SEED.threadCustomer2Shirt])).data;
      assert.deepEqual(th.map((t) => t.status), ['open', 'open']);
      const a = (await db.from('auctions').select('status').eq('id', H.SEED.auction).single()).data;
      assert.equal(a.status, 'scheduled');
      const like = `${H.TEST_PREFIX}%`;
      const counts = {
        products: (await db.from('products').select('id', { count: 'exact', head: true }).like('name', like)).count,
        auctions: (await db.from('auctions').select('id', { count: 'exact', head: true }).like('title', like)).count,
        flex_items: (await db.from('flex_items').select('id', { count: 'exact', head: true }).like('title', like)).count,
        threads: (await db.from('offer_threads').select('id', { count: 'exact', head: true }).like('subject_title', like)).count,
        order_items: (await db.from('order_items').select('id', { count: 'exact', head: true }).like('title', like)).count,
        users: (await db.from('profiles').select('id', { count: 'exact', head: true }).like('email', 'zztest-qa-%')).count,
      };
      assert.deepEqual(counts, { products: 0, auctions: 0, flex_items: 0, threads: 0, order_items: 0, users: 0 });
    });
  });
});
