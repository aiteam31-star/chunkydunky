/* ==========================================================
   CHUNKY DUNKY: auction UI (Storefront 2, tag SF2)
   Implements window.BNL_auction = { html() -> string, init(), destroy() }   (docs/API_CONTRACT.md section 7)

   html()    the home-page auction section: <section id="auction" class="section bauc">
   init()    loads GET /api/auctions/next (+ GET /api/auctions), starts the clock, Realtime (BNL.live.subscribe) and the
             pass / bid modals. Safe to call again: it destroys the previous run first.
   destroy() stops every timer, closes the subscription, removes listeners.

   Uses window.BNL.{openModal, closeModal, toast, requireLogin, navigate} from SF1 and falls back to small built-ins.
   Every value from the API is escaped before it reaches innerHTML. Styles: extra.css, classes start with .bauc-
   ========================================================== */
(function () {
  'use strict';

  const C = window.BNL; // shared client (captured now, see offers-ui.js)
  const F = (C && C.fmt) || {};
  const esc = F.esc || ((s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const inr = F.inr || ((n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })));
  const imgUrl = (ref, w) => (C && C.img ? C.img(ref, w) : ref || '');
  const me = () => (C && C.auth ? C.auth.me : null);
  // Server clock: every auction response carries server_time. The estimate (server minus local clock) comes from the response with
  // the LOWEST round trip seen so far, taken at the middle of the request. BNL.clock itself keeps the last response as it is, which
  // is seconds off when a slow request happens to be the last to arrive; it is only the fallback before the first response.
  let skew = null, skewRtt = Infinity;
  const clockNow = () => (skew !== null ? Date.now() + skew : (C && C.clock ? C.clock.now() : Date.now()));
  async function api(method, path, body) {
    const t0 = Date.now();
    const res = await C.api(method, path, body);
    const t1 = Date.now();
    const st = res && res.server_time ? Date.parse(res.server_time) : NaN;
    if (Number.isFinite(st)) {
      const rtt = t1 - t0;
      if (skew === null || rtt <= skewRtt) { skew = st - (t0 + t1) / 2; skewRtt = rtt; }
      else skewRtt += 4; // old samples age, so a better one can replace them
    }
    return res;
  }
  const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '');
  const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
  const fmtClockOnly = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase() : '');
  const fmtWindow = (startIso, endIso) => (startIso && endIso ? `Opens ${fmtClockOnly(startIso)} · Closes ${fmtClockOnly(endIso)}` : '');
  const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }) : '');
  const pad2 = (n) => String(n).padStart(2, '0');

  function localDayKey(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  function comingSundayKey(nowMs) {
    const d = new Date(nowMs);
    const add = d.getDay() === 0 ? 0 : 7 - d.getDay();
    const sun = new Date(d.getFullYear(), d.getMonth(), d.getDate() + add);
    return `${sun.getFullYear()}-${pad2(sun.getMonth() + 1)}-${pad2(sun.getDate())}`;
  }
  function sortAuctions(list, nowMs) {
    const sunKey = comingSundayKey(nowMs);
    const rank = (x) => {
      if (x.status === 'live') return 0;
      if (x.status === 'scheduled') return localDayKey(x.starts_at) === sunKey ? 1 : 2;
      return 3;
    };
    return [...list].sort((x, y) => {
      const rx = rank(x), ry = rank(y);
      if (rx !== ry) return rx - ry;
      return x.status === 'ended'
        ? Date.parse(y.starts_at) - Date.parse(x.starts_at)
        : Date.parse(x.starts_at) - Date.parse(y.starts_at);
    });
  }
  const SCHEDULE_LOTS = [
    { id: 'preview-lot-1', position: 1, brand: 'Patek Philippe', title: 'Nautilus 5711 Stainless Steel', description: 'Blue dial, steel bracelet. Pre-owned with Horology Vault condition report.', image: 'assets/wear/p23.png', starting_bid: 2500000, min_increment: 50000, pass: 2500, auctionTitle: 'Sunday Grail Drop' },
    { id: 'preview-lot-2', position: 1, brand: 'Rolex', title: 'Datejust 36 Gold, Blue Diamond Dial', description: 'Two-tone gold Datejust 36mm with factory blue diamond dial.', image: 'assets/wear/p21.png', starting_bid: 900000, min_increment: 25000, pass: 1500, auctionTitle: 'Next Sunday Drop' },
    { id: 'preview-lot-3', position: 1, brand: 'Jordan', title: 'Air Jordan 1 Retro High OG "Chicago"', description: 'Iconic Chicago colourway, UK 9. Verified pre-owned, like-new condition.', image: 'assets/wear/p5.png', starting_bid: 25000, min_increment: 1000, pass: 500, auctionTitle: 'December 15 Drop' },
    { id: 'preview-lot-4', position: 1, brand: 'Gucci', title: 'GG Canvas Zip Bomber', description: 'Archive monogram canvas bomber jacket, size L, like-new condition.', image: 'assets/intro/cut/2.png', starting_bid: 48000, min_increment: 2000, pass: 750, auctionTitle: 'Sunday Archive Drop' },
    { id: 'preview-lot-5', position: 1, brand: 'Salvatore Ferragamo', title: 'Boxyz Woven Top-Handle Bag, Orange', description: 'Structured woven leather Boxyz top-handle bag with key lock.', image: 'assets/wear/p30.png', starting_bid: 38000, min_increment: 1500, pass: 500, auctionTitle: 'December 30 Finale' },
  ];
  function buildSchedulePreview(nowMs) {
    const fixedDates = ['2026-12-06', '2026-12-13', '2026-12-15', '2026-12-20', '2026-12-30']
      .map((ds) => ({ ds, start: Date.parse(`${ds}T11:00:00+05:30`), end: Date.parse(`${ds}T13:00:00+05:30`) }))
      .filter((d) => d.end > nowMs);
    const dates = [...fixedDates];
    let cursor = new Date(nowMs);
    const addDays = cursor.getDay() === 0 ? 0 : 7 - cursor.getDay();
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + addDays);
    while (dates.length < 5) {
      const ds = `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}-${pad2(cursor.getDate())}`;
      const start = Date.parse(`${ds}T11:00:00+05:30`);
      const end = Date.parse(`${ds}T13:00:00+05:30`);
      if (end > nowMs && !dates.some((x) => x.ds === ds)) dates.push({ ds, start, end });
      cursor.setDate(cursor.getDate() + 7);
    }
    return dates.slice(0, 5).map((d, idx) => {
      const spec = SCHEDULE_LOTS[idx];
      const starts_at = new Date(d.start).toISOString();
      const ends_at = new Date(d.end).toISOString();
      const lot = {
        id: spec.id,
        auction_id: `preview-auc-${idx + 1}`,
        position: 1,
        product_id: null,
        title: spec.title,
        brand: spec.brand,
        description: spec.description,
        images: [spec.image],
        image: spec.image,
        starting_bid: spec.starting_bid,
        min_increment: spec.min_increment,
        current_bid: null,
        bid_count: 0,
        min_next_bid: spec.starting_bid,
        reserve_met: false,
        ends_at,
        status: 'open',
        live_state: nowMs >= d.start ? 'live' : 'upcoming',
        current_bidder_label: null,
        i_am_leading: false,
        final_price: null,
      };
      return {
        id: `preview-auc-${idx + 1}`,
        title: spec.auctionTitle,
        description: `Opens at 11:00 am and closes at 1:00 pm (${fmtDay(starts_at)}). Reserve a pass to bid when the room opens.`,
        cover_image: spec.image,
        starts_at,
        ends_at,
        status: nowMs >= d.start ? 'live' : 'scheduled',
        pass_token_amount: spec.pass,
        lot_count: 1,
        has_pass: false,
        is_preview: true,
        lots: [lot],
      };
    });
  }
  const ICON = {
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    ticket: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8a2 2 0 012-2h12a2 2 0 012 2v2a2 2 0 000 4v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2a2 2 0 000-4V8z"/><path d="M14 6v12" stroke-dasharray="2 3"/></svg>',
  };

  /* ---------- host helpers (SF1) with fallbacks ---------- */
  const host = (name) => (window.BNL && typeof window.BNL[name] === 'function' ? window.BNL[name] : null);
  let fbToasts = null;
  function toast(msg) {
    const f = host('toast');
    if (f) return f(msg);
    if (!fbToasts) { fbToasts = document.createElement('div'); fbToasts.className = 'ofr-fb-toasts'; fbToasts.setAttribute('aria-live', 'polite'); document.body.appendChild(fbToasts); }
    const t = document.createElement('div'); t.className = 'ofr-fb-toast'; t.textContent = msg; fbToasts.appendChild(t);
    setTimeout(() => t.remove(), 3600);
  }
  let fbModal = null;
  function fbClose() { if (fbModal) { fbModal.remove(); fbModal = null; document.body.style.overflow = ''; } }
  function openModal(html, dark, extra) {
    const f = host('openModal');
    if (f) return f(html, dark, extra);
    fbClose();
    fbModal = document.createElement('div');
    fbModal.className = 'ofr-fb';
    fbModal.innerHTML = `<div class="ofr-fb-scrim" data-fb-close></div><div class="ofr-fb-card${dark ? ' dark' : ''} ${esc(extra || '')}" role="dialog" aria-modal="true"><button class="ofr-fb-x" type="button" data-fb-close aria-label="Close">×</button>${html}</div>`;
    fbModal.addEventListener('click', (e) => { if (e.target.closest('[data-fb-close]')) fbClose(); });
    document.body.appendChild(fbModal);
    document.body.style.overflow = 'hidden';
  }
  function closeModal() { const f = host('closeModal'); if (f) f(); else fbClose(); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && fbModal) fbClose(); });
  function navigate(hash) { const f = host('navigate'); if (f) f(hash); else location.hash = hash; }
  async function requireLogin() {
    const f = host('requireLogin');
    if (f) { try { return (await f()) || null; } catch (_) { return null; } }
    try { await C.ready; } catch (_) { /* offline */ }
    if (me()) return me();
    toast('Please sign in first');
    navigate('#/login?next=' + encodeURIComponent('/' + location.hash));
    return null;
  }

  /* ---------- friendly error words ---------- */
  function friendly(e) {
    const code = e && e.code;
    const d = (e && e.details) || {};
    switch (code) {
      case 'BID_TOO_LOW': return d.min_next_bid != null ? `Your bid is too low. The minimum bid right now is ${inr(d.min_next_bid)}${d.current_bid != null ? ` (the current bid is ${inr(d.current_bid)})` : ''}.` : 'Your bid is too low. Check the minimum bid and try again.';
      case 'NO_PASS': return 'You need a pass for this auction before you can bid. Reserve your pass first.';
      case 'ALREADY_LEADING': return "You're already the highest bidder on this lot. Wait for someone to outbid you.";
      case 'LOT_ENDED': return 'Bidding on this lot has ended.';
      case 'AUCTION_NOT_LIVE': return d.starts_at ? `This auction is not live yet. Bidding opens ${fmtWhen(d.starts_at)}.` : 'This auction is not live yet.';
      case 'AUCTION_ENDED': return 'This auction has ended.';
      case 'ALREADY_HAS_PASS': return 'You already have a pass for this auction.';
      case 'PAYMENT_FAILED': return 'The (simulated) payment was declined. Nothing was charged. Try again with a different test card number.';
      case 'AMOUNT_MISMATCH': return 'The pass price has just changed. Close this window and open it again to see the new price.';
      case 'OWN_ITEM': return "This lot is your own listing, so you can't bid on it.";
      case 'FORBIDDEN': return "Admin accounts can't buy passes or bid.";
      case 'UNAUTHENTICATED': return 'Your session has ended. Please sign in again.';
      case 'ACCOUNT_SUSPENDED': return 'This account is suspended and cannot bid.';
      case 'NOT_FOUND': return "We can't find that auction or lot any more.";
      case 'RATE_LIMITED': return "You're going a little fast. Wait a few seconds and try again.";
      case 'VALIDATION': return 'Please enter a valid amount.';
      case 'NETWORK': return 'Network problem: check your connection and try again.';
      default: return (e && e.message) || 'Something went wrong. Please try again.';
    }
  }
  const parseAmount = (s) => {
    const t = String(s == null ? '' : s).replace(/[₹,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    const n = Number(t);
    return n > 0 ? n : null;
  };
  const showErr = (box, msg) => { if (!box) return; box.textContent = msg || ''; box.hidden = !msg; };
  const setBusy = (btn, on, text) => {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); if (text) btn.textContent = text; }
    else { btn.disabled = false; btn.removeAttribute('aria-busy'); if (btn.dataset.label != null) { btn.innerHTML = btn.dataset.label; delete btn.dataset.label; } }
  };
  const clock = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    return { d: Math.floor(t / 86400), h: Math.floor((t % 86400) / 3600), m: Math.floor((t % 3600) / 60), s: t % 60, done: t <= 0 };
  };
  const clockText = (ms) => { const c = clock(ms); return (c.d ? c.d + 'd ' : '') + pad2(c.h) + ':' + pad2(c.m) + ':' + pad2(c.s); };

  /* ---------- modals with handlers (document-level delegation keyed by token) ---------- */
  const modals = new Map();
  let modalSeq = 0;
  const modalRoot = (token) => document.querySelector(`[data-bm="${token}"]`);
  function openOwnModal(inner, handlers) {
    for (const t of [...modals.keys()]) if (!modalRoot(t)) modals.delete(t);
    const token = 'bm' + (++modalSeq);
    modals.set(token, handlers || {});
    openModal(`<div class="bauc-modal" data-bm="${token}">${inner}</div>`, false, 'bauc-mc');
    return { token, root: () => modalRoot(token), close() { closeModal(); modals.delete(token); } };
  }
  const onDocClick = (e) => {
    const root = e.target.closest && e.target.closest('[data-bm]');
    if (!root) return;
    const h = modals.get(root.dataset.bm);
    const t = e.target.closest('[data-bm-act]');
    if (h && h.click && t && root.contains(t)) h.click(t.dataset.bmAct, t, e);
  };
  const onDocSubmit = (e) => {
    const root = e.target.closest && e.target.closest('[data-bm]');
    if (!root) return;
    e.preventDefault();
    const h = modals.get(root.dataset.bm);
    if (h && h.submit) h.submit(e.target.dataset.bmForm, e.target, e);
  };
  const onDocInput = (e) => {
    const root = e.target.closest && e.target.closest('[data-bm]');
    if (!root) return;
    const h = modals.get(root.dataset.bm);
    if (h && h.input) h.input(e.target, e);
  };
  let bound = false;
  function bindDoc() {
    if (bound) return;
    bound = true;
    document.addEventListener('click', onDocClick);
    document.addEventListener('submit', onDocSubmit);
    document.addEventListener('input', onDocInput);
  }
  function unbindDoc() {
    if (!bound) return;
    bound = false;
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('submit', onDocSubmit);
    document.removeEventListener('input', onDocInput);
  }

  /* ==========================================================
     PUBLIC: html / init / destroy
     ========================================================== */
  let current = null;

  function html() {
    return `
    <section class="section bauc" id="auction" aria-labelledby="baucH">
      <div class="wrap">
        <header class="bauc-head">
          <div class="bauc-head-copy">
            <span class="eyebrow">Auctions · Opens 11:00 am · Closes 1:00 pm</span>
            <h2 class="display" id="baucH">Auction <em>Rooms</em></h2>
          </div>
          <p>Coming Sunday opens first, followed consecutively by four more upcoming drops with starting bids listed upfront.</p>
        </header>
        <div class="bauc-body" data-bauc-body aria-live="polite">
          <div class="bauc-loading" role="status"><span class="bauc-spin" aria-hidden="true"></span> Loading the next auction…</div>
        </div>
        <p class="bauc-sr" data-bauc-live role="status" aria-live="polite"></p>
      </div>
    </section>`;
  }

  function init() {
    destroy();
    const root = document.getElementById('auction');
    if (!root) return;
    bindDoc();
    current = create(root);
  }
  function destroy() {
    if (current) { try { current.stop(); } catch (e) { console.error(e); } current = null; }
    unbindDoc();
  }

  /* ==========================================================
     ONE RUN OF THE SECTION
     ========================================================== */
  function create(root) {
    let alive = true;
    let auction = null;                 // featured auction (without lots)
    const lots = new Map();             // lotId -> Lot (public shape + live fields)
    let others = [];                    // GET /auctions (+ preview fallback if needed)
    const otherDetails = new Map();     // auctionId -> Lot[] for consecutive schedule cards
    const bidsCache = new Map();        // lotId -> Bid[] newest first
    const iBid = new Set();             // lots I have bid on
    const outbid = new Set();           // lots where I was outbid
    const ext = new Map();              // lotId -> timestamp until which the "time extended" note shows
    const flash = new Set();            // lots whose current bid just changed
    const lotHtmlCache = new Map();
    const lotStateSeen = new Map();
    let aStateSeen = null;
    let sub = null, tickTimer = null, syncTimer = null, syncP = null, lastSync = 0, loadToken = 0;
    let bidModal = null;                // { m, lotId, touched }
    let lastError = null;

    const body = root.querySelector('[data-bauc-body]') || root;
    const liveMsg = root.querySelector('[data-bauc-live]');
    const announce = (msg) => { if (liveMsg) liveMsg.textContent = msg; };

    root.addEventListener('click', onClick);
    document.addEventListener('visibilitychange', onVis);
    const onStorage = (e) => {
      if (!alive) return;
      if (e && e.key && !/^bnl_(admin_schedule|preview_)/.test(e.key)) return;
      if (auction && auction.is_preview) loadOthers().then(() => loadFeatured(auction.id, true));
      else loadOthers();
    };
    window.addEventListener('storage', onStorage);
    root.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.classList.add('is-broken'); }, true);
    const unsubAuth = C.auth && C.auth.onChange ? C.auth.onChange(() => { if (alive && auction) { loadFeatured(auction.id, true); loadOthers(); } }) : null;

    /* ----- state from time (the server clock) ----- */
    const openLots = () => [...lots.values()].filter((l) => l.status === 'open');
    function aState() {
      if (!auction) return 'none';
      if (auction.status === 'ended') return 'ended';
      const now = clockNow();
      const open = openLots();
      if (lots.size && !open.length) return 'ended';
      if (open.length && open.every((l) => Date.parse(l.ends_at) <= now)) return 'ended';
      return now >= Date.parse(auction.starts_at) ? 'live' : 'scheduled';
    }
    function lotState(l) {
      if (l.status !== 'open') return 'ended';
      const now = clockNow();
      if (now >= Date.parse(l.ends_at)) return 'ended';
      if (now < Date.parse(auction.starts_at)) return 'upcoming';
      return 'live';
    }
    const isAdmin = () => !!(me() && me().role === 'admin');
    const sorted = () => [...lots.values()].sort((a, b) => (a.position - b.position) || String(a.id).localeCompare(String(b.id)));

    /* ----- loading ----- */
    function mergeSchedule(nextAuction, apiOthers) {
      const realList = Array.isArray(apiOthers) ? [...apiOthers] : [];
      if (nextAuction && !realList.some((x) => x.id === nextAuction.id)) {
        const copy = Object.assign({}, nextAuction); delete copy.lots;
        realList.push(copy);
      }
      if (nextAuction && Array.isArray(nextAuction.lots)) otherDetails.set(nextAuction.id, nextAuction.lots);
      const hasTest = realList.some((x) => /zz test/i.test(x.title || ''));
      const nowMs = clockNow();
      const realUpcoming = realList.filter((x) => x.status === 'live' || x.status === 'scheduled');
      let merged = [...realList];
      if (!hasTest) {
        const S = window.BNL_SCHEDULE;
        const previews = S ? S.getCustomerList(nowMs, realList) : buildSchedulePreview(nowMs);
        const seenDays = new Set(realUpcoming.map((x) => localDayKey(x.starts_at)));
        let needed = Math.max(0, 5 - realUpcoming.length);
        for (const p of previews) {
          if (S) {
            if (p.status === 'ended' && needed <= 0 && !auction) continue;
            if ((p.status === 'scheduled' || p.status === 'live') && seenDays.has(localDayKey(p.starts_at)) && p.is_base_schedule) continue;
            otherDetails.set(p.id, p.lots || []);
            const item = Object.assign({}, p); delete item.lots;
            merged.push(item);
            if (p.status === 'scheduled' || p.status === 'live') { seenDays.add(localDayKey(p.starts_at)); needed--; }
          } else {
            if (needed <= 0) break;
            if (seenDays.has(localDayKey(p.starts_at))) continue;
            seenDays.add(localDayKey(p.starts_at));
            otherDetails.set(p.id, p.lots);
            const item = Object.assign({}, p); delete item.lots;
            merged.push(item);
            needed--;
          }
        }
      }
      others = merged;
      // Coming Sunday appears first (unless an auction is currently live)
      const sortedAll = sortAuctions(merged, nowMs);
      const liveItem = sortedAll.find((x) => x.status === 'live');
      const sunKey = comingSundayKey(nowMs);
      const sunItem = sortedAll.find((x) => x.status === 'scheduled' && localDayKey(x.starts_at) === sunKey);
      let featuredItem = null;
      if (liveItem) featuredItem = liveItem;
      else if (sunItem) featuredItem = sunItem;
      else if (nextAuction) featuredItem = nextAuction;
      else featuredItem = sortedAll.find((x) => x.status === 'scheduled') || sortedAll[0] || null;
      return featuredItem;
    }

    async function loadOtherDetails(token) {
      const targets = sortAuctions(others.filter((x) => (!auction || x.id !== auction.id) && !x.is_preview && !otherDetails.has(x.id)), clockNow()).slice(0, 6);
      if (!targets.length) return;
      let changed = false;
      await Promise.all(targets.map(async (x) => {
        try {
          const d = await api('GET', '/auctions/' + encodeURIComponent(x.id));
          if (!alive || token !== loadToken) return;
          if (Array.isArray(d.lots)) { otherDetails.set(x.id, d.lots); changed = true; }
        } catch (_) { /* keep card summary */ }
      }));
      if (changed && alive && token === loadToken) renderOthers();
    }

    async function loadAll() {
      const token = ++loadToken;
      body.innerHTML = `<div class="bauc-loading" role="status"><span class="bauc-spin" aria-hidden="true"></span> Loading the next auction…</div>`;
      try {
        await C.ready;
        const [next, all] = await Promise.all([api('GET', '/auctions/next'), api('GET', '/auctions').catch(() => ({ items: [] }))]);
        if (!alive || token !== loadToken) return;
        lastError = null;
        const pick = mergeSchedule(next.auction, all.items || []);
        if (pick) {
          if (next.auction && pick.id === next.auction.id) {
            setFeatured(next.auction, next.auction.lots || []);
          } else if (pick.is_preview) {
            setFeatured(pick, otherDetails.get(pick.id) || []);
          } else {
            const d = await api('GET', '/auctions/' + encodeURIComponent(pick.id));
            if (!alive || token !== loadToken) return;
            setFeatured(d.auction, d.lots || []);
          }
          loadOtherDetails(token);
        } else {
          auction = null; lots.clear(); buildShell(); renderFeatured(); renderOthers(); stopLive();
        }
      } catch (e) {
        if (!alive || token !== loadToken) return;
        lastError = e;
        body.innerHTML = `<div class="bauc-card bauc-empty" role="alert"><h3>Could not load the auction</h3><p>${esc(friendly(e))}</p><button class="btn btn-dark" type="button" data-bauc-act="retry">Try again</button></div>`;
      }
    }
    async function loadFeatured(id, quiet) {
      const token = ++loadToken;
      const preview = others.find((x) => x.id === id && x.is_preview);
      if (preview) { setFeatured(preview, otherDetails.get(preview.id) || []); return; }
      if (!quiet) { const f = body.querySelector('[data-bauc-feat]'); if (f) f.innerHTML = `<div class="bauc-loading" role="status"><span class="bauc-spin" aria-hidden="true"></span> Loading the auction…</div>`; }
      try {
        await C.ready;
        const d = await api('GET', '/auctions/' + encodeURIComponent(id));
        if (!alive || token !== loadToken) return;
        otherDetails.set(d.auction.id, d.lots || []);
        setFeatured(d.auction, d.lots || []);
        loadOtherDetails(token);
      } catch (e) {
        if (!alive || token !== loadToken) return;
        if (quiet) return;
        const f = body.querySelector('[data-bauc-feat]');
        if (f) f.innerHTML = `<div class="bauc-card bauc-empty" role="alert"><h3>Could not load this auction</h3><p>${esc(friendly(e))}</p><button class="btn btn-dark" type="button" data-bauc-act="retry">Try again</button></div>`;
      }
    }
    async function loadOthers() {
      const token = loadToken;
      try {
        const all = await api('GET', '/auctions');
        if (alive) {
          mergeSchedule(auction, all.items || []);
          renderOthers();
          loadOtherDetails(token);
        }
      } catch (_) { /* the list is secondary */ }
    }

    function setFeatured(a, lotList) {
      const sameAuction = auction && auction.id === a.id;
      auction = Object.assign({}, a); delete auction.lots;
      if (!sameAuction) { lots.clear(); bidsCache.clear(); iBid.clear(); outbid.clear(); ext.clear(); }
      const seen = new Set();
      let previewLog = null;
      if (a.is_preview) { try { previewLog = JSON.parse(localStorage.getItem('bnl_preview_bid_log') || '[]'); } catch (_) { previewLog = []; } }
      for (const l of lotList) {
        seen.add(l.id);
        const savedBid = a.is_preview ? readPreviewBid(l.id) : null;
        lots.set(l.id, Object.assign({}, lots.get(l.id) || {}, l, savedBid && l.current_bid == null ? { current_bid: savedBid.current_bid, bid_count: savedBid.bid_count, min_next_bid: savedBid.min_next_bid, i_am_leading: savedBid.i_am_leading, reserve_met: savedBid.reserve_met } : {}));
        if (a.is_preview && Array.isArray(previewLog)) {
          const myBids = previewLog.filter((b) => b.lot_id === l.id).map((b) => ({ ...b, mine: !!(me() && b.bidder && b.bidder.id === me().id) }));
          if (myBids.length) bidsCache.set(l.id, myBids);
        }
      }
      for (const id of [...lots.keys()]) if (!seen.has(id)) lots.delete(id);
      lotHtmlCache.clear(); lotStateSeen.clear();
      for (const l of lots.values()) lotStateSeen.set(l.id, lotState(l));
      aStateSeen = aState();
      buildShell();
      renderFeatured();
      renderOthers();
      startLive();
      startTick();
      setNavLive(aStateSeen === 'live');
      loadMyBids();
    }

    function buildShell() {
      if (!body.querySelector('[data-bauc-feat]')) body.innerHTML = '<div data-bauc-feat></div><div data-bauc-others></div>';
    }
    function setNavLive(on) { const d = document.getElementById('navLive'); if (d) d.hidden = !on; }

    /* ----- realtime + authoritative sync ----- */
    function startLive() {
      stopLive();
      if (!auction || auction.is_preview || !C.live || aState() === 'ended') return;
      const id = auction.id;
      sub = C.live.subscribe({
        auctionId: id,
        lotIds: [...lots.keys()],
        onLot: (l) => { if (alive && auction && auction.id === id) realtimeLot(l); },
        onBid: (b) => { if (alive) pushBid(b); },
        pollFn: () => api('GET', '/auctions/' + encodeURIComponent(id)),
        onPoll: (d) => { if (alive) applyData(d); },
      });
    }
    function stopLive() { if (sub) { try { sub.close(); } catch (_) { /* already closed */ } sub = null; } }
    function realtimeLot(l) {
      const prev = lots.get(l.id);
      if (!prev) return;
      const next = Object.assign({}, l);
      // Realtime rows do not say who "me" is reliably: compare the public bidder label with mine, then confirm with the API
      const lab = me() && me().bidder_label;
      next.i_am_leading = !!(lab && l.current_bidder_label && l.current_bidder_label === lab);
      mergeLot(next);
      scheduleSync(400);
    }
    function sync() {
      if (syncP) return syncP;
      if (!alive || !auction || auction.is_preview) return Promise.resolve();
      const id = auction.id;
      syncP = (async () => {
        try { const d = await api('GET', '/auctions/' + encodeURIComponent(id)); if (alive) applyData(d); }
        catch (_) { /* the next tick tries again */ }
        finally { syncP = null; lastSync = Date.now(); }
      })();
      return syncP;
    }
    function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(() => { syncTimer = null; sync(); }, ms || 400); }

    function applyData(d) {
      if (!alive || !d || !d.auction || !auction || d.auction.id !== auction.id) return;
      const before = { st: auction.status, pass: auction.has_pass, ends: auction.ends_at };
      const lotList = d.lots || d.auction.lots || [];
      auction = Object.assign({}, auction, d.auction); delete auction.lots;
      for (const l of lotList) { if (!lots.has(l.id)) lots.set(l.id, l); mergeLot(l, true); }
      if (auction.status !== before.st || auction.has_pass !== before.pass || auction.ends_at !== before.ends) { renderFeatured(); renderOthers(); }
    }

    /* merge one lot (partial from Realtime, full from the API) and patch the UI */
    const BID_FIELDS = ['current_bid', 'bid_count', 'min_next_bid', 'reserve_met', 'ends_at', 'current_bidder_label', 'i_am_leading'];
    function mergeLot(next) {
      const prev = lots.get(next.id);
      if (!prev) return;
      // A slow API response can arrive AFTER a newer Realtime event. bid_count only grows and an end time only moves later
      // (anti-sniping), so an older copy is recognised by those two and its bid facts are dropped. A closed lot never reopens.
      next = Object.assign({}, next);
      const older = next.bid_count != null && prev.bid_count != null && (next.bid_count < prev.bid_count
        || (next.bid_count === prev.bid_count && prev.bid_count > 0 && next.ends_at && prev.ends_at && Date.parse(next.ends_at) < Date.parse(prev.ends_at) - 500));
      if (older) for (const k of BID_FIELDS) delete next[k];
      if (prev.status !== 'open' && next.status === 'open') delete next.status;
      const merged = Object.assign({}, prev, next);
      if (merged.status === 'sold' && merged.final_price == null) merged.final_price = merged.current_bid;
      lots.set(merged.id, merged);
      const title = merged.title || 'the lot';
      if (prev.current_bid !== merged.current_bid && prev.current_bid !== undefined) flash.add(merged.id);
      if (prev.ends_at && merged.ends_at && Date.parse(merged.ends_at) > Date.parse(prev.ends_at) + 500 && merged.status === 'open') {
        ext.set(merged.id, Date.now() + 12000);
        toast(`Time extended on ${title}: it now ends ${fmtTime(merged.ends_at)}`);
        announce(`Time extended on ${title}. New end time ${fmtTime(merged.ends_at)}.`);
      }
      if (prev.i_am_leading && !merged.i_am_leading && merged.status === 'open') {
        iBid.add(merged.id); outbid.add(merged.id);
        toast(`You were outbid on ${title}. New high bid ${inr(merged.current_bid)}`);
        announce(`You were outbid on ${title}. The high bid is now ${inr(merged.current_bid)}.`);
      } else if (!prev.i_am_leading && merged.i_am_leading) { iBid.add(merged.id); outbid.delete(merged.id); }
      if (prev.status === 'open' && merged.status === 'sold' && merged.i_am_leading) {
        toast(`You won ${title} for ${inr(merged.final_price)}! Open your deal to pay.`);
        announce(`You won ${title} for ${inr(merged.final_price)}.`);
      }
      if (prev.status !== merged.status) { lotStateSeen.set(merged.id, lotState(merged)); }
      patchLot(merged.id);
      updateBidModal(merged.id);
      tickClock(); // the header countdown follows the last lot: an extension must show there at once, not on the next tick
      const st = aState();
      if (st !== aStateSeen) { aStateSeen = st; renderFeatured(); setNavLive(st === 'live'); }
    }

    /* ----- bids history ----- */
    function pushBid(b) {
      const lab = me() && me().bidder_label;
      const bid = Object.assign({ mine: !!(lab && b.bidder_label === lab) }, b);
      const list = bidsCache.get(b.lot_id);
      if (list && !list.some((x) => x.id === b.id)) { list.unshift(bid); list.length = Math.min(list.length, 20); if (bidModal && bidModal.lotId === b.lot_id) renderBids(); }
    }
    async function loadMyBids() {
      if (!me() || !auction || auction.is_preview || !auction.has_pass || aState() === 'scheduled') return;
      const id = auction.id;
      const list = [...lots.values()].slice(0, 12);
      await Promise.all(list.map(async (l) => {
        try {
          const d = await api('GET', '/lots/' + encodeURIComponent(l.id));
          if (!alive || !auction || auction.id !== id) return;
          bidsCache.set(l.id, d.bids || []);
          if ((d.bids || []).some((b) => b.mine)) iBid.add(l.id);
          const mine = lots.get(l.id); if (mine) patchLot(l.id);
        } catch (_) { /* optional decoration */ }
      }));
    }

    /* ----- rendering ----- */
    const statusChip = (st) => st === 'live'
      ? '<span class="bauc-status is-live"><i aria-hidden="true"></i>Live now</span>'
      : st === 'ended' ? '<span class="bauc-status is-ended"><i aria-hidden="true"></i>Ended</span>'
        : '<span class="bauc-status"><i aria-hidden="true"></i>Upcoming</span>';

    function previewPassKey() { const u = me(); return 'bnl_preview_passes_' + (u ? u.id : 'guest'); }
    function hasPreviewPass(id) {
      try { const arr = JSON.parse(localStorage.getItem(previewPassKey()) || '[]'); return Array.isArray(arr) && arr.includes(id); } catch (_) { return false; }
    }
    function savePreviewPass(id) {
      try {
        const arr = JSON.parse(localStorage.getItem(previewPassKey()) || '[]');
        const set = new Set(Array.isArray(arr) ? arr : []);
        set.add(id);
        localStorage.setItem(previewPassKey(), JSON.stringify([...set]));
      } catch (_) {}
    }
    function readPreviewBid(lotId) {
      try { const m = JSON.parse(localStorage.getItem('bnl_preview_bids') || '{}'); return m[lotId] || null; } catch (_) { return null; }
    }
    function savePreviewBid(lotId, patch) {
      try {
        const m = JSON.parse(localStorage.getItem('bnl_preview_bids') || '{}');
        m[lotId] = patch;
        localStorage.setItem('bnl_preview_bids', JSON.stringify(m));
      } catch (_) {}
    }

    function passHTML(st) {
      const a = auction, price = Number(a.pass_token_amount) || 0;
      if (st === 'ended') return `<p class="bauc-passnote">This auction has ended. Passes are no longer on sale.</p>`;
      if (isAdmin()) return `<p class="bauc-passnote">You are signed in as an admin. Admin accounts can't buy passes or bid.</p>`;
      if (a.has_pass || (a.is_preview && hasPreviewPass(a.id))) {
        a.has_pass = true;
        return `<div class="bauc-have"><span class="bauc-chip ok">${ICON.check} You have a pass</span><p>${st === 'live' ? 'The auction is live: place a bid on any open lot below.' : a.is_preview ? 'Pass reserved (simulated). You can test demo bidding below or wait for the 11:00 am drop.' : 'You are in. Bidding opens when the countdown reaches zero.'}</p></div>`;
      }
      return `<button class="btn btn-dark bauc-passbtn" type="button" data-bauc-act="pass">${ICON.ticket}<span>Reserve your pass${price > 0 ? ' · ' + inr(price) : ' · free'}</span></button>
        <p class="bauc-passnote">A pass lets you bid on every lot in this auction.${price > 0 ? ' Razorpay demo payment is simulated: no real money moves.' : ''}</p>`;
    }

    function lotHTML(l) {
      const st = lotState(l);
      const n = pad2(l.position || 1);
      const noBids = l.current_bid == null;
      const sold = l.status === 'sold', unsold = l.status === 'unsold';
      const leading = !!l.i_am_leading;
      const chips = [];
      if (sold) chips.push(`<span class="bauc-chip sold">Sold</span>`);
      else if (unsold) chips.push(`<span class="bauc-chip unsold">Unsold</span>`);
      if (!sold && !unsold) chips.push(l.reserve_met ? `<span class="bauc-chip ok">${ICON.check} Reserve met</span>` : `<span class="bauc-chip dim">Reserve not met</span>`);
      if (sold && leading) chips.push(`<span class="bauc-chip ok">${ICON.check} You won</span>`);
      else if (leading && l.status === 'open') chips.push(`<span class="bauc-chip lead">You are leading</span>`);
      else if (l.status === 'open' && (outbid.has(l.id) || iBid.has(l.id))) chips.push(`<span class="bauc-chip out">You were outbid</span>`);
      const extNote = ext.get(l.id) > Date.now() ? `<p class="bauc-ext" role="status">${ICON.clock} Time extended: this lot now ends ${esc(fmtTime(l.ends_at))}.</p>` : '';
      let endLine;
      if (sold) endLine = `Sold for <strong>${inr(l.final_price != null ? l.final_price : l.current_bid)}</strong>`;
      else if (unsold) endLine = noBids ? 'Closed with no bids' : 'Closed: the reserve price was not met';
      else if (st === 'ended') endLine = [...lots.values()].some((x) => x.status === 'open' && lotState(x) !== 'ended')
        ? 'Bidding closed. The result is confirmed when the last lot of this auction ends.' : 'Bidding closed. Confirming the result…';
      else if (st === 'upcoming') endLine = `Opens ${esc(fmtWhen(auction.starts_at))}<br>Closes ${esc(fmtWhen(l.ends_at))}${Number(l.min_increment) > 0 ? ` · Min step +${inr(l.min_increment)}` : ''}`;
      else endLine = `Closes ${esc(fmtWhen(l.ends_at))} · <strong class="bauc-lotcd" data-lotcd></strong>`;

      let act = '';
      if (sold && leading) act = `<button class="btn btn-dark btn-sm" type="button" data-bauc-act="deal" data-lot="${esc(l.id)}">Open your deal</button>`;
      else if (l.status === 'open' && st !== 'ended' && !isAdmin()) {
        if (auction && auction.is_preview) {
          if (!me()) act = `<button class="btn btn-dark btn-sm" type="button" data-bauc-act="pass">Sign in &amp; reserve pass</button>`;
          else if (!a_has()) act = `<button class="btn btn-line btn-sm" type="button" data-bauc-act="pass">Reserve pass to participate</button>`;
          else if (leading) act = `<button class="btn btn-dark btn-sm" type="button" disabled>Highest bidder (demo)</button>`;
          else act = `<button class="btn btn-dark btn-sm" type="button" data-bauc-act="demo-bid" data-lot="${esc(l.id)}">Place demo bid</button>`;
        } else if (st === 'upcoming') act = a_has() ? '<span class="bauc-soon">You have a pass. Bidding opens soon.</span>' : '';
        else if (!me()) act = `<button class="btn btn-dark btn-sm" type="button" data-bauc-act="bid" data-lot="${esc(l.id)}">Sign in to bid</button>`;
        else if (!a_has()) act = `<button class="btn btn-line btn-sm" type="button" data-bauc-act="pass">Reserve a pass to bid</button>`;
        else if (leading) act = `<button class="btn btn-dark btn-sm" type="button" disabled aria-describedby="lotlead-${esc(l.id)}">Highest bidder</button><span class="bauc-sr" id="lotlead-${esc(l.id)}">You are the highest bidder. You can bid again when someone outbids you.</span>`;
        else act = `<button class="btn btn-dark btn-sm" type="button" data-bauc-act="bid" data-lot="${esc(l.id)}">Place a bid</button>`;
      }
      return `<li class="bauc-lot" data-lot="${esc(l.id)}" data-state="${sold ? 'sold' : unsold ? 'unsold' : st}">
        <div class="bauc-lot-img">${l.image ? `<img src="${esc(imgUrl(l.image, 700))}" alt="${esc((l.brand ? l.brand + ' ' : '') + (l.title || ''))}" loading="lazy" decoding="async">` : ''}<span class="bauc-lotno">LOT ${esc(n)}</span></div>
        <div class="bauc-lot-body">
          <small class="bauc-brand">${esc(l.brand || '')}</small>
          <h4>${esc(l.title || 'Lot')}</h4>
          ${l.description ? `<p class="bauc-lot-desc">${esc(l.description)}</p>` : ''}
          <div class="bauc-chips">${chips.join('')}</div>
          <dl class="bauc-nums">
            <div><dt>Starting bid</dt><dd>${inr(l.starting_bid)}</dd></div>
            <div><dt>${sold ? 'Winning bid' : unsold ? 'Highest bid' : 'Current bid'}</dt><dd data-f="current">${noBids ? '<span class="bauc-none">No bids yet</span>' : inr(l.current_bid)}</dd></div>
            <div><dt>Bids</dt><dd data-f="count">${Number(l.bid_count) || 0}</dd></div>
          </dl>
          <p class="bauc-end">${endLine}</p>
          ${extNote}
          <div class="bauc-lot-act">${act}</div>
        </div>
      </li>`;
    }
    function a_has() { return !!(auction && (auction.has_pass || (auction.is_preview && hasPreviewPass(auction.id)))); }

    function upcomingSideItems() {
      if (!auction) return [];
      return sortAuctions(
        others.filter((x) => x.id !== auction.id && (x.status === 'live' || x.status === 'scheduled')),
        clockNow()
      ).slice(0, 4);
    }

    function upcomingCardHTML(x, idx) {
      const det = otherDetails.get(x.id) || [];
      const lead = det[0] || null;
      const thumb = (lead && lead.image) || x.cover_image || '';
      const price = Number(x.pass_token_amount) || 0;
      const headBrand = (lead && lead.brand) || x.title || 'Upcoming';
      const headTitle = (lead && lead.title) || x.title;
      const desc = (lead && lead.description) || x.description || '';
      const win = fmtWindow(x.starts_at, x.ends_at);
      return `<li class="bauc-lot bauc-ocard bauc-side-lot" data-upcoming="${esc(x.id)}" data-state="${esc(x.status)}">
        <div class="bauc-lot-img">${thumb ? `<img src="${esc(imgUrl(thumb, 520))}" alt="${esc(headTitle)}" loading="lazy" decoding="async">` : ''}<span class="bauc-lotno">${esc(fmtDay(x.starts_at))}</span></div>
        <div class="bauc-lot-body">
          <small class="bauc-brand">${esc(headBrand)}</small>
          <h4>${esc(headTitle)}</h4>
          ${desc ? `<p class="bauc-lot-desc">${esc(desc)}</p>` : ''}
          <div class="bauc-chips">
            ${statusChip(x.status)}
            <span class="bauc-chip dim">Pass ${price > 0 ? inr(price) : 'Free'}</span>
          </div>
          <dl class="bauc-nums">
            <div><dt>Starting bid</dt><dd>${lead ? inr(lead.starting_bid) : 'TBA'}</dd></div>
            <div><dt>Min step</dt><dd>${lead && Number(lead.min_increment) > 0 ? '+' + inr(lead.min_increment) : '–'}</dd></div>
            <div><dt>Lots</dt><dd>${Number(x.lot_count) || det.length || 1}</dd></div>
          </dl>
          <p class="bauc-end">${esc(fmtDay(x.starts_at))}<br>${esc(win || 'Opens 11:00 am · Closes 1:00 pm')}</p>
          <div class="bauc-lot-act"><button class="btn btn-line btn-sm" type="button" data-bauc-act="feature" data-id="${esc(x.id)}">View auction</button></div>
        </div>
      </li>`;
    }

    function renderFeatured() {
      buildShell();
      const box = body.querySelector('[data-bauc-feat]');
      if (!auction) {
        box.innerHTML = lastError ? '' : `<div class="bauc-card bauc-empty"><span class="bauc-chip dim">No auction scheduled</span><h3>The next auction is being prepared</h3><p>There is no auction on the calendar right now. New auctions are announced here: check back soon, and take a look at past results below.</p></div>`;
        setNavLive(false);
        return;
      }
      const st = aState();
      const a = auction, price = Number(a.pass_token_amount) || 0;
      const ls = sorted();
      lotHtmlCache.clear();
      const cards = ls.map((l) => { const h = lotHTML(l); lotHtmlCache.set(l.id, h); return h; }).join('');
      const sideCards = upcomingSideItems().map((x, idx) => upcomingCardHTML(x, idx)).join('');
      const target = a.cover_image ? `<div class="bauc-cover"><img src="${esc(imgUrl(a.cover_image, 900))}" alt="" loading="lazy" decoding="async"></div>` : '';
      const winText = fmtWindow(a.starts_at, a.ends_at);
      box.innerHTML = `
        <article class="bauc-feat" aria-labelledby="baucFeatTitle">
          <div class="bauc-top">
            <div class="bauc-info">
              <div class="bauc-badges">${statusChip(st)}${winText ? `<span class="bauc-window">${esc(winText)}</span>` : ''}</div>
              <h3 class="bauc-title" id="baucFeatTitle">${esc(a.title)}</h3>
              ${a.description ? `<p class="bauc-desc">${esc(a.description)}</p>` : ''}
              <dl class="bauc-facts">
                <div><dt>${st === 'scheduled' ? 'Opens' : 'Opened'}</dt><dd>${esc(fmtWhen(a.starts_at))}</dd></div>
                <div><dt>${st === 'ended' ? 'Closed' : 'Closes'}</dt><dd>${esc(fmtWhen(a.ends_at))}</dd></div>
                <div><dt>Lots</dt><dd>${Number(a.lot_count) || ls.length}</dd></div>
                <div><dt>Pass</dt><dd>${price > 0 ? inr(price) : 'Free'}</dd></div>
              </dl>
            </div>
            <div class="bauc-clock">
              ${target}
              <div class="bauc-cdlabel" data-cdlabel>Auction starts in</div>
              <div class="bauc-cd" data-cd role="timer" aria-live="off"><div><b data-u="d">00</b><span>Days</span></div><div><b data-u="h">00</b><span>Hours</span></div><div><b data-u="m">00</b><span>Minutes</span></div><div><b data-u="s">00</b><span>Seconds</span></div></div>
              <div class="bauc-pass" data-pass>${passHTML(st)}</div>
            </div>
          </div>
          ${ls.length || sideCards ? `<ul class="bauc-lots" aria-label="Lots and upcoming auctions">${cards}${sideCards}</ul>` : '<p class="bauc-passnote">Lots for this auction will appear here.</p>'}
        </article>`;
      tickClock();
      tickLots();
    }

    function patchLot(id) {
      const l = lots.get(id);
      const li = body.querySelector(`[data-lot="${CSS.escape(id)}"].bauc-lot`);
      if (!l || !li) return;
      const h = lotHTML(l);
      if (lotHtmlCache.get(id) === h) return;
      lotHtmlCache.set(id, h);
      const keep = document.activeElement && li.contains(document.activeElement) ? document.activeElement.getAttribute('data-bauc-act') : null;
      const tpl = document.createElement('template');
      tpl.innerHTML = h.trim();
      const fresh = tpl.content.firstElementChild;
      li.replaceWith(fresh);
      if (flash.delete(id)) { const dd = fresh.querySelector('[data-f="current"]'); if (dd) { dd.classList.add('bauc-flash'); setTimeout(() => dd.classList.remove('bauc-flash'), 1400); } }
      if (keep) { const b = fresh.querySelector(`[data-bauc-act="${keep}"]`); if (b) b.focus(); }
      tickLots();
    }

    function renderOthers() {
      const sideIds = new Set(upcomingSideItems().map((x) => x.id));
      // Refresh side-by-side upcoming cards if they exist or need updating
      if (auction && body.querySelector('[data-bauc-feat] .bauc-lots')) {
        const ul = body.querySelector('[data-bauc-feat] .bauc-lots');
        ul.querySelectorAll('.bauc-side-lot').forEach((n) => n.remove());
        const html = upcomingSideItems().map((x, idx) => upcomingCardHTML(x, idx)).join('');
        if (html) ul.insertAdjacentHTML('beforeend', html);
      }
      const box = body.querySelector('[data-bauc-others]');
      if (!box) return;
      const list = sortAuctions(others.filter((x) => (!auction || x.id !== auction.id) && !sideIds.has(x.id)), clockNow());
      if (!list.length) { box.innerHTML = ''; return; }
      box.innerHTML = `
        <div class="bauc-others">
          <div class="bauc-others-head">
            <h3 class="bauc-subh">More auctions</h3>
            <span class="bauc-subnote">Opens 11:00 am · Closes 1:00 pm</span>
          </div>
          <ul class="bauc-olist">${list.map((x, idx) => {
            const det = otherDetails.get(x.id) || [];
            const lead = det[0] || null;
            const thumb = (lead && lead.image) || x.cover_image || '';
            const price = Number(x.pass_token_amount) || 0;
            const headBrand = lead && lead.brand ? lead.brand : '';
            const headTitle = lead && lead.title ? lead.title : x.title;
            const desc = (lead && lead.description) || x.description || '';
            const win = fmtWindow(x.starts_at, x.ends_at);
            return `
            <li class="bauc-ocard">
              <span class="bauc-oseq">${pad2(idx + 1)}</span>
              <div class="bauc-oimg">${thumb ? `<img src="${esc(imgUrl(thumb, 320))}" alt="${esc(headTitle)}" loading="lazy" decoding="async">` : ''}</div>
              <div class="bauc-obody">
                <div class="bauc-ohead">
                  ${statusChip(x.status)}
                  <span class="bauc-odate">${esc(fmtDay(x.starts_at))}${win ? ' · ' + esc(win) : ''}</span>
                  ${x.has_pass ? `<span class="bauc-chip ok">${ICON.check} Pass held</span>` : ''}
                </div>
                ${headBrand ? `<small class="bauc-obrand">${esc(headBrand)}</small>` : ''}
                <h4>${esc(headTitle)}</h4>
                ${desc ? `<p class="bauc-ometa">${esc(desc)}</p>` : ''}
                <dl class="bauc-onums">
                  ${lead ? `<div><dt>Starting bid</dt><dd>${inr(lead.starting_bid)}</dd></div>` : ''}
                  <div><dt>Auction pass</dt><dd>${price > 0 ? inr(price) : 'Free'}</dd></div>
                </dl>
              </div>
              <div class="bauc-oact">
                <button class="btn btn-line btn-sm" type="button" data-bauc-act="feature" data-id="${esc(x.id)}">${x.status === 'ended' ? 'See results' : 'View auction'}</button>
              </div>
            </li>`;
          }).join('')}
          </ul>
        </div>`;
    }

    /* ----- clock ----- */
    function target() {
      const st = aState();
      if (st === 'scheduled') return { label: 'Auction starts in', at: Date.parse(auction.starts_at) };
      if (st === 'live') {
        const ends = openLots().map((l) => Date.parse(l.ends_at)).filter(Number.isFinite);
        return { label: 'Auction ends in', at: ends.length ? Math.max(...ends) : Date.parse(auction.ends_at) };
      }
      return { label: 'Auction ended', at: null };
    }
    function tickClock() {
      if (!auction) return;
      const box = body.querySelector('[data-cd]'); if (!box) return;
      const t = target();
      const c = clock(t.at ? t.at - clockNow() : 0);
      const lab = body.querySelector('[data-cdlabel]'); if (lab && lab.textContent !== t.label) lab.textContent = t.label;
      const set = (u, v) => { const n = box.querySelector(`[data-u="${u}"]`); if (n && n.textContent !== v) n.textContent = v; };
      set('d', pad2(c.d)); set('h', pad2(c.h)); set('m', pad2(c.m)); set('s', pad2(c.s));
      box.classList.toggle('is-done', c.done);
      box.setAttribute('aria-label', t.at ? `${t.label} ${c.d} days ${c.h} hours ${c.m} minutes ${c.s} seconds` : 'Auction ended');
    }
    function tickLots() {
      body.querySelectorAll('.bauc-lot').forEach((li) => {
        const l = lots.get(li.dataset.lot); if (!l) return;
        const n = li.querySelector('[data-lotcd]');
        if (n) { const txt = clockText(Date.parse(l.ends_at) - clockNow()); if (n.textContent !== txt) n.textContent = txt; }
      });
    }
    function tick() {
      if (!alive) return;
      tickClock();
      tickLots();
      let pending = false;
      const st = aState();
      if (st !== aStateSeen) { aStateSeen = st; renderFeatured(); renderOthers(); setNavLive(st === 'live'); scheduleSync(500); }
      let lotChanged = false;
      for (const l of lots.values()) {
        const ls = lotState(l);
        if (lotStateSeen.get(l.id) !== ls) { lotStateSeen.set(l.id, ls); lotChanged = true; patchLot(l.id); scheduleSync(600); }
        if (ls === 'ended' && l.status === 'open') pending = true;
        if (ext.has(l.id) && ext.get(l.id) <= Date.now()) { ext.delete(l.id); patchLot(l.id); }
      }
      // lots that closed earlier say "confirmed when the last lot ends": refresh that wording when another lot changes state
      if (lotChanged) for (const l of lots.values()) if (l.status === 'open' && lotState(l) === 'ended') patchLot(l.id);
      if (pending && Date.now() - lastSync > 1500) sync(); // time is up locally: ask for the settled result
      if (bidModal) updateBidClock();
    }
    function startTick() { if (!tickTimer) tickTimer = setInterval(tick, 1000); }

    function onVis() { if (!document.hidden && alive && auction) sync(); }

    /* ==========================================================
       PASS MODAL (Razorpay Demo · Simulated Checkout)
       ========================================================== */
    async function openPass() {
      if (!auction) return;
      const had = !!me();
      const u = await requireLogin();
      if (!u || !alive) return;
      if (u.role === 'admin') { toast("Admin accounts can't buy passes or bid."); return; }
      if (!had) await sync();
      if (!alive || !auction) return;
      if (a_has()) { toast('You already have a pass for this auction.'); renderFeatured(); return; }
      if (aState() === 'ended') { toast('This auction has ended.'); return; }
      const a = auction, price = Number(a.pass_token_amount) || 0;
      const m = openOwnModal(`
        <h3>Reserve your pass</h3>
        <p class="bauc-mlead">${esc(a.title)} · ${esc(fmtWhen(a.starts_at))}</p>
        <div class="bauc-psum"><span>Auction pass · Razorpay Demo</span><strong>${price > 0 ? inr(price) : 'Free'}</strong></div>
        <p class="bauc-mtext">A pass lets you bid on every lot in this auction. ${price > 0 ? 'Simulated Razorpay checkout: no real money is charged.' : 'This pass is free.'}</p>
        <form data-bm-form="pass" novalidate>
          ${price > 0 ? `<div class="bauc-f"><label for="baucCard">Test card / UPI <span class="bauc-opt">Razorpay simulation</span></label>
            <input id="baucCard" name="card" type="text" inputmode="numeric" autocomplete="off" maxlength="23" placeholder="4242 4242 4242 4242" aria-describedby="baucCardHint">
            <div class="bauc-paychips">
              <button type="button" class="chip" data-bm-act="fill-pass" data-card="4242 4242 4242 4242">Success Card (4242…)</button>
              <button type="button" class="chip" data-bm-act="fill-pass" data-card="4000 0000 0000 0002">Declined Card (4000…)</button>
            </div>
            <p class="bauc-hint" id="baucCardHint">Leave empty or use 4242 4242 4242 4242 to succeed. 4000 0000 0000 0002 simulates a declined Razorpay payment.</p></div>` : ''}
          <p class="bauc-err" role="alert" data-bm-err hidden></p>
          <button class="btn btn-dark bauc-wide" type="submit">${price > 0 ? `Pay ${inr(price)} via Razorpay Demo` : 'Reserve my free pass'}</button>
          <button class="bauc-link" type="button" data-bm-act="close">Not now</button>
        </form>`, {
        click(act, el) {
          if (act === 'close') m.close();
          if (act === 'fill-pass') { const c = m.root().querySelector('#baucCard'); if (c) { c.value = el.dataset.card; showErr(m.root().querySelector('[data-bm-err]'), ''); c.focus(); } }
        },
        async submit(name, form) {
          if (name !== 'pass') return;
          const err = m.root().querySelector('[data-bm-err]');
          const btn = form.querySelector('button[type=submit]');
          const card = form.card ? form.card.value.trim() : '';
          if (card && !/^[0-9 -]{6,32}$/.test(card)) { showErr(err, 'Card numbers contain digits only.'); form.card.focus(); return; }
          showErr(err, '');
          setBusy(btn, true, 'Processing Razorpay demo…');
          try {
            if (a.is_preview) {
              await new Promise((r) => setTimeout(r, 350));
              if (card.replace(/[\s-]+/g, '') === '4000000000000002') {
                throw { code: 'PAYMENT_FAILED', message: 'The (simulated) payment was declined.' };
              }
              savePreviewPass(a.id);
              if (window.BNL_SCHEDULE) window.BNL_SCHEDULE.recordPass(a.id, me(), a.pass_token_amount, 'pay_demo_' + Date.now().toString(36).toUpperCase());
              m.close();
              if (!alive) return;
              auction.has_pass = true;
              const match = others.find((x) => x.id === a.id);
              if (match) match.has_pass = true;
              toast('Pass reserved via Razorpay demo! You can participate now.');
              announce('Pass reserved. You have a pass for this auction.');
              renderFeatured(); renderOthers();
              return;
            }
            const payment = { method: 'simulated' };
            if (card) payment.card_number = card;
            const res = await api('POST', '/auctions/' + encodeURIComponent(a.id) + '/pass', { payment });
            m.close();
            if (!alive) return;
            auction = Object.assign({}, auction, res.auction || {}, { has_pass: true }); delete auction.lots;
            toast(aState() === 'live' ? 'Pass reserved. You can bid now!' : 'Pass reserved. Bidding opens when the auction starts.');
            announce('Pass reserved. You have a pass for this auction.');
            renderFeatured(); renderOthers(); loadMyBids(); loadOthers();
          } catch (e) {
            setBusy(btn, false);
            if (!m.root()) return;
            if (e.code === 'ALREADY_HAS_PASS') { m.close(); auction.has_pass = true; toast('You already have a pass for this auction.'); renderFeatured(); return; }
            if (e.code === 'UNAUTHENTICATED') { m.close(); return; }
            showErr(err, friendly(e));
            if (e.code === 'AUCTION_ENDED') sync();
          }
        },
      });
    }

    /* ==========================================================
       BID MODAL
       ========================================================== */
    async function openBid(lotId, isDemo = false) {
      const had = !!me();
      const u = await requireLogin();
      if (!u || !alive) return;
      if (u.role === 'admin') { toast("Admin accounts can't bid."); return; }
      if (!had && !isDemo) await sync();
      if (!alive) return;
      const lot = lots.get(lotId);
      if (!lot || !auction) return;
      if (!a_has()) { toast('You need a pass to bid. Reserve one first.'); openPass(); return; }
      const st = lotState(lot);
      if (!isDemo && st === 'upcoming') { toast(`Bidding opens ${fmtWhen(auction.starts_at)}.`); return; }
      if (st === 'ended') { toast('Bidding on this lot has ended.'); return; }

      const m = openOwnModal(`
        <h3>${isDemo ? 'Place demo bid' : 'Place a bid'}</h3>
        <p class="bauc-mlead">${esc([lot.brand, lot.title].filter(Boolean).join(' · '))}</p>
        <div class="bauc-bidnow">
          <div><span>Current bid</span><strong data-bf="current"></strong></div>
          <div><span>Minimum next bid</span><strong data-bf="min"></strong></div>
        </div>
        <p class="bauc-mstate" data-bf="state" role="status"></p>
        <p class="bauc-ends"><span class="bauc-chip dim" data-bf="reserve"></span> <span data-bf="clock"></span></p>
        <div class="bauc-quick" data-bf="quick" role="group" aria-label="Quick bid amounts"></div>
        <form data-bm-form="bid" novalidate>
          <div class="bauc-f">
            <label for="baucBid">Your bid</label>
            <div class="bauc-money"><span aria-hidden="true">₹</span><input id="baucBid" name="amount" type="text" inputmode="decimal" autocomplete="off" aria-describedby="baucBidHint" required></div>
            <p class="bauc-hint" id="baucBidHint" data-bf="hint"></p>
          </div>
          <p class="bauc-err" role="alert" data-bm-err hidden></p>
          <button class="btn btn-dark bauc-wide" type="submit" data-bf="submit">Place bid</button>
        </form>
        <h4 class="bauc-subh sm">Recent bids</h4>
        <ul class="bauc-bids" data-bf="bids" aria-live="polite"><li class="bauc-dim">${isDemo ? 'Demo bidding ready.' : 'Loading bids…'}</li></ul>`, {
        click(act, el) {
          if (act === 'getpass') { m.close(); bidModal = null; openPass(); return; }
          if (act === 'quick') { const i = m.root().querySelector('#baucBid'); i.value = Number(el.dataset.v).toLocaleString('en-IN'); bidModal.touched = true; showErr(m.root().querySelector('[data-bm-err]'), ''); i.focus(); }
        },
        input(el) { if (el.id === 'baucBid') bidModal.touched = true; },
        submit(name, form) { if (name === 'bid') placeBid(form, isDemo); },
      });
      bidModal = { m, lotId, touched: false, last: null };
      updateBidModal(lotId, true);
      const input = m.root() && m.root().querySelector('#baucBid');
      if (input) input.focus({ preventScroll: true });
      if (isDemo) { renderBids(); return; }
      // authoritative lot + latest bids
      try {
        const d = await api('GET', '/lots/' + encodeURIComponent(lotId));
        if (!alive) return;
        bidsCache.set(lotId, d.bids || []);
        mergeLot(d.lot, true);
        renderBids();
      } catch (_) { const ul = m.root() && m.root().querySelector('[data-bf="bids"]'); if (ul) ul.innerHTML = '<li class="bauc-dim">Could not load the bid history.</li>'; }
    }

    const bf = (n) => (bidModal && bidModal.m.root() ? bidModal.m.root().querySelector(`[data-bf="${n}"]`) : null);
    function updateBidModal(lotId, force) {
      if (!bidModal) return;
      if (!bidModal.m.root()) { bidModal = null; return; } // the modal was closed by someone else
      if (bidModal.lotId !== lotId) return;
      const lot = lots.get(lotId); if (!lot) return;
      const min = lot.min_next_bid != null ? Number(lot.min_next_bid) : (lot.current_bid == null ? Number(lot.starting_bid) : Number(lot.current_bid) + Number(lot.min_increment));
      const inc = Number(lot.min_increment) || 0;
      bf('current').textContent = lot.current_bid == null ? 'No bids yet' : inr(lot.current_bid);
      bf('min').textContent = inr(min);
      bf('reserve').textContent = lot.reserve_met ? 'Reserve met' : 'Reserve not met';
      const state = bf('state');
      if (lot.status !== 'open' || lotState(lot) === 'ended') state.textContent = 'Bidding on this lot has ended.';
      else if (lot.i_am_leading) state.textContent = 'You are the highest bidder.';
      else if (outbid.has(lotId) || iBid.has(lotId)) state.textContent = `You were outbid. The minimum bid is now ${inr(min)}.`;
      else state.textContent = '';
      state.className = 'bauc-mstate' + (lot.i_am_leading ? ' is-lead' : state.textContent && /outbid/.test(state.textContent) ? ' is-out' : '');
      const quick = bf('quick');
      const sig = [min, inc].join('|');
      if (force || bidModal.last !== sig) {
        bidModal.last = sig;
        quick.innerHTML = [0, 1, 2, 5].map((k) => { const v = min + k * inc; return `<button type="button" class="bauc-qbtn" data-bm-act="quick" data-v="${v}"><b>${inr(v)}</b><small>${k === 0 ? 'minimum' : '+' + inr(k * inc)}</small></button>`; }).join('');
        const input = bidModal.m.root().querySelector('#baucBid');
        if (!bidModal.touched) input.value = min.toLocaleString('en-IN');
        bf('hint').textContent = `Bids go up in steps of ${inr(inc)}. The minimum right now is ${inr(min)}.`;
      }
      const ended = lot.status !== 'open' || lotState(lot) === 'ended';
      const sb = bf('submit');
      if (sb && !sb.getAttribute('aria-busy')) sb.disabled = ended || !!lot.i_am_leading;
      sb.textContent = lot.i_am_leading ? 'You are the highest bidder' : ended ? 'Bidding closed' : 'Place bid';
      updateBidClock();
    }
    function updateBidClock() {
      if (!bidModal || !bidModal.m.root()) return;
      const lot = lots.get(bidModal.lotId); const n = bf('clock'); if (!lot || !n) return;
      const left = Date.parse(lot.ends_at) - clockNow();
      const extra = ext.get(lot.id) > Date.now() ? ' · time extended' : '';
      n.textContent = lot.status === 'open' && left > 0 ? `Ends in ${clockText(left)}${extra}` : 'Closed';
    }
    function renderBids() {
      if (!bidModal || !bidModal.m.root()) return;
      const ul = bf('bids'); if (!ul) return;
      const list = (bidsCache.get(bidModal.lotId) || []).slice(0, 6);
      ul.innerHTML = list.length
        ? list.map((b) => `<li class="${b.mine ? 'is-me' : ''}"><span>${esc(b.mine ? 'You' : b.bidder_label)}</span><strong>${inr(b.amount)}</strong><time datetime="${esc(b.created_at)}">${esc(fmtTime(b.created_at))}</time></li>`).join('')
        : '<li class="bauc-dim">No bids yet. Be the first.</li>';
    }

    async function placeBid(form, isDemo = false) {
      const lotId = bidModal.lotId;
      const root = bidModal.m.root();
      const err = root.querySelector('[data-bm-err]');
      const btn = form.querySelector('button[type=submit]');
      const amount = parseAmount(form.amount.value);
      showErr(err, '');
      form.amount.removeAttribute('aria-invalid');
      if (amount === null) { showErr(err, 'Enter your bid as a number, for example 9,50,000.'); form.amount.setAttribute('aria-invalid', 'true'); form.amount.focus(); return; }
      if (isDemo) {
        const cur = lots.get(lotId);
        const min = cur.min_next_bid != null ? Number(cur.min_next_bid) : Number(cur.starting_bid);
        if (amount < min) { showErr(err, `Minimum bid is ${inr(min)}.`); form.amount.focus(); return; }
        const nextCount = (Number(cur.bid_count) || 0) + 1;
        const inc = Number(cur.min_increment) || 1000;
        const patch = { id: lotId, current_bid: amount, bid_count: nextCount, min_next_bid: amount + inc, i_am_leading: true, reserve_met: true };
        savePreviewBid(lotId, patch);
        if (window.BNL_SCHEDULE) window.BNL_SCHEDULE.recordBid(lotId, auction.id, me(), amount, patch);
        bidModal.m.close(); bidModal = null;
        mergeLot(patch);
        pushBid({ id: 'demo-' + Date.now(), lot_id: lotId, amount, bidder_label: 'You', created_at: new Date().toISOString(), mine: true });
        toast(`Demo bid placed: ${inr(amount)}. You are the highest bidder!`);
        return;
      }
      setBusy(btn, true, 'Placing bid…');
      try {
        const res = await api('POST', '/lots/' + encodeURIComponent(lotId) + '/bids', { amount });
        iBid.add(lotId); outbid.delete(lotId);
        const lot = Object.assign({}, res.lot, { i_am_leading: true });
        bidModal.m.close(); bidModal = null;
        if (!alive) return;
        mergeLot(lot, true);
        pushBid(Object.assign({}, res.bid, { mine: true }));
        toast(`Bid placed: ${inr(res.bid.amount)}. You are the highest bidder.`);
        announce(`Bid placed at ${inr(res.bid.amount)}. You are the highest bidder.`);
        scheduleSync(600);
      } catch (e) {
        if (!bidModal) return;
        setBusy(btn, false);
        if (!bidModal.m.root()) return;
        showErr(err, friendly(e));
        form.amount.setAttribute('aria-invalid', 'true');
        if (e.code === 'BID_TOO_LOW' && e.details && e.details.min_next_bid != null) {
          const l = lots.get(lotId);
          if (l) { mergeLot({ id: lotId, min_next_bid: Number(e.details.min_next_bid), current_bid: e.details.current_bid != null ? Number(e.details.current_bid) : l.current_bid }, true); }
          bidModal.touched = false; bidModal.last = null; updateBidModal(lotId, true);
          form.amount.value = Number(e.details.min_next_bid).toLocaleString('en-IN');
          form.amount.select();
        } else if (e.code === 'NO_PASS') {
          auction.has_pass = false; renderFeatured();
          showErr(err, friendly(e));
          err.insertAdjacentHTML('beforeend', ' <button class="bauc-link" type="button" data-bm-act="getpass">Reserve a pass</button>');
        } else if (['LOT_ENDED', 'AUCTION_NOT_LIVE', 'ALREADY_LEADING'].includes(e.code)) { sync(); form.amount.focus(); }
        else form.amount.focus();
      }
    }
    /* ==========================================================
       Winner: open the deal thread of a sold lot
       ========================================================== */
    async function openDeal(lotId, btn) {
      if (auction && auction.is_preview) {
        toast('Demo auction win confirmed! Check My Orders or chat in My Offers.');
        return;
      }
      setBusy(btn, true, 'Opening…');
      try {
        const r = await api('GET', '/offers', { kind: 'auction', role: 'buyer', page_size: 100 });
        const t = (r.items || []).find((x) => x.subject && x.subject.id === lotId);
        if (t) navigate('#/offers/' + t.id);
        else { toast('Your deal is being set up. Opening your offers.'); navigate('#/offers'); }
      } catch (e) { toast(friendly(e)); }
      finally { setBusy(btn, false); }
    }

    /* ----- clicks inside the section ----- */
    async function onClick(e) {
      const t = e.target.closest('[data-bauc-act]');
      if (!t || !root.contains(t)) return;
      switch (t.dataset.baucAct) {
        case 'pass': return openPass();
        case 'bid': return openBid(t.dataset.lot, false);
        case 'demo-bid': return openBid(t.dataset.lot, true);
        case 'deal': return openDeal(t.dataset.lot, t);
        case 'retry': return auction ? loadFeatured(auction.id) : loadAll();
        case 'feature': {
          const f = body.querySelector('[data-bauc-feat]');
          await loadFeatured(t.dataset.id);
          if (f && f.scrollIntoView) { const h = root.querySelector('.bauc-head'); (h || f).scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }
          return;
        }
        default:
      }
    }

    loadAll();

    return {
      stop() {
        alive = false;
        loadToken++;
        clearInterval(tickTimer); tickTimer = null;
        clearTimeout(syncTimer); syncTimer = null;
        stopLive();
        root.removeEventListener('click', onClick);
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('storage', onStorage);
        if (unsubAuth) unsubAuth();
        for (const t of modals.keys()) if (modalRoot(t)) { closeModal(); break; }
        bidModal = null;
        modals.clear();
      },
    };
  }

  window.BNL_auction = { html, init, destroy };
})();
