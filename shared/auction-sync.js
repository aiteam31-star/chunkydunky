/* ==========================================================
   CHUNKY DUNKY: Shared Auction Schedule & Admin/Customer Sync Bridge
   Used by both the Customer Portal (/index.html + auction-ui.js) and Admin Portal (/admin + admin.js).
   Stores overrides, passes and demo bids in localStorage (same origin) so Admin edits, starts,
   stops, lot updates, customer passes and demo bids stay 100% synced even before DB sync.
   ========================================================== */
(function () {
  'use strict';

  const STORE_KEY = 'bnl_admin_schedule_v1';
  const PASS_LOG_KEY = 'bnl_preview_passes_all';
  const BID_MAP_KEY = 'bnl_preview_bids';
  const BID_LOG_KEY = 'bnl_preview_bid_log';

  const pad2 = (n) => String(n).padStart(2, '0');
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

  function readJSON(key, fb) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fb; }
    catch (_) { return fb; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  function localDayKey(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  const SCHEDULE_SPECS = [
    {
      auctionId: 'preview-auc-1', lotId: 'preview-lot-1', date: '2026-12-06',
      auctionTitle: 'Sunday Grail Drop', brand: 'Patek Philippe',
      title: 'Nautilus 5711 Stainless Steel',
      description: 'Blue dial, steel bracelet. Pre-owned with Horology Vault condition report.',
      image: 'assets/wear/p23.png', starting_bid: 2500000, base_bid: 2800000, min_increment: 50000, pass: 2500,
    },
    {
      auctionId: 'preview-auc-2', lotId: 'preview-lot-2', date: '2026-12-13',
      auctionTitle: 'Next Sunday Drop', brand: 'Rolex',
      title: 'Datejust 36 Gold, Blue Diamond Dial',
      description: 'Two-tone gold Datejust 36mm with factory blue diamond dial.',
      image: 'assets/wear/p21.png', starting_bid: 900000, base_bid: 1050000, min_increment: 25000, pass: 1500,
    },
    {
      auctionId: 'preview-auc-3', lotId: 'preview-lot-3', date: '2026-12-15',
      auctionTitle: 'December 15 Drop', brand: 'Jordan',
      title: 'Air Jordan 1 Retro High OG "Chicago"',
      description: 'Iconic Chicago colourway, UK 9. Verified pre-owned, like-new condition.',
      image: 'assets/wear/p5.png', starting_bid: 25000, base_bid: 32000, min_increment: 1000, pass: 500,
    },
    {
      auctionId: 'preview-auc-4', lotId: 'preview-lot-4', date: '2026-12-20',
      auctionTitle: 'Sunday Archive Drop', brand: 'Gucci',
      title: 'GG Canvas Zip Bomber',
      description: 'Archive monogram canvas bomber jacket, size L, like-new condition.',
      image: 'assets/intro/cut/2.png', starting_bid: 48000, base_bid: 55000, min_increment: 2000, pass: 750,
    },
    {
      auctionId: 'preview-auc-5', lotId: 'preview-lot-5', date: '2026-12-30',
      auctionTitle: 'December 30 Finale', brand: 'Salvatore Ferragamo',
      title: 'Boxyz Woven Top-Handle Bag, Orange',
      description: 'Structured woven leather Boxyz top-handle bag with key lock.',
      image: 'assets/wear/p30.png', starting_bid: 38000, base_bid: 45000, min_increment: 1500, pass: 500,
    },
  ];

  function buildBaseSchedule(nowMs) {
    const fixed = SCHEDULE_SPECS.map((s) => ({
      spec: s,
      ds: s.date,
      start: Date.parse(`${s.date}T11:00:00+05:30`),
      end: Date.parse(`${s.date}T13:00:00+05:30`),
    })).filter((d) => d.end > nowMs);

    let cursor = new Date(nowMs);
    const addDays = cursor.getDay() === 0 ? 0 : 7 - cursor.getDay();
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + addDays);
    let fillIdx = 0;
    while (fixed.length < 5) {
      const ds = `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}-${pad2(cursor.getDate())}`;
      const start = Date.parse(`${ds}T11:00:00+05:30`);
      const end = Date.parse(`${ds}T13:00:00+05:30`);
      if (end > nowMs && !fixed.some((x) => x.ds === ds)) {
        const spec = SCHEDULE_SPECS[Math.min(fillIdx++, SCHEDULE_SPECS.length - 1)];
        fixed.push({ spec, ds, start, end });
      }
      cursor.setDate(cursor.getDate() + 7);
    }

    return fixed.slice(0, 5).map((entry, idx) => {
      const s = entry.spec;
      const aid = s.auctionId;
      const lid = s.lotId;
      const starts_at = new Date(entry.start).toISOString();
      const ends_at = new Date(entry.end).toISOString();
      const baseStatus = nowMs >= entry.start ? 'live' : 'scheduled';
      return {
        id: aid,
        title: s.auctionTitle,
        description: `Opens at 11:00 am and closes at 1:00 pm (${new Date(starts_at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}). Reserve a pass to bid when the room opens.`,
        cover_image: s.image,
        starts_at,
        ends_at,
        raw_status: baseStatus,
        pass_token_amount: s.pass,
        snipe_window_seconds: 120,
        snipe_extension_seconds: 120,
        is_preview: true,
        is_base_schedule: true,
        lots: [{
          id: lid,
          auction_id: aid,
          position: 1,
          product_id: null,
          title: s.title,
          brand: s.brand,
          description: s.description,
          images: [s.image],
          image: s.image,
          starting_bid: s.starting_bid,
          base_bid: s.base_bid,
          min_increment: s.min_increment,
          current_bid: null,
          bid_count: 0,
          min_next_bid: s.starting_bid,
          reserve_met: false,
          ends_at,
          status: 'open',
          final_price: null,
          current_bidder: null,
          winner: null,
          created_at: starts_at,
        }],
        order_hint: idx,
      };
    });
  }

  function readAdminState() {
    const raw = readJSON(STORE_KEY, {});
    return {
      overrides: (raw && raw.overrides && typeof raw.overrides === 'object') ? raw.overrides : {},
      custom: Array.isArray(raw && raw.custom) ? raw.custom : [],
    };
  }
  function writeAdminState(st) {
    writeJSON(STORE_KEY, st);
  }

  function readPassLog() {
    const arr = readJSON(PASS_LOG_KEY, []);
    return Array.isArray(arr) ? arr : [];
  }
  function readBidMap() {
    const m = readJSON(BID_MAP_KEY, {});
    return (m && typeof m === 'object') ? m : {};
  }
  function readBidLog() {
    const arr = readJSON(BID_LOG_KEY, []);
    return Array.isArray(arr) ? arr : [];
  }

  function computeEffectiveStatus(rawStatus, lots, startsAt, endsAt, nowMs) {
    if (rawStatus === 'draft') return 'draft';
    if (rawStatus === 'ended') return 'ended';
    const s = Date.parse(startsAt), e = Date.parse(endsAt);
    if (lots.length && lots.every((l) => l.status !== 'open' || Date.parse(l.ends_at || endsAt) <= nowMs)) return 'ended';
    if (Number.isFinite(e) && e <= nowMs) return 'ended';
    if (rawStatus === 'live' || (Number.isFinite(s) && nowMs >= s)) return 'live';
    return 'scheduled';
  }

  function hydrateAuction(base, override, nowMs) {
    if (override && override.deleted) return null;
    const o = override || {};
    const passLog = readPassLog().filter((p) => p.auction_id === base.id);
    const bidMap = readBidMap();
    const bidLog = readBidLog().filter((b) => b.auction_id === base.id);

    const a = Object.assign({}, base, {
      title: o.title !== undefined ? o.title : base.title,
      description: o.description !== undefined ? o.description : base.description,
      cover_image: o.cover_image !== undefined ? o.cover_image : base.cover_image,
      starts_at: o.starts_at !== undefined ? o.starts_at : base.starts_at,
      ends_at: o.ends_at !== undefined ? o.ends_at : base.ends_at,
      raw_status: o.raw_status !== undefined ? o.raw_status : (base.raw_status || 'scheduled'),
      pass_token_amount: o.pass_token_amount !== undefined ? Number(o.pass_token_amount) : Number(base.pass_token_amount || 0),
      snipe_window_seconds: o.snipe_window_seconds !== undefined ? Number(o.snipe_window_seconds) : Number(base.snipe_window_seconds ?? 120),
      snipe_extension_seconds: o.snipe_extension_seconds !== undefined ? Number(o.snipe_extension_seconds) : Number(base.snipe_extension_seconds ?? 120),
    });

    const sourceLots = Array.isArray(o.lots) ? o.lots : (Array.isArray(base.lots) ? base.lots : []);
    const lots = sourceLots.map((l, idx) => {
      const saved = bidMap[l.id] || null;
      const curBid = saved && saved.current_bid != null ? Number(saved.current_bid) : (l.current_bid != null ? Number(l.current_bid) : null);
      const baseBid = Number(l.base_bid != null ? l.base_bid : l.starting_bid);
      const startBid = Number(l.starting_bid);
      const inc = Number(l.min_increment || 100);
      const bidCount = saved && saved.bid_count != null ? Number(saved.bid_count) : Number(l.bid_count || 0);
      const lotStatus = l.status || (a.raw_status === 'ended' ? (curBid != null && curBid >= baseBid ? 'sold' : 'unsold') : 'open');
      const lotEnds = l.ends_at || a.ends_at;
      const resMet = curBid != null && curBid >= baseBid;
      const bidder = (saved && saved.bidder) || l.current_bidder || null;
      const winner = lotStatus === 'sold' ? (l.winner || bidder) : null;
      const liveState = (a.raw_status === 'ended' || lotStatus !== 'open' || nowMs >= Date.parse(lotEnds))
        ? 'ended'
        : (a.raw_status === 'live' || nowMs >= Date.parse(a.starts_at) ? 'live' : 'upcoming');
      const imgs = Array.isArray(l.images) && l.images.length ? l.images : (l.image ? [l.image] : []);
      return {
        id: l.id,
        auction_id: a.id,
        position: l.position || (idx + 1),
        product_id: l.product_id || null,
        title: l.title,
        brand: l.brand || '',
        description: l.description || '',
        images: imgs,
        image: imgs[0] || null,
        starting_bid: startBid,
        base_bid: baseBid,
        min_increment: inc,
        current_bid: curBid,
        bid_count: bidCount,
        min_next_bid: curBid == null ? startBid : (curBid + inc),
        reserve_met: resMet,
        ends_at: lotEnds,
        status: lotStatus,
        live_state: liveState,
        current_bidder_label: bidder ? bidder.name : (saved ? 'Verified bidder' : null),
        i_am_leading: !!(saved && saved.i_am_leading),
        current_bidder: bidder,
        winner,
        final_price: lotStatus === 'sold' ? (l.final_price != null ? Number(l.final_price) : curBid) : null,
      };
    });

    a.status = computeEffectiveStatus(a.raw_status, lots, a.starts_at, a.ends_at, nowMs);
    a.lot_count = lots.length;
    a.pass_count = passLog.length;
    a.pass_revenue = passLog.reduce((s, p) => s + Number(p.amount || 0), 0);
    a.bid_count = lots.reduce((s, l) => s + Number(l.bid_count || 0), 0);
    a.lots = lots;
    a._passes = passLog;
    a._bids = bidLog;
    return a;
  }

  function rawSources(nowMs) {
    const st = readAdminState();
    const base = buildBaseSchedule(nowMs);
    const list = [...base, ...st.custom];
    const out = [];
    for (const item of list) {
      const hyd = hydrateAuction(item, st.overrides[item.id], nowMs);
      if (hyd) out.push(hyd);
    }
    return out;
  }

  function syncedWithDb(localItem, dbItems) {
    if (!Array.isArray(dbItems) || !dbItems.length) return false;
    const t = norm(localItem.title);
    const dk = localDayKey(localItem.starts_at);
    return dbItems.some((d) => norm(d.title) === t || (localItem.is_base_schedule && localDayKey(d.starts_at) === dk));
  }

  function getAdminList(nowMs = Date.now(), dbItems = []) {
    return rawSources(nowMs)
      .filter((a) => !syncedWithDb(a, dbItems))
      .map((a) => { const c = Object.assign({}, a); delete c.lots; delete c._passes; delete c._bids; return c; });
  }

  function getCustomerList(nowMs = Date.now(), dbItems = []) {
    return rawSources(nowMs)
      .filter((a) => a.status !== 'draft' && !syncedWithDb(a, dbItems))
      .map((a) => ({
        ...a,
        lots: a.lots.map(({ base_bid, current_bidder, winner, ...pubLot }) => pubLot),
      }));
  }

  function getAdminDetail(id, nowMs = Date.now()) {
    const found = rawSources(nowMs).find((x) => x.id === id);
    if (!found) return null;
    const { lots, _passes, _bids, ...auction } = found;
    return { auction, lots, passes: _passes, bids: _bids };
  }

  function isLocalId(id) {
    const s = String(id || '');
    return s.startsWith('preview-auc-') || s.startsWith('local-auc-');
  }
  function isLocalLotId(id) {
    const s = String(id || '');
    return s.startsWith('preview-lot-') || s.startsWith('local-lot-');
  }

  function ensureOverride(id) {
    const st = readAdminState();
    const base = [...buildBaseSchedule(Date.now()), ...st.custom].find((x) => x.id === id);
    if (!base) return null;
    if (!st.overrides[id]) st.overrides[id] = {};
    return { st, base, ov: st.overrides[id] };
  }

  function updateAuction(id, patch) {
    const ctx = ensureOverride(id);
    if (!ctx) return null;
    const { st, ov } = ctx;
    for (const k of ['title', 'description', 'cover_image', 'starts_at', 'ends_at', 'pass_token_amount', 'snipe_window_seconds', 'snipe_extension_seconds']) {
      if (patch[k] !== undefined) ov[k] = patch[k];
    }
    if (patch.ends_at && Array.isArray(ov.lots)) {
      ov.lots.forEach((l) => { l.ends_at = patch.ends_at; });
    }
    writeAdminState(st);
    return getAdminDetail(id);
  }

  function deleteAuction(id) {
    const st = readAdminState();
    st.custom = st.custom.filter((x) => x.id !== id);
    st.overrides[id] = { deleted: true };
    writeAdminState(st);
    return { ok: true };
  }

  function createLocalAuction(body) {
    const st = readAdminState();
    const id = 'local-auc-' + Date.now().toString(36);
    const item = {
      id,
      title: body.title,
      description: body.description || '',
      cover_image: body.cover_image || '',
      starts_at: body.starts_at,
      ends_at: body.ends_at,
      raw_status: 'draft',
      pass_token_amount: Number(body.pass_token_amount || 0),
      snipe_window_seconds: Number(body.snipe_window_seconds ?? 120),
      snipe_extension_seconds: Number(body.snipe_extension_seconds ?? 120),
      is_preview: true,
      lots: [],
    };
    st.custom.push(item);
    writeAdminState(st);
    return getAdminDetail(id);
  }

  function upsertLot(auctionId, lotId, body) {
    const ctx = ensureOverride(auctionId);
    if (!ctx) return null;
    const { st, base, ov } = ctx;
    const currentLots = Array.isArray(ov.lots) ? ov.lots : base.lots.map((l) => Object.assign({}, l));
    const imgs = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
    if (lotId) {
      const idx = currentLots.findIndex((l) => l.id === lotId);
      if (idx === -1) return null;
      currentLots[idx] = Object.assign({}, currentLots[idx], {
        title: body.title,
        brand: body.brand || '',
        description: body.description || '',
        images: imgs,
        image: imgs[0] || currentLots[idx].image || null,
        starting_bid: Number(body.starting_bid),
        base_bid: Number(body.base_bid),
        min_increment: Number(body.min_increment),
      });
    } else {
      const nid = 'local-lot-' + Date.now().toString(36);
      currentLots.push({
        id: nid,
        auction_id: auctionId,
        position: currentLots.length + 1,
        product_id: body.product_id || null,
        title: body.title,
        brand: body.brand || '',
        description: body.description || '',
        images: imgs,
        image: imgs[0] || null,
        starting_bid: Number(body.starting_bid),
        base_bid: Number(body.base_bid),
        min_increment: Number(body.min_increment),
        current_bid: null,
        bid_count: 0,
        ends_at: ov.ends_at || base.ends_at,
        status: 'open',
      });
    }
    ov.lots = currentLots;
    writeAdminState(st);
    return getAdminDetail(auctionId);
  }

  function deleteLot(auctionId, lotId) {
    const ctx = ensureOverride(auctionId);
    if (!ctx) return null;
    const { st, base, ov } = ctx;
    const currentLots = Array.isArray(ov.lots) ? ov.lots : base.lots.map((l) => Object.assign({}, l));
    ov.lots = currentLots.filter((l) => l.id !== lotId).map((l, i) => Object.assign({}, l, { position: i + 1 }));
    writeAdminState(st);
    return { ok: true };
  }

  function lifecycleAction(id, action, nowMs = Date.now()) {
    const ctx = ensureOverride(id);
    if (!ctx) return null;
    const { st, base, ov } = ctx;
    const det = getAdminDetail(id, nowMs);
    if (!det) return null;
    const curStart = Date.parse(det.auction.starts_at);
    const curEnd = Date.parse(det.auction.ends_at);
    if (action === 'publish') {
      ov.raw_status = 'scheduled';
    } else if (action === 'unpublish') {
      ov.raw_status = 'draft';
    } else if (action === 'start') {
      ov.raw_status = 'live';
      ov.starts_at = new Date(nowMs - 5000).toISOString();
      if (!Number.isFinite(curEnd) || curEnd <= nowMs + 60000) {
        const nextEnd = new Date(nowMs + 2 * 3600 * 1000).toISOString();
        ov.ends_at = nextEnd;
      }
      if (!Array.isArray(ov.lots)) ov.lots = base.lots.map((l) => Object.assign({}, l));
      ov.lots.forEach((l) => { if (ov.ends_at) l.ends_at = ov.ends_at; });
    } else if (action === 'stop') {
      ov.raw_status = 'ended';
      ov.ends_at = new Date(nowMs).toISOString();
      const lots = det.lots.map((l) => {
        const won = l.current_bid != null && Number(l.current_bid) >= Number(l.base_bid);
        return Object.assign({}, l, {
          ends_at: ov.ends_at,
          status: won ? 'sold' : 'unsold',
          final_price: won ? Number(l.current_bid) : null,
          winner: won ? (l.current_bidder || { name: 'Demo bidder', email: 'customer@demo' }) : null,
        });
      });
      ov.lots = lots;
      writeAdminState(st);
      const sold = lots.filter((l) => l.status === 'sold').length;
      return { auction: getAdminDetail(id, nowMs).auction, result: { sold, unsold: lots.length - sold } };
    } else if (action === 'sync-reset') {
      ov.raw_status = 'scheduled';
    }
    writeAdminState(st);
    return { auction: getAdminDetail(id, nowMs).auction };
  }

  function recordPass(auctionId, user, amount, ref) {
    const arr = readPassLog();
    const uid = (user && user.id) || 'guest';
    if (!arr.some((p) => p.auction_id === auctionId && p.user && p.user.id === uid)) {
      arr.unshift({
        auction_id: auctionId,
        user: { id: uid, name: (user && user.name) || 'Demo customer', email: (user && user.email) || 'customer@demo' },
        amount: Number(amount || 0),
        ref: ref || ('pay_demo_' + Date.now().toString(36).toUpperCase()),
        created_at: new Date().toISOString(),
      });
      writeJSON(PASS_LOG_KEY, arr.slice(0, 200));
    }
  }

  function recordBid(lotId, auctionId, user, amount, nextLotPatch) {
    const bidder = { id: (user && user.id) || 'guest', name: (user && user.name) || 'Demo bidder', email: (user && user.email) || 'customer@demo' };
    const map = readBidMap();
    map[lotId] = Object.assign({}, nextLotPatch, { bidder });
    writeJSON(BID_MAP_KEY, map);
    const log = readBidLog();
    log.unshift({
      id: 'demo-bid-' + Date.now().toString(36),
      lot_id: lotId,
      auction_id: auctionId,
      amount: Number(amount),
      bidder,
      bidder_label: bidder.name,
      created_at: new Date().toISOString(),
    });
    writeJSON(BID_LOG_KEY, log.slice(0, 300));
  }

  window.BNL_SCHEDULE = {
    SPECS: SCHEDULE_SPECS,
    isLocalId,
    isLocalLotId,
    getAdminList,
    getCustomerList,
    getAdminDetail,
    updateAuction,
    deleteAuction,
    createLocalAuction,
    upsertLot,
    deleteLot,
    lifecycleAction,
    recordPass,
    recordBid,
    syncedWithDb,
  };
})();
