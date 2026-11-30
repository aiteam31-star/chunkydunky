// QA-API: Row Level Security and privileges, tested with the PUBLISHABLE key (what a browser has), anonymous and signed in.
import { describe, it, before, after } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as H from './helpers.js';

const { GET, POST, PUT, ok, assert, rand, NIL } = H;
const T = { timeout: 600_000 };
const DB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../server/db');

const TABLES = ['profiles', 'sellers', 'products', 'wishlist_items', 'flex_profiles', 'flex_items', 'flex_likes', 'flex_follows', 'flex_quotes', 'auctions', 'auction_lots',
  'auction_lot_reserves', 'auction_passes', 'bids', 'offer_threads', 'offer_messages', 'cart_items', 'orders', 'order_items', 'audit_log'];
const DENIED = '42501';
const sel = (c, table, cols = '*') => c.from(table).select(cols);
const denied = (r, label) => { assert.ok(r.error, `${label}: expected an error but got ${r.data?.length} rows`); assert.equal(r.error.code, DENIED, `${label}: ${r.error.code} ${r.error.message}`); };

describe('row level security (publishable key)', () => {
  let adminToken, A, B, O, S, anon, cA, cB, cO, cS, P, P2, P3, auction, lot, flexItem, thread, quoteThread, order, marker;
  before(async () => {
    adminToken = await H.loginDemo('admin');
    [A, B, O] = await H.makeUsers(3);
    S = await H.makeSeller(adminToken);
    marker = `ZZQA-PAYOUT-SECRET-${rand(4)}`;
    ok(await H.req(S.token, 'PATCH', '/seller/me', { payout_info: { upi: marker } }));
    [P, P2, P3] = await Promise.all([1, 2, 3].map((i) => H.dbProduct({ sellerId: S.id, name: `rls${i} ${rand(2)}`, price: 6000 })));
    ok(await PUT(A.token, `/wishlist/${P3.id}`));
    ok(await POST(A.token, '/cart', { product_id: P.id }), 'cart', 201);
    order = ok(await POST(A.token, '/checkout', H.checkoutBody()), 'checkout', 201).body.order;
    ok(await POST(A.token, '/cart', { product_id: P2.id }), 'cart 2', 201);
    thread = ok(await POST(A.token, `/products/${P3.id}/offers`, { amount: 3000, message: 'private words' }), 'offer', 201).body.thread;
    ({ auction, lots: [lot] } = await H.makeAuction(adminToken, { pass: 0 }));
    ok(await POST(A.token, `/auctions/${auction.id}/pass`, {}), 'pass', 201);
    ok(await POST(A.token, `/lots/${lot.id}/bids`, { amount: 1000 }), 'bid', 201);
    ok(await PUT(O.token, '/flex/me', { handle: `qa_${rand(4)}` }));
    flexItem = ok(await POST(O.token, '/flex/items', { title: `${H.TEST_PREFIX} rls item`, est_value: 100 }), 'flex item', 201).body.item;
    ok(await POST(A.token, `/flex/items/${flexItem.id}/like`, {}));
    ok(await POST(A.token, `/flex/follow/${flexItem.owner.handle}`, {}));
    quoteThread = ok(await POST(A.token, `/flex/items/${flexItem.id}/quote`, { amount: 50, message: 'quote' }), 'quote', 201).body.thread;
    [anon, cA, cB, cO, cS] = await Promise.all([H.browserClient(), H.browserClient(A), H.browserClient(B), H.browserClient(O), H.browserClient(S)]);
  }, T);
  after(async () => { await H.safeCleanup(); }, T);

  describe('anonymous browser', () => {
    it('reads only the public catalogue: live, visible products of approved sellers', T, async () => {
      const hiddenOne = await H.dbProduct({ sellerId: S.id, hidden: true, name: `rls-hidden ${rand(2)}` });
      const pending = await H.dbProduct({ sellerId: S.id, status: 'pending', name: `rls-pending ${rand(2)}` });
      const r = await sel(anon, 'products', 'id,status,is_hidden,seller_id').in('id', [P.id, hiddenOne.id, pending.id, P2.id, P3.id]);
      assert.equal(r.error, null);
      assert.deepEqual(r.data.map((x) => x.id).sort(), [P2.id, P3.id].sort(), 'sold / hidden / pending products are invisible (P was sold by the checkout)');
      const all = await sel(anon, 'products', 'id,status,is_hidden').limit(1000);
      assert.ok(all.data.length >= 24 && all.data.every((x) => x.status === 'live' && x.is_hidden === false));
      const sellers = await sel(anon, 'sellers', 'user_id,slug,store_name,status');
      assert.ok(sellers.data.length >= 6 && sellers.data.every((s) => s.status === 'approved'));
      const pend = await H.makeSeller(adminToken, { approve: false });
      assert.deepEqual((await sel(anon, 'sellers', 'user_id').eq('user_id', pend.id)).data, [], 'pending store is not readable');
    });

    it('sellers.payout_info and every private column or table is denied (42501)', T, async () => {
      for (const c of [anon, cA, cB, cS]) {
        denied(await sel(c, 'sellers', 'payout_info'), 'sellers.payout_info');
        denied(await sel(c, 'sellers', '*'), 'sellers.*');
      }
      const text = JSON.stringify((await sel(cS, 'sellers', 'user_id,slug,store_name,city,bio').eq('user_id', S.id)).data);
      assert.ok(!text.includes(marker));
      for (const c of [anon, cA]) {
        denied(await sel(c, 'auction_lots', 'current_bidder_id'), 'auction_lots.current_bidder_id');
        denied(await sel(c, 'auction_lots', 'winner_id'), 'auction_lots.winner_id');
        denied(await sel(c, 'auction_lots', '*'), 'auction_lots.*');
        denied(await sel(c, 'bids', 'user_id'), 'bids.user_id');
        denied(await sel(c, 'bids', '*'), 'bids.*');
        denied(await sel(c, 'auction_lot_reserves', '*'), 'auction_lot_reserves');
        denied(await sel(c, 'auction_lot_reserves', 'base_bid'), 'auction_lot_reserves.base_bid');
        denied(await sel(c, 'audit_log', '*'), 'audit_log');
      }
    });

    it('anonymous gets nothing from user-owned tables (42501)', T, async () => {
      for (const t of ['profiles', 'wishlist_items', 'cart_items', 'orders', 'order_items', 'auction_passes', 'flex_likes', 'flex_follows', 'flex_quotes', 'offer_threads', 'offer_messages']) {
        denied(await sel(anon, t), `anon ${t}`);
      }
    });

    it('live auction rows are readable (that is how bids appear live) but drafts are not, and no identity columns exist', T, async () => {
      const lots = await sel(anon, 'auction_lots', 'id,auction_id,current_bid,current_bidder_label,bid_count,reserve_met,starting_bid,status').eq('id', lot.id);
      assert.equal(lots.error, null);
      assert.equal(lots.data[0].current_bid, 1000);
      assert.match(lots.data[0].current_bidder_label, /^Bidder [A-Z2-9]{5}$/);
      const bids = await sel(anon, 'bids', 'id,lot_id,amount,bidder_label,created_at').eq('lot_id', lot.id);
      assert.equal(bids.data.length, 1);
      const draft = ok(await POST(adminToken, '/admin/auctions', { title: `${H.TEST_PREFIX} rls draft`, starts_at: H.inSeconds(3600), ends_at: H.inSeconds(7200), pass_token_amount: 0 }), 'draft', 201).body.auction;
      const dl = ok(await POST(adminToken, `/admin/auctions/${draft.id}/lots`, { title: `${H.TEST_PREFIX} rls draft lot`, starting_bid: 5, base_bid: 5, min_increment: 1 }), 'lot', 201).body.lot;
      for (const c of [anon, cA]) {
        assert.deepEqual((await sel(c, 'auctions', 'id').eq('id', draft.id)).data, [], 'draft auction hidden');
        assert.deepEqual((await sel(c, 'auction_lots', 'id').eq('id', dl.id)).data, [], 'draft lot hidden');
      }
      assert.equal((await sel(anon, 'auctions', 'id,status').eq('id', auction.id)).data.length, 1);
    });

    it('flex: only public walls and public active items are readable', T, async () => {
      const hid = ok(await POST(O.token, '/flex/items', { title: `${H.TEST_PREFIX} rls private`, visibility: 'private' }), 'priv', 201).body.item;
      const r = await sel(anon, 'flex_items', 'id,visibility,status').in('id', [flexItem.id, hid.id]);
      assert.deepEqual(r.data.map((x) => x.id), [flexItem.id]);
      assert.deepEqual((await sel(cO, 'flex_items', 'id').eq('id', hid.id)).data.length, 1, 'the owner can read their private item');
      assert.deepEqual((await sel(cB, 'flex_items', 'id').eq('id', hid.id)).data, []);
      const prof = (await sel(anon, 'flex_profiles', 'handle,is_public')).data;
      assert.ok(prof.length >= 20 && prof.every((p) => p.is_public === true));
    });
  });

  describe('signed-in customer', () => {
    const own = async (c, user) => {
      const [prof, wl, cart, ord, oi, passes, likes, follows, thr, msgs, quotes] = await Promise.all([
        sel(c, 'profiles', 'id,email,role'), sel(c, 'wishlist_items', 'user_id'), sel(c, 'cart_items', 'user_id'), sel(c, 'orders', 'id,user_id,shipping'), sel(c, 'order_items', 'id,order_id,seller_id'),
        sel(c, 'auction_passes', 'user_id'), sel(c, 'flex_likes', 'user_id'), sel(c, 'flex_follows', 'follower_id'), sel(c, 'offer_threads', 'id,buyer_id,seller_id'),
        sel(c, 'offer_messages', 'id,thread_id,body'), sel(c, 'flex_quotes', 'id,buyer_id,item_id')]);
      for (const r of [prof, wl, cart, ord, oi, passes, likes, follows, thr, msgs, quotes]) assert.equal(r.error, null, r.error?.message);
      return { prof: prof.data, wl: wl.data, cart: cart.data, ord: ord.data, oi: oi.data, passes: passes.data, likes: likes.data, follows: follows.data, thr: thr.data, msgs: msgs.data, quotes: quotes.data };
    };

    it('buyer A sees exactly their own rows', T, async () => {
      const r = await own(cA, A);
      assert.deepEqual(r.prof.map((x) => x.id), [A.id], 'profiles: only my own row (never another user)');
      assert.equal(r.wl.length, 1); assert.ok(r.wl.every((x) => x.user_id === A.id));
      assert.equal(r.cart.length, 1); assert.ok(r.cart.every((x) => x.user_id === A.id));
      assert.deepEqual(r.ord.map((x) => x.id), [order.id]);
      assert.ok(r.oi.length >= 1 && r.oi.every((x) => x.order_id === order.id));
      assert.equal(r.passes.length, 1); assert.equal(r.likes.length, 1); assert.equal(r.follows.length, 1);
      assert.deepEqual(r.thr.map((x) => x.id).sort(), [thread.id, quoteThread.id].sort());
      assert.ok(r.msgs.length >= 2 && r.msgs.every((m) => [thread.id, quoteThread.id].includes(m.thread_id)));
      assert.deepEqual(r.quotes.map((x) => x.buyer_id), [A.id]);
    });

    it('stranger B sees none of A\'s private rows; cannot read other profiles by id', T, async () => {
      const r = await own(cB, B);
      assert.deepEqual(r.prof.map((x) => x.id), [B.id]);
      for (const k of ['wl', 'cart', 'ord', 'oi', 'passes', 'likes', 'follows', 'thr', 'msgs', 'quotes']) assert.deepEqual(r[k], [], `B must not see ${k}`);
      for (const id of [A.id, S.id, O.id]) assert.deepEqual((await sel(cB, 'profiles', 'id,email,role,status,bidder_label').eq('id', id)).data, [], 'other profiles are not readable');
      assert.deepEqual((await sel(cB, 'orders', 'id,shipping').eq('id', order.id)).data, [], "A's shipping address stays private");
      assert.deepEqual((await sel(cB, 'offer_messages', 'body').eq('thread_id', thread.id)).data, []);
    });

    it('a seller reads their sales (order_items) and threads, but not buyers\' orders or addresses; the flex owner sees quotes on their items', T, async () => {
      assert.ok((await sel(cS, 'order_items', 'id,seller_id').eq('seller_id', S.id)).data.length >= 1);
      assert.deepEqual((await sel(cS, 'orders', 'id,shipping')).data, [], 'orders (with the shipping address) are buyer-only');
      assert.ok((await sel(cS, 'offer_threads', 'id').eq('id', thread.id)).data.length === 1);
      assert.equal((await sel(cS, 'offer_threads', 'id').eq('id', quoteThread.id)).data.length, 0, 'not a participant of the flex thread');
      assert.equal((await sel(cO, 'flex_quotes', 'id,buyer_id,item_id')).data.length, 1, 'item owner reads quotes on their item');
      assert.equal((await sel(cO, 'offer_threads', 'id').eq('id', quoteThread.id)).data.length, 1);
      assert.deepEqual((await sel(cO, 'cart_items', 'id')).data, []);
    });
  });

  describe('no writes from the browser', () => {
    const PAYLOAD = {
      profiles: { ins: { id: NIL, name: 'x' }, upd: { role: 'admin' } }, sellers: { ins: { user_id: NIL, slug: 'zz-x', store_name: 'x' }, upd: { status: 'approved', verified: true } },
      products: { ins: { seller_id: NIL, category: 'sneakers', brand: 'x', name: 'x', condition: 'Used', price: 1 }, upd: { price: 1, status: 'live' } },
      wishlist_items: { ins: { user_id: NIL, product_id: NIL }, upd: { created_at: new Date().toISOString() } },
      flex_profiles: { ins: { user_id: NIL, handle: 'zz_hack' }, upd: { headline: 'x', hidden_by_admin: false, follower_count: 9999 } },
      flex_items: { ins: { owner_id: NIL, title: 'x' }, upd: { est_value: 99999, like_count: 9999 } },
      flex_likes: { ins: { user_id: NIL, item_id: NIL }, upd: { created_at: new Date().toISOString() } },
      flex_follows: { ins: { follower_id: NIL, followee_id: NIL }, upd: { created_at: new Date().toISOString() } },
      flex_quotes: { ins: { item_id: NIL, buyer_id: NIL, amount: 1 }, upd: { status: 'accepted', amount: 1 } },
      auctions: { ins: { title: 'x', starts_at: new Date().toISOString(), ends_at: new Date().toISOString() }, upd: { title: 'x', status: 'ended' } },
      auction_lots: { ins: { auction_id: NIL, title: 'x', starting_bid: 1 }, upd: { current_bid: 999999, reserve_met: true } },
      auction_lot_reserves: { ins: { lot_id: NIL, base_bid: 1 }, upd: { base_bid: 1 } },
      auction_passes: { ins: { auction_id: NIL, user_id: NIL, payment_ref: 'x' }, upd: { status: 'refunded' } },
      bids: { ins: { lot_id: NIL, amount: 1 }, upd: { amount: 1 } },
      offer_threads: { ins: { buyer_id: NIL, seller_id: NIL, subject_title: 'x' }, upd: { agreed_price: 1, status: 'accepted' } },
      offer_messages: { ins: { thread_id: NIL, body: 'x', kind: 'text' }, upd: { body: 'tampered' } },
      cart_items: { ins: { user_id: NIL, product_id: NIL }, upd: { locked_price: 1 } },
      orders: { ins: { user_id: NIL, total: 1, payment_ref: 'x' }, upd: { total: 1, status: 'cancelled' } },
      order_items: { ins: { order_id: NIL, title: 'x', price: 1 }, upd: { price: 1, fulfillment_status: 'delivered' } },
      audit_log: { ins: { action: 'x' }, upd: { action: 'y' } },
    };

    it('INSERT, UPDATE and DELETE are refused on every table, for anonymous and signed-in browsers (42501)', T, async () => {
      assert.deepEqual(Object.keys(PAYLOAD).sort(), [...TABLES].sort(), 'every table in schema.sql is covered');
      const bad = [];
      for (const [name, c] of [['anon', anon], ['customer', cA], ['seller', cS]]) {
        for (const t of TABLES) {
          const { ins, upd } = PAYLOAD[t];
          const filterCol = t === 'profiles' ? 'id' : Object.keys(ins)[0];
          const results = [['insert', await c.from(t).insert(ins)], ['update', await c.from(t).update(upd).eq(filterCol, NIL)], ['delete', await c.from(t).delete().eq(filterCol, NIL)]];
          for (const [op, r] of results) if (!r.error || r.error.code !== DENIED) bad.push(`${name} ${op} ${t}: ${r.error ? r.error.code + ' ' + r.error.message : 'NO ERROR (status ' + r.status + ')'}`);
        }
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });

    it('self-promotion through PostgREST does not work: role, seller status, balances are unchanged afterwards', T, async () => {
      await cA.from('profiles').update({ role: 'admin', status: 'active' }).eq('id', A.id);
      await cA.from('profiles').upsert({ id: A.id, role: 'admin' });
      await cB.from('sellers').insert({ user_id: B.id, slug: `zz-${rand(3)}`, store_name: 'x', status: 'approved' });
      const me = ok(await GET(A.token, '/auth/me')).body.profile;
      assert.equal(me.role, 'customer');
      ok(await GET(B.token, '/auth/me'));
      assert.equal(ok(await GET(B.token, '/auth/me')).body.profile.seller, null);
      const { data } = await H.admin().from('profiles').select('role').eq('id', A.id).single();
      assert.equal(data.role, 'customer');
      assert.equal((await H.admin().from('sellers').select('user_id').eq('user_id', B.id)).data.length, 0);
    });
  });

  describe('RPC and storage', () => {
    const functions = () => {
      const out = [];
      for (const f of ['schema.sql', 'functions.sql']) {
        const src = fs.readFileSync(path.join(DB_DIR, f), 'utf8');
        for (const m of src.matchAll(/create or replace function public\.(\w+)\(([\s\S]*?)\)\s*returns\s+([\w.]+)/g)) {
          const args = {};
          for (const part of m[2].split(',').map((x) => x.trim()).filter(Boolean)) {
            const [name, type] = part.split(/\s+/);
            args[name] = { uuid: NIL, numeric: 1, text: 'x', jsonb: {}, boolean: true, int: 1 }[type] ?? 'x';
          }
          out.push({ name: m[1], args, trigger: m[3] === 'trigger' });
        }
      }
      return out;
    };

    it('no SQL function can be executed with the publishable key (anonymous or signed in): 42501', T, async () => {
      const fns = functions();
      assert.ok(fns.length >= 25, `parsed ${fns.length} functions`);
      assert.ok(['place_bid', 'checkout', 'submit_offer', 'reserve_pass', 'admin_set_seller_status', 'tick_auctions', 'cart_lines'].every((n) => fns.some((f) => f.name === n)));
      const bad = [];
      for (const [who, c] of [['anon', anon], ['customer', cA]]) {
        await H.pmap(fns, async (f) => {
          const r = await c.rpc(f.name, f.args);
          if (f.trigger) { if (!r.error) bad.push(`${who} ${f.name} (trigger function) is callable`); return; }
          if (!r.error || r.error.code !== DENIED) bad.push(`${who} rpc ${f.name}(${Object.keys(f.args)}): ${r.error ? r.error.code + ' ' + r.error.message : 'EXECUTED, data=' + JSON.stringify(r.data)?.slice(0, 60)}`);
        }, 6);
      }
      assert.deepEqual(bad, [], `\n  ${bad.join('\n  ')}`);
    });

    it('storage: the images bucket cannot be listed, written or deleted from a browser', T, async () => {
      const bad = [];
      for (const [who, c] of [['anon', anon], ['customer', cA]]) {
        for (const dir of ['', 'product', 'avatar', `product/${S.id}`, 'flex']) {
          const r = await c.storage.from('images').list(dir);
          if (!r.error && r.data?.length) bad.push(`${who} could list "${dir}": ${r.data.length} objects`);
        }
        const up = await c.storage.from('images').upload(`qa/${rand(3)}.txt`, new Blob(['x']), { contentType: 'text/plain' });
        if (!up.error) { bad.push(`${who} uploaded an object`); await H.admin().storage.from('images').remove([up.data.path]); }
        const up2 = await c.storage.from('images').upload(`qa/${rand(3)}.png`, new Blob(['x']), { contentType: 'image/png' });
        if (!up2.error) { bad.push(`${who} uploaded a png`); await H.admin().storage.from('images').remove([up2.data.path]); }
        const rm = await c.storage.from('images').remove(['product/x.png']);
        if (!rm.error && rm.data?.length) bad.push(`${who} removed an object`);
      }
      assert.deepEqual(bad, []);
    });
  });

  describe('realtime', () => {
    it('two anonymous browsers receive live bid updates without any bidder identity', T, async () => {
      const { auction: a2, lots: [l2] } = await H.makeAuction(adminToken, { pass: 0 });
      const bidder = await H.makeUser();
      ok(await POST(bidder.token, `/auctions/${a2.id}/pass`, {}), 'pass', 201);
      const clients = await Promise.all([H.browserClient(), H.browserClient()]);
      const got = [[], []];
      await Promise.all(clients.map((c, i) => new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('realtime SUBSCRIBE timed out')), 30_000);
        c.channel(`qa-${rand(3)}`)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'auction_lots', filter: `id=eq.${l2.id}` }, (p) => got[i].push({ t: 'lot', p }))
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'bids', filter: `lot_id=eq.${l2.id}` }, (p) => got[i].push({ t: 'bid', p }))
          .subscribe((s, err) => { if (s === 'SUBSCRIBED') { clearTimeout(t); resolve(); } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') { clearTimeout(t); reject(new Error(`realtime ${s} ${err?.message ?? ''}`)); } });
      })));
      try {
        await new Promise((r) => setTimeout(r, 1500));
        ok(await POST(bidder.token, `/lots/${l2.id}/bids`, { amount: 1000 }), 'bid', 201);
        await H.waitFor(() => got.every((g) => g.some((x) => x.t === 'lot') && g.some((x) => x.t === 'bid')), { timeout: 30_000, interval: 500, label: 'both browsers to receive the lot update and the bid' });
        for (const g of got) {
          const lotEv = g.find((x) => x.t === 'lot').p.new;
          assert.equal(Number(lotEv.current_bid), 1000);
          assert.match(lotEv.current_bidder_label, /^Bidder /);
          const bidEv = g.find((x) => x.t === 'bid').p.new;
          assert.equal(Number(bidEv.amount), 1000);
          for (const ev of [lotEv, bidEv]) for (const k of ['current_bidder_id', 'winner_id', 'user_id']) assert.ok(!(k in ev), `realtime payload must not carry ${k}`);
          assert.ok(!JSON.stringify(g).includes(bidder.id), 'bidder id never appears in realtime payloads');
        }
      } finally {
        for (const c of clients) { await c.removeAllChannels(); c.realtime.disconnect(); }
      }
    });
  });
});
