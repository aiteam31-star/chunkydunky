// QA-API: hostile input, injection, XSS round trips, image allow-list, uploads, headers, secrets, rate limiting.
// (Every response of every test is also scanned for the secret key and for stack/SQL leaks by helpers.js.)
import { describe, it, before, after } from 'node:test';
import * as H from './helpers.js';

const { req, GET, POST, PUT, PATCH, DEL, ok, expectStatus, assert, rand, NIL, ENV } = H;
const T = { timeout: 600_000 };
const L = { lenient: false };

describe('security', () => {
  let adminToken, cust, seller, seller2, personaToken;
  before(async () => {
    adminToken = await H.loginDemo('admin');
    [cust, seller, seller2] = await Promise.all([H.makeUser(), H.makeSeller(adminToken), H.makeSeller(adminToken)]);
    personaToken = { admin: adminToken, seller: seller.token, customer: cust.token, none: null };
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  const HOSTILE_STRINGS = [
    'x'.repeat(5000), 'é'.repeat(1500), '😀'.repeat(300), '‮evil‬', 'a​b', '<script>alert(1)</script>', "' OR 1=1 --", "'; DROP TABLE products; --", '" OR ""="',
    'a,price.gt.0', 'x),or(id.not.is.null', 'x)),or(status.eq.live', '*', '%', '%25', '_', '\\', '"', '{}', '[]', 'null', 'undefined', '../../etc/passwd', '%00', '\u0000', '1; select pg_sleep(5)',
    '${jndi:ldap://x}', '{{7*7}}', 'a.b.c', 'eq.1', 'not.is.null', 'id.neq.0',
  ];
  const HOSTILE_NUMBERS = ['-1', '0', '-0', 'NaN', 'Infinity', '-Infinity', '1e400', '1e309', '0x10', ' 5', '5 ', '1,5', '[]', '{}', 'true', 'null', '99999999999999999999', '1.7976931348623157e308', '１２３'];

  describe('query-string and path parameters never cause a 5xx or leak', () => {
    it('GET /products with hostile text in every text parameter (and results never widen)', T, async () => {
      const baseline = ok(await GET(null, '/products?page_size=1')).body.total;
      const bad = [];
      for (const param of ['q', 'brand', 'size', 'seller', 'category', 'condition', 'sort', 'verified']) {
        await H.pmap(HOSTILE_STRINGS, async (s) => {
          const r = await GET(null, `/products?${param}=${encodeURIComponent(s)}&page_size=5`, L);
          if (![200, 400, 422].includes(r.status)) bad.push(`${param}=${JSON.stringify(s).slice(0, 40)} -> ${r.status}`);
          else if (r.status === 200 && ['q', 'brand', 'size', 'seller'].includes(param) && /^(\*|%|%25|\\|"|%00|\{\}|\[\]|'.*|x\).*|a,price\.gt\.0|.*pg_sleep.*|eq\.1|not\.is\.null|id\.neq\.0)$/.test(s) && r.body.total >= baseline && baseline > 0) {
            bad.push(`${param}=${JSON.stringify(s).slice(0, 40)} matched EVERYTHING (${r.body.total} of ${baseline}): the filter was widened`);
          }
        }, 5);
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });

    it('numeric and paging parameters: negative, huge, NaN, exponent, unicode digits', T, async () => {
      const bad = [];
      for (const param of ['min_price', 'max_price', 'page', 'page_size']) {
        await H.pmap(HOSTILE_NUMBERS, async (s) => {
          const r = await GET(null, `/products?${param}=${encodeURIComponent(s)}`, L);
          if (![200, 422].includes(r.status)) bad.push(`${param}=${s} -> ${r.status}`);
        }, 5);
      }
      for (const [p, q] of [['/flex', 'page'], ['/flex', 'page_size'], ['/flex/top', 'limit']]) {
        await H.pmap(HOSTILE_NUMBERS, async (s) => { const r = await GET(null, `${p}?${q}=${encodeURIComponent(s)}`, L); if (![200, 422].includes(r.status)) bad.push(`${p}?${q}=${s} -> ${r.status}`); }, 5);
      }
      for (const [p, tok] of [['/offers', cust.token], ['/orders', cust.token], ['/seller/products', seller.token], ['/seller/orders', seller.token], ['/admin/users', adminToken],
        ['/admin/products', adminToken], ['/admin/orders', adminToken], ['/admin/audit', adminToken], ['/admin/offers', adminToken], ['/admin/flex/items', adminToken], ['/auctions', null]]) {
        await H.pmap(['page', 'page_size'], async (q) => {
          for (const s of HOSTILE_NUMBERS.slice(0, 12)) { const r = await GET(tok, `${p}?${q}=${encodeURIComponent(s)}`, L); if (![200, 422].includes(r.status)) bad.push(`${p}?${q}=${s} -> ${r.status}`); }
        }, 2);
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });

    it('search boxes of the dashboards and the Flex Wall with hostile text', T, async () => {
      const bad = [];
      const targets = [['/seller/products', seller.token, 'q'], ['/admin/users', adminToken, 'q'], ['/admin/products', adminToken, 'q'], ['/admin/products', adminToken, 'seller'],
        ['/admin/flex/items', adminToken, 'q'], ['/admin/flex/profiles', adminToken, 'q']];
      for (const [p, tok, param] of targets) {
        await H.pmap(HOSTILE_STRINGS, async (s) => {
          const r = await GET(tok, `${p}?${param}=${encodeURIComponent(s)}`, L);
          if (![200, 400, 422].includes(r.status)) bad.push(`${p}?${param}=${JSON.stringify(s).slice(0, 40)} -> ${r.status}`);
        }, 5);
      }
      for (const s of ['', ...HOSTILE_STRINGS.slice(0, 20)]) for (const p of ['/flex/', '/sellers/', '/products/', '/offers/', '/lots/', '/auctions/', '/orders/']) {
        const r = await GET(cust.token, `${p}${encodeURIComponent(s)}`, L);
        if (![200, 400, 404, 422].includes(r.status)) bad.push(`GET ${p}${JSON.stringify(s).slice(0, 30)} -> ${r.status}`);
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });

    it('NUL characters and lone surrogates in query, path and body answer 422 (or 404 for handles), never 500', T, async () => {
      const bad = [];
      for (const [m, p, tok, b] of [['GET', '/products?q=a%00b', null], ['GET', '/products?brand=%00', null], ['GET', '/products/%00', null], ['GET', '/flex/a%00b', null],
        ['GET', '/admin/users?q=a%00', adminToken], ['POST', '/products/' + NIL + '/offers', cust.token, { amount: 5, message: 'a\u0000b' }],
        ['PATCH', '/auth/me', cust.token, { name: 'a\u0000b' }], ['POST', '/seller/products', seller.token, { name: 'a\u0000' }]]) {
        const r = await req(tok, m, p, b, L);
        if (![404, 422].includes(r.status)) bad.push(`${m} ${p} -> ${r.status}`);
      }
      const surrogate = { headers: { 'Content-Type': 'application/json' }, lenient: false };
      for (const [m, p, tok, raw] of [['PATCH', '/auth/me', cust.token, '{"name":"\\ud800"}'], ['POST', `/products/${NIL}/offers`, cust.token, '{"amount":5,"message":"\\udc00x"}'],
        ['PUT', '/flex/me', cust.token, '{"handle":"abc","bio":"x\\ud83d"}'], ['POST', '/seller/apply', cust.token, '{"store_name":"x\\ud800y"}']]) {
        const r = await req(tok, m, p, undefined, { ...surrogate, raw });
        if (r.status !== 422) bad.push(`${m} ${p} lone surrogate -> ${r.status}`);
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });
  });

  describe('request bodies', () => {
    const BODY_ROUTES = [ // [method, path, persona]
      ['PATCH', '/auth/me', 'customer'], ['POST', '/seller/apply', 'customer'], ['POST', '/uploads/sign', 'customer'],
      ['POST', '/wishlist/merge', 'customer'], ['POST', '/cart', 'customer'], ['POST', '/checkout', 'customer'], ['POST', `/products/${NIL}/offers`, 'customer'],
      ['POST', `/offers/${NIL}/messages`, 'customer'], ['POST', `/offers/${NIL}/counter`, 'customer'], ['POST', `/offers/${NIL}/decline`, 'customer'], ['POST', `/offers/${NIL}/pay`, 'customer'],
      ['PATCH', '/seller/me', 'seller'], ['POST', '/seller/products', 'seller'], ['PATCH', `/seller/products/${NIL}`, 'seller'], ['PATCH', `/seller/orders/${NIL}`, 'seller'],
      ['PATCH', `/admin/sellers/${NIL}`, 'admin'], ['PATCH', `/admin/products/${NIL}`, 'admin'], ['PATCH', `/admin/users/${NIL}`, 'admin'],
      ['POST', `/auctions/${NIL}/pass`, 'customer'], ['POST', `/lots/${NIL}/bids`, 'customer'], ['POST', '/admin/auctions', 'admin'], ['PATCH', `/admin/auctions/${NIL}`, 'admin'],
      ['POST', `/admin/auctions/${NIL}/lots`, 'admin'], ['PATCH', `/admin/lots/${NIL}`, 'admin'], ['PUT', '/flex/me', 'customer'], ['POST', '/flex/items', 'customer'],
      ['PATCH', `/flex/items/${NIL}`, 'customer'], ['POST', `/flex/items/${NIL}/quote`, 'customer'], ['PATCH', `/admin/flex/items/${NIL}`, 'admin'], ['PATCH', `/admin/flex/profiles/${NIL}`, 'admin'],
    ];
    const VARIANTS = [
      ['no body at all', { raw: undefined }], ['empty JSON object', { body: {} }], ['array', { body: [] }], ['array of objects', { body: [{ amount: 1 }] }],
      ['top-level string', { raw: '"str"', json: true }], ['top-level number', { raw: '123', json: true }], ['null', { raw: 'null', json: true }],
      ['text/plain JSON', { raw: '{"amount":5}', type: 'text/plain' }], ['form encoded', { raw: 'amount=5&name=x', type: 'application/x-www-form-urlencoded' }],
      ['__proto__ pollution', { raw: '{"__proto__":{"role":"admin"},"constructor":{"prototype":{"isAdmin":true}}}', json: true }],
      ['mongo-style operators', { body: { amount: { $gt: 0 }, name: { $ne: null }, status: { $in: ['live'] }, product_id: { $ne: '' } } }],
      ['every field a wrong type', { body: { amount: [], name: {}, email: 5, password: false, title: [], handle: 5, status: 1, message: null, payment: 'x', shipping: [], images: 'x', product_id: [], is_public: 'yes' } }],
      ['deeply nested', { raw: `${'{"a":'.repeat(150)}1${'}'.repeat(150)}`, json: true }],
      ['huge array', { body: { product_ids: Array(2000).fill('x'), images: Array(2000).fill('a') } }],
    ];

    it('every body route survives malformed / wrongly typed bodies without a 5xx (only 400/401/403/404/409/413/422)', T, async () => {
      const bad = [];
      await H.pmap(BODY_ROUTES, async ([m, p, who]) => {
        for (const [label, v] of VARIANTS) {
          const opts = { ...L };
          if (v.raw !== undefined || label === 'no body at all') { opts.raw = v.raw; if (v.json) opts.headers = { 'Content-Type': 'application/json' }; if (v.type) opts.headers = { 'Content-Type': v.type }; }
          const r = await req(personaToken[who], m, p, v.body, label === 'no body at all' ? { ...opts, raw: undefined } : opts);
          if (![400, 401, 403, 404, 409, 413, 422, 429].includes(r.status)) bad.push(`${m} ${p} [${label}] -> ${r.status} ${r.text.slice(0, 90)}`);
        }
      }, 4);
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });

    it('malformed JSON is 400 BAD_REQUEST; malformed URL percent-encoding is 400; malformed ids are 422', T, async () => {
      for (const raw of ['{', '{"a":', '{"a":1,}', "{'a':1}", '{"a":1}}', '\u0000', 'not json']) {
        const r = await req(cust.token, 'PATCH', '/auth/me', undefined, { raw, headers: { 'Content-Type': 'application/json' } });
        expectStatus(r, 400, 'BAD_REQUEST', `raw ${JSON.stringify(raw)}`);
      }
      for (const p of ['/flex/%E0%A4%A', '/products/%', '/sellers/%zz']) expectStatus(await GET(null, p, L), 400, 'BAD_REQUEST', p);
      for (const p of ['/products/abc', '/products/12345678-1234-1234-1234-12345678901', '/offers/x', '/orders/1', '/lots/-1', '/auctions/null']) {
        expectStatus(await GET(cust.token, p), 422, 'VALIDATION', p);
      }
    });

    it('bodies over 200 kB are 413 PAYLOAD_TOO_LARGE; just under the limit is processed normally', T, async () => {
      const big = JSON.stringify({ name: 'x'.repeat(210_000) });
      for (const [m, p, tok] of [['PATCH', '/auth/me', cust.token], ['POST', '/cart', cust.token], ['POST', '/admin/auctions', adminToken]]) {
        const r = await req(tok, m, p, undefined, { raw: big, headers: { 'Content-Type': 'application/json' } });
        expectStatus(r, 413, 'PAYLOAD_TOO_LARGE', `${m} ${p}`);
      }
      const under = JSON.stringify({ name: 'x'.repeat(150_000) });
      expectStatus(await req(cust.token, 'PATCH', '/auth/me', undefined, { raw: under, headers: { 'Content-Type': 'application/json' } }), 422, 'VALIDATION', '150 kB body');
      expectStatus(await req(cust.token, 'PATCH', '/auth/me', { name: 'y'.repeat(150_000) }), 422, 'VALIDATION', 'long string');
    });
  });

  describe('stored text comes back byte for byte and JSON encoded (the frontends escape it)', () => {
    const PAYLOADS = ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', "'; alert(1); //", 'javascript:alert(1)', '</script><svg/onload=alert(1)>', '{{7*7}}', '${7*7}',
      '`backtick`', '&lt;b&gt;&amp;', 'a‮b', 'zero​width', '😀 emoji é 山田', 'back\\slash "quote" \'single\'', '<a href="javascript:alert(1)">x</a>'];

    it('profile name, chat messages, offer messages, quote messages', T, async () => {
      const buyer = await H.makeUser();
      const p = await H.dbProduct({ sellerId: seller.id, name: `xss ${rand(2)}`, price: 9000 });
      const th = ok(await POST(buyer.token, `/products/${p.id}/offers`, { amount: 5000, message: PAYLOADS[0] }), 'offer', 201).body;
      assert.equal(th.messages[0].body, PAYLOADS[0], 'offer message stored unchanged');
      let ct;
      for (const [i, s] of PAYLOADS.entries()) {
        const r = ok(await PATCH(buyer.token, '/auth/me', { name: s }), `name ${i}`);
        assert.equal(r.body.profile.name, s, `profile name payload ${i}`);
        ct = r.headers.get('content-type');
        assert.match(ct, /^application\/json/);
        assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
        const chat = ok(await POST(buyer.token, `/offers/${th.thread.id}/messages`, { body: s }), 'chat', 201);
        assert.equal(chat.body.messages.at(-1).body, s, `chat payload ${i}`);
        assert.equal(chat.body.thread.buyer.name, s, 'thread participant name payload');
      }
    });

    it('product name/description, store name, flex profile and item text, seller bio', T, async () => {
      for (const [i, s] of PAYLOADS.entries()) {
        const name = `${H.TEST_PREFIX} ${s}`;
        const prod = await H.apiProduct(seller.token, adminToken, { name, description: s, brand: s.slice(0, 20) }, { approve: true });
        const pub = ok(await GET(null, `/products/${prod.id}`)).body.product;
        assert.equal(pub.name, name.trim(), `product name payload ${i}`);
        assert.equal(pub.description, s, `product description payload ${i}`);
        assert.equal(pub.brand, s.slice(0, 20).trim(), `product brand payload ${i}`);
        if (i % 4 === 0) {
          const me = ok(await PATCH(seller.token, '/seller/me', { bio: s, city: s.slice(0, 50) })).body.seller;
          assert.equal(me.bio, s);
          assert.equal(ok(await GET(null, `/sellers/${me.slug}`)).body.seller.bio, s, 'public store bio');
        }
      }
      const f = await H.makeUser();
      ok(await PUT(f.token, '/flex/me', { handle: `qa_${rand(4)}`, headline: PAYLOADS[1], bio: PAYLOADS[2], city: PAYLOADS[3] }));
      for (const [i, s] of PAYLOADS.entries()) {
        const it = ok(await POST(f.token, '/flex/items', { title: `${H.TEST_PREFIX} ${s}`.slice(0, 120), note: s, brand: s.slice(0, 20) }), 'flex item', 201).body.item;
        assert.equal(it.note, s, `flex note payload ${i}`);
        assert.equal(it.title, `${H.TEST_PREFIX} ${s}`.slice(0, 120).trim(), `flex title payload ${i}`);
      }
      const prof = ok(await GET(f.token, '/flex/me')).body.profile;
      assert.equal(prof.headline, PAYLOADS[1]); assert.equal(prof.bio, PAYLOADS[2]);
    });
  });

  describe('image URL allow-list', () => {
    const own = (rest) => `${ENV.url}/storage/v1/object/public/${rest}`;
    const ACCEPT = ['assets/wear/p1.png', 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=600', 'photo-1523275335684-37898b6baf30', own('images/product/x/1.png')];
    const REJECT = ['http://images.unsplash.com/photo-1', 'https://evil.example/x.png', 'https://images.unsplash.com.evil.example/x.png', 'https://evil.example/?https://images.unsplash.com/',
      'https://evil.example/#https://images.unsplash.com/', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.example/x.png', '/etc/passwd', '../x.png', 'assets/../x.png',
      'assets/../../x.png', 'ftp://images.unsplash.com/x', `${ENV.url}.evil.example/storage/v1/object/public/x`, ENV.url.replace('https://', 'https://evil.') + '/storage/v1/object/public/x',
      'https://user:pw@evil.example/x.png', 'file:///etc/passwd', 'HTTPS://EVIL.EXAMPLE/x', '', '   ', 'a b.png', 'x'.repeat(601)];
    const PROBES = [ // allowed by the current code but outside "only our own Supabase storage / Unsplash": reported as BUG-IMG-ALLOWLIST if accepted
      own('../../auth/v1/settings'), own('images/../../../rest/v1/products'), 'https://images.unsplash.com/ x.png', 'https://images.unsplash.com/\nx.png', own('images/x.png') + '%0d%0a'];

    const create = (images) => POST(seller2.token, '/seller/products', { category: 'sneakers', brand: 'ZZQA', name: `${H.TEST_PREFIX} img ${rand(2)}`, price: 100, condition: 'Used', images });

    it('seller product images: accepts the documented sources, rejects everything else', T, async () => {
      for (const a of ACCEPT) ok(await create([a]), `accept ${a.slice(0, 50)}`, 201);
      await H.pmap(REJECT, async (b) => { expectStatus(await create([b]), 422, 'VALIDATION', `reject ${JSON.stringify(b).slice(0, 60)}`); }, 4);
      expectStatus(await create(['assets/wear/p1.png', 'https://evil.example/x.png']), 422, 'VALIDATION', 'one bad image poisons the list');
      expectStatus(await create('assets/wear/p1.png'), 422, 'VALIDATION', 'a string instead of an array');
      expectStatus(await create([5]), 422, 'VALIDATION', 'non-string entry');
    });

    it('PROBE: dot-segment / whitespace / CRLF variants must not pass the allow-list (BUG-IMG-ALLOWLIST)', T, async () => {
      const sc = H.soft();
      for (const b of PROBES) { const r = await create([b]); sc.ok(r.status === 422, `BUG-IMG-ALLOWLIST: ${JSON.stringify(b)} was accepted (HTTP ${r.status}) as a product image`); }
      sc.done();
    });

    it('the same allow-list protects PATCH, auction cover/lots, flex avatar and flex item images', T, async () => {
      const p = await H.apiProduct(seller2.token, adminToken, { name: `${H.TEST_PREFIX} imgpatch ${rand(2)}` });
      expectStatus(await PATCH(seller2.token, `/seller/products/${p.id}`, { images: ['https://evil.example/x.png'] }), 422, 'VALIDATION');
      ok(await PATCH(seller2.token, `/seller/products/${p.id}`, { images: ['assets/wear/p2.png'] }));
      const t0 = new Date(Date.now() + 3_600_000).toISOString(), t1 = new Date(Date.now() + 7_200_000).toISOString();
      const base = { title: `${H.TEST_PREFIX} imgauc ${rand(2)}`, starts_at: t0, ends_at: t1, pass_token_amount: 0 };
      expectStatus(await POST(adminToken, '/admin/auctions', { ...base, cover_image: 'https://evil.example/c.png' }), 422, 'VALIDATION');
      const a = ok(await POST(adminToken, '/admin/auctions', { ...base, cover_image: 'assets/wear/p1.png' }), 'cover', 201).body.auction;
      expectStatus(await POST(adminToken, `/admin/auctions/${a.id}/lots`, { title: `${H.TEST_PREFIX} l`, starting_bid: 5, base_bid: 5, min_increment: 1, images: ['javascript:alert(1)'] }), 422, 'VALIDATION');
      ok(await POST(adminToken, `/admin/auctions/${a.id}/lots`, { title: `${H.TEST_PREFIX} l`, starting_bid: 5, base_bid: 5, min_increment: 1, images: ['assets/wear/p1.png'] }), 'lot', 201);
      expectStatus(await PUT(cust.token, '/flex/me', { handle: `qa_${rand(4)}`, avatar_url: 'https://evil.example/a.png' }), 422, 'VALIDATION');
      ok(await PUT(cust.token, '/flex/me', { handle: `qa_${rand(4)}`, avatar_url: 'assets/wear/p1.png' }));
      expectStatus(await POST(cust.token, '/flex/items', { title: `${H.TEST_PREFIX} i`, images: ['data:text/html,<script>alert(1)</script>'] }), 422, 'VALIDATION');
    });
  });

  describe('uploads', () => {
    it('sign: only image types, kind enum, unique paths scoped to the caller; response points at our bucket', T, async () => {
      for (const ct of ['image/svg+xml', 'text/html', 'application/pdf', 'image/jpeg; charset=x', 'application/octet-stream', '', 'image/png\u0000', 'image/*']) {
        expectStatus(await POST(cust.token, '/uploads/sign', { kind: 'flex', content_type: ct }), 422, 'VALIDATION', `type ${JSON.stringify(ct)}`);
      }
      for (const kind of ['', 'products', 'admin', '../x', 5, null]) expectStatus(await POST(cust.token, '/uploads/sign', { kind, content_type: 'image/png' }), 422, 'VALIDATION', `kind ${kind}`);
      const seen = new Set();
      for (const ct of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'IMAGE/PNG']) {
        const r = ok(await POST(cust.token, '/uploads/sign', { kind: 'avatar', content_type: ct }), ct).body;
        assert.equal(r.bucket, 'images');
        assert.ok(r.path.startsWith(`avatar/${cust.id}/`), `path ${r.path} is scoped to the caller`);
        assert.ok(!r.path.includes('..'));
        assert.equal(r.public_url, `${ENV.url}/storage/v1/object/public/images/${r.path}`);
        assert.ok(r.token && r.upload_url.startsWith(ENV.url));
        assert.ok(!seen.has(r.path)); seen.add(r.path);
      }
    });

    it('a signed URL uploads an image that is publicly readable; the bucket refuses non-image content; cleanup', T, async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const sign = ok(await POST(seller.token, '/uploads/sign', { kind: 'product', content_type: 'image/png' })).body;
      const c = await H.browserClient();
      const up = await c.storage.from('images').uploadToSignedUrl(sign.path, sign.token, png, { contentType: 'image/png' });
      const paths = [sign.path];
      try {
        assert.equal(up.error, null, `signed upload failed: ${up.error?.message}`);
        const got = await fetch(sign.public_url);
        assert.equal(got.status, 200);
        assert.match(got.headers.get('content-type') ?? '', /image\/png/);
        // the token is single use / path bound: another path with the same token is refused
        const other = await c.storage.from('images').uploadToSignedUrl(`${sign.path}.x.png`, sign.token, png, { contentType: 'image/png' });
        assert.ok(other.error, 'a signed token must not upload to a different path');
        // non-image content through a fresh signed URL
        const s2 = ok(await POST(seller.token, '/uploads/sign', { kind: 'product', content_type: 'image/png' })).body;
        paths.push(s2.path);
        const html = await c.storage.from('images').uploadToSignedUrl(s2.path, s2.token, Buffer.from('<script>alert(1)</script>'), { contentType: 'text/html' });
        assert.ok(html.error, 'text/html must be refused by the bucket (allowed_mime_types)');
      } finally {
        const rm = await H.admin().storage.from('images').remove(paths);
        assert.equal(rm.error, null, 'test objects removed from the bucket');
      }
      const listed = await H.admin().storage.from('images').list(`product/${seller.id}`);
      assert.deepEqual((listed.data ?? []).filter((o) => sign.path.endsWith(o.name)), [], 'the test object is no longer in the bucket');
    });
  });

  describe('secrets, headers, CORS, unknown routes', () => {
    it('/api/config exposes only the public values; /api/health only ok/time/configured', T, async () => {
      const c = ok(await GET(null, '/config')).body;
      assert.deepEqual(Object.keys(c).sort(), ['currency', 'deal_hours', 'flex_customers_enabled', 'min_offer_pct', 'platform_fee_pct', 'supabase_publishable_key', 'supabase_url']);
      assert.equal(c.supabase_url, ENV.url); assert.equal(c.supabase_publishable_key, ENV.publishable);
      assert.deepEqual([c.currency, c.deal_hours, c.min_offer_pct], ['INR', 48, 20]);
      assert.equal(typeof c.platform_fee_pct, 'number');
      assert.ok(!/sb_secret_/.test(JSON.stringify(c)));
      const h = ok(await GET(null, '/health')).body;
      assert.deepEqual(Object.keys(h).sort(), ['configured', 'ok', 'time']);
      assert.equal(h.ok, true); assert.equal(h.configured, true);
      const payload = JSON.parse(Buffer.from(ENV.publishable.split('.')[1] ?? 'e30', 'base64url').toString() || '{}');
      assert.notEqual(payload.role, 'service_role', 'the publishable key must not be a service_role key');
    });

    it('every API response carries no-store / nosniff / referrer-policy; no X-Powered-By; no CORS grant', T, async () => {
      for (const [m, p, tok, body] of [['GET', '/health'], ['GET', '/products?page_size=1'], ['GET', '/auth/me', cust.token], ['GET', '/nope'], ['GET', '/admin/stats', cust.token], ['POST', '/cart', cust.token, {}], ['GET', '/auctions']]) {
        const r = await req(tok, m, p, body, { headers: { Origin: 'https://evil.example' } });
        assert.match(r.headers.get('cache-control') ?? '', /no-store/, `${m} ${p} cache-control`);
        assert.equal(r.headers.get('x-content-type-options'), 'nosniff', `${m} ${p}`);
        assert.ok(r.headers.get('referrer-policy'), `${m} ${p} referrer-policy`);
        assert.equal(r.headers.get('x-powered-by'), null, 'x-powered-by must be off');
        assert.equal(r.headers.get('access-control-allow-origin'), null, `${m} ${p}: the API is same-origin only, no CORS grant`);
        assert.match(r.headers.get('content-type') ?? '', /^application\/json/);
      }
      const pre = await fetch(`${H.BASE}/api/cart`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
      assert.equal(pre.headers.get('access-control-allow-origin'), null, 'no CORS on preflight');
    });

    it('unknown routes and methods answer a JSON 404 NOT_FOUND', T, async () => {
      for (const [m, p] of [['GET', '/nope'], ['GET', '/'], ['POST', '/products'], ['DELETE', '/products'], ['PUT', '/orders/' + NIL], ['GET', '/admin'], ['GET', '/.env']]) {
        expectStatus(await req(adminToken, m, p), 404, 'NOT_FOUND', `${m} ${p}`);
      }
    });

    it('error bodies from provoked failures never contain stack traces, file paths or SQL', T, async () => {
      const bad = [];
      const provoke = [['GET', '/products/' + NIL], ['GET', '/products?q=%27'], ['POST', '/cart', cust.token, { product_id: NIL }], ['POST', `/lots/${NIL}/bids`, cust.token, { amount: 1 }],
        ['GET', `/offers/${NIL}`, cust.token], ['PATCH', `/admin/products/${NIL}`, adminToken, { status: 'live' }], ['POST', '/checkout', cust.token, {}], ['GET', '/flex/%E0%A4%A']];
      for (const [m, p, tok, b] of provoke) { const r = await req(tok, m, p, b, L); if (r.status >= 500) bad.push(`${m} ${p} -> ${r.status}`); }
      assert.deepEqual(bad, []);
    });
  });

  describe('rate limiting (best effort, per instance)', () => {
    it('registration is limited to 20 per hour per IP: the 21st request is 429 RATE_LIMITED with Retry-After', T, async () => {
      // invalid bodies cost nothing but still count towards the limit; this file never registers for real
      let limited = null; let n = 0;
      for (; n < 25 && !limited; n++) {
        const r = await POST(null, '/auth/register', {});
        if (r.status === 429) limited = r; else expectStatus(r, 422, 'VALIDATION', `request ${n + 1}`);
      }
      assert.ok(limited, 'no 429 within 25 requests');
      assert.ok(n <= 21, `the limit kicked in after ${n} requests (expected 21)`);
      assert.equal(limited.body.error.code, 'RATE_LIMITED');
      assert.ok(Number(limited.headers.get('retry-after')) > 0, 'Retry-After header');
    });
  });
});
