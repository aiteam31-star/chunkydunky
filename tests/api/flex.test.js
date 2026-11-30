// QA-API: Flex Wall (handles, items, visibility, likes, follows, quotes, leaderboard, moderation).
import { describe, it, before, after } from 'node:test';
import * as H from './helpers.js';

const { GET, POST, PUT, PATCH, DEL, ok, expectStatus, assert, rand, SHAPES, NIL } = H;
const T = { timeout: 300_000 };

describe('flex wall', () => {
  let adminToken, owner, fan, other, handle, item, priv;
  const title = (s) => `${H.TEST_PREFIX} ${s} ${rand(2)}`;
  before(async () => {
    adminToken = await H.loginDemo('admin');
    [owner, fan, other] = await H.makeUsers(3);
    handle = `qa_${rand(4)}`;
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  describe('profile and handles', () => {
    it('config allows customers; handle rules (regex, reserved words, uniqueness); admin and anonymous refused', T, async () => {
      assert.equal(ok(await GET(null, '/config')).body.flex_customers_enabled, true);
      for (const h of ['ab', 'a'.repeat(25), 'UPPER', 'has space', 'dash-ed', 'ünï', 'me', 'top', 'items', 'follow', 'admin', 'api', 'feed', '', 'a.b']) {
        expectStatus(await PUT(owner.token, '/flex/me', { handle: h }), 422, 'VALIDATION', `handle "${h}"`);
      }
      expectStatus(await PUT(owner.token, '/flex/me', {}), 422, 'VALIDATION', 'missing handle');
      expectStatus(await PUT(adminToken, '/flex/me', { handle: 'adminwall' }), 403, 'FORBIDDEN', 'admin');
      expectStatus(await PUT(null, '/flex/me', { handle }), 401, 'UNAUTHENTICATED');
      const empty = ok(await GET(owner.token, '/flex/me')).body;
      assert.deepEqual(empty, { profile: null, items: [] });
      expectStatus(await POST(owner.token, '/flex/items', { title: title('x') }), 409, 'BAD_STATE', 'item before profile');
    });

    it('create / update: documented FlexProfile; server-owned fields in the body are ignored; HANDLE_TAKEN', T, async () => {
      const r = ok(await PUT(owner.token, '/flex/me', { handle, headline: 'Collector', bio: 'bio', city: 'Goa', is_public: true, follower_count: 99999, hidden_by_admin: true, user_id: other.id, item_count: 50 })).body.profile;
      H.assertKeys(r, SHAPES.flexProfile, 'flex profile');
      assert.equal(r.handle, handle); assert.equal(r.follower_count, 0); assert.equal(r.hidden_by_admin, false); assert.equal(r.is_me, true); assert.equal(r.item_count, 0);
      assert.equal(ok(await GET(other.token, '/flex/me')).body.profile, null, 'body user_id did not create a wall for someone else');
      assert.equal(ok(await GET(owner.token, '/auth/me')).body.profile.flex_handle, handle);
      expectStatus(await PUT(other.token, '/flex/me', { handle }), 409, 'HANDLE_TAKEN');
      const up = ok(await PUT(owner.token, '/flex/me', { handle, headline: 'New headline' })).body.profile;
      assert.equal(up.headline, 'New headline'); assert.equal(up.bio, 'bio', 'unsent fields are kept');
      for (const o of [{ headline: 'h'.repeat(121) }, { bio: 'b'.repeat(1001) }, { city: 'c'.repeat(61) }, { is_public: 'yes' }, { avatar_url: 'https://evil.example/a.png' }, { headline: 'a\u0000b' }]) {
        expectStatus(await PUT(owner.token, '/flex/me', { handle, ...o }), 422, 'VALIDATION', JSON.stringify(o).slice(0, 40));
      }
      ok(await PUT(other.token, '/flex/me', { handle: `qa_${rand(4)}` }));
      expectStatus(await PUT(other.token, '/flex/me', { handle }), 409, 'HANDLE_TAKEN');
    });

    it('a public wall is readable by anyone; unknown / malformed handles are 404', T, async () => {
      const r = ok(await GET(null, `/flex/${handle}`)).body;
      assert.deepEqual(Object.keys(r).sort(), ['items', 'profile']);
      assert.equal(r.profile.is_me, false); assert.equal(r.profile.followed_by_me, false);
      for (const h of ['no_such_wall_qa', 'BAD', 'a', 'x'.repeat(40)]) expectStatus(await GET(null, `/flex/${h}`), 404, 'NOT_FOUND', h);
      expectStatus(await GET(null, '/flex/%E0%A4%A'), 400, 'BAD_REQUEST', 'malformed percent-encoding');
    });
  });

  describe('items and visibility', () => {
    it('create validation and shape; est_value rules', T, async () => {
      for (const o of [{ title: '' }, { title: 't'.repeat(121) }, { est_value: -1 }, { est_value: 'abc' }, { est_value: true }, { est_value: 1.234 }, { est_value: 1e11 },
        { visibility: 'friends' }, { images: Array(9).fill('assets/wear/p1.png') }, { images: ['http://images.unsplash.com/x'] }, { note: 'n'.repeat(501) }, { brand: 'b'.repeat(61) }]) {
        expectStatus(await POST(owner.token, '/flex/items', { title: title('v'), ...o }), 422, 'VALIDATION', JSON.stringify(o).slice(0, 50));
      }
      item = ok(await POST(owner.token, '/flex/items', { title: title('pub'), brand: 'ZZ', images: ['assets/wear/p1.png'], note: '<b>note</b>', est_value: '1234.50' }), 'create', 201).body.item;
      H.assertKeys(item, SHAPES.flexItem, 'flex item');
      assert.equal(item.est_value, 1234.5); assert.equal(item.visibility, 'public'); assert.equal(item.status, 'active');
      assert.equal(item.like_count, 0); assert.equal(item.liked_by_me, false); assert.equal(item.quote_count, 0, 'owner sees quote_count');
      assert.equal(item.owner.handle, handle); assert.equal(item.note, '<b>note</b>');
      priv = ok(await POST(owner.token, '/flex/items', { title: title('priv'), visibility: 'private', est_value: 10 }), 'private', 201).body.item;
      assert.equal(priv.visibility, 'private');
    });

    it('visibility: the feed and other viewers see only public+active items of public walls; the owner sees everything', T, async () => {
      const feed = ok(await GET(null, '/flex?page_size=100')).body;
      assert.deepEqual(Object.keys(feed).sort(), ['items', 'page', 'page_size', 'total']);
      feed.items.forEach((x) => { H.assertKeys(x, SHAPES.flexItem, 'feed item'); assert.equal(x.visibility, 'public'); assert.equal(x.status, 'active'); assert.equal(x.quote_count, null, 'quote_count is owner-only'); });
      assert.ok(feed.items.some((x) => x.id === item.id) && !feed.items.some((x) => x.id === priv.id));
      const pub = ok(await GET(fan.token, `/flex/${handle}`)).body;
      assert.ok(pub.items.some((x) => x.id === item.id) && !pub.items.some((x) => x.id === priv.id));
      const mine = ok(await GET(owner.token, `/flex/${handle}`)).body;
      assert.ok(mine.items.some((x) => x.id === priv.id), 'owner sees private items on their wall');
      assert.equal(mine.profile.is_me, true);
      const me = ok(await GET(owner.token, '/flex/me')).body;
      assert.ok(me.items.length === 2);
      assert.equal(mine.profile.item_count, 1, 'item_count counts public active items');
      assert.equal(mine.profile.total_value, 1234.5);
      for (const [tok, st] of [[fan.token, 404], [null, 404]]) expectStatus(await POST(tok ?? null, `/flex/items/${priv.id}/like`, {}), tok ? 404 : 401);
      expectStatus(await POST(fan.token, `/flex/items/${priv.id}/quote`, { amount: 5 }), 404, 'NOT_FOUND', 'quote on a private item');
      // the feed pages
      expectStatus(await GET(null, '/flex?page_size=1&page=99999'), 200);
    });

    it('owner-only edit and delete; empty patch 422; other users get 404; removed items stay removed', T, async () => {
      expectStatus(await PATCH(fan.token, `/flex/items/${item.id}`, { title: 'hijack' }), 404, 'NOT_FOUND');
      expectStatus(await DEL(fan.token, `/flex/items/${item.id}`), 404, 'NOT_FOUND');
      expectStatus(await PATCH(owner.token, `/flex/items/${item.id}`, {}), 422, 'VALIDATION');
      expectStatus(await PATCH(owner.token, `/flex/items/${item.id}`, { est_value: -5 }), 422, 'VALIDATION');
      const upd = ok(await PATCH(owner.token, `/flex/items/${item.id}`, { note: 'edited', status: 'removed', owner_id: other.id, like_count: 77 })).body.item;
      assert.equal(upd.note, 'edited'); assert.equal(upd.status, 'active'); assert.equal(upd.like_count, 0);
      assert.equal(upd.est_value, 1234.5, 'unsent fields are kept');
      expectStatus(await PATCH(owner.token, `/flex/items/${NIL}`, { note: 'x' }), 404, 'NOT_FOUND');
      expectStatus(await PATCH(owner.token, '/flex/items/nope', { note: 'x' }), 422, 'VALIDATION');
      const tmp = ok(await POST(owner.token, '/flex/items', { title: title('tmp') }), 'tmp', 201).body.item;
      assert.deepEqual(ok(await DEL(owner.token, `/flex/items/${tmp.id}`)).body, { ok: true });
      expectStatus(await DEL(owner.token, `/flex/items/${tmp.id}`), 404, 'NOT_FOUND');
    });
  });

  describe('likes and follows', () => {
    it('like / unlike: counts, idempotent, per-user liked_by_me, role gates', T, async () => {
      expectStatus(await POST(null, `/flex/items/${item.id}/like`, {}), 401, 'UNAUTHENTICATED');
      expectStatus(await POST(adminToken, `/flex/items/${item.id}/like`, {}), 403, 'FORBIDDEN');
      expectStatus(await POST(fan.token, `/flex/items/${NIL}/like`, {}), 404, 'NOT_FOUND');
      assert.deepEqual(ok(await POST(fan.token, `/flex/items/${item.id}/like`, {})).body, { liked: true, like_count: 1 });
      assert.deepEqual(ok(await POST(fan.token, `/flex/items/${item.id}/like`, {})).body, { liked: true, like_count: 1 }, 'second like does not count twice');
      assert.deepEqual(ok(await POST(other.token, `/flex/items/${item.id}/like`, {})).body, { liked: true, like_count: 2 });
      assert.equal(ok(await GET(fan.token, `/flex/${handle}`)).body.items.find((x) => x.id === item.id).liked_by_me, true);
      assert.equal(ok(await GET(null, `/flex/${handle}`)).body.items.find((x) => x.id === item.id).liked_by_me, false);
      assert.deepEqual(ok(await DEL(fan.token, `/flex/items/${item.id}/like`)).body, { liked: false, like_count: 1 });
      assert.deepEqual(ok(await DEL(fan.token, `/flex/items/${item.id}/like`)).body, { liked: false, like_count: 1 }, 'unlike is idempotent');
      ok(await DEL(other.token, `/flex/items/${item.id}/like`));
    });

    it('follow / unfollow: counts, idempotent, not yourself, unknown handles, followed_by_me / following_count', T, async () => {
      expectStatus(await POST(owner.token, `/flex/follow/${handle}`, {}), 422, 'VALIDATION', 'follow yourself');
      expectStatus(await POST(fan.token, '/flex/follow/no_such_wall_qa', {}), 404, 'NOT_FOUND');
      expectStatus(await POST(fan.token, '/flex/follow/BAD', {}), 404, 'NOT_FOUND');
      expectStatus(await POST(null, `/flex/follow/${handle}`, {}), 401, 'UNAUTHENTICATED');
      expectStatus(await POST(adminToken, `/flex/follow/${handle}`, {}), 403, 'FORBIDDEN');
      assert.deepEqual(ok(await POST(fan.token, `/flex/follow/${handle}`, {})).body, { following: true, follower_count: 1 });
      assert.deepEqual(ok(await POST(fan.token, `/flex/follow/${handle}`, {})).body, { following: true, follower_count: 1 });
      assert.equal(ok(await GET(fan.token, `/flex/${handle}`)).body.profile.followed_by_me, true);
      assert.equal(ok(await GET(other.token, `/flex/${handle}`)).body.profile.followed_by_me, false);
      ok(await PUT(fan.token, '/flex/me', { handle: `qa_${rand(4)}` }));
      assert.equal(ok(await GET(fan.token, '/flex/me')).body.profile.following_count, 1);
      assert.deepEqual(ok(await DEL(fan.token, `/flex/follow/${handle}`)).body, { following: false, follower_count: 0 });
      assert.deepEqual(ok(await DEL(fan.token, `/flex/follow/${handle}`)).body, { following: false, follower_count: 0 });
    });
  });

  describe('quotes land in the owner\'s offers inbox', () => {
    let q, thread;
    it('POST /flex/items/:id/quote: 201 { quote, thread }; validation; OWN_ITEM; OFFER_EXISTS', T, async () => {
      for (const a of [0, -1, 'abc', true, 1e10, 1.234, null]) expectStatus(await POST(fan.token, `/flex/items/${item.id}/quote`, { amount: a }), 422, 'VALIDATION', `amount ${a}`);
      expectStatus(await POST(fan.token, `/flex/items/${item.id}/quote`, { amount: 5, message: 'm'.repeat(1001) }), 422, 'VALIDATION');
      expectStatus(await POST(owner.token, `/flex/items/${item.id}/quote`, { amount: 5 }), 403, 'OWN_ITEM');
      expectStatus(await POST(null, `/flex/items/${item.id}/quote`, { amount: 5 }), 401, 'UNAUTHENTICATED');
      expectStatus(await POST(adminToken, `/flex/items/${item.id}/quote`, { amount: 5 }), 403, 'FORBIDDEN');
      expectStatus(await POST(fan.token, `/flex/items/${NIL}/quote`, { amount: 5 }), 404, 'NOT_FOUND');
      const msg = '<script>alert("q")</script> I\'d buy this';
      const r = ok(await POST(fan.token, `/flex/items/${item.id}/quote`, { amount: 900, message: msg }), 'quote', 201).body;
      assert.deepEqual(Object.keys(r).sort(), ['quote', 'thread']);
      H.assertKeys(r.quote, ['id', 'item_id', 'amount', 'message', 'status', 'created_at'], 'quote');
      assert.equal(r.quote.amount, 900); assert.equal(r.quote.status, 'open'); assert.equal(r.quote.item_id, item.id); assert.equal(r.quote.message, msg);
      H.assertKeys(r.thread, SHAPES.thread, 'quote thread');
      assert.equal(r.thread.kind, 'flex'); assert.equal(r.thread.subject.type, 'flex_item'); assert.equal(r.thread.subject.id, item.id);
      assert.equal(r.thread.buyer.id, fan.id); assert.equal(r.thread.seller.id, owner.id); assert.equal(r.thread.my_role, 'buyer'); assert.equal(r.thread.agreed_price, null);
      q = r.quote; thread = r.thread;
      const dup = await POST(fan.token, `/flex/items/${item.id}/quote`, { amount: 950 });
      expectStatus(dup, 409, 'OFFER_EXISTS');
      assert.equal(dup.body.error.details.thread_id, thread.id);
    });

    it('the owner finds it in /offers (kind flex), sees quote_count, and can accept / chat; others cannot see it', T, async () => {
      const inbox = ok(await GET(owner.token, '/offers?kind=flex&page_size=100')).body.items;
      const t = inbox.find((x) => x.id === thread.id);
      assert.ok(t, 'quote thread in the owner inbox');
      assert.equal(t.my_role, 'seller'); assert.equal(t.my_turn, true); assert.equal(t.awaiting, 'seller');
      assert.equal(ok(await GET(owner.token, '/offers/summary')).body.awaiting_me >= 1, true);
      assert.equal(ok(await GET(owner.token, `/flex/${handle}`)).body.items.find((x) => x.id === item.id).quote_count, 1);
      expectStatus(await GET(other.token, `/offers/${thread.id}`), 404, 'NOT_FOUND');
      assert.ok(ok(await GET(adminToken, '/admin/flex/quotes?page_size=100')).body.items.some((x) => x.id === q.id));
      const acc = ok(await POST(owner.token, `/offers/${thread.id}/accept`)).body.thread;
      assert.equal(acc.status, 'accepted'); assert.equal(acc.agreed_price, 900); assert.equal(acc.expires_at, null, 'flex quotes have no 48 h lock');
      assert.equal((await H.admin().from('flex_quotes').select('status').eq('id', q.id).single()).data.status, 'accepted');
      ok(await POST(fan.token, `/offers/${thread.id}/messages`, { body: 'great, where do we meet?' }), 'chat', 201);
      ok(await POST(owner.token, `/offers/${thread.id}/decline`, {}));
      assert.equal((await H.admin().from('flex_quotes').select('status').eq('id', q.id).single()).data.status, 'declined');
      ok(await POST(fan.token, `/flex/items/${item.id}/quote`, { amount: 800 }), 'a new quote after a decline', 201);
    });
  });

  describe('leaderboard', () => {
    it('ranks public collectors by declared value (desc), sequential ranks, limit rules, hidden walls excluded', T, async () => {
      const boss = await H.makeUser();
      const bh = `qa_${rand(4)}`;
      ok(await PUT(boss.token, '/flex/me', { handle: bh, headline: 'Whale', city: 'Mumbai' }));
      for (const v of [4_000_000_000, 3_000_000_000]) ok(await POST(boss.token, '/flex/items', { title: title('whale'), est_value: v, images: ['assets/wear/p1.png', 'assets/wear/p2.png'] }), 'item', 201);
      const top = ok(await GET(null, '/flex/top')).body.items;
      assert.ok(top.length <= 20 && top.length > 0);
      top.forEach((e, i) => { H.assertKeys(e, ['rank', 'handle', 'name', 'city', 'headline', 'avatar_url', 'pieces', 'value', 'thumbs', 'follower_count'], 'leader'); assert.equal(e.rank, i + 1); assert.ok(e.thumbs.length <= 3); });
      for (let i = 1; i < top.length; i++) assert.ok(top[i - 1].value >= top[i].value, 'descending by value');
      const me = top.find((e) => e.handle === bh);
      assert.ok(me, 'the whale is in the top 20');
      assert.equal(me.value, 7_000_000_000); assert.equal(me.pieces, 2); assert.equal(me.city, 'Mumbai');
      assert.ok(me.rank <= 3, `rank ${me.rank}`);
      assert.equal(ok(await GET(null, '/flex/top?limit=3')).body.items.length, 3);
      assert.ok(ok(await GET(null, '/flex/top?limit=500')).body.items.length <= 50, 'limit is capped at 50');
      for (const l of ['0', '-1', 'abc', '1.5']) expectStatus(await GET(null, `/flex/top?limit=${l}`), 422, 'VALIDATION', `limit=${l}`);
      // hidden by the owner: gone
      ok(await PUT(boss.token, '/flex/me', { handle: bh, is_public: false }));
      assert.ok(!ok(await GET(null, '/flex/top?limit=50')).body.items.some((e) => e.handle === bh));
      expectStatus(await GET(null, `/flex/${bh}`), 404, 'NOT_FOUND', 'private wall');
      expectStatus(await GET(other.token, `/flex/${bh}`), 404, 'NOT_FOUND');
      assert.equal(ok(await GET(boss.token, `/flex/${bh}`)).body.profile.is_public, false, 'owner can still open it');
      assert.equal(ok(await GET(adminToken, `/flex/${bh}`)).status, 200, 'admin can open it');
      expectStatus(await POST(fan.token, `/flex/follow/${bh}`, {}), 404, 'NOT_FOUND', 'cannot follow a private wall');
      assert.ok(!ok(await GET(null, '/flex?page_size=100')).body.items.some((x) => x.owner.handle === bh), 'items of a private wall leave the feed');
    });
  });

  describe('moderation', () => {
    it('admin routes require admin; item removal hides it everywhere and cannot be undone by the owner', T, async () => {
      for (const p of ['/admin/flex/items', '/admin/flex/profiles', '/admin/flex/quotes']) {
        expectStatus(await GET(owner.token, p), 403, 'FORBIDDEN', p); expectStatus(await GET(null, p), 401, 'UNAUTHENTICATED', p);
      }
      const list = ok(await GET(adminToken, `/admin/flex/items?q=${encodeURIComponent(item.title)}`)).body;
      assert.ok(list.items.length >= 1);
      H.assertKeys(list.items[0], [...SHAPES.flexItem, 'owner_id', 'owner_name', 'owner_email'], 'admin flex item');
      expectStatus(await GET(adminToken, '/admin/flex/items?status=bogus'), 422, 'VALIDATION');
      expectStatus(await PATCH(adminToken, `/admin/flex/items/${item.id}`, { status: 'gone' }), 422, 'VALIDATION');
      expectStatus(await PATCH(owner.token, `/admin/flex/items/${item.id}`, { status: 'removed' }), 403, 'FORBIDDEN');
      const rm = ok(await PATCH(adminToken, `/admin/flex/items/${item.id}`, { status: 'removed' })).body.item;
      assert.equal(rm.status, 'removed');
      assert.ok(!ok(await GET(null, '/flex?page_size=100')).body.items.some((x) => x.id === item.id));
      assert.ok(!ok(await GET(null, `/flex/${handle}`)).body.items.some((x) => x.id === item.id));
      expectStatus(await POST(fan.token, `/flex/items/${item.id}/like`, {}), 404, 'NOT_FOUND');
      expectStatus(await POST(fan.token, `/flex/items/${item.id}/quote`, { amount: 5 }), 404, 'NOT_FOUND');
      assert.equal(ok(await GET(owner.token, '/flex/me')).body.items.find((x) => x.id === item.id).status, 'removed', 'owner sees it as removed');
      expectStatus(await PATCH(owner.token, `/flex/items/${item.id}`, { visibility: 'public', note: 'back' }), 409, 'BAD_STATE', 'owner cannot re-publish');
      ok(await PATCH(adminToken, `/admin/flex/items/${item.id}`, { status: 'active' }));
      assert.ok(ok(await GET(null, '/flex?page_size=100')).body.items.some((x) => x.id === item.id), 'restored');
      expectStatus(await PATCH(adminToken, `/admin/flex/items/${NIL}`, { status: 'active' }), 404, 'NOT_FOUND');
    });

    it('a moderator-hidden wall cannot be re-published by its owner; admin can restore it; audit rows exist', T, async () => {
      const prof = ok(await GET(adminToken, `/admin/flex/profiles?q=${handle}`)).body.items.find((x) => x.handle === handle);
      H.assertKeys(prof, [...SHAPES.flexProfile, 'user_id', 'email'], 'admin flex profile');
      expectStatus(await PATCH(adminToken, `/admin/flex/profiles/${prof.user_id}`, { is_public: 'no' }), 422, 'VALIDATION');
      expectStatus(await PATCH(adminToken, `/admin/flex/profiles/${NIL}`, { is_public: false }), 404, 'NOT_FOUND');
      const hid = ok(await PATCH(adminToken, `/admin/flex/profiles/${prof.user_id}`, { is_public: false })).body.profile;
      assert.equal(hid.is_public, false); assert.equal(hid.hidden_by_admin, true);
      expectStatus(await GET(null, `/flex/${handle}`), 404, 'NOT_FOUND', 'hidden wall');
      assert.ok(!ok(await GET(null, '/flex?page_size=100')).body.items.some((x) => x.owner.handle === handle));
      const back = ok(await PUT(owner.token, '/flex/me', { handle, is_public: true })).body.profile;
      assert.equal(back.is_public, false, 'owner cannot undo moderation');
      assert.equal(back.hidden_by_admin, true);
      expectStatus(await GET(null, `/flex/${handle}`), 404, 'NOT_FOUND', 'still hidden');
      const shown = ok(await PATCH(adminToken, `/admin/flex/profiles/${prof.user_id}`, { is_public: true })).body.profile;
      assert.equal(shown.is_public, true); assert.equal(shown.hidden_by_admin, false);
      assert.equal(ok(await GET(null, `/flex/${handle}`)).status, 200);
      const acts = (await H.admin().from('audit_log').select('action').in('entity_id', [prof.user_id, item.id])).data.map((x) => x.action);
      for (const a of ['flex.item.remove', 'flex.item.restore', 'flex.profile.hide', 'flex.profile.show']) assert.ok(acts.includes(a), `audit ${a}`);
    });

    it('moderation search boxes survive hostile text', T, async () => {
      for (const q of ["'", '%', ',', ')', '"', '\\', '*', "' or 1=1 --", 'x"),or(id.not.is.null', 'a'.repeat(300)]) {
        for (const p of ['/admin/flex/items', '/admin/flex/profiles']) {
          const r = await GET(adminToken, `${p}?q=${encodeURIComponent(q)}`, { lenient: false });
          assert.ok([200, 422].includes(r.status), `${p} q=${q.slice(0, 20)} -> ${r.status}`);
        }
      }
    });
  });
});
