// QA-API: role matrix. Every route is called as anonymous, customer, pending seller, approved seller and admin.
// Gate expectations come from docs/API_CONTRACT.md section 1 and the route files; a "P" cell means "the role gate lets the
// request through" (not 401/403, no 5xx; the body is deliberately empty/invalid or points at a non-existent id so nothing is changed).
import { describe, it, before, after } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as H from './helpers.js';

const { req, assert, NIL, ok, expectStatus } = H;
const T = { timeout: 600_000 };
const ROUTES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../server/routes');

// policy -> expected gate per persona: [anon, customer, pending, seller, admin]  (401 / 403 / 'P')
const POLICY = {
  pub: ['P', 'P', 'P', 'P', 'P'],
  auth: [401, 'P', 'P', 'P', 'P'],
  shop: [401, 'P', 'P', 'P', 403],
  seller: [401, 403, 403, 'P', 403],
  admin: [401, 403, 403, 403, 'P'],
  walls: [401, 'P', 'P', 'P', 403],          // flex profile/item creation: any non-admin
  customerOnly: [401, 'P', 'P', 403, 403],   // seller application
};

const R = (method, p, policy, body) => ({ method, p, policy, body });
const MATRIX = [
  // meta + auth
  R('GET', '/health', 'pub'), R('GET', '/config', 'pub'),
  R('POST', '/auth/register', 'pub', {}), R('GET', '/auth/me', 'auth'), R('PATCH', '/auth/me', 'auth', {}), R('POST', '/seller/apply', 'customerOnly', {}),
  R('POST', '/uploads/sign', 'auth', {}),
  // catalogue
  R('GET', '/products', 'pub'), R('GET', '/products/facets', 'pub'), R('GET', '/products/:id', 'pub'), R('GET', '/sellers', 'pub'), R('GET', '/sellers/:slug', 'pub'),
  // wishlist, cart, checkout, orders
  R('GET', '/wishlist', 'shop'), R('PUT', '/wishlist/:productId', 'shop', {}), R('DELETE', '/wishlist/:productId', 'shop'), R('POST', '/wishlist/merge', 'shop', {}),
  R('GET', '/cart', 'shop'), R('POST', '/cart', 'shop', {}), R('DELETE', '/cart/:productId', 'shop'), R('DELETE', '/cart', 'shop'),
  R('POST', '/checkout', 'shop', {}), R('GET', '/orders', 'shop'), R('GET', '/orders/:id', 'shop'),
  // offers
  R('POST', '/products/:id/offers', 'shop', {}), R('GET', '/offers/summary', 'auth'), R('GET', '/offers', 'auth'), R('GET', '/offers/:id', 'auth'),
  R('GET', '/offers/:id/messages', 'auth'), R('POST', '/offers/:id/messages', 'auth', {}), R('POST', '/offers/:id/counter', 'auth', {}),
  R('POST', '/offers/:id/accept', 'auth', {}), R('POST', '/offers/:id/decline', 'auth', {}), R('POST', '/offers/:id/pay', 'shop', {}),
  // seller
  R('GET', '/seller/me', 'seller'), R('PATCH', '/seller/me', 'seller', {}), R('GET', '/seller/products', 'seller'), R('POST', '/seller/products', 'seller', {}),
  R('GET', '/seller/products/:id', 'seller'), R('PATCH', '/seller/products/:id', 'seller', {}), R('DELETE', '/seller/products/:id', 'seller'),
  R('GET', '/seller/orders', 'seller'), R('PATCH', '/seller/orders/:itemId', 'seller', {}), R('GET', '/seller/offers', 'seller'), R('GET', '/seller/stats', 'seller'),
  // admin
  R('GET', '/admin/stats', 'admin'), R('GET', '/admin/sellers', 'admin'), R('PATCH', '/admin/sellers/:userId', 'admin', {}), R('GET', '/admin/products', 'admin'),
  R('PATCH', '/admin/products/:id', 'admin', {}), R('GET', '/admin/orders', 'admin'), R('GET', '/admin/offers', 'admin'), R('GET', '/admin/users', 'admin'),
  R('PATCH', '/admin/users/:id', 'admin', {}), R('GET', '/admin/audit', 'admin'),
  // auctions
  R('GET', '/auctions', 'pub'), R('GET', '/auctions/next', 'pub'), R('GET', '/auctions/:id', 'pub'), R('POST', '/auctions/:id/pass', 'shop', {}),
  R('GET', '/lots/:id', 'pub'), R('POST', '/lots/:id/bids', 'shop', {}),
  // admin auctions
  R('GET', '/admin/auctions', 'admin'), R('POST', '/admin/auctions', 'admin', {}), R('GET', '/admin/auctions/:id', 'admin'), R('PATCH', '/admin/auctions/:id', 'admin', {}),
  R('DELETE', '/admin/auctions/:id', 'admin'), R('POST', '/admin/auctions/:id/lots', 'admin', {}), R('PATCH', '/admin/lots/:id', 'admin', {}), R('DELETE', '/admin/lots/:id', 'admin'),
  R('POST', '/admin/auctions/:id/publish', 'admin', {}), R('POST', '/admin/auctions/:id/unpublish', 'admin', {}), R('POST', '/admin/auctions/:id/start', 'admin', {}),
  R('POST', '/admin/auctions/:id/stop', 'admin', {}),
  // flex
  R('GET', '/flex', 'pub'), R('GET', '/flex/top', 'pub'), R('GET', '/flex/me', 'auth'), R('PUT', '/flex/me', 'walls', {}), R('POST', '/flex/items', 'walls', {}),
  R('PATCH', '/flex/items/:id', 'auth', {}), R('DELETE', '/flex/items/:id', 'auth'), R('POST', '/flex/items/:id/like', 'shop', {}), R('DELETE', '/flex/items/:id/like', 'shop'),
  R('POST', '/flex/items/:id/quote', 'shop', {}), R('POST', '/flex/follow/:handle', 'shop', {}), R('DELETE', '/flex/follow/:handle', 'shop'), R('GET', '/flex/:handle', 'pub'),
  // admin flex
  R('GET', '/admin/flex/items', 'admin'), R('PATCH', '/admin/flex/items/:id', 'admin', {}), R('GET', '/admin/flex/profiles', 'admin'),
  R('PATCH', '/admin/flex/profiles/:userId', 'admin', {}), R('GET', '/admin/flex/quotes', 'admin'),
];

