// QA-API: authentication, profiles, seller application, token tampering, suspended accounts.
import { describe, it, before, after } from 'node:test';
import crypto from 'node:crypto';
import * as H from './helpers.js';

const { GET, POST, PATCH, PUT, DEL, ok, expectStatus, assert, rand, ENV } = H;
const T = { timeout: 300_000 };

// Registrations are rate limited per IP (20 per hour per server instance): this file stays well below that.
const regEmail = (tag) => `zztest-qa-${tag}-${rand(3)}@bootnloot.demo`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const hs256 = (payload, secret = 'not-the-real-secret') => {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64(payload);
  return `${head}.${body}.${crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
};

describe('auth', () => {
  let adminToken;
  before(async () => { adminToken = await H.loginDemo('admin'); }, T);
  after(async () => { await H.safeCleanup(); }, T);

  describe('POST /auth/register', () => {
    const created = {};

    it('rejects invalid input with 422 VALIDATION (no account is created)', T, async () => {
      const good = { name: 'QA Reg', email: regEmail('bad'), password: 'Passw0rd!' };
      const bad = [
        ['no name', { email: good.email, password: good.password }],
        ['empty name', { ...good, name: '' }],
        ['blank name', { ...good, name: '   ' }],
        ['name of 81 chars', { ...good, name: 'x'.repeat(81) }],
        ['no email', { name: good.name, password: good.password }],
        ['bad email', { ...good, email: 'not-an-email' }],
        ['7 character password', { ...good, password: '1234567' }],
        ['73 character password', { ...good, password: 'p'.repeat(73) }],
        ['numeric password', { ...good, password: 12345678 }],
        ['array body', []],
      ];
      for (const [label, body] of bad) {
        const r = await POST(null, '/auth/register', body);
        expectStatus(r, 422, 'VALIDATION', label);
        assert.ok(Array.isArray(r.body.error.details), `${label}: details is a zod issue list`);
      }
    });

    it('creates a customer (201 { user:{ id,email,name,role:"customer" } }) that can sign in; 8-char password boundary', T, async () => {
      const email = regEmail('ok');
      const r = ok(await POST(null, '/auth/register', { name: '  QA Registrant  ', email: email.toUpperCase(), password: '12345678' }), 'register', 201);
      assert.deepEqual(Object.keys(r.body), ['user']);
      H.assertKeys(r.body.user, ['id', 'email', 'name', 'role'], 'register user');
      assert.equal(r.body.user.role, 'customer');
      assert.equal(r.body.user.email, email, 'email is trimmed and lower-cased');
      assert.equal(r.body.user.name, 'QA Registrant', 'name is trimmed');
      assert.match(r.body.user.id, H.uuidRe);
      created.ok = { email, password: '12345678', id: r.body.user.id };

      const token = await H.login(email, '12345678'); // real password grant: the account is usable at once (auto-confirmed)
      const me = ok(await GET(token, '/auth/me'), 'me').body.profile;
      assert.equal(me.role, 'customer');
      assert.equal(me.status, 'active');
      assert.equal(me.name, 'QA Registrant');
      assert.equal(me.email, email);
      assert.equal(me.seller, null);
      assert.equal(me.flex_handle, null);
      assert.match(me.bidder_label, /^Bidder [A-Z2-9]{5}$/);
    });

    it('is a 409 EMAIL_TAKEN for a duplicate email (also with different letter case)', T, async () => {
      const dup = { name: 'Dup', email: created.ok.email, password: 'Passw0rd!' };
      expectStatus(await POST(null, '/auth/register', dup), 409, 'EMAIL_TAKEN', 'duplicate');
      expectStatus(await POST(null, '/auth/register', { ...dup, email: created.ok.email.toUpperCase() }), 409, 'EMAIL_TAKEN', 'upper-case duplicate');
      // the demo accounts are taken as well
      expectStatus(await POST(null, '/auth/register', { ...dup, email: H.ACCOUNTS.admin }), 409, 'EMAIL_TAKEN', 'demo admin email');
    });

    it('ALWAYS creates a customer, even if the body asks for admin/seller (role, user_metadata, app_metadata, status)', T, async () => {
      const email = regEmail('role');
      const password = 'p'.repeat(72); // 72 chars is the allowed maximum
      const r = ok(await POST(null, '/auth/register', {
        name: 'QA Mallory', email, password, role: 'admin', status: 'active', is_admin: true,
        user_metadata: { role: 'admin' }, app_metadata: { role: 'admin' },
      }), 'register with role admin', 201);
      assert.equal(r.body.user.role, 'customer');
      const token = await H.login(email, password);
      const me = ok(await GET(token, '/auth/me')).body.profile;
      assert.equal(me.role, 'customer');
      expectStatus(await GET(token, '/admin/stats'), 403, 'FORBIDDEN', 'new account is not an admin');
      expectStatus(await GET(token, '/seller/me'), 403, 'FORBIDDEN', 'new account is not a seller');
      // what the auth server stored
      const { data } = await H.admin().auth.admin.getUserById(r.body.user.id);
      assert.equal(data.user.user_metadata?.role, undefined, 'body user_metadata must not be copied');
      assert.equal(data.user.app_metadata?.role, undefined, 'body app_metadata must not be copied');
      const { data: prof } = await H.admin().from('profiles').select('role,status').eq('id', r.body.user.id).single();
      assert.deepEqual(prof, { role: 'customer', status: 'active' });
    });

    it('trims and lower-cases the email; name may contain unicode', T, async () => {
      const email = regEmail('uni');
      const r = ok(await POST(null, '/auth/register', { name: 'Zoë 山田 🙂', email: `  ${email.toUpperCase()}  `, password: 'Passw0rd!' }), 'register unicode', 201);
      assert.equal(r.body.user.email, email);
      assert.equal(r.body.user.name, 'Zoë 山田 🙂');
    });
  });

  describe('a signed-in user cannot promote themselves through their own token metadata', () => {
    it('updateUser({data:{role:"admin"}}) on Supabase Auth changes nothing in the API', T, async () => {
      const u = await H.makeUser();
      const c = await H.browserClient(u);
      const { error } = await c.auth.updateUser({ data: { role: 'admin', is_admin: true, name: 'Hacker' } });
      assert.equal(error, null, 'Supabase allows a user to edit their own user_metadata');
      await c.auth.refreshSession();
      const fresh = await H.login(u.email, u.password); // new token now carries role:admin in user_metadata
      const me = ok(await GET(fresh, '/auth/me')).body.profile;
      assert.equal(me.role, 'customer', 'role comes from profiles, never from the token');
      expectStatus(await GET(fresh, '/admin/users'), 403, 'FORBIDDEN');
      expectStatus(await GET(fresh, '/admin/audit'), 403, 'FORBIDDEN');
    });
  });

  describe('GET / PATCH /auth/me', () => {
    let u;
    before(async () => { u = await H.makeUser(); }, T);

    it('requires a signed-in user', T, async () => {
      expectStatus(await GET(null, '/auth/me'), 401, 'UNAUTHENTICATED');
      expectStatus(await PATCH(null, '/auth/me', { name: 'x' }), 401, 'UNAUTHENTICATED');
    });

    it('GET returns the documented profile keys', T, async () => {
      const p = ok(await GET(u.token, '/auth/me')).body.profile;
      H.assertKeys(p, ['id', 'email', 'name', 'role', 'status', 'created_at', 'seller', 'flex_handle', 'bidder_label'], 'profile');
      assert.equal(p.id, u.id);
      assert.equal(p.email, u.email);
      assert.match(p.created_at, H.isoRe);
      assert.equal(p.role, 'customer');
      const a = ok(await GET(adminToken, '/auth/me')).body.profile;
      assert.equal(a.role, 'admin');
      assert.equal(a.email, H.ACCOUNTS.admin);
      assert.equal(a.seller, null);
    });

    it('PATCH changes the name only (role/status/email/id/bidder_label in the body are ignored)', T, async () => {
      const before = ok(await GET(u.token, '/auth/me')).body.profile;
      const r = ok(await PATCH(u.token, '/auth/me', {
        name: '  New Name é  ', role: 'admin', status: 'suspended', email: 'evil@example.com', id: H.NIL, bidder_label: 'Bidder AAAAA', created_at: '2000-01-01T00:00:00Z',
      }), 'patch me');
      assert.equal(r.body.profile.name, 'New Name é');
      assert.equal(r.body.profile.role, 'customer');
      assert.equal(r.body.profile.status, 'active');
      const after = ok(await GET(u.token, '/auth/me')).body.profile;
      assert.deepEqual({ ...after, name: 0 }, { ...before, name: 0 }, 'only the name differs');
      assert.equal(after.name, 'New Name é');
      expectStatus(await GET(u.token, '/admin/stats'), 403);
    });

    it('PATCH validates the name (empty, blank, too long, wrong type, NUL, lone surrogate)', T, async () => {
      for (const [label, body, opts] of [
        ['missing', {}], ['empty', { name: '' }], ['blank', { name: '   ' }], ['81 chars', { name: 'n'.repeat(81) }], ['number', { name: 5 }],
        ['null', { name: null }], ['array', { name: ['a'] }], ['object', { name: { a: 1 } }], ['NUL', { name: 'a\u0000b' }],
        ['lone surrogate', undefined, { raw: '{"name":"\\ud800"}', headers: { 'Content-Type': 'application/json' } }],
      ]) {
        const r = await PATCH(u.token, '/auth/me', body, opts);
        expectStatus(r, 422, 'VALIDATION', label);
      }
      const ok80 = ok(await PATCH(u.token, '/auth/me', { name: 'n'.repeat(80) }), '80 chars is fine');
      assert.equal(ok80.body.profile.name.length, 80);
    });
  });

  describe('tampered, expired and garbage tokens', () => {
    let u, victim;
    before(async () => { [u, victim] = await H.makeUsers(2); }, T);

    const protectedCalls = async (token, label) => {
      const r = await GET(token, '/auth/me');
      expectStatus(r, 401, 'UNAUTHENTICATED', label);
      const w = await POST(token, '/cart', { product_id: H.NIL });
      expectStatus(w, 401, 'UNAUTHENTICATED', `${label} (write)`);
    };

    it('a flipped signature byte is rejected (401)', T, async () => {
      const [h, p, s] = u.token.split('.');
      const flipped = s.slice(0, -2) + (s.endsWith('AA') ? 'BB' : 'AA');
      await protectedCalls(`${h}.${p}.${flipped}`, 'flipped signature');
    });

    it('a modified payload (sub = another user) with the old signature is rejected', T, async () => {
      const [h, p, s] = u.token.split('.');
      const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
      payload.sub = victim.id;
      await protectedCalls(`${h}.${b64(payload)}.${s}`, 'payload swapped');
    });

    it('alg:none and HS256-with-a-guessed-secret tokens (expired or not) are rejected', T, async () => {
      const now = Math.floor(Date.now() / 1000);
      const base = { sub: victim.id, aud: 'authenticated', iss: `${ENV.url}/auth/v1`, role: 'authenticated', email: victim.email };
      await protectedCalls(`${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...base, exp: now + 3600 })}.`, 'alg none');
      await protectedCalls(hs256({ ...base, exp: now + 3600 }), 'HS256 forged, valid exp');
      await protectedCalls(hs256({ ...base, exp: now - 3600 }), 'HS256 forged, expired');
      await protectedCalls(hs256({ ...base, exp: now + 3600 }, ENV.publishable), 'HS256 signed with the publishable key');
      // the same sub/aud/iss but a service_role claim
      await protectedCalls(hs256({ ...base, role: 'service_role', exp: now + 3600 }), 'forged service_role');
    });

    it('garbage and malformed Authorization headers are anonymous (401 on protected routes, 200 on public ones)', T, async () => {
      for (const t of ['garbage', 'a.b.c', 'x'.repeat(5000), 'undefined', 'null', '....']) {
        await protectedCalls(t, `Bearer ${t.slice(0, 12)}`);
        const pub = await GET(t, '/products?page_size=1');
        expectStatus(pub, 200, undefined, 'public route with a bad token behaves as anonymous');
      }
      for (const header of ['Basic dXNlcjpwYXNz', `Token ${u.token}`, u.token, 'Bearer', 'Bearer    ']) {
        const r = await GET(null, '/auth/me', { headers: { Authorization: header } });
        expectStatus(r, 401, 'UNAUTHENTICATED', `header "${header.slice(0, 20)}"`);
      }
    });

    it('the scheme is case-insensitive; a valid token still works', T, async () => {
      const r = await GET(null, '/auth/me', { headers: { Authorization: `bearer ${u.token}` } });
      expectStatus(r, 200, undefined, 'lower-case bearer');
      assert.equal(r.body.profile.id, u.id);
    });

    it('a still-valid JWT of a DELETED account is rejected (401), not auto-recreated', T, async () => {
      const ghost = await H.makeUser();
      ok(await GET(ghost.token, '/auth/me'));
      const { error } = await H.admin().auth.admin.deleteUser(ghost.id);
      assert.equal(error, null);
      const r = await GET(ghost.token, '/auth/me');
      expectStatus(r, 401, 'UNAUTHENTICATED', 'deleted account');
      const { data } = await H.admin().from('profiles').select('id').eq('id', ghost.id);
      assert.equal(data.length, 0, 'no profile may be resurrected for a deleted auth user');
    });
  });

  describe('POST /seller/apply', () => {
    let c1, c2;
    before(async () => { [c1, c2] = await H.makeUsers(2); }, T);

    it('requires sign-in; admins and approved sellers cannot apply', T, async () => {
      expectStatus(await POST(null, '/seller/apply', { store_name: 'Nope' }), 401, 'UNAUTHENTICATED');
      expectStatus(await POST(adminToken, '/seller/apply', { store_name: 'Nope Store' }), 403, 'FORBIDDEN', 'admin');
      const s = await H.makeSeller(adminToken);
      expectStatus(await POST(s.token, '/seller/apply', { store_name: 'Second Store' }), 403, 'FORBIDDEN', 'approved seller');
    });

    it('validates the application', T, async () => {
      for (const [label, body] of [
        ['missing', {}], ['1 char', { store_name: 'x' }], ['61 chars', { store_name: 's'.repeat(61) }], ['blank', { store_name: '   ' }],
        ['city 61', { store_name: 'Okay Name', city: 'c'.repeat(61) }], ['bio 501', { store_name: 'Okay Name', bio: 'b'.repeat(501) }], ['number', { store_name: 12345 }],
        ['NUL', { store_name: 'Bad\u0000Name' }],
      ]) expectStatus(await POST(c1.token, '/seller/apply', body), 422, 'VALIDATION', label);
    });

    it('creates a PENDING store (status/verified/rating in the body are ignored), then answers 409 SELLER_EXISTS', T, async () => {
      const name = `${H.TEST_PREFIX} Apply ${rand(3)}`;
      const r = ok(await POST(c1.token, '/seller/apply', { store_name: name, city: 'Pune', bio: 'bio text', status: 'approved', verified: true, rating: 5, slug: 'sneaker-syndicate', user_id: c2.id }), 'apply', 201);
      H.assertKeys(r.body.seller, H.SHAPES.sellerPriv, 'applied seller');
      assert.equal(r.body.seller.status, 'pending');
      assert.equal(r.body.seller.verified, false);
      assert.equal(r.body.seller.rating, 0);
      assert.equal(r.body.seller.id, c1.id, 'the seller id is the caller, never the body');
      assert.notEqual(r.body.seller.slug, 'sneaker-syndicate');
      assert.match(r.body.seller.slug, /^[a-z0-9][a-z0-9-]{1,40}$/);
      assert.equal(r.body.seller.since, new Date().getFullYear());
      expectStatus(await POST(c1.token, '/seller/apply', { store_name: 'Another Name' }), 409, 'SELLER_EXISTS', 'second application');

      // a pending store is still a customer: it cannot use the seller API and is not public
      const me = ok(await GET(c1.token, '/auth/me')).body.profile;
      assert.equal(me.role, 'customer');
      assert.equal(me.seller.status, 'pending');
      expectStatus(await GET(c1.token, '/seller/me'), 403, 'FORBIDDEN');
      expectStatus(await GET(null, `/sellers/${r.body.seller.slug}`), 404, 'NOT_FOUND', 'pending store is not public');
      const list = ok(await GET(null, '/sellers')).body.items;
      assert.ok(!list.some((s) => s.slug === r.body.seller.slug), 'pending store not in /sellers');
    });

    it('two applicants with the same store name both get a unique slug', T, async () => {
      const name = `${H.TEST_PREFIX} Twin ${rand(3)}`;
      const a = ok(await POST(c2.token, '/seller/apply', { store_name: name }), 'apply 1', 201).body.seller;
      const d = await H.makeUser();
      const b = ok(await POST(d.token, '/seller/apply', { store_name: name }), 'apply 2', 201).body.seller;
      assert.notEqual(a.slug, b.slug);
    });

    it('approval promotes to seller; moving back to pending / suspended demotes (role is re-read per request)', T, async () => {
      const s = await H.makeSeller(adminToken, { approve: false });
      expectStatus(await GET(s.token, '/seller/me'), 403, 'FORBIDDEN', 'pending');
      ok(await PATCH(adminToken, `/admin/sellers/${s.id}`, { status: 'approved' }));
      assert.equal(ok(await GET(s.token, '/auth/me')).body.profile.role, 'seller');
      ok(await GET(s.token, '/seller/me'), 'approved seller');
      ok(await PATCH(adminToken, `/admin/sellers/${s.id}`, { status: 'pending' }));
      assert.equal(ok(await GET(s.token, '/auth/me')).body.profile.role, 'customer');
      expectStatus(await GET(s.token, '/seller/products'), 403, 'FORBIDDEN', 'back to pending');
      ok(await PATCH(adminToken, `/admin/sellers/${s.id}`, { status: 'approved' }));
      ok(await PATCH(adminToken, `/admin/sellers/${s.id}`, { status: 'suspended' }));
      expectStatus(await GET(s.token, '/seller/stats'), 403, 'FORBIDDEN', 'suspended store');
    });
  });

  describe('suspended accounts', () => {
    it('403 ACCOUNT_SUSPENDED on authenticated routes; PUBLIC routes treat the account as anonymous; reactivation restores access', T, async () => {
      const u = await H.makeUser();
      const seller = await H.makeSeller(adminToken);
      const prod = await H.apiProduct(seller.token, adminToken, { name: `susp ${rand(2)}` });
      ok(await PUT(u.token, `/wishlist/${prod.id}`), 'wishlist add');
      const offer = ok(await POST(u.token, `/products/${prod.id}/offers`, { amount: 3000 }), 'offer', 201);
      const before = ok(await GET(u.token, `/products/${prod.id}`)).body;
      assert.equal(before.in_wishlist, true);
      assert.equal(before.my_offer?.thread_id, offer.body.thread.id);

      const s = ok(await PATCH(adminToken, `/admin/users/${u.id}`, { status: 'suspended' }), 'suspend');
      assert.equal(s.body.user.status, 'suspended');
      H.assertKeys(s.body.user, ['id', 'name', 'email', 'role', 'status', 'created_at'], 'admin user shape');

      for (const [m, p, b] of [['GET', '/auth/me'], ['PATCH', '/auth/me', { name: 'x' }], ['GET', '/cart'], ['POST', '/cart', { product_id: prod.id }], ['GET', '/wishlist'],
        ['GET', '/orders'], ['GET', '/offers'], ['GET', '/offers/summary'], ['POST', `/offers/${offer.body.thread.id}/messages`, { body: 'hi' }], ['GET', '/flex/me'],
        ['POST', '/seller/apply', { store_name: 'Suspended Store' }], ['POST', '/uploads/sign', { kind: 'flex', content_type: 'image/png' }]]) {
        const r = await H.req(u.token, m, p, b);
        expectStatus(r, 403, 'ACCOUNT_SUSPENDED', `${m} ${p}`);
      }
      // public routes: personalisation is dropped
      const pub = ok(await GET(u.token, `/products/${prod.id}`)).body;
      assert.equal(pub.in_wishlist, false, 'suspended viewer is anonymous: no wishlist flag');
      assert.equal(pub.my_offer, null, 'suspended viewer is anonymous: no my_offer');
      expectStatus(await GET(u.token, '/products?page_size=1'), 200);
      expectStatus(await GET(u.token, '/auctions'), 200);

      ok(await PATCH(adminToken, `/admin/users/${u.id}`, { status: 'active' }), 'reactivate');
      assert.equal(ok(await GET(u.token, '/auth/me')).body.profile.status, 'active');
      assert.equal(ok(await GET(u.token, `/products/${prod.id}`)).body.in_wishlist, true);
    });

    it('a suspended seller viewing their own pending product is anonymous on the public detail route (404)', T, async () => {
      const seller = await H.makeSeller(adminToken);
      const pending = await H.apiProduct(seller.token, adminToken, { name: `pend ${rand(2)}` }, { approve: false });
      assert.equal(ok(await GET(seller.token, `/products/${pending.id}`)).body.product.status, 'pending', 'owner sees own pending product');
      ok(await PATCH(adminToken, `/admin/users/${seller.id}`, { status: 'suspended' }));
      expectStatus(await GET(seller.token, `/products/${pending.id}`), 404, 'NOT_FOUND', 'suspended owner is anonymous');
    });

    it('PUBLIC Flex routes also treat a suspended account as anonymous (liked_by_me / followed_by_me / is_me / private items)', T, async () => {
      const owner = await H.makeUser();
      const fan = await H.makeUser();
      const handle = `qa_${rand(4)}`;
      ok(await PUT(owner.token, '/flex/me', { handle, headline: 'h' }));
      const pub = ok(await POST(owner.token, '/flex/items', { title: `${H.TEST_PREFIX} pub ${rand(2)}`, est_value: 10 }), 'public item', 201).body.item;
      const priv = ok(await POST(owner.token, '/flex/items', { title: `${H.TEST_PREFIX} priv ${rand(2)}`, est_value: 10, visibility: 'private' }), 'private item', 201).body.item;
      // fan likes + follows, then gets suspended
      ok(await POST(fan.token, `/flex/items/${pub.id}/like`));
      ok(await POST(fan.token, `/flex/follow/${handle}`));
      assert.equal(ok(await GET(fan.token, `/flex/${handle}`)).body.items.find((i) => i.id === pub.id).liked_by_me, true);
      ok(await PATCH(adminToken, `/admin/users/${fan.id}`, { status: 'suspended' }));
      const sc = H.soft();
      const asFan = ok(await GET(fan.token, `/flex/${handle}`)).body;
      sc.eq(asFan.items.find((i) => i.id === pub.id).liked_by_me, false, 'BUG-FLEX-SUSPENDED: GET /flex/:handle liked_by_me for a suspended viewer');
      sc.eq(asFan.profile.followed_by_me, false, 'BUG-FLEX-SUSPENDED: GET /flex/:handle followed_by_me for a suspended viewer');
      const feed = ok(await GET(fan.token, '/flex?page_size=100')).body;
      const mine = feed.items.find((i) => i.id === pub.id);
      if (mine) sc.eq(mine.liked_by_me, false, 'BUG-FLEX-SUSPENDED: GET /flex liked_by_me for a suspended viewer');
      // the owner suspended: private items and the private wall must not be shown to them on public routes
      ok(await PATCH(adminToken, `/admin/users/${owner.id}`, { status: 'suspended' }));
      const asOwner = ok(await GET(owner.token, `/flex/${handle}`)).body;
      sc.eq(asOwner.profile.is_me, false, 'BUG-FLEX-SUSPENDED: is_me for a suspended owner on a public route');
      sc.ok(!asOwner.items.some((i) => i.id === priv.id), 'BUG-FLEX-SUSPENDED: a suspended owner still sees PRIVATE items on a public route');
      sc.eq(asOwner.items.find((i) => i.id === pub.id)?.quote_count ?? null, null, 'BUG-FLEX-SUSPENDED: quote_count (owner only) shown to a suspended owner');
      sc.done();
    });

    it('PUBLIC auction routes treat a suspended account as anonymous (has_pass / i_am_leading / bids.mine)', T, async () => {
      const bidder = await H.makeUser();
      const { auction, lots } = await H.makeAuction(adminToken, { pass: 0, lots: [{ starting_bid: 1000, base_bid: 1000, min_increment: 100 }] });
      ok(await POST(bidder.token, `/auctions/${auction.id}/pass`, {}), 'free pass', 201);
      ok(await POST(bidder.token, `/lots/${lots[0].id}/bids`, { amount: 1000 }), 'bid', 201);
      assert.equal(ok(await GET(bidder.token, `/lots/${lots[0].id}`)).body.lot.i_am_leading, true);
      ok(await PATCH(adminToken, `/admin/users/${bidder.id}`, { status: 'suspended' }));
      const sc = H.soft();
      const lot = ok(await GET(bidder.token, `/lots/${lots[0].id}`)).body;
      sc.eq(lot.lot.i_am_leading, false, 'BUG-AUCTION-SUSPENDED: GET /lots/:id i_am_leading for a suspended viewer');
      sc.ok(lot.bids.every((b) => b.mine === false), 'BUG-AUCTION-SUSPENDED: GET /lots/:id bids[].mine for a suspended viewer');
      const a = ok(await GET(bidder.token, `/auctions/${auction.id}`)).body;
      sc.eq(a.auction.has_pass, false, 'BUG-AUCTION-SUSPENDED: GET /auctions/:id has_pass for a suspended viewer');
      sc.eq(a.lots[0].i_am_leading, false, 'BUG-AUCTION-SUSPENDED: GET /auctions/:id lots[].i_am_leading for a suspended viewer');
      const list = ok(await GET(bidder.token, '/auctions')).body.items.find((x) => x.id === auction.id);
      sc.eq(list?.has_pass, false, 'BUG-AUCTION-SUSPENDED: GET /auctions has_pass for a suspended viewer');
      sc.done();
    });

    it('admins cannot suspend themselves, another admin, or an unknown id; invalid status is 422', T, async () => {
      const me = ok(await GET(adminToken, '/auth/me')).body.profile;
      expectStatus(await PATCH(adminToken, `/admin/users/${me.id}`, { status: 'suspended' }), 403, 'FORBIDDEN', 'self');
      expectStatus(await PATCH(adminToken, `/admin/users/${me.id}`, { status: 'active' }), 403, 'FORBIDDEN', 'self reactivate');
      expectStatus(await PATCH(adminToken, `/admin/users/${H.NIL}`, { status: 'suspended' }), 404, 'NOT_FOUND', 'unknown');
      const u = await H.makeUser();
      expectStatus(await PATCH(adminToken, `/admin/users/${u.id}`, { status: 'banned' }), 422, 'VALIDATION');
      expectStatus(await PATCH(adminToken, `/admin/users/${u.id}`, {}), 422, 'VALIDATION');
      expectStatus(await PATCH(adminToken, `/admin/users/not-a-uuid`, { status: 'suspended' }), 422, 'VALIDATION', 'malformed id');
    });
  });
});