const fill = (p) => p.replace(':handle', 'qa_nobody').replace(':slug', 'qa-nobody').replace(/:\w+/g, NIL);
const PERSONAS = ['anonymous', 'customer', 'pending seller', 'approved seller', 'admin'];

describe('role matrix', () => {
  let tokens;
  before(async () => {
    const adminToken = await H.loginDemo('admin');
    const [customer, pending, seller] = await Promise.all([H.makeUser(), H.makeSeller(adminToken, { approve: false }), H.makeSeller(adminToken)]);
    tokens = [null, customer.token, pending.token, seller.token, adminToken];
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  it('every route registered in server/routes/*.js is in the matrix (no route is missed)', () => {
    const found = new Set();
    for (const f of fs.readdirSync(ROUTES_DIR).filter((x) => x.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(ROUTES_DIR, f), 'utf8');
      for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) found.add(`${m[1].toUpperCase()} ${m[2]}`);
      if (f === 'admin-auctions.js') for (const a of ['publish', 'unpublish', 'start', 'stop']) found.add(`POST /admin/auctions/:id/${a}`);
    }
    const covered = new Set(MATRIX.map((r) => `${r.method} ${r.p}`));
    const missing = [...found].filter((x) => !covered.has(x));
    assert.deepEqual(missing, [], `routes without a matrix row: ${missing.join(', ')}`);
    const stale = [...covered].filter((x) => !found.has(x));
    assert.deepEqual(stale, [], `matrix rows that no longer exist: ${stale.join(', ')}`);
    assert.ok(found.size >= 90, `found ${found.size} routes`);
  });

  for (const [pi, persona] of PERSONAS.entries()) {
    it(`as ${persona}: every route answers its documented gate (401 / 403 / passes)`, T, async () => {
      const bad = [];
      await H.pmap(MATRIX, async (row) => {
        // customers' DELETE /cart and similar are harmless on a throwaway account
        const want = POLICY[row.policy][pi];
        const r = await req(tokens[pi], row.method, fill(row.p), row.body, { lenient: false });
        const label = `${row.method} ${row.p} (${row.policy})`;
        if (want === 'P') {
          if (r.status === 401 || r.status === 403 || r.status >= 500) bad.push(`${label}: gate should pass but answered ${r.status} ${r.body?.error?.code ?? ''}`);
          else if (r.status >= 200 && r.status < 300 && /\/:\w+/.test(row.p) && row.method !== 'DELETE' && row.method !== 'PUT') { /* unlikely with a NIL id */ }
        } else {
          if (r.status !== want) bad.push(`${label}: expected ${want}, got ${r.status} ${r.body?.error?.code ?? ''}`);
          const code = want === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN';
          if (r.status === want && r.body?.error?.code !== code) bad.push(`${label}: expected code ${code}, got ${r.body?.error?.code}`);
        }
      }, 6);
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });
  }

  it('GET routes that should succeed do answer 200 for every persona that may call them', T, async () => {
    const gets = MATRIX.filter((r) => r.method === 'GET' && !/:/.test(r.p));
    const bad = [];
    await H.pmap(gets, async (row) => {
      for (const [pi] of PERSONAS.entries()) {
        if (POLICY[row.policy][pi] !== 'P') continue;
        const r = await req(tokens[pi], 'GET', row.p);
        if (r.status !== 200) bad.push(`${row.p} as ${PERSONAS[pi]} -> ${r.status} ${r.text.slice(0, 80)}`);
      }
    }, 4);
    assert.deepEqual(bad, []);
  });

  it('POST /uploads/sign: kind x role matrix (product needs a seller or admin, auction needs admin)', T, async () => {
    const want = { // [anon, customer, pending, seller, admin]
      product: [401, 403, 403, 200, 200], auction: [401, 403, 403, 403, 200], flex: [401, 200, 200, 200, 200], avatar: [401, 200, 200, 200, 200],
    };
    for (const [kind, row] of Object.entries(want)) {
      for (const [pi, persona] of PERSONAS.entries()) {
        const r = await req(tokens[pi], 'POST', '/uploads/sign', { kind, content_type: 'image/png' });
        expectStatus(r, row[pi], row[pi] === 401 ? 'UNAUTHENTICATED' : row[pi] === 403 ? 'FORBIDDEN' : undefined, `${kind} as ${persona}`);
        if (r.status === 200) {
          H.assertKeys(r.body, ['bucket', 'path', 'token', 'upload_url', 'public_url'], 'sign response');
          assert.equal(r.body.bucket, 'images');
        }
      }
    }
  });
});
