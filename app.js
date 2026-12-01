/* ==========================================================
   CHUNKY DUNKY — storefront (core shop)
   Live data from /api through the shared client (bnl-client.js).
   Payments are SIMULATED: no real money moves anywhere on this site.
   Owner: Storefront 1 (SF1). Negotiation UI (offers-ui.js) and the auction
   UI (auction-ui.js) are SF2's and plug in through window.BNL_offers /
   window.BNL_auction (docs/API_CONTRACT.md section 7).
   ========================================================== */
(() => {
'use strict';

/* ---------- utilities ---------- */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const B = (window.BNL = window.BNL || {});          // the shared client; we only ever MERGE into it (see the end of this file)
const FMT = B.fmt || {};
const esc = FMT.esc || ((s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
const inr = FMT.inr || ((n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })));
const fmtDateTime = FMT.dateTime || ((iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''));
const fmtDate = FMT.date || ((iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''));
const FB = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500"><rect width="400" height="500" fill="#2a2a2d"/><text x="200" y="262" font-family="Impact,Arial" font-size="44" fill="#8a8a8e" text-anchor="middle">CHUNKY DUNKY</text></svg>');
window.__FB = FB;
const IMG = (ref, w = 800) => {
  if (!ref) return FB;
  if (B.img) return B.img(ref, w) || FB;
  if (/^https?:\/\//i.test(ref)) return ref;
  return ref.includes('/') ? '/' + ref.replace(/^\/+/, '') : `https://images.unsplash.com/photo-${ref}?auto=format&fit=crop&w=${w}&q=75`;
};
const img = (ref, w, alt, eager) => `<img src="${esc(IMG(ref, w))}" alt="${esc(alt)}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" onerror="this.onerror=null;this.src=window.__FB">`;
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
};
const safe = (fn, fallback = '') => { try { return fn(); } catch (e) { console.error(e); return fallback; } };

const ICON = {
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20.5s-7.5-4.6-9-9.4C2 7.8 4 5 7 5c2 0 3.5 1.1 5 3 1.5-1.9 3-3 5-3 3 0 5 2.800 4 6.100-1.500 4.800-9 9.400-9 9.400z"/></svg>',
  arrow: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.500 4.500L19 7.500"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.200-7-11.500A7 7 0 0119 9.500C19 14.800 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5L5 19"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 4.500-3.300 8-8 9-4.700-1-8-4.500-8-9V6l8-3z"/><path d="M8.500 12l2.500 2.500 4.500-5"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 3l10 18H2L12 3z"/><path d="M12 10v5M12 18h.01"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.500-7 10-7 10 7 10 7-3.500 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  store: '<svg viewBox="0 0 24 24"><path d="M4 9l1.500-5h13L20 9M4 9v11h16V9M4 9c0 2 3.500 2 4 0 .5 2 3.500 2 4 0 .5 2 3.500 2 4 0 .5 2 4 2 4 0"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/></svg>',
  truck: '<svg viewBox="0 0 24 24"><path d="M2 6h12v10H2zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/></svg>',
  tag: '<svg viewBox="0 0 24 24"><path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.500" cy="8.500" r="1.200"/></svg>',
};

/* ---------- state ---------- */
const S = {
  shown: 16,
  f: { brand: '', cat: '', size: '', price: '', cond: '', sort: 'featured' },
  q: '',
  view: '',                                     // nothing mounted yet
  seq: 0,                                      // bumped on every navigation; async work checks it before touching the page
  pendingScroll: null,
  cleanup: null,                                // teardown for the current view (offers mount, auction timers)
  student: store.get('bnl_student', null),      // { id, city } after the demo student login
  sf: { cat: '' },                              // student market category filter
  user: null,                                   // BNL.auth.me (profile) or null
  authReady: false,                             // true once the shared client has finished starting up
  wish: new Set(),                              // real product ids: the server list for signed-in shoppers, this device's list otherwise
  wishStu: new Set(store.get('bnl_wish_stu', [])), // student-market demo hearts (never sent to the API)
  guestCart: [],                                // product ids in this device's bag while signed out
  cart: { items: [], count: 0, subtotal: 0, has_issues: false }, // the server cart (signed-in shoppers)
  pd: null,                                     // product page state { p, detail }
  authOpen: false, authWait: null, opener: null,
  syncP: Promise.resolve(),
  offerBadge: 0,
  notice: null,                                 // one-shot message for the next checkout render
  justPlaced: null,                             // order id to celebrate on the order page
  ordersPage: { page: 1, total: 0, items: [] },
  clientDead: false,
  placing: false,
};

const CLOTHING = ['jackets', 'hoodies', 'tshirts'];
const PRICE_BANDS = {
  u10: ['Under ₹10,000', 0, 10000],
  m25: ['₹10,000 – ₹25,000', 10000, 25000],
  m1l: ['₹25,000 – ₹1,00,000', 25000, 100000],
  o1l: ['₹1,00,000 & above', 100000, Infinity],
};

/* ==========================================================
   DATA LAYER: live catalogue + sellers, kept in memory, with a thin
   adapter so the existing renderers (cat, cond, img, vendor, days, tryon)
   keep working. prodOf / vendorOf stay synchronous after the load.
   ========================================================== */
const CAT = { state: 'idle', list: [], ids: new Set(), byId: new Map(), inflight: null, loadedAt: 0 };
const SELLERS = { list: [], bySlug: new Map() };

const adaptSeller = (s) => (s ? { ...s, name: s.store_name, reviews: s.reviews_count, tone: '#111' } : null);
function adaptProduct(p) {
  const imgs = Array.isArray(p.images) ? p.images : [];
  return {
    ...p, seller: adaptSeller(p.seller),
    cat: p.category, cond: p.condition, img: p.image || imgs[0] || '',
    vendor: p.seller ? p.seller.slug : '', days: p.days_ago ?? 0, tryon: p.tryon_type || null,
  };
}
function cacheProduct(raw) {
  const a = adaptProduct(raw), old = CAT.byId.get(a.id);
  if (old) { Object.assign(old, a); return old; }
  CAT.byId.set(a.id, a);
  return a;
}
const vendorOf = (id) => SELLERS.bySlug.get(id) || STUDENT_SELLERS.find((v) => v.id === id);
const prodOf = (id) => CAT.byId.get(id) || STUDENT_PRODUCTS.find((p) => p.id === id);
const catLabel = (p) => CAT_LABEL[p.cat] || STUDENT_CAT_LABEL[p.cat] || p.cat;
const discount = (p) => (p.discount_pct != null ? p.discount_pct : p.retail ? Math.round((1 - p.price / p.retail) * 100) : 0);
const created = (p) => Date.parse(p.created_at) || 0;

async function fetchAllProducts() {
  const out = [];
  for (let page = 1; page <= 60; page++) {
    const r = await B.get('/products', { page, page_size: 100 });
    out.push(...(r.items || []));
    if (!r.items || !r.items.length || out.length >= r.total) break;
  }
  return out;
}
function loadCatalog(force) {
  if (CAT.inflight) return CAT.inflight;
  if (CAT.state === 'ready' && !force) return Promise.resolve();
  if (CAT.state !== 'ready') CAT.state = 'loading';
  const run = (async () => {
    const [items, sellers] = await Promise.all([fetchAllProducts(), B.get('/sellers').then((r) => r.items || []).catch(() => null)]);
    CAT.list = items.map(cacheProduct);
    // sellers: from /sellers, or derived from the products when that call failed
    let list = sellers;
    if (!list) {
      const m = new Map();
      for (const p of CAT.list) if (p.seller && !m.has(p.seller.slug)) m.set(p.seller.slug, { ...p.seller, product_count: CAT.list.filter((x) => x.vendor === p.seller.slug).length });
      list = [...m.values()];
    }
    SELLERS.list = list.map(adaptSeller);
    SELLERS.bySlug = new Map(SELLERS.list.map((v) => [v.slug, v]));
    // Merge new catalog additions if not yet present in the database
    if (typeof NEW_CATALOG_PRODUCTS !== 'undefined' && Array.isArray(NEW_CATALOG_PRODUCTS)) {
      const haveNames = new Set(CAT.list.map((p) => (p.brand + '|' + p.name).toLowerCase()));
      const extra = [];
      for (const np of NEW_CATALOG_PRODUCTS) {
        if (CAT.byId.has(np.id) || haveNames.has((np.brand + '|' + np.name).toLowerCase())) continue;
        const sl = SELLERS.bySlug.get(np.vendor) || SELLERS.list[0] || { slug: np.vendor, store_name: 'Chunky Dunky Curated', initials: 'CD', city: 'India', verified: true, rating: 4.9, reviews_count: 42 };
        const raw = {
          id: np.id,
          brand: np.brand,
          name: np.name,
          category: np.category,
          price: np.price,
          retail: np.retail,
          size: np.size,
          condition: np.condition,
          description: np.description,
          images: [np.img],
          image: np.img,
          verified: !!np.verified,
          days_ago: np.days_ago ?? 0,
          tryon_type: np.tryon_type || null,
          in_auction: false,
          status: 'live',
          created_at: new Date(Date.now() - (np.days_ago || 0) * 86400000).toISOString(),
          seller: { id: sl.id || sl.user_id || np.vendor, slug: sl.slug || np.vendor, store_name: sl.store_name || sl.name, initials: sl.initials || 'CD', city: sl.city || 'India', rating: sl.rating || 4.8, reviews_count: sl.reviews_count || 20, verified: true },
          localCatalog: true,
        };
        extra.push(cacheProduct(raw));
      }
      if (extra.length) CAT.list = extra.concat(CAT.list);
    }
    CAT.ids = new Set(CAT.list.map((p) => p.id));
    CAT.state = 'ready'; CAT.loadedAt = Date.now();
    pruneGuestLists();
  })();
  CAT.inflight = run;
  run.then(() => {}, () => { if (CAT.state !== 'ready') CAT.state = 'error'; }).finally(() => { if (CAT.inflight === run) CAT.inflight = null; });
  return run;
}
/* refresh in the background after a purchase / when the page has been open a while; re-renders only the grid */
function refreshCatalog() {
  return loadCatalog(true).then(() => { if (S.view === 'home') { renderGrid(); } }).catch(() => {});
}
function pruneGuestLists() {
  // guest lists may hold ids that no longer exist (old demo ids, sold pieces): drop them once the catalogue is known
  const known = (id) => CAT.ids.has(id);
  const gc = S.guestCart.filter(known);
  if (gc.length !== S.guestCart.length) { S.guestCart = gc; saveGuestCart(); }
  if (!useServer()) {
    const w = [...S.wish].filter(known);
    if (w.length !== S.wish.size) { S.wish = new Set(w); saveWish(); }
  }
  updateBadges();
}

/* ---------- friendly API errors (contract section 2) ---------- */
function errMsg(e) {
  if (!e) return 'Something went wrong. Please try again.';
  const d = e.details;
  switch (e.code) {
    case 'NETWORK': return 'Can\'t reach Chunky Dunky right now. Check your connection and try again.';
    case 'UNAUTHENTICATED': return 'Please sign in to continue.';
    case 'ACCOUNT_SUSPENDED': return 'This account is suspended, so that is not available. Contact support if you think this is a mistake.';
    case 'FORBIDDEN': return 'Your account can\'t do that.';
    case 'OWN_ITEM': return 'That is your own listing, so you can\'t buy or negotiate on it.';
    case 'ITEM_UNAVAILABLE': return 'Sorry, that piece is no longer available.';
    case 'IN_AUCTION': return 'That piece is in The Vault Auction, so it can\'t be bought or negotiated right now.';
    case 'DEAL_INVALID': return 'That negotiated price does not apply to this piece.';
    case 'DEAL_EXPIRED': return 'The negotiated price has expired.';
    case 'CART_INVALID': return 'Some pieces in your bag are no longer available or have an expired deal.';
    case 'EMPTY_CART': return 'Your bag is empty.';
    case 'TOTAL_MISMATCH': return 'The total changed while you were checking out. Please review your bag.';
    case 'PAYMENT_FAILED': return 'Your card was declined (simulated). No money was taken and your bag is unchanged.';
    case 'EMAIL_TAKEN': return 'That email already has an account. Try signing in instead.';
    case 'INVALID_LOGIN': return 'Wrong email or password.';
    case 'SELLER_EXISTS': return 'You have already applied to sell on Chunky Dunky.';
    case 'RATE_LIMITED': return 'Too many attempts. Please wait a minute and try again.';
    case 'NOT_FOUND': return 'We could not find that.';
    case 'PAYLOAD_TOO_LARGE': return 'That upload is too large.';
    case 'VALIDATION': {
      const first = Array.isArray(d) && d[0] && d[0].message;
      return first ? first.charAt(0).toUpperCase() + first.slice(1) : 'Please check what you entered and try again.';
    }
    default:
      if (!e.status || e.status >= 500) return 'Something went wrong on our side. Please try again in a moment.';
      return e.message || 'Something went wrong. Please try again.';
  }
}
function fail(e) {
  if (e && e.code === 'ACCOUNT_SUSPENDED' && S.user && B.auth) B.auth.refreshMe().catch(() => {});
  toast(errMsg(e));
}

/* ---------- toast / modal ---------- */
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = `<i>✦</i><span>${esc(msg)}</span>`;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, 3400);
}
function dismissAuth() {
  if (!S.authOpen) return;
  S.authOpen = false;
  const w = S.authWait; S.authWait = null;
  if (w) w.done(null);
}
const anyOverlay = () => !$('#searchOv').hidden || $('#cartDrawer').classList.contains('open') || $('#wishDrawer').classList.contains('open') || $('#mobileMenu').classList.contains('open');
function openModal(html, dark, extra, keepAuth) {
  if (!keepAuth) dismissAuth();
  const m = $('#modal'), c = $('#modalCard');
  if (m.hidden) S.opener = document.activeElement;
  c.className = 'modal-card' + (dark ? ' dark' : '') + (extra ? ' ' + extra : '');
  c.innerHTML = `<button class="icon-btn x" data-action="close-modal" aria-label="Close">${ICON.x}</button>${html}`;
  m.hidden = false;
  document.body.style.overflow = 'hidden';
  const h = $('h3', c); if (h) { h.id = h.id || 'modalTitle'; m.setAttribute('aria-labelledby', h.id); } else m.removeAttribute('aria-labelledby');
  const f = $('input,textarea,select,button.btn', c); if (f) setTimeout(() => f.focus({ preventScroll: true }), 60);
}
function closeModal() {
  const m = $('#modal');
  dismissAuth();
  if (m.hidden) return;
  m.hidden = true;
  if (!anyOverlay()) document.body.style.overflow = '';
  const o = S.opener; S.opener = null;
  if (o && o.isConnected && typeof o.focus === 'function') o.focus({ preventScroll: true });
}
function trapTab(e) {
  const m = $('#modal'); if (m.hidden || e.key !== 'Tab') return;
  const card = $('#modalCard');
  const f = $$('a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])', card).filter((x) => x.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1], a = document.activeElement;
  if (e.shiftKey && (a === first || !card.contains(a))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (a === last || !card.contains(a))) { e.preventDefault(); first.focus(); }
}

/* ==========================================================
   REUSABLE COMPONENTS
   ========================================================== */
function verifyTag(p) {
  if (p.student) return `<span class="vtag stu" title="Peer-to-peer listing by a student seller. Not authenticated by Chunky Dunky.">STUDENT RESALE</span>`;
  return p.verified
    ? `<span class="vtag ok" title="Seller identity verified (demo). Not an authentication of the item.">${ICON.check}VERIFIED</span>`
    : `<span class="vtag no" title="This listing has not been verified.">${ICON.warn}UNVERIFIED</span>`;
}

function ProductCard(p, i = 0) {
  const d = discount(p), on = isWished(p.id), id = esc(p.id);
  const buyable = !p.student && !p.in_auction;
  const tag = p.student ? '<span class="ktag alt">Demo listing</span>'
    : p.in_auction ? '<span class="ktag">In the Vault</span>'
    : p.days <= 2 ? '<span class="ktag">Just dropped</span>'
    : d >= 40 ? `<span class="ktag alt">−${d}%</span>` : '';
  return `
  <article class="kcard" style="animation-delay:${Math.min(i, 11) * 45}ms">
    <div class="kimg" data-action="open-product" data-id="${id}" role="link" tabindex="0" aria-label="View ${esc(p.brand + ' ' + p.name)}">
      ${img(p.img, 640, p.brand + ' ' + p.name)}
      ${tag}
      <button class="wish ${on ? 'on' : ''}" data-action="wish" data-id="${id}" aria-label="${on ? 'Remove from wishlist' : 'Add to wishlist'}: ${esc(p.name)}" aria-pressed="${on}">${ICON.heart}</button>
      ${buyable ? `<button class="kplus" data-action="add-cart" data-id="${id}" aria-label="Add ${esc(p.name)} to bag"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>` : ''}
    </div>
    <div class="kinfo" data-action="open-product" data-id="${id}">
      <small>${esc(p.brand)}</small>
      <h3>${esc(p.name)}</h3>
      <div class="kprice"><strong>${inr(p.price)}</strong>${window.BNL_trend ? safe(() => BNL_trend.chip(p)) : ''}${p.retail ? `<s>${inr(p.retail)}</s>` : ''}${d > 0 ? `<b>${d}% off</b>` : ''}</div>
    </div>
  </article>`;
}

function VendorCard(v) {
  const n = v.product_count ?? CAT.list.filter((p) => p.vendor === v.slug).length;
  const rated = v.reviews_count > 0;
  return `
  <article class="vcard reveal">
    <div class="vtop">
      <span class="avatar" style="background:${esc(v.tone)}" aria-hidden="true">${esc(v.initials)}</span>
      <div><h3>${esc(v.name)}</h3><p>${ICON.pin}${esc(v.city || 'India')}</p></div>
    </div>
    <div class="vstats">
      <div><strong>${n}</strong><span>Products listed</span></div>
      <div><strong>${rated ? `<em>★</em> ${Number(v.rating).toFixed(1)}` : '–'}</strong><span>Seller rating</span></div>
    </div>
    <p class="demo-note">${rated ? `Rating is demo data · ${v.reviews} sample reviews` : 'No reviews yet'}</p>
    <button class="btn btn-dark" data-action="open-store" data-id="${esc(v.slug)}">View store ${ICON.arrow}</button>
  </article>`;
}

function CategoryCard(c, i) {
  const cut = /^assets\//.test(c.img || '');
  return `
  <button class="cat-card${cut ? ' is-cutout' : ''}" data-action="filter-cat" data-cat="${c.key}" aria-label="Shop ${esc(c.label)}">
    ${img(c.img, 700, c.label)}
    <span class="num">0${i + 1}</span>
    <span class="cat-txt"><span><small>${esc(c.tag)}</small><h3>${esc(c.label)}</h3></span><span class="arrow">${ICON.arrow}</span></span>
  </button>`;
}

/* ---------- loading / empty / error / sign-in-gate panels ---------- */
const skeletonGrid = (n = 8) => `<div class="grid" aria-hidden="true">${Array.from({ length: n }, () => '<div class="sk-card"><div class="sk sk-img"></div><div class="sk sk-line"></div><div class="sk sk-line short"></div></div>').join('')}</div>`;
const loadingHTML = (label = 'Loading') => `<section class="section" aria-busy="true"><div class="wrap"><p class="sr-only" role="status">${esc(label)}…</p>${skeletonGrid()}</div></section>`;
const panelLoading = (label) => `<div class="state" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span><p>${esc(label)}…</p></div>`;
const stateHTML = (title, body, actions = '', kind = '') => `
  <section class="section state-wrap"><div class="wrap">
    <div class="state ${kind}"${kind === 'error' ? ' role="alert"' : ''}>
      <h1 class="display">${esc(title)}</h1>${body ? `<p>${esc(body)}</p>` : ''}${actions ? `<div class="state-btns">${actions}</div>` : ''}
    </div></div></section>`;
const errorState = (e, retryLabel = 'Try again') => stateHTML('Something went wrong', errMsg(e), `<button class="btn btn-dark" data-action="retry">${esc(retryLabel)}</button><button class="btn btn-line" data-action="go-home">Back to home</button>`, 'error');
const gateHTML = (title, body) => stateHTML(title, body, `<button class="btn btn-dark" data-action="open-auth" data-tab="signin">Sign in</button><button class="btn btn-line" data-action="open-auth" data-tab="register">Create account</button>`);

/* ----- Auction (SF2 owns the real thing: window.BNL_auction) ----- */
function auctionHTML() {
  if (window.BNL_auction && typeof BNL_auction.html === 'function') return safe(() => BNL_auction.html());
  return `
  <section class="section auction" id="auction">
    <div class="wrap">
      <div class="auc-head reveal">
        <span class="eyebrow">By invitation of the Vault</span>
        <h2 class="display">The Vault Auction</h2>
        <p>Some pieces are too rare to have a fixed price.</p>
      </div>
      <p class="auc-soon">The auction room is opening soon. Check back for dates and lots.</p>
    </div>
  </section>`;
}
function initAuctionUI() {
  if (window.BNL_auction && typeof BNL_auction.init === 'function') {
    safe(() => BNL_auction.init());
    S.cleanup = () => { if (typeof BNL_auction.destroy === 'function') safe(() => BNL_auction.destroy()); };
  }
}

/* ==========================================================
   HOME SECTIONS
   ========================================================== */
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trim() + '…' : s);
function heroPicks() {
  const L = CAT.list, want = ['assets/wear/p5.png', 'assets/intro/cut/2.png', 'assets/wear/p21.png'];
  const picks = want.map((w) => L.find((p) => p.img === w)).filter(Boolean);
  for (const p of L) { if (picks.length >= 3) break; if (!picks.includes(p) && p.img && !/^https?:/i.test(p.img) && p.img.includes('/')) picks.push(p); }
  for (const p of L) { if (picks.length >= 3) break; if (!picks.includes(p)) picks.push(p); }
  return picks.slice(0, 3);
}
function heroHTML() {
  const brands = new Set(CAT.list.map((p) => p.brand)).size, picks = heroPicks();
  const cap = (p) => `${clip(p.brand + ' ' + p.name, 30)} · ${inr(p.price)}`;
  const tile = (p, cls, w, eager) => (p ? `<div class="hv ${cls}" data-action="open-product" data-id="${esc(p.id)}" role="link" tabindex="0" aria-label="View ${esc(p.brand + ' ' + p.name)}">${img(p.img, w, p.brand + ' ' + p.name, eager)}<span class="cap">${esc(cap(p))}</span></div>` : '');
  return `
  <section class="hero" id="top">
    <div class="hero-copy">
      <div class="hero-tag"><b></b>Rare pieces. New stories. Better finds.</div>
      <h1 class="display" aria-label="The next owner could be you.">
        <span class="ln"><span>The next</span></span>
        <span class="ln"><span>Owner</span></span>
        <span class="ln"><span>could be <em>you.</em></span></span>
      </h1>
      <p class="hero-sub">Discover rare finds. Own iconic pieces. Shop the best of pre-owned luxury and streetwear.</p>
      <div class="hero-cta">
        <button class="btn btn-dark" data-action="go-shop">Explore collection ${ICON.arrow}</button>
        <button class="btn btn-line" data-action="go-auction">Enter auctions ${ICON.arrow}</button>
      </div>
      <div class="hero-stats">
        <div><strong>${CAT.list.length}</strong>Curated pieces</div>
        <div><strong>${brands}</strong>Iconic brands</div>
        <div><strong>${SELLERS.list.length}</strong>Named sellers</div>
      </div>
    </div>
    <div class="hero-visual">
      <div class="hero-stamp" aria-hidden="true">
        <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="58" fill="#0b0b0b"/><defs><path id="circ" d="M60,60 m-44,0 a44,44 0 1,1 88,0 a44,44 0 1,1 -88,0"/></defs>
        <text font-family="Space Mono,monospace" font-size="10.5" fill="#f1eee8"><textPath href="#circ" textLength="274" lengthAdjust="spacing">PRE-OWNED ✦ CURATED ✦ CHUNKY DUNKY ✦ </textPath></text>
        <text x="60" y="70" text-anchor="middle" font-family="Anton,Impact,sans-serif" font-size="27" fill="#d9d3c5">CD</text></svg>
      </div>
      ${picks[0] ? `<div class="price-tag">${esc(clip(picks[0].name, 26))}<strong>${inr(picks[0].price)}</strong></div>` : ''}
      ${tile(picks[0], 'hv-a', 900, true)}${tile(picks[1], 'hv-b', 700, true)}${tile(picks[2], 'hv-c', 700, true)}
    </div>
  </section>`;
}

function dropsHTML() {
  const list = CAT.list.filter((p) => p.cat === 'sneakers').sort((a, b) => created(b) - created(a)).slice(0, 12);
  if (!list.length) return '';
  return `
  <section class="section drops" id="drops">
    <div class="wrap">
      <div class="c-head reveal"><h2 class="display">Sneaker drops</h2><button class="vall" data-action="filter-cat" data-cat="sneakers">View all</button></div>
      <div class="car reveal">
        <button class="car-btn prev" data-car="-1" aria-label="Previous"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
        <div class="car-track" id="dropsTrack">${list.map((p, i) => ProductCard(p, i)).join('')}</div>
        <button class="car-btn next" data-car="1" aria-label="Next"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button>
      </div>
    </div>
  </section>`;
}

function brandsHTML() {
  const counts = new Map();
  for (const p of CAT.list) counts.set(p.brand, (counts.get(p.brand) || 0) + 1);
  const pref = ['Tissot', 'Puma', 'Nike', 'Jordan', 'On', 'New Balance', 'Apple', 'Sony', 'Marc Jacobs', 'Ray-Ban', 'Casio', 'Rolex'].filter((n) => counts.has(n));
  const rest = [...counts.keys()].filter((n) => !pref.includes(n)).sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  const names = pref.concat(rest).slice(0, 12);
  if (names.length < 3) return '';
  const tiles = names.map((n) => {
    const p = CAT.list.find((x) => x.brand === n && x.img);
    return p ? `<button class="btile" data-action="filter-brand" data-brand="${esc(n)}">${img(p.img, 480, n + ' product')}<span>${esc(n)}</span></button>` : '';
  }).join('');
  return `
  <section class="section brands" id="brands">
    <div class="wrap">
      <div class="c-head reveal"><h2 class="display">Shop by brand</h2></div>
      <div class="btiles reveal">${tiles}</div>
    </div>
  </section>`;
}

function categoriesHTML() {
  return `
  <section class="section" id="categories">
    <div class="wrap">
      <div class="sec-head reveal"><h2 class="display">Shop by <em>category</em></h2><p>Six ways into the archive. Pick a lane, we'll take you straight to the finds.</p></div>
      <div class="cats reveal">${CATEGORIES.map(CategoryCard).join('')}</div>
    </div>
  </section>`;
}

function shopHTML() {
  const L = CAT.list;
  const brands = [...new Set(L.map((p) => p.brand))].sort((a, b) => a.localeCompare(b));
  const rank = (s) => (/^UK/.test(s) ? 0 : /^(XS|S|M|L|XL)$/.test(s) ? 1 : /mm/.test(s) ? 2 : 3);
  const sizes = [...new Set(L.map((p) => p.size).filter(Boolean))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }));
  const conds = CONDITIONS.filter((c) => L.some((p) => p.cond === c));
  const opt = (arr) => arr.map((x) => `<option value="${esc(x[0])}">${esc(x[1])}</option>`).join('');
  const sel = (key, label, first, items) => `<label class="sel"><select data-filter="${key}" aria-label="${label}">${first ? `<option value="">${first}</option>` : ''}${opt(items)}</select></label>`;
  return `
  <section class="section shop" id="shop">
    <div class="wrap">
      <div class="c-head reveal"><h2 class="display">Trending</h2></div>
      <div class="filters reveal" id="filters">
        ${sel('sort', 'Sort by', '', [['featured', 'Sort: Featured'], ['new', 'Newest first'], ['plh', 'Price: low to high'], ['phl', 'Price: high to low'], ['disc', 'Biggest discount']])}
        ${sel('brand', 'Filter by brand', 'All brands', brands.map((b) => [b, b]))}
        ${sel('size', 'Filter by size', 'All sizes', sizes.map((b) => [b, b]))}
        ${sel('cond', 'Filter by condition', 'Any condition', conds.map((b) => [b, b]))}
        ${sel('price', 'Filter by price', 'Any price', Object.entries(PRICE_BANDS).map(([k, v]) => [k, v[0]]))}
      </div>
      <div class="chips reveal" id="catChips" role="group" aria-label="Categories">
        <button class="chip" data-action="filter-cat" data-cat="">All</button>
        ${Object.entries(CAT_LABEL).map(([k, l]) => `<button class="chip" data-action="filter-cat" data-cat="${k}">${esc(l)}</button>`).join('')}
      </div>
      <div class="result-bar"><span id="resultCount" role="status"></span><span id="searchTagWrap"></span></div>
      <div class="grid" id="grid"></div>
      <div class="col-more"><button class="btn btn-line" id="gridMore" data-action="more-products" hidden>Show more</button></div>
    </div>
  </section>`;
}

function sellersHTML() {
  if (!SELLERS.list.length) return '';
  return `
  <section class="section sellers" id="sellers">
    <div class="wrap">
      <div class="sec-head reveal"><h2 class="display">Meet the <em>sellers</em></h2><p>No faceless listings. Every piece on Chunky Dunky has a name, a city and a store behind it.</p></div>
      <div class="vgrid">${SELLERS.list.map(VendorCard).join('')}</div>
    </div>
  </section>`;
}

function watchesAndAccessoriesHTML() {
  const list = CAT.list.filter((p) => p.cat === 'watches' || p.cat === 'accessories').sort((a, b) => created(b) - created(a)).slice(0, 14);
  if (!list.length) return '';
  return `
  <section class="section drops" id="watchesAccessories">
    <div class="wrap">
      <div class="c-head reveal"><h2 class="display">Watches &amp; Accessories</h2><button class="vall" data-action="filter-cat" data-cat="accessories">View all</button></div>
      <div class="car reveal">
        <button class="car-btn prev" data-car="-1" aria-label="Previous"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
        <div class="car-track">${list.map((p, i) => ProductCard(p, i)).join('')}</div>
        <button class="car-btn next" data-car="1" aria-label="Next"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button>
      </div>
    </div>
  </section>`;
}

function freshHTML() {
  const list = CAT.list.filter((p) => p.days <= 5).slice(0, 14);
  if (!list.length) return '';
  return `
  <section class="section fresh" id="fresh">
    <div class="wrap">
      <div class="sec-head reveal"><h2 class="display">Fresh finds <em>– just added</em></h2><p>New listings across sneakers, watches, bags, audio, sunglasses and fragrance. Gone fast, so don't sleep.</p></div>
      <div class="hscroll reveal">${list.map((p, i) => ProductCard(p, i)).join('')}</div>
    </div>
  </section>`;
}

function footerHTML() {
  return `
  <div class="fnews">
    <h4>Sign up for the newsletter</h4>
    <form id="newsletterForm"><input type="email" placeholder="Email" aria-label="Email" required><button class="btn btn-dark">Subscribe</button></form>
  </div>
  <div class="fcols">
    <div><a class="logo" href="#/" data-action="go-home" aria-label="Chunky Dunky home"><img src="/assets/brand/chunky-dunky-logo-light.png" alt="Chunky Dunky" width="150" height="72"></a></div>
    <div><ul><li><button data-action="shop-all">Shop all</button></li><li><button data-action="go-sellers">Sellers</button></li><li><button data-action="go-students">Student market</button></li><li><button data-action="go-auction">Auctions</button></li><li><a href="/flex/">Flex Wall</a></li></ul></div>
    <div><ul><li><button data-action="info" data-key="about">About us</button></li><li><button data-action="info" data-key="contact">Contact</button></li><li><button data-action="become-seller">Become a seller</button></li><li><button data-action="info" data-key="instagram">Instagram</button></li></ul></div>
    <div><ul><li><button data-action="info" data-key="terms">Terms &amp; conditions</button></li><li><button data-action="info" data-key="privacy">Privacy policy</button></li></ul></div>
  </div>
  <div class="fbase"><span>© 2026 Chunky Dunky · Demo only</span><span>Simulated payments · Stock photography</span></div>`;
}

/* ==========================================================
   VIEWS
   ========================================================== */
const app = $('#app');
function setTitle(t) { document.title = t ? `${t} | Chunky Dunky` : 'Chunky Dunky — Pre-Owned Luxury & Streetwear'; }
function unmountView() {
  if (S.cleanup) { const c = S.cleanup; S.cleanup = null; safe(c); }
}
let booted = false;
function mount(html, view) {
  unmountView();
  S.view = view;
  app.className = '';
  app.innerHTML = html;
  void app.offsetWidth;
  app.className = 'view';
  observeReveals();
  if (booted && view !== 'home' && view !== 'loading' && $('#modal').hidden) app.focus({ preventScroll: true });
}

/* wait for the catalogue, with a loading state; show an error with a retry if the API is down */
function waitCatalog(seq) {
  setTitle('');
  mount(loadingHTML('Loading the archive'), 'loading');
  loadCatalog().then(() => { if (seq === S.seq) renderView(); },
    (e) => { if (seq === S.seq) mount(errorState(e, 'Try again'), 'error'); });
}

function showHome() {
  const seq = S.seq;
  if (CAT.state !== 'ready') return waitCatalog(seq);
  setTitle('');
  mount(heroHTML() + dropsHTML() + brandsHTML() + categoriesHTML() + shopHTML() + watchesAndAccessoriesHTML() + freshHTML() + auctionHTML() + safe(() => (window.BNL_flex ? window.BNL_flex.html() : '')) + sellersHTML(), 'home');
  syncFilters();
  renderGrid();
  initAuctionUI();
  if (window.BNL_flex) safe(() => window.BNL_flex.init());
  setNav('home');
  if (S.pendingScroll) {
    const id = S.pendingScroll; S.pendingScroll = null;
    setTimeout(() => scrollToId(id), 60);
  } else window.scrollTo(0, 0);
}

/* ---------- product page ---------- */
const hasInCart = (id) => cartLines().some((l) => l.product && l.product.id === id);
const cartLineFor = (id) => cartLines().find((l) => l.product && l.product.id === id);
const note = (html, cls = '') => `<div class="pd-note ${cls}">${ICON.warn}<div>${html}</div></div>`;

function pdActionsHTML() {
  const { p, detail } = S.pd, me = S.user, id = esc(p.id), on = isWished(p.id);
  const heart = `<button class="wbtn ${on ? 'on' : ''}" data-action="wish" data-id="${id}" aria-label="${on ? 'Remove from wishlist' : 'Add to wishlist'}" aria-pressed="${on}">${ICON.heart}</button>`;
  if (p.student) return note('<strong>Demo listing.</strong> Student market items are examples only. They can\'t be added to the bag or negotiated.') ;
  if (p.status && p.status !== 'live') return note(`<strong>This piece is ${esc(p.status)}.</strong> It is not on sale, and only you can see this page.`);
  if (me && me.role === 'admin') return note('<strong>Admin account.</strong> You can browse and review listings, but admins can\'t buy or negotiate.');
  if (me && me.id === p.seller_id) return note(`<strong>This is your listing.</strong> Manage it in your <a href="/seller/">seller dashboard</a>. You can\'t buy or negotiate on your own piece.`);
  if (p.in_auction) {
    return `${note('<strong>In The Vault Auction.</strong> This piece is being auctioned, so it can\'t be added to the bag or negotiated. Reserve a pass to bid.', 'auction')}
      <div class="pd-actions"><a class="btn btn-dark" href="#/auctions">See the auction ${ICON.arrow}</a>${heart}</div>`;
  }
  const mo = detail && detail.my_offer ? detail.my_offer : null;
  const deal = mo && mo.effective_status === 'accepted' && mo.agreed_price != null ? mo : null;
  const line = cartLineFor(p.id);
  const dealApplied = !!(line && line.locked_price != null);
  let main;
  if (line && (!deal || dealApplied)) main = `<button class="btn btn-dark" data-action="open-cart">In your bag${dealApplied ? ' at ' + inr(line.price) : ''} · View bag</button>`;
  else if (deal) main = `<button class="btn btn-dark" data-action="add-deal" data-id="${id}" data-deal="${esc(deal.thread_id)}">Add to bag at ${inr(deal.agreed_price)} · Negotiated</button>`;
  else main = `<button class="btn btn-dark" data-action="add-cart" data-id="${id}">Add to cart · ${inr(p.price)}</button>`;
  const moText = !mo ? '' : deal
    ? `Deal agreed at ${inr(mo.agreed_price)}${mo.expires_at ? `, held until ${esc(fmtDateTime(mo.expires_at))}` : ''}.`
    : mo.effective_status === 'open' ? 'You have an open negotiation on this piece.' : '';
  return `
    <div class="pd-actions">${main}${heart}</div>
    <div class="pd-nego">
      ${mo ? `<a class="btn btn-line" href="#/offers/${encodeURIComponent(mo.thread_id)}">View negotiation ${ICON.arrow}</a>` : ''}
      ${moText ? `<p class="pd-nego-note">${moText}</p>` : ''}
      <button class="btn btn-line" data-action="negotiate" data-id="${id}">Negotiate / Talk to the seller</button>
      <p class="pd-nego-note">Make an offer or ask a question. Prices are negotiable; nothing is charged until you check out (payments are simulated).</p>
    </div>`;
}
function refreshPdActions() { const el = $('#pdActions'); if (el && S.pd) el.innerHTML = pdActionsHTML(); }

function relatedHTML(p) {
  if (CAT.state !== 'ready' && !p.student) return '';
  const pool = p.student ? STUDENT_PRODUCTS.filter((x) => x.city === p.city) : CAT.list;
  const more = p.student ? [] : pool.filter((x) => x.vendor === p.vendor && x.id !== p.id).slice(0, 4);
  const like = pool.filter((x) => x.cat === p.cat && x.id !== p.id && !more.includes(x)).slice(0, 4);
  const v = p.student ? vendorOf(p.vendor) : p.seller;
  return `${more.length ? `<h2 class="subhead">More from ${esc(v ? v.name : 'this seller')}</h2><div class="grid">${more.map(ProductCard).join('')}</div>` : ''}
    ${like.length ? `<h2 class="subhead">${p.student ? `More ${esc(catLabel(p).toLowerCase())} from students in ${esc(p.city)}` : 'You may also like'}</h2><div class="grid">${like.map(ProductCard).join('')}</div>` : ''}`;
}

function productHTML(p) {
  const v = p.student ? vendorOf(p.vendor) : p.seller, d = discount(p);
  const ci = CONDITIONS.indexOf(p.cond);
  const auth = p.student
    ? `<div class="auth-box no">${ICON.warn}<div><strong>Student-to-student listing.</strong><br>This is a peer sale. Chunky Dunky has not authenticated or inspected the item. Check it in person and meet in a public place on campus (demo guidance).</div></div>`
    : p.verified
    ? `<div class="auth-box ok">${ICON.shield}<div><strong>Verified listing (demo).</strong><br>The seller's identity has been verified for this listing. This is not an authentication of the item itself. Ask the seller for proof of purchase before buying.</div></div>`
    : `<div class="auth-box no">${ICON.warn}<div><strong>Unverified listing.</strong><br>The seller has not completed verification for this item. Chunky Dunky makes no claim about its authenticity.</div></div>`;
  const imgs = Array.isArray(p.images) && p.images.length > 1 ? p.images : [];
  const sellerBox = !v ? '' : p.student
    ? `<div class="seller-box"><div class="l"><span class="avatar" style="background:${esc(v.tone)}" aria-hidden="true">${esc(v.initials)}</span><div><strong>${esc(v.name)}</strong><small>${esc(v.course)} · ${esc(v.city)} · Student seller</small></div></div></div>`
    : `<div class="seller-box"><div class="l"><span class="avatar" style="background:${esc(v.tone)}" aria-hidden="true">${esc(v.initials)}</span><div><strong>${esc(v.name)}</strong><small>${esc(v.city || 'India')}${v.reviews_count > 0 ? ` · ★ ${Number(v.rating).toFixed(1)} (demo rating)` : ''}</small></div></div>
      <button class="btn btn-line btn-sm" data-action="open-store" data-id="${esc(v.slug)}">View store</button></div>`;
  return `
  <section class="section" style="padding-top:28px">
    <div class="wrap">
      <div class="crumbs"><button data-action="go-home">Home</button>/${p.student
        ? `<button data-action="go-students">Students · ${esc(p.city)}</button>`
        : `<button data-action="filter-cat" data-cat="${esc(p.cat)}">${esc(catLabel(p))}</button>`}/<span>${esc(p.brand)}</span></div>
      <div class="pd">
        <div class="pd-media">
          <div class="pd-img" id="pdImg" title="Click to zoom" role="button" tabindex="0" aria-label="Zoom the photo of ${esc(p.name)}">${img(p.img, 1200, p.brand + ' ' + p.name, true)}
            <div class="pbadges">${p.days <= 2 ? '<span class="tag drop">Just dropped</span>' : ''}${d ? `<span class="tag off">−${d}%</span>` : ''}</div></div>
          ${imgs.length ? `<div class="pd-thumbs" role="group" aria-label="More photos">${imgs.map((src, i) => `<button class="pd-thumb ${i === 0 ? 'on' : ''}" data-action="pd-thumb" data-src="${esc(src)}" aria-label="Show photo ${i + 1} of ${imgs.length}" aria-pressed="${i === 0}">${img(src, 160, '')}</button>`).join('')}</div>` : ''}
        </div>
        <div class="pd-info">
          <div class="pd-brand">${esc(p.brand)} · ${verifyTag(p)}</div>
          <h1>${esc(p.name)}</h1>
          <div class="pd-price"><strong>${inr(p.price)}</strong>${window.BNL_trend ? safe(() => BNL_trend.chip(p)) : ''}${p.retail ? `<s>${inr(p.retail)}</s><b>${d}% OFF</b>` : ''}</div>
          <p class="note">${p.retail ? 'Original retail price shown for reference.' : 'Original retail price not available for this piece.'} Inclusive of all taxes (demo).</p>
          ${window.BNL_trend ? safe(() => BNL_trend.panel(p)) : ''}
          <div id="pdActions"></div>
          ${p.tryon && !p.student ? `<button class="btn btn-dark tryon-cta" data-action="tryon-open" data-id="${esc(p.id)}">Try it on · see it on you ${ICON.arrow}</button>` : ''}
          <div class="pd-block"><h4>Condition · ${esc(p.cond)}</h4>
            <div class="cond-scale">${CONDITIONS.map((c, i) => `<i class="${i >= ci ? 'on' : ''}"></i>`).join('')}</div>
            <div class="cond-labels">${CONDITIONS.map((c, i) => `<span class="${i === ci ? 'on' : ''}">${c}</span>`).join('')}</div>
            <p style="font-size:14px;color:#3f3f44">${esc(CONDITION_INFO[p.cond] || '')}</p></div>
          ${p.description ? `<div class="pd-block"><h4>About this piece</h4><p class="pd-desc">${esc(p.description)}</p></div>` : ''}
          <div class="pd-block"><h4>Details</h4><div class="specs">
            <div><span>Brand</span><strong>${esc(p.brand)}</strong></div><div><span>Category</span><strong>${esc(catLabel(p))}</strong></div>
            <div><span>Size</span><strong>${esc(p.size || '–')}</strong></div><div><span>Listed</span><strong>${p.days === 0 ? 'Today' : p.days + ' day' + (p.days > 1 ? 's' : '') + ' ago'}</strong></div></div></div>
          <div class="pd-block"><h4>Sold by</h4>${sellerBox}</div>
          <div class="pd-block"><h4>Authenticity</h4>${auth}</div>
          <div class="pd-block"><ul class="ship"><li>${ICON.truck}Insured shipping across India (demo)</li><li>${ICON.undo}7-day return window on eligible items (demo)</li><li>${ICON.lock}Simulated checkout: no real payments in this demo</li></ul></div>
        </div>
      </div>
      <div id="pdRelated">${relatedHTML(p)}</div>
    </div>
  </section>`;
}

function renderProduct(p, detail) {
  S.pd = { p, detail: detail || null };
  mount(productHTML(p), 'product');
  setTitle(`${p.brand} ${p.name}`);
  refreshPdActions();
  window.scrollTo(0, 0);
  if (window.BNL_trend) safe(() => BNL_trend.initPanel(p));
  setNav(p.student ? 'students' : p.cat === 'sneakers' ? 'sneakers' : p.cat === 'watches' ? 'watches' : p.cat === 'accessories' ? 'accessories' : 'clothing');
  const box = $('#pdImg');
  box.addEventListener('click', () => box.classList.toggle('zoom'));
  box.addEventListener('mousemove', (e) => {
    const r = box.getBoundingClientRect();
    box.style.setProperty('--ox', ((e.clientX - r.left) / r.width * 100) + '%');
    box.style.setProperty('--oy', ((e.clientY - r.top) / r.height * 100) + '%');
  });
  box.addEventListener('mouseleave', () => box.classList.remove('zoom'));
}

const goneState = () => stateHTML('This piece is gone', 'It may have been sold, taken down by the seller, or the link is out of date.', '<button class="btn btn-dark" data-action="shop-all">Browse the archive</button><button class="btn btn-line" data-action="go-home">Back to home</button>');

async function showProduct(id) {
  const seq = S.seq;
  let p = prodOf(id);
  if (p && p.student) {
    if (!S.student) return showStudents();             // student listings are members-only
    return renderProduct(p, null);
  }
  if (p && p.localCatalog) {
    if (CAT.state !== 'ready') await loadCatalog().catch(() => {});
    return renderProduct(p, null);
  }
  if (!uuidRe.test(id)) { setTitle('Not found'); return mount(goneState(), 'error'); }
  if (p) renderProduct(p, null);
  else { setTitle(''); mount(loadingHTML('Loading the piece'), 'loading'); }
  let res = null, err = null;
  try { res = await B.get('/products/' + id); } catch (e) { err = e; }
  if (seq !== S.seq) return;
  if (err) {
    if (err.code === 'NOT_FOUND') { CAT.byId.delete(id); CAT.ids.delete(id); CAT.list = CAT.list.filter((x) => x.id !== id); setTitle('Not found'); return mount(goneState(), 'error'); }
    if (!p) return mount(errorState(err), 'error');
    return;                                             // keep the cached page when the refresh fails
  }
  const before = p ? { price: p.price, name: p.name, in_auction: p.in_auction } : null;
  p = cacheProduct(res.product);
  p.my_offer = res.my_offer || null;
  if (!before || before.price !== p.price || before.name !== p.name || before.in_auction !== p.in_auction) renderProduct(p, res);
  else { S.pd = { p, detail: res }; refreshPdActions(); }
}

/* ---------- store page ---------- */
async function showStore(slug) {
  const seq = S.seq;
  setTitle('');
  mount(loadingHTML('Loading the store'), 'loading');
  let res;
  try { res = await B.get('/sellers/' + encodeURIComponent(slug)); }
  catch (e) {
    if (seq !== S.seq) return;
    setTitle('Store not found');
    return mount(e.code === 'NOT_FOUND'
      ? stateHTML('Store not found', 'That store does not exist or is not open right now.', '<button class="btn btn-dark" data-action="go-sellers">See all sellers</button><button class="btn btn-line" data-action="go-home">Back to home</button>')
      : errorState(e), 'error');
  }
  if (seq !== S.seq) return;
  const v = adaptSeller(res.seller);
  const apiList = (res.products || []).map(cacheProduct);
  const localExtra = CAT.list.filter((p) => p.localCatalog && p.vendor === v.slug && !apiList.some((x) => x.id === p.id));
  const list = localExtra.concat(apiList);
  const verified = list.filter((p) => p.verified).length;
  setTitle(v.name);
  mount(`
  <section class="store-hero">
    <div class="wrap">
      <span class="avatar xl" style="background:var(--bg);color:var(--ink)" aria-hidden="true">${esc(v.initials)}</span>
      <div>
        <div class="eyebrow">Demo store · ${esc(v.city || 'India')}</div>
        <h1>${esc(v.name)}</h1>
        ${v.bio ? `<p>${esc(v.bio)}</p>` : ''}
        <div class="store-stats">
          <div><strong>${list.length}</strong>Products listed</div>
          <div><strong>${v.reviews_count > 0 ? '★ ' + Number(v.rating).toFixed(1) : '–'}</strong>Rating (demo data)</div>
          <div><strong>${verified}/${list.length}</strong>Verified listings</div>
          <div><strong>${esc(v.since || '–')}</strong>Selling since</div>
        </div>
      </div>
    </div>
  </section>
  <section class="section" style="padding-top:36px">
    <div class="wrap">
      <div class="crumbs"><button data-action="go-home">Home</button>/<button data-action="go-sellers">Sellers</button>/<span>${esc(v.name)}</span></div>
      <h2 class="subhead" style="margin-top:20px">${list.length} piece${list.length === 1 ? '' : 's'} from ${esc(v.name)}</h2>
      <div class="grid">${list.length ? list.map(ProductCard).join('') : '<div class="empty"><h3>Nothing listed right now</h3><p>This store has no live pieces at the moment. Check back soon.</p><button class="btn btn-dark" data-action="shop-all">Browse everything</button></div>'}</div>
    </div>
  </section>`, 'store');
  window.scrollTo(0, 0);
  setNav('');
}

/* ==========================================================
   ROUTER
   ========================================================== */
const AUTH_VIEWS = new Set(['orders', 'order', 'checkout', 'offers', 'gate']);
function splitHash(h) { const i = h.indexOf('?'); return i < 0 ? [h, ''] : [h.slice(0, i), h.slice(i + 1)]; }

function guarded(fn) {            // a bug in one view must never leave a blank page
  const fail2 = (e) => { console.error(e); mount(errorState(e), 'error'); };
  try { const r = fn(); if (r && typeof r.then === 'function') r.catch(fail2); } catch (e) { fail2(e); }
}
function renderView() {
  const [path, qs] = splitHash(location.hash || '#/');
  let m;
  if ((m = path.match(/^#\/product\/([\w-]+)\/?$/))) return guarded(() => showProduct(m[1]));
  if ((m = path.match(/^#\/store\/([\w-]+)\/?$/))) return guarded(() => showStore(m[1]));
  if (path.startsWith('#/students')) return guarded(showStudents);
  if ((m = path.match(/^#\/orders\/([\w-]+)\/?$/))) return guarded(() => showOrder(m[1]));
  if (/^#\/orders\/?$/.test(path)) return guarded(showOrders);
  if ((m = path.match(/^#\/offers\/([\w-]+)\/?$/))) return guarded(() => showOffers(m[1]));
  if (/^#\/offers\/?$/.test(path)) return guarded(() => showOffers(null));
  if (/^#\/checkout\/?$/.test(path)) return guarded(showCheckout);
  if (/^#\/login\/?$/.test(path)) return guarded(() => showLogin(qs));
  if (/^#\/auctions\/?$/.test(path)) S.pendingScroll = 'auction';
  return guarded(showHome);
}
function route() {
  S.seq++;
  closeDrawers(); closeModal(); closeSearch(); closeMenu(); closePopup();
  const [path] = splitHash(location.hash || '#/');
  if (/^#\/auctions\/?$/.test(path) && S.view === 'home' && CAT.state === 'ready') { scrollToId('auction'); return; }
  renderView();
}
function navigate(hash) {
  const h = String(hash || '#/');
  const target = h.startsWith('#') ? h : '#' + h.replace(/^\/#?/, '/');
  if (target === location.hash) route(); else location.hash = target;
}

/* a post-sign-in destination is only ever a same-origin path (single leading slash, no scheme, no host, no backslash) */
function safeNext(raw) {
  if (!raw) return null;
  const v = String(raw);
  if (v.length > 500 || !/^\/(?![\/\\])[^\\\u0000-\u001f\u007f]*$/.test(v)) return null;
  try { const u = new URL(v, location.origin); return u.origin === location.origin ? u.pathname + u.search + u.hash : null; } catch (e) { return null; }
}
function goNext(path) {
  if (!path) { location.hash = '#/'; return; }
  const u = new URL(path, location.origin);
  if (u.pathname === '/' || u.pathname === '/index.html') location.hash = u.hash && u.hash.length > 1 ? u.hash : '#/';
  else location.assign(u.pathname + u.search + u.hash);
}
function showLogin(qs) {
  const next = safeNext(new URLSearchParams(qs).get('next'));
  if (S.user) return goNext(next);
  if (S.view !== 'home') showHome();                       // something to look at behind the dialog
  if (S.authOpen) return;
  requireLogin({ note: next ? 'Sign in to continue.' : '' }).then((p) => {
    if (p) goNext(next);
    else if (location.hash.startsWith('#/login')) location.hash = '#/';
  });
}

/* ==========================================================
   AUTH UI
   ========================================================== */
const roleLabel = (u) => (u.role === 'admin' ? 'Admin' : u.role === 'seller' ? 'Seller' : 'Customer');
const initialsOf = (n) => (String(n || '?').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2) || '?').toUpperCase();
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
const useServer = () => !!S.user && S.user.role !== 'admin';

function field(id, label, attrs = '', hint = '') {
  return `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${id}" ${attrs}${hint ? ` aria-describedby="${id}-hint ${id}-err"` : ` aria-describedby="${id}-err"`}>${hint ? `<span class="field-hint" id="${id}-hint">${hint}</span>` : ''}<span class="field-err" id="${id}-err" role="alert"></span></div>`;
}
function setFieldError(id, msg) {
  const el = $('#' + id), er = $('#' + id + '-err');
  if (er) er.textContent = msg || '';
  if (el) { if (msg) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); }
}
function openAuth(tab = 'signin', opts = {}) {
  const reg = tab === 'register';
  openModal(`
  <h3>${reg ? 'Create account' : 'Sign in'}</h3>
  <div class="seg" role="group" aria-label="Sign in or create an account">
    <button type="button" data-action="auth-tab" data-tab="signin" aria-pressed="${!reg}">Sign in</button>
    <button type="button" data-action="auth-tab" data-tab="register" aria-pressed="${reg}">Create account</button>
  </div>
  ${opts.note ? `<p class="auth-note">${esc(opts.note)}</p>` : ''}
  <form id="authForm" data-mode="${reg ? 'register' : 'signin'}" novalidate>
    ${reg ? field('authName', 'Your name', 'type="text" autocomplete="name" maxlength="80"') : ''}
    ${field('authEmail', 'Email', `type="email" autocomplete="email" maxlength="200" value="${esc(opts.email || '')}"`)}
    ${field('authPass', 'Password', `type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" maxlength="72"`, reg ? 'At least 8 characters.' : '')}
    <p class="err" id="authErr" role="alert"></p>
    <button class="btn btn-dark" type="submit" id="authSubmit" style="width:100%">${reg ? 'Create account' : 'Sign in'}</button>
  </form>
  <p class="demo-note" style="margin-top:14px;display:block">Demo store · payments are simulated, no real money moves.</p>`, false, 'auth-modal', true);
  S.authOpen = true;
}
function requireLogin(opts = {}) {
  if (S.user) return Promise.resolve(S.user);
  if (S.authWait) return S.authWait.promise;
  let done;
  const promise = new Promise((r) => { done = r; });
  S.authWait = { promise, done };
  (async () => {
    try { await B.ready; } catch (e) { S.authWait = null; toast(errMsg(e)); return done(null); }
    if (B.auth && B.auth.me) { S.authWait = null; return done(B.auth.me); }
    openAuth(opts.tab || 'signin', opts);
  })();
  return promise;
}
async function submitAuth(form) {
  const mode = form.dataset.mode, btn = $('#authSubmit'), err = $('#authErr');
  const name = form.authName ? form.authName.value.trim() : '', email = form.authEmail.value.trim(), password = form.authPass.value;
  setFieldError('authName', ''); setFieldError('authEmail', ''); setFieldError('authPass', ''); err.textContent = '';
  let bad = null;
  if (mode === 'register' && !name) { setFieldError('authName', 'Enter your name.'); bad = bad || 'authName'; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setFieldError('authEmail', 'Enter a valid email address.'); bad = bad || 'authEmail'; }
  if (!password) { setFieldError('authPass', 'Enter your password.'); bad = bad || 'authPass'; }
  else if (mode === 'register' && password.length < 8) { setFieldError('authPass', 'Use at least 8 characters.'); bad = bad || 'authPass'; }
  if (bad) { $('#' + bad).focus(); return; }
  btn.disabled = true; btn.textContent = mode === 'register' ? 'Creating your account…' : 'Signing in…';
  try {
    await B.ready;
    const profile = mode === 'register' ? await B.auth.register({ name, email, password }) : await B.auth.signIn(email, password);
    const w = S.authWait; S.authWait = null; S.authOpen = false;
    closeModal();
    toast(mode === 'register' ? `Welcome to Chunky Dunky, ${firstName(profile.name)}.` : `Welcome back, ${firstName(profile.name)}.`);
    if (w) w.done(profile);
  } catch (e) {
    if (e && e.code === 'ACCOUNT_SUSPENDED' && B.auth) { try { await B.auth.signOut(); } catch (x) { /* ignore */ } }
    if (!$('#authForm')) return;
    err.textContent = e && e.code === 'EMAIL_TAKEN' ? 'That email already has an account. Switch to "Sign in" above.' : errMsg(e);
    btn.disabled = false; btn.textContent = mode === 'register' ? 'Create account' : 'Sign in';
    $(mode === 'register' && e && e.code === 'EMAIL_TAKEN' ? '#authEmail' : '#authPass').focus();
  }
}

function closePopup() { const p = $('#profilePop'); if (p) p.hidden = true; const b = $('#profileBtn'); if (b) b.setAttribute('aria-expanded', 'false'); }
function renderProfile() {
  const pop = $('#profilePop'); if (!pop) return;
  const u = S.user;
  const common = `<button data-action="open-wishlist">My wishlist</button><button data-action="open-cart">My bag</button><a href="/flex/">Flex Wall</a>`;
  if (!u) {
    pop.innerHTML = `<div class="pp-head"><span class="avatar sm" aria-hidden="true">G</span><div><strong>Guest</strong><small>Not signed in</small></div></div>
      <button data-action="open-auth" data-tab="signin">Sign in</button><button data-action="open-auth" data-tab="register">Create account</button>${common}`;
  } else {
    const sellerBit = u.role === 'seller'
      ? `<a href="/seller/">Seller dashboard</a>${u.seller && u.seller.slug ? `<a href="#/store/${encodeURIComponent(u.seller.slug)}">My store page</a>` : ''}`
      : u.role === 'admin' ? '<a href="/admin/">Admin dashboard</a>'
      : u.seller ? `<div class="pp-note">${u.seller.status === 'pending' ? 'Seller application: pending review' : u.seller.status === 'suspended' ? 'Seller account suspended' : 'Seller application: ' + esc(u.seller.status)}</div>`
      : '<button data-action="become-seller">Become a seller</button>';
    pop.innerHTML = `<div class="pp-head"><span class="avatar sm" aria-hidden="true">${esc(initialsOf(u.name))}</span><div><strong>${esc(u.name)}</strong><small>${esc(roleLabel(u))} · ${esc(u.email)}</small></div></div>
      ${u.role !== 'admin' ? '<a href="#/orders">My orders</a>' : ''}
      <a href="#/offers">My offers <b class="pp-badge" id="ppOffers"${S.offerBadge > 0 ? '' : ' hidden'}>${S.offerBadge}</b></a>
      ${sellerBit}${common}<button data-action="sign-out">Sign out</button>`;
  }
  const pb = $('#profBadge'); if (pb) { pb.hidden = !(u && S.offerBadge > 0); pb.textContent = S.offerBadge; }
  const pbtn = $('#profileBtn'); if (pbtn) pbtn.setAttribute('aria-label', u ? `Account menu for ${u.name}` : 'Account menu');
}
function updateOfferBadge() {
  if (!S.user || !window.BNL_offers || typeof BNL_offers.badge !== 'function') { if (S.offerBadge) { S.offerBadge = 0; renderProfile(); } return; }
  const u = S.user;
  Promise.resolve().then(() => BNL_offers.badge()).then((n) => { if (S.user === u) { S.offerBadge = Number(n) || 0; renderProfile(); } }).catch(() => {});
}

/* ---------- become a seller ---------- */
function sellerStatusModal(s) {
  const st = s.status;
  openModal(`<div class="success-ico">${ICON.check}</div>
    <h3>${st === 'pending' ? 'Application received' : st === 'suspended' ? 'Seller account suspended' : 'Seller application'}</h3>
    <p><strong>${esc(s.store_name)}</strong> · Status: <strong>${st === 'pending' ? 'Pending review' : esc(st)}</strong></p>
    <p>${st === 'pending' ? 'Thanks! An admin will review your store. Once it is approved, a Seller dashboard link appears in your account menu. Until then you can keep shopping as usual.' : st === 'suspended' ? 'Your store is currently suspended. Contact support if you think this is a mistake.' : 'Your seller status is ' + esc(st) + '.'}</p>
    <button class="btn btn-dark" style="width:100%" data-action="close-modal">Got it</button>`);
}
async function openSellerApply() {
  const u = await requireLogin({ note: 'Sign in to apply as a seller.' });
  if (!u) return;
  if (u.role === 'admin') return toast('Admin accounts can\'t apply to sell.');
  if (u.role === 'seller') { toast('You already have a seller account.'); return; }
  if (u.seller) return sellerStatusModal(u.seller);
  openModal(`<h3>Become a seller</h3>
    <p>Tell us about your store. An admin reviews every application before you can list pieces.</p>
    <form id="sellerForm" novalidate>
      ${field('slName', 'Store name', 'type="text" maxlength="60" autocomplete="organization"')}
      ${field('slCity', 'City (optional)', 'type="text" maxlength="60" autocomplete="address-level2"')}
      <div class="field"><label for="slBio">About your store (optional)</label><textarea id="slBio" name="slBio" maxlength="500" rows="3" aria-describedby="slBio-err"></textarea><span class="field-err" id="slBio-err" role="alert"></span></div>
      <p class="err" id="slErr" role="alert"></p>
      <button class="btn btn-dark" type="submit" id="slSubmit" style="width:100%">Send application</button>
    </form>`);
}
async function submitSeller(form) {
  const btn = $('#slSubmit'), err = $('#slErr'); err.textContent = '';
  const store_name = form.slName.value.trim();
  setFieldError('slName', '');
  if (store_name.length < 2) { setFieldError('slName', 'Enter a store name (at least 2 characters).'); form.slName.focus(); return; }
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    const { seller } = await B.post('/seller/apply', { store_name, city: form.slCity.value.trim(), bio: form.slBio.value.trim() });
    await B.auth.refreshMe().catch(() => {});
    sellerStatusModal(seller);
  } catch (e) {
    if (e.code === 'SELLER_EXISTS') { await B.auth.refreshMe().catch(() => {}); if (S.user && S.user.seller) return sellerStatusModal(S.user.seller); }
    err.textContent = errMsg(e);
    btn.disabled = false; btn.textContent = 'Send application';
  }
}

/* ---------- account sync: guest bag + wishlist merge into the account on sign-in ---------- */
const readLocalWish = () => { const v = store.get('bnl_wish', []); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; };
const readGuestCart = () => { const v = store.get('bnl_cart', []); return (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.keys(v) : []).filter((x) => typeof x === 'string' && uuidRe.test(x)); };
const isLocalCatalogId = (id) => { const p = prodOf(id); return !!(p && p.localCatalog); };
const saveWish = () => store.set('bnl_wish', useServer() ? [...S.wish].filter(isLocalCatalogId) : [...S.wish]);
const saveGuestCart = () => store.set('bnl_cart', S.guestCart);

function onAuth(profile) {
  const prev = S.user;
  S.user = profile || null;
  renderProfile();
  const changed = (prev && prev.id) !== (profile && profile.id);
  if (!changed) { updateBadges(); return; }
  if (S.pd) { S.pd.detail = null; if (S.pd.p) S.pd.p.my_offer = null; }       // my_offer belongs to whoever was signed in
  S.syncP = S.syncP.then(syncAccount).catch((e) => console.error(e));
  if (AUTH_VIEWS.has(S.view)) renderView();
  else if (S.view === 'product' && S.pd) { refreshPdActions(); if (profile) S.syncP = S.syncP.then(refreshProductDetail); }
}
async function refreshProductDetail() {            // after sign-in: pick up my_offer (negotiation link, locked deal price) for the product on screen
  if (S.view !== 'product' || !S.pd || S.pd.p.student) return;
  const seq = S.seq, id = S.pd.p.id;
  try {
    const res = await B.get('/products/' + id);
    if (seq !== S.seq || !S.pd || S.pd.p.id !== id) return;
    const p = cacheProduct(res.product); p.my_offer = res.my_offer || null;
    S.pd = { p, detail: res }; refreshPdActions();
  } catch (e) { /* keep what is on screen */ }
}
async function syncAccount() {
  const u = S.user;
  if (!u) {
    S.cart = { items: [], count: 0, subtotal: 0, has_issues: false };
    S.wish = new Set(readLocalWish()); S.guestCart = readGuestCart(); S.offerBadge = 0;
    pruneGuestLists(); renderProfile(); afterCartChange(); afterWishChange();
    return;
  }
  if (u.role === 'admin') {                                    // admins browse only: no server cart or wishlist
    S.cart = { items: [], count: 0, subtotal: 0, has_issues: false };
    S.wish = new Set(readLocalWish());
    renderProfile(); afterCartChange(); afterWishChange(); updateOfferBadge();
    return;
  }
  try { await CAT.inflight; } catch (e) { /* the merge below does not need the catalogue */ }
  await mergeGuestData(u);
  if (S.user !== u) return;
  await Promise.all([loadWishlist(), loadCart()]);
  renderProfile(); updateOfferBadge();
}
async function mergeGuestData(u) {
  const wl = readLocalWish(), gc = readGuestCart();
  const serverWl = wl.filter((id) => !isLocalCatalogId(id)), localWl = wl.filter(isLocalCatalogId);
  if (serverWl.length) {
    try { const r = await B.post('/wishlist/merge', { product_ids: serverWl.slice(0, 100) }); S.wish = new Set([...(r.ids || []), ...localWl]); store.set('bnl_wish', localWl); }
    catch (e) { if (e.code === 'ACCOUNT_SUSPENDED') return fail(e); }
  }
  if (gc.length) {
    let ok = 0, skipped = 0, left = [];
    for (let i = 0; i < gc.length; i++) {
      if (isLocalCatalogId(gc[i])) { left.push(gc[i]); continue; }
      if (S.user !== u) { left.push(...gc.slice(i)); break; }
      try { await B.post('/cart', { product_id: gc[i] }); ok++; }
      catch (e) { if (e.code === 'NETWORK' || e.code === 'ACCOUNT_SUSPENDED') { left.push(...gc.slice(i)); break; } skipped++; }
    }
    S.guestCart = left; saveGuestCart();
    if (ok) toast(`${ok} piece${ok === 1 ? '' : 's'} from your guest bag ${ok === 1 ? 'was' : 'were'} added to your account.`);
    if (skipped) toast(`${skipped} piece${skipped === 1 ? ' was' : 's were'} no longer available.`);
  }
}
async function loadWishlist() {
  if (!useServer()) return;
  const localWl = readLocalWish().filter(isLocalCatalogId);
  try { const r = await B.get('/wishlist'); (r.items || []).forEach(cacheProduct); S.wish = new Set([...(r.ids || []), ...localWl]); afterWishChange(); }
  catch (e) { if (e.code === 'ACCOUNT_SUSPENDED') fail(e); }
}
async function loadCart() {
  if (!useServer()) return;
  try { setCart(await B.get('/cart')); } catch (e) { if (e.code === 'ACCOUNT_SUSPENDED') fail(e); }
}
function setCart(body) {
  S.cart = {
    items: (body.items || []).map((l) => ({ ...l, product: cacheProduct(l.product) })),
    count: body.count ?? (body.items || []).length, subtotal: body.subtotal ?? 0, has_issues: !!body.has_issues,
  };
  afterCartChange();
}
function refreshCart() {
  if (!useServer()) { afterCartChange(); return Promise.resolve(); }
  return B.get('/cart').then(setCart).catch(fail);
}

/* ==========================================================
   STUDENT MARKET (demo login, listings per city). Static demo: not backed by the API.
   ========================================================== */
const maskId = (id) => '•'.repeat(Math.max(0, id.length - 4)) + id.slice(-4);

function showStudents() {
  closeMenu();
  S.sf.cat = S.student ? S.sf.cat : '';
  setTitle('Student market');
  if (!S.student) {
    mount(`
    <section class="section stu-login-wrap">
      <div class="wrap stu-grid">
        <div class="stu-copy">
          <div class="eyebrow">Students only · Resale in your city</div>
          <h1 class="display">Student <em>market</em></h1>
          <p>A members-only corner where students sell to students. Sneakers, furniture and books from people on campuses in your own city.</p>
          <ul class="stu-points">
            <li>${ICON.pin}Only see listings from your city</li>
            <li>${ICON.shield}Peer sales, so check items in person</li>
            <li>${ICON.list}Sneakers · Furniture · Books</li>
          </ul>
        </div>
        <form class="stu-card" id="studentForm" autocomplete="off" novalidate>
          <h2 class="display">Student login</h2>
          <label for="stuId">Student ID</label>
          <input id="stuId" name="sid" type="text" inputmode="text" maxlength="15" placeholder="e.g. 21BCE1234" autocapitalize="characters" required aria-describedby="stuErr">
          <label for="stuCity">Your city</label>
          <div class="sel stu-sel"><select id="stuCity" required>${STUDENT_CITIES.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
          <p class="stu-err" id="stuErr" role="alert"></p>
          <button class="btn btn-dark" type="submit">Log in ${ICON.arrow}</button>
          <p class="demo-note">Demo only: any ID of 4–15 letters or numbers opens the market. Your ID is not checked, sent or stored anywhere except this browser. The student market is a static demo: nothing here is connected to the real shop.</p>
        </form>
      </div>
    </section>`, 'students');
    setNav('students'); window.scrollTo(0, 0);
    setTimeout(() => { const i = $('#stuId'); if (i && S.view === 'students') i.focus({ preventScroll: true }); }, 400);
    return;
  }
  const city = S.student.city;
  const all = STUDENT_PRODUCTS.filter((p) => p.city === city);
  const list = all.filter((p) => !S.sf.cat || p.cat === S.sf.cat);
  const sellers = new Set(all.map((p) => p.vendor)).size;
  mount(`
  <section class="store-hero stu-hero">
    <div class="wrap">
      <div>
        <div class="eyebrow">Student market · ${esc(city)}</div>
        <h1>Students in <em class="serif">${esc(city)}</em></h1>
        <p>Pre-loved sneakers, furniture and books, sold by students in ${esc(city)}.</p>
        <div class="store-stats">
          <div><strong>${all.length}</strong>Listings</div>
          <div><strong>${sellers}</strong>Student sellers</div>
          <div><strong>${esc(maskId(S.student.id))}</strong>Logged in (demo)</div>
        </div>
      </div>
      <div class="stu-actions">
        <button class="btn btn-light btn-sm" data-action="student-sell">List an item</button>
        <button class="btn btn-ghost-light btn-sm" data-action="student-logout">Log out</button>
      </div>
    </div>
  </section>
  <section class="section" style="padding-top:36px">
    <div class="wrap">
      <div class="chips" id="stuChips" role="group" aria-label="Categories">
        <button class="chip ${S.sf.cat ? '' : 'on'}" data-action="stu-cat" data-cat="">All</button>
        ${Object.entries(STUDENT_CAT_LABEL).map(([k, l]) => `<button class="chip ${S.sf.cat === k ? 'on' : ''}" data-action="stu-cat" data-cat="${k}">${esc(l)} <small style="opacity:.6">${all.filter((p) => p.cat === k).length}</small></button>`).join('')}
      </div>
      <div class="result-bar"><span role="status">Showing ${list.length} of ${all.length} listings in ${esc(city)} · Prices in ₹</span></div>
      <div class="grid">${list.length ? list.map(ProductCard).join('') : '<div class="empty"><h3>No listings here yet</h3><p>Check another category.</p></div>'}</div>
      <p class="fine">Student-to-student resale · Static demo listings: they can't be added to the bag or negotiated · Not authenticated or inspected by Chunky Dunky</p>
    </div>
  </section>`, 'students');
  setNav('students'); window.scrollTo(0, 0);
}

function studentLogin(form) {
  const id = form.sid.value.trim();
  const err = $('#stuErr');
  if (!/^[A-Za-z0-9]{4,15}$/.test(id)) { err.textContent = 'Enter a student ID of 4–15 letters or numbers (no spaces).'; form.sid.focus(); return; }
  S.student = { id: id.toUpperCase(), city: $('#stuCity').value };
  store.set('bnl_student', S.student);
  toast(`Welcome! Showing student listings in ${S.student.city}.`);
  showStudents();
}
function studentLogout() {
  S.student = null; S.sf.cat = ''; store.set('bnl_student', null);
  toast('Logged out of the student market.');
  showStudents();
}

function setNav(key) {
  $$('.nav-links a').forEach((a) => { const on = a.dataset.nav === key; a.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
}

function scrollToId(id) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function goSection(id) {
  closeDrawers(); closeSearch(); closeMenu();
  if (S.view !== 'home') {
    S.pendingScroll = id;
    if (location.hash && location.hash !== '#/') location.hash = '#/'; else showHome();
  } else scrollToId(id);
}

/* ==========================================================
   FILTERING (client side over the in-memory catalogue)
   ========================================================== */
function filtered() {
  const f = S.f;
  let list = CAT.list.filter((p) => {
    if (S.q) {
      const hay = (p.brand + ' ' + p.name + ' ' + (CAT_LABEL[p.cat] || '')).toLowerCase();
      if (!S.q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t))) return false;
    }
    if (f.brand && p.brand !== f.brand) return false;
    if (f.cat) { if (f.cat === 'clothing' ? !CLOTHING.includes(p.cat) : p.cat !== f.cat) return false; }
    if (f.size && p.size !== f.size) return false;
    if (f.cond && p.cond !== f.cond) return false;
    if (f.price) { const b = PRICE_BANDS[f.price]; if (p.price < b[1] || p.price >= b[2]) return false; }
    return true;
  });
  const sorters = {
    featured: (a, b) => (Number(b.verified) - Number(a.verified)) || (created(b) - created(a)),
    new: (a, b) => created(b) - created(a),
    plh: (a, b) => a.price - b.price,
    phl: (a, b) => b.price - a.price,
    disc: (a, b) => discount(b) - discount(a),
  };
  return list.slice().sort(sorters[f.sort] || sorters.featured);
}

function renderGrid() {
  const g = $('#grid'); if (!g) return;
  const list = filtered();
  const active = Object.entries(S.f).some(([k, v]) => k !== 'sort' && v) || S.q;
  g.innerHTML = list.length
    ? list.slice(0, S.shown).map(ProductCard).join('')
    : (CAT.list.length
      ? `<div class="empty"><h3>Nothing matches that</h3><p>Try loosening a filter. New pieces land every day.</p><button class="btn btn-dark" data-action="reset-filters">Reset filters</button></div>`
      : `<div class="empty"><h3>No pieces listed yet</h3><p>Sellers are stocking the archive. Check back soon.</p></div>`);
  const shown = Math.min(list.length, S.shown);
  $('#resultCount').textContent = `Showing ${shown} of ${list.length} pieces`;
  const more = $('#gridMore'); if (more) more.hidden = list.length <= S.shown;
  $('#searchTagWrap').innerHTML = (S.q ? `<span class="search-tag">Search: “${esc(S.q)}”<button data-action="clear-search" aria-label="Clear search">${ICON.x}</button></span> ` : '')
    + (active ? `<button class="reset" data-action="reset-filters">Clear all</button>` : '');
}
function syncFilters() {
  $$('[data-filter]').forEach((s) => {
    s.value = S.f[s.dataset.filter];
    s.classList.toggle('on', s.dataset.filter !== 'sort' && !!S.f[s.dataset.filter]);
  });
  $$('#catChips .chip').forEach((c) => { const on = c.dataset.cat === S.f.cat; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
}
function setCategory(cat) {
  S.f.cat = cat; S.f.brand = ''; S.shown = 16;
  goSectionThen('shop', () => { syncFilters(); renderGrid(); });
  setNav(cat === 'clothing' ? 'clothing' : ['sneakers', 'watches', 'accessories'].includes(cat) ? cat : 'home');
}
function goSectionThen(id, fn) {
  if (S.view !== 'home') { S.pendingScroll = id; if (location.hash && location.hash !== '#/') location.hash = '#/'; else renderView(); /* showHome applies the filter state */ }
  else { fn(); goSection(id); }
}

/* ==========================================================
   WISHLIST & CART (one-of-one pieces: no quantities)
   ========================================================== */
const isWished = (id) => S.wish.has(id) || S.wishStu.has(id);
const wishCount = () => [...S.wish].filter((id) => prodOf(id)).length + S.wishStu.size;
function localCartLines() {
  return S.guestCart.map((id) => {
    const p = prodOf(id);
    if (!p) return null;
    if (useServer() && !p.localCatalog) return null;
    return { id: null, product: p, price: p.price, list_price: p.price, locked_price: null, deal: null, issue: null };
  }).filter(Boolean);
}
function cartLines() {
  return useServer() ? S.cart.items.concat(localCartLines()) : localCartLines();
}
const cartCount = () => cartLines().length;
const cartTotal = () => { const ls = cartLines().filter((l) => !l.issue); return Math.round(ls.reduce((a, l) => a + Math.round(l.price * 100), 0)) / 100; };

function updateBadges() {
  const c = cartCount(), w = wishCount();
  const cb = $('#cartCount'), wb = $('#wishCount');
  cb.textContent = c; cb.hidden = !c;
  wb.textContent = w; wb.hidden = !w;
}
function afterCartChange() {
  updateBadges();
  if ($('#cartDrawer').classList.contains('open')) renderCart();
  if (S.view === 'product' && S.pd) refreshPdActions();
}
function afterWishChange() {
  updateBadges();
  $$('[data-action="wish"]').forEach((b) => {
    const on = isWished(b.dataset.id);
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    if (b.classList.contains('wish')) { const p = prodOf(b.dataset.id); b.setAttribute('aria-label', (on ? 'Remove from wishlist' : 'Add to wishlist') + (p ? ': ' + p.name : '')); }
  });
  if ($('#wishDrawer').classList.contains('open')) renderWish();
}

async function toggleWish(id) {
  const p = prodOf(id); if (!p) return;
  let on;
  if (p.student) {
    on = !S.wishStu.has(id); on ? S.wishStu.add(id) : S.wishStu.delete(id);
    store.set('bnl_wish_stu', [...S.wishStu]);
  } else if (useServer() && !p.localCatalog) {
    on = !S.wish.has(id);
    try { const r = on ? await B.put('/wishlist/' + id) : await B.del('/wishlist/' + id); S.wish = new Set(r.ids || []); }
    catch (e) { if (e.code === 'NOT_FOUND') { toast('That piece is no longer available.'); refreshCatalog(); return; } return fail(e); }
  } else {
    on = !S.wish.has(id); on ? S.wish.add(id) : S.wish.delete(id); saveWish();
  }
  afterWishChange();
  toast(on ? 'Saved to wishlist' : 'Removed from wishlist');
}

async function addToCart(id, dealId) {
  const p = prodOf(id);
  if (!p) return toast('That piece is no longer available.');
  if (p.student) return toast('Student market listings are demo only and can\'t be added to the bag.');
  if (p.in_auction) return toast('That piece is in The Vault Auction. Head to the auction to take part.');
  if (S.user && S.user.role === 'admin') return toast('Admin accounts can browse but not buy.');
  if (S.user && S.user.id === p.seller_id) return toast('That is your own listing.');
  const name = `${p.brand} ${p.name}`;
  if (useServer() && !p.localCatalog) {
    if (!dealId && hasInCart(id)) return toast('Already in your bag. Each piece is one of a kind.');
    try { setCart(await B.post('/cart', dealId ? { product_id: id, deal_id: dealId } : { product_id: id })); toast(`Added to bag: ${name}`); }
    catch (e) { if (['ITEM_UNAVAILABLE', 'IN_AUCTION'].includes(e.code)) refreshCatalog(); fail(e); }
  } else {
    if (S.guestCart.includes(id)) return toast('Already in your bag. Each piece is one of a kind.');
    S.guestCart.push(id); saveGuestCart(); afterCartChange();
    toast(`Added to bag: ${name}`);
  }
}
async function removeFromCart(id) {
  const p = prodOf(id);
  if (useServer() && !(p && p.localCatalog)) { try { setCart(await B.del('/cart/' + id)); } catch (e) { return fail(e); } }
  else { S.guestCart = S.guestCart.filter((x) => x !== id); saveGuestCart(); afterCartChange(); }
  if (S.view === 'checkout') showCheckout();
}
async function repriceLine(id) {            // re-adding a plain item clears an expired deal lock: back to the list price
  try { setCart(await B.post('/cart', { product_id: id })); toast('Switched to the list price.'); } catch (e) { return fail(e); }
  if (S.view === 'checkout') showCheckout();
}

function thumb(p, w) { return `<a class="li-img" href="#/product/${encodeURIComponent(p.id)}" data-action="open-product" data-id="${esc(p.id)}" tabindex="-1" aria-hidden="true"><img src="${esc(IMG(p.img, w))}" alt="" loading="lazy" onerror="this.onerror=null;this.src=window.__FB"></a>`; }
function lineItem(p, extra, cls = '') {
  const v = p.student ? vendorOf(p.vendor) : p.seller;
  return `<div class="li ${cls}">${thumb(p, 240)}
    <div><small>${esc(p.brand)}</small><h5><a href="#/product/${encodeURIComponent(p.id)}" data-action="open-product" data-id="${esc(p.id)}">${esc(p.name)}</a></h5>
    <p>Size ${esc(p.size || '–')} · ${esc(p.cond)} · ${esc(v ? v.name : '')}</p>${extra}</div></div>`;
}
function cartLineHTML(l) {
  const p = l.product, id = esc(p.id), bad = l.issue;
  const negotiated = l.locked_price != null && !bad;
  let tags = '', price = `<strong>${inr(l.price)}</strong>`, actions = `<button class="rm" data-action="cart-remove" data-id="${id}">Remove</button>`;
  if (negotiated) {
    price = `<strong>${inr(l.price)}</strong><s>${inr(l.list_price)}</s>`;
    tags = `<div class="li-tags"><span class="li-tag deal">${ICON.tag}Negotiated</span>${l.deal && l.deal.expires_at ? `<small>Deal price held until ${esc(fmtDateTime(l.deal.expires_at))}</small>` : ''}</div>`;
  } else if (bad === 'UNAVAILABLE') {
    price = `<strong class="off">${inr(l.list_price)}</strong>`;
    tags = `<div class="li-tags"><span class="li-tag bad">${ICON.warn}No longer available</span></div><p class="li-note">Someone else may have bought it, or the seller took it down. Remove it to continue to checkout.</p>`;
  } else if (bad === 'DEAL_EXPIRED') {
    price = `<strong class="off">${inr(l.list_price)}</strong>`;
    tags = `<div class="li-tags"><span class="li-tag bad">${ICON.warn}Negotiated price expired</span></div><p class="li-note">The 48-hour deal on this piece has ended. Remove it, or switch to the list price of ${inr(l.list_price)}.</p>`;
    actions += `<button class="rm" data-action="cart-reprice" data-id="${id}">Use list price</button>`;
  }
  return lineItem(p, `${tags}<div class="row">${price}</div><div class="li-actions">${actions}</div>`, bad ? 'bad' : '');
}
function renderCart() {
  const lines = cartLines(), n = lines.length, bad = lines.filter((l) => l.issue);
  const body = n
    ? lines.map(cartLineHTML).join('')
    : `<div class="dr-empty"><h4>Your bag is empty</h4><p>Rare pieces don't wait around.</p><button class="btn btn-dark" data-action="close-drawers-shop">Start exploring</button></div>`;
  const total = cartTotal();
  const guest = !S.user;
  const drawer = $('#cartDrawer'), hadFocus = drawer.contains(document.activeElement);
  drawer.innerHTML = `
    <div class="dr-head"><h3>Your bag<small>${n} item${n === 1 ? '' : 's'}</small></h3><button class="icon-btn" data-action="close-drawers" aria-label="Close bag">${ICON.x}</button></div>
    <div class="dr-body">${body}</div>
    ${n ? `<div class="dr-foot"><div class="tot"><span>Subtotal</span><span>${inr(total)}</span></div><div class="tot"><span>Shipping</span><span>Free (demo)</span></div>
      <div class="tot big"><span>Total</span><span>${inr(total)}</span></div>
      ${bad.length ? `<p class="dr-warn" role="alert">${ICON.warn}Remove or fix the flagged item${bad.length === 1 ? '' : 's'} above to check out.</p>` : ''}
      <button class="btn btn-dark" data-action="checkout" ${bad.length ? 'disabled' : ''}>${guest ? 'Sign in to check out' : 'Checkout'} ${ICON.arrow}</button><span class="demo-note">Simulated payment · no real money moves</span></div>` : ''}`;
  if (hadFocus && !drawer.contains(document.activeElement)) { const c = $('.dr-head .icon-btn', drawer); if (c) c.focus({ preventScroll: true }); }
}
function renderWish() {
  const ids = [...S.wish].filter((id) => prodOf(id)).concat([...S.wishStu]);
  const body = ids.length
    ? ids.map((id) => { const p = prodOf(id);
        return lineItem(p, `<div class="row"><strong>${inr(p.price)}</strong>${p.student || p.in_auction ? `<small class="li-soft">${p.student ? 'Demo listing' : 'In the auction'}</small>` : `<button class="btn btn-dark btn-sm" data-action="add-cart" data-id="${esc(id)}">Add to bag</button>`}</div><div class="li-actions"><button class="rm" data-action="wish" data-id="${esc(id)}">Remove</button></div>`); }).join('')
    : `<div class="dr-empty"><h4>Nothing saved yet</h4><p>Tap the heart on any piece to keep it here.</p><button class="btn btn-dark" data-action="close-drawers-shop">Browse finds</button></div>`;
  const wd = $('#wishDrawer'), hadFocus = wd.contains(document.activeElement);
  wd.innerHTML = `
    <div class="dr-head"><h3>Wishlist<small>${ids.length}</small></h3><button class="icon-btn" data-action="close-drawers" aria-label="Close wishlist">${ICON.x}</button></div>
    <div class="dr-body">${body}</div>
    ${!S.user && ids.length ? '<div class="dr-foot"><span class="demo-note" style="margin:0">Saved on this device. Sign in to keep it on your account.</span></div>' : ''}`;
  if (hadFocus && !wd.contains(document.activeElement)) { const c = $('.dr-head .icon-btn', wd); if (c) c.focus({ preventScroll: true }); }
}
let drawerOpener = null;
function openDrawer(which) {
  closeSearch(); closePopup();
  which === 'cart' ? renderCart() : renderWish();
  const d = $(which === 'cart' ? '#cartDrawer' : '#wishDrawer');
  $(which === 'cart' ? '#wishDrawer' : '#cartDrawer').classList.remove('open');
  if (!d.classList.contains('open')) drawerOpener = document.activeElement;
  d.classList.add('open'); d.setAttribute('aria-hidden', 'false');
  $('#scrimGlobal').hidden = false; document.body.style.overflow = 'hidden';
  setTimeout(() => { const c = $('.dr-head .icon-btn', d); if (c) c.focus({ preventScroll: true }); }, 80);
  if (which === 'cart' && useServer()) B.get('/cart').then(setCart).catch(() => {});   // freshen prices / availability
}
function closeDrawers() {
  const was = $$('.drawer.open').length > 0;
  $$('.drawer').forEach((d) => { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); });
  $('#scrimGlobal').hidden = true;
  if ($('#modal').hidden && $('#searchOv').hidden) document.body.style.overflow = '';
  if (was && drawerOpener && drawerOpener.isConnected && typeof drawerOpener.focus === 'function') drawerOpener.focus({ preventScroll: true });
  drawerOpener = null;
}
async function goCheckout() {
  const lines = cartLines();
  if (!lines.length) return;
  closeDrawers();
  if (!S.user) {
    const u = await requireLogin({ note: 'Sign in to check out. Your bag comes with you.' });
    if (!u) return;
    await S.syncP;
  }
  if (S.user.role === 'admin') return toast('Admin accounts can\'t place orders.');
  if (location.hash === '#/checkout') showCheckout(); else location.hash = '#/checkout';
}

/* ==========================================================
   CHECKOUT (simulated payment) -> POST /api/checkout
   ========================================================== */
const CO_MAP = { 'shipping.name': 'coName', 'shipping.phone': 'coPhone', 'shipping.line1': 'coLine1', 'shipping.line2': 'coLine2', 'shipping.city': 'coCity', 'shipping.state': 'coState', 'shipping.pincode': 'coPin', 'payment.card_number': 'coCard' };
const localOrderKey = () => 'bnl_local_orders_' + ((S.user && S.user.id) || 'guest');
const readLocalOrders = () => { const v = store.get(localOrderKey(), []); return Array.isArray(v) ? v : []; };
const saveLocalOrder = (o) => { const list = readLocalOrders().filter((x) => x && x.id !== o.id); list.unshift(o); store.set(localOrderKey(), list.slice(0, 40)); };
function makeSimUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });
}

function authGuard(label, title, body, allowAdmin) {
  if (!S.authReady) { mount(loadingHTML('Checking your account'), 'gate'); return false; }
  if (!S.user) { setTitle(label); mount(gateHTML(title, body), 'gate'); return false; }
  if (S.user.role === 'admin' && !allowAdmin) { setTitle(label); mount(stateHTML('Shopping is for customers', 'Admin accounts can browse and review the shop, but they can\'t buy or place orders.', '<button class="btn btn-dark" data-action="go-home">Back to home</button>'), 'gate'); return false; }
  return true;
}

async function showCheckout() {
  const seq = S.seq;
  if (!authGuard('Checkout', 'Sign in to check out', 'Your bag is saved. Sign in or create an account to enter your delivery details and pay (payments are simulated).')) return;
  await S.syncP;
  if (seq !== S.seq) return;
  setTitle('Checkout');
  mount(`<section class="section" style="padding-top:28px"><div class="wrap">${panelLoading('Preparing your checkout')}</div></section>`, 'checkout');
  await refreshCart();
  if (seq !== S.seq) return;
  const lines = cartLines(), bad = lines.filter((l) => l.issue);
  const notice = S.notice; S.notice = null;
  const crumbs = '<div class="crumbs"><button data-action="go-home">Home</button>/<span>Checkout</span></div>';
  if (!lines.length) return mount(stateHTML('Your bag is empty', 'Add a piece to your bag before checking out.', '<button class="btn btn-dark" data-action="shop-all">Browse the archive</button>'), 'checkout');
  if (bad.length) {
    return mount(`<section class="section" style="padding-top:28px"><div class="wrap">${crumbs}
      <h1 class="display page-title">Checkout</h1>
      <div class="pd-note bad" role="alert">${ICON.warn}<div><strong>Some pieces need your attention.</strong> ${esc(notice || 'Remove or fix the flagged pieces below, then continue to checkout.')}</div></div>
      <div class="co-issues">${lines.map(cartLineHTML).join('')}</div>
      <p><a class="btn btn-line" href="#/" data-action="go-home">Keep shopping</a></p></div></section>`, 'checkout');
  }
  const total = cartTotal(), u = S.user;
  mount(`
  <section class="section" style="padding-top:28px"><div class="wrap">
    ${crumbs}
    <h1 class="display page-title">Checkout</h1>
    ${notice ? `<div class="pd-note bad" role="alert">${ICON.warn}<div>${esc(notice)}</div></div>` : ''}
    <div class="co-grid">
      <form id="checkoutForm" class="co-form" novalidate>
        <fieldset>
          <legend>Delivery address</legend>
          <div class="form-grid">
            ${field('coName', 'Full name', `type="text" autocomplete="name" maxlength="80" value="${esc(u.name || '')}"`)}
            ${field('coPhone', 'Phone', 'type="tel" autocomplete="tel" inputmode="tel" maxlength="20"')}
            ${field('coLine1', 'Address line 1', 'type="text" autocomplete="address-line1" maxlength="200"')}
            ${field('coLine2', 'Address line 2 (optional)', 'type="text" autocomplete="address-line2" maxlength="200"')}
            ${field('coCity', 'City', 'type="text" autocomplete="address-level2" maxlength="80"')}
            ${field('coState', 'State', 'type="text" autocomplete="address-level1" maxlength="80"')}
            ${field('coPin', 'Pincode', 'type="text" autocomplete="postal-code" inputmode="numeric" maxlength="6"')}
          </div>
        </fieldset>
        <fieldset>
          <legend>Payment <span class="sim-tag">Razorpay Demo · Simulated</span></legend>
          <div class="sim-box">${ICON.shield}<div><strong>No real money moves.</strong> Simulated Razorpay &amp; card demo payment. Card <b>4242 4242 4242 4242</b> succeeds. Card <b>4000 0000 0000 0002</b> simulates a declined payment.
            <div class="sim-btns"><button type="button" class="chip" data-action="fill-card" data-card="4242 4242 4242 4242">Use the success card</button><button type="button" class="chip" data-action="fill-card" data-card="4000 0000 0000 0002">Use the declined test card</button></div></div></div>
          <div class="form-grid">
            ${field('coCard', 'Card number', 'type="text" inputmode="numeric" autocomplete="off" maxlength="23" value="4242 4242 4242 4242"')}
            ${field('coExp', 'Expiry (MM/YY)', 'type="text" inputmode="numeric" autocomplete="off" maxlength="5" value="12/30" placeholder="MM/YY"')}
            ${field('coCvc', 'CVC', 'type="text" inputmode="numeric" autocomplete="off" maxlength="4" value="123"')}
          </div>
        </fieldset>
        <p class="err" id="coErr" role="alert"></p>
        <button class="btn btn-dark co-pay" type="submit" id="coSubmit">Pay ${inr(total)} (simulated)</button>
      </form>
      <aside class="co-sum" aria-label="Order summary">
        <h2 class="display">Your bag</h2>
        ${lines.map((l) => { const p = l.product; return `<div class="co-item">${thumb(p, 160)}<div><small>${esc(p.brand)}</small><strong>${esc(p.name)}</strong>${l.locked_price != null ? `<span class="li-tag deal">${ICON.tag}Negotiated</span>` : ''}</div><span>${inr(l.price)}</span></div>`; }).join('')}
        <div class="tot"><span>Subtotal</span><span>${inr(total)}</span></div><div class="tot"><span>Shipping</span><span>Free (demo)</span></div>
        <div class="tot big"><span>Total</span><span>${inr(total)}</span></div>
        <p class="demo-note">Prices are checked again on our server when you pay.</p>
      </aside>
    </div>
  </div></section>`, 'checkout');
  window.scrollTo(0, 0);
}
function validateCheckout(f) {
  const e = {};
  if (!f.coName.trim()) e.coName = 'Enter the name for delivery.';
  if (!/^[0-9+()\-.\s]{5,20}$/.test(f.coPhone.trim())) e.coPhone = 'Enter a valid phone number (digits, spaces and + ( ) - only).';
  if (!f.coLine1.trim()) e.coLine1 = 'Enter your street address.';
  if (!f.coCity.trim()) e.coCity = 'Enter your city.';
  if (!f.coState.trim()) e.coState = 'Enter your state.';
  if (!/^\d{6}$/.test(f.coPin.trim())) e.coPin = 'Pincode must be exactly 6 digits.';
  if (!/^\d{12,19}$/.test(f.coCard.replace(/[\s-]/g, ''))) e.coCard = 'Enter the card number (digits only).';
  if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(f.coExp.trim())) e.coExp = 'Use the format MM/YY.';
  if (!/^\d{3,4}$/.test(f.coCvc.trim())) e.coCvc = 'Enter the 3 or 4 digit code.';
  return e;
}
async function placeOrder(form) {
  if (S.placing) return;
  const ids = ['coName', 'coPhone', 'coLine1', 'coLine2', 'coCity', 'coState', 'coPin', 'coCard', 'coExp', 'coCvc'];
  const f = Object.fromEntries(ids.map((k) => [k, (form[k] ? form[k].value : '')]));
  ids.forEach((k) => setFieldError(k, ''));
  const errs = validateCheckout(f), first = ids.find((k) => errs[k]);
  $('#coErr').textContent = '';
  if (first) { Object.entries(errs).forEach(([k, m]) => setFieldError(k, m)); $('#' + first).focus(); $('#coErr').textContent = 'Please fix the highlighted fields.'; return; }
  const btn = $('#coSubmit'), label = btn.textContent;
  S.placing = true; btn.disabled = true; btn.textContent = 'Processing payment…'; btn.setAttribute('aria-busy', 'true');
  const shipping = { name: f.coName.trim(), phone: f.coPhone.trim(), line1: f.coLine1.trim(), line2: f.coLine2.trim(), city: f.coCity.trim(), state: f.coState.trim(), pincode: f.coPin.trim() };
  const cardNum = f.coCard.replace(/[\s-]/g, '');
  const localItems = localCartLines();
  try {
    let targetOrderId = null;
    if (S.cart.items.length) {
      const { order } = await B.post('/checkout', { shipping, payment: { method: 'simulated', card_number: cardNum } });
      targetOrderId = order.id;
      S.cart = { items: [], count: 0, subtotal: 0, has_issues: false };
    }
    if (localItems.length) {
      if (!targetOrderId && cardNum === '4000000000000002') {
        throw { code: 'PAYMENT_FAILED', message: 'Your simulated card was declined. Try 4242 4242 4242 4242 for a successful payment.' };
      }
      const localOrder = {
        id: makeSimUuid(),
        created_at: new Date().toISOString(),
        status: 'paid',
        fulfillment: 'placed',
        payment_provider: 'razorpay-sim',
        payment_ref: 'pay_demo_' + Date.now().toString(36).toUpperCase(),
        total: localItems.reduce((sum, l) => sum + Number(l.price || 0), 0),
        shipping,
        items: localItems.map((l) => ({
          title: l.product.name,
          brand: l.product.brand,
          image: l.product.img,
          price: l.price,
          seller: l.product.seller || { store_name: 'Chunky Dunky', slug: '' },
          fulfillment_status: 'placed',
          deal_id: null,
        })),
      };
      saveLocalOrder(localOrder);
      S.guestCart = S.guestCart.filter((id) => !isLocalCatalogId(id));
      saveGuestCart();
      if (!targetOrderId) targetOrderId = localOrder.id;
    }
    S.justPlaced = targetOrderId;
    afterCartChange();
    refreshCatalog();
    location.hash = '#/orders/' + targetOrderId;
  } catch (e) {
    S.placing = false;
    if (e.code !== 'CART_INVALID' && e.code !== 'TOTAL_MISMATCH' && e.code !== 'EMPTY_CART' && e.code !== 'ITEM_UNAVAILABLE') refreshCart();
    if (e.code === 'CART_INVALID') {
      const names = ((e.details && e.details.items) || []).map((i) => { const p = prodOf(i.product_id); return p ? p.name : ''; }).filter(Boolean);
      S.notice = `${errMsg(e)}${names.length ? ' (' + names.join(', ') + ')' : ''} Nothing was charged.`;
      refreshCatalog(); return showCheckout();
    }
    if (e.code === 'TOTAL_MISMATCH' || e.code === 'EMPTY_CART' || e.code === 'ITEM_UNAVAILABLE') {
      S.notice = `${errMsg(e)}${e.details && e.details.total != null ? ' The new total is ' + inr(e.details.total) + '.' : ''} Nothing was charged.`;
      refreshCatalog(); return showCheckout();
    }
    if (e.code === 'VALIDATION' && Array.isArray(e.details)) {
      let any = false;
      for (const d of e.details) { const k = CO_MAP[d.path]; if (k) { setFieldError(k, d.message); any = true; } }
      $('#coErr').textContent = any ? 'Please fix the highlighted fields.' : errMsg(e);
    } else {
      $('#coErr').textContent = errMsg(e);
      if (e.code === 'ACCOUNT_SUSPENDED') fail(e);
    }
    btn.disabled = false; btn.textContent = label; btn.removeAttribute('aria-busy');
    $('#coErr').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  S.placing = false;
}

/* ==========================================================
   ORDERS
   ========================================================== */
const orderRef = (o) => '#' + String(o.id).slice(0, 8).toUpperCase();
const FULFIL = { placed: 'Placed', shipped: 'Shipped', delivered: 'Delivered' };
function trackHTML(status, label = 'Fulfilment') {
  const n = { placed: 0, shipped: 1, delivered: 2 }[status] ?? 0;
  return `<ol class="track" aria-label="${esc(label)}: ${esc(FULFIL[status] || status)}">${['Placed', 'Shipped', 'Delivered'].map((s, i) => `<li class="${i <= n ? 'done' : ''}"${i === n ? ' aria-current="step"' : ''}>${s}</li>`).join('')}</ol>`;
}
const pill = (text, cls = '') => `<span class="pill ${cls}">${esc(text)}</span>`;
const orderPills = (o) => (o.status === 'cancelled' ? pill('Cancelled', 'bad') : pill('Paid (simulated)', 'ok')) + (o.status !== 'cancelled' ? pill(FULFIL[o.fulfillment] || o.fulfillment, o.fulfillment === 'delivered' ? 'ok' : '') : '');

function orderCardHTML(o) {
  const n = o.items.length;
  return `<a class="order-card" href="#/orders/${encodeURIComponent(o.id)}" aria-label="Order ${esc(orderRef(o))}, ${esc(inr(o.total))}">
    <div class="oc-top"><div><strong>Order ${esc(orderRef(o))}</strong><small>${esc(fmtDate(o.created_at))} · ${n} item${n === 1 ? '' : 's'}</small></div><div class="oc-pills">${orderPills(o)}</div></div>
    <div class="oc-thumbs" aria-hidden="true">${o.items.slice(0, 4).map((i) => `<img src="${esc(IMG(i.image, 160))}" alt="" loading="lazy" onerror="this.onerror=null;this.src=window.__FB">`).join('')}${n > 4 ? `<span>+${n - 4}</span>` : ''}</div>
    <div class="oc-bot"><span>${esc(o.items.map((i) => i.title).slice(0, 2).join(', '))}${n > 2 ? '…' : ''}</span><strong>${inr(o.total)}</strong></div></a>`;
}
async function showOrders() {
  const seq = S.seq;
  if (!authGuard('My orders', 'Sign in to see your orders', 'Sign in to track your orders and see what has shipped.')) return;
  setTitle('My orders');
  mount(`<section class="section" style="padding-top:28px"><div class="wrap"><div class="crumbs"><button data-action="go-home">Home</button>/<span>My orders</span></div><h1 class="display page-title">My orders</h1><div id="ordersBody">${panelLoading('Loading your orders')}</div></div></section>`, 'orders');
  S.ordersPage = { page: 0, total: 0, items: [] };
  await loadOrdersPage(seq);
}
async function loadOrdersPage(seq) {
  const op = S.ordersPage, body = $('#ordersBody');
  const localOrders = op.page === 0 ? readLocalOrders() : [];
  let serverErr = null;
  try {
    const r = await B.get('/orders', { page: op.page + 1, page_size: 10 });
    if (seq !== S.seq) return;
    op.page = r.page; op.total = (r.total || 0) + localOrders.length;
    const seen = new Set(op.items.map((x) => x.id));
    for (const o of localOrders) if (!seen.has(o.id)) { seen.add(o.id); op.items.push(o); }
    for (const o of (r.items || [])) if (!seen.has(o.id)) { seen.add(o.id); op.items.push(o); }
    op.items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  } catch (e) {
    if (seq !== S.seq) return;
    if (op.items.length) return toast(errMsg(e));
    if (localOrders.length) { op.items = localOrders; op.total = localOrders.length; }
    else serverErr = e;
  }
  if (serverErr) {
    body.innerHTML = `<div class="state error" role="alert"><h2 class="display">Couldn't load your orders</h2><p>${esc(errMsg(serverErr))}</p><div class="state-btns"><button class="btn btn-dark" data-action="retry">Try again</button></div></div>`;
    return;
  }
  if (!op.items.length) { body.innerHTML = `<div class="state"><h2 class="display">No orders yet</h2><p>When you place an order it shows up here with live shipping status.</p><div class="state-btns"><button class="btn btn-dark" data-action="shop-all">Browse the archive</button></div></div>`; return; }
  body.innerHTML = `<div class="orders-list">${op.items.map(orderCardHTML).join('')}</div>${op.items.length < op.total ? `<div class="col-more"><button class="btn btn-line" data-action="orders-more">Show more orders</button></div>` : ''}`;
}

async function showOrder(id) {
  const seq = S.seq;
  if (!authGuard('Order', 'Sign in to see this order', 'Sign in with the account you ordered with.')) return;
  setTitle('Order');
  mount(`<section class="section" style="padding-top:28px"><div class="wrap">${panelLoading('Loading your order')}</div></section>`, 'order');
  if (!uuidRe.test(id)) return mount(stateHTML('Order not found', 'We couldn\'t find that order on your account.', '<a class="btn btn-dark" href="#/orders">My orders</a>'), 'order');
  let o = readLocalOrders().find((x) => x.id === id) || null;
  if (!o) {
    try { ({ order: o } = await B.get('/orders/' + id)); }
    catch (e) {
      if (seq !== S.seq) return;
      return mount(e.code === 'NOT_FOUND' ? stateHTML('Order not found', 'We couldn\'t find that order on your account.', '<a class="btn btn-dark" href="#/orders">My orders</a>') : errorState(e), 'order');
    }
  }
  if (seq !== S.seq) return;
  const ship = o.shipping || {}, placed = S.justPlaced === o.id; S.justPlaced = null;
  setTitle(`Order ${orderRef(o)}`);
  mount(`
  <section class="section" style="padding-top:28px"><div class="wrap">
    <div class="crumbs"><button data-action="go-home">Home</button>/<a href="#/orders">My orders</a>/<span>${esc(orderRef(o))}</span></div>
    ${placed ? `<div class="order-banner" role="status"><div class="success-ico">${ICON.check}</div><div><h2 class="display">Order placed</h2><p>Thank you! Your payment went through. It was simulated, so no real money moved and nothing will actually ship. The seller sees your order and updates its status below.</p></div></div>` : ''}
    <div class="order-head"><div><h1 class="display page-title">Order ${esc(orderRef(o))}</h1><p class="order-sub">Placed ${esc(fmtDateTime(o.created_at))}</p></div><div class="oc-pills">${orderPills(o)}</div></div>
    ${o.status === 'cancelled' ? '' : `<div class="order-track">${trackHTML(o.fulfillment, 'Order fulfilment')}</div>`}
    <div class="co-grid order-grid">
      <div>
        <h2 class="subhead" style="margin-top:8px">Items</h2>
        <div class="order-items">${o.items.map((it) => `
          <div class="order-item">
            <img src="${esc(IMG(it.image, 240))}" alt="" loading="lazy" onerror="this.onerror=null;this.src=window.__FB">
            <div class="oi-main"><small>${esc(it.brand || '')}</small><strong>${esc(it.title)}</strong>
              <span class="oi-by">Sold by ${it.seller ? (it.seller.slug ? `<a href="#/store/${encodeURIComponent(it.seller.slug)}">${esc(it.seller.store_name)}</a>` : esc(it.seller.store_name)) : 'Chunky Dunky'}</span>
              ${it.deal_id ? `<span class="li-tag deal">${ICON.tag}Negotiated price</span>` : ''}
              <div class="oi-status">${pill(FULFIL[it.fulfillment_status] || it.fulfillment_status, it.fulfillment_status === 'delivered' ? 'ok' : '')}${trackHTML(it.fulfillment_status, 'Item status')}</div></div>
            <strong class="oi-price">${inr(it.price)}</strong>
          </div>`).join('')}</div>
      </div>
      <aside class="co-sum">
        <h2 class="display">Summary</h2>
        <div class="tot big"><span>Total</span><span>${inr(o.total)}</span></div>
        <h3 class="mini">Delivery address</h3>
        <address>${esc(ship.name || '')}<br>${esc(ship.line1 || '')}${ship.line2 ? '<br>' + esc(ship.line2) : ''}<br>${esc(ship.city || '')}${ship.state ? ', ' + esc(ship.state) : ''} ${esc(ship.pincode || '')}${ship.phone ? '<br>' + esc(ship.phone) : ''}</address>
        <h3 class="mini">Payment</h3>
        <p>Simulated (${esc(o.payment_provider || 'simulated')})${o.payment_ref ? `<br><span class="mono">Ref ${esc(o.payment_ref)}</span>` : ''}</p>
        <p class="demo-note">Demo order: no real payment, no real shipment.</p>
      </aside>
    </div>
  </div></section>`, 'order');
  window.scrollTo(0, 0);
}

/* ==========================================================
   OFFERS (SF2 renders the inbox and the chat: window.BNL_offers)
   ========================================================== */
function showOffers(threadId) {
  if (!authGuard('My offers', 'Sign in to negotiate', 'Your offers and chats with sellers live here. Sign in to see them.', true)) return;
  setTitle('My offers');
  mount(`<section class="section" style="padding-top:28px"><div class="wrap">
    <div class="crumbs"><button data-action="go-home">Home</button>/${threadId ? '<a href="#/offers">My offers</a>/<span>Negotiation</span>' : '<span>My offers</span>'}</div>
    <div id="offersMount"></div></div></section>`, 'offers');
  const el = $('#offersMount');
  if (window.BNL_offers && typeof BNL_offers.mount === 'function') {
    let ret;
    try { ret = BNL_offers.mount(el, threadId || null); }
    catch (e) { console.error(e); el.innerHTML = `<div class="state error" role="alert"><h2 class="display">Something went wrong</h2><p>The negotiation view could not be loaded.</p></div>`; }
    S.cleanup = () => { Promise.resolve(ret).then((c) => { if (typeof c === 'function') c(); }).catch(() => {}); };
  } else {
    el.innerHTML = `<div class="state"><h2 class="display">Negotiations are coming soon</h2><p>Soon you will be able to make offers on pieces and chat with sellers right here.</p><div class="state-btns"><button class="btn btn-dark" data-action="shop-all">Browse the archive</button></div></div>`;
  }
}

/* ==========================================================
   SEARCH
   ========================================================== */
function openSearch() {
  closeDrawers(); closeMenu(); closePopup();
  $('#searchOv').hidden = false; document.body.style.overflow = 'hidden';
  const counts = new Map(); CAT.list.forEach((p) => counts.set(p.brand, (counts.get(p.brand) || 0) + 1));
  const brands = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b)).slice(0, 10);
  $('#searchChips').innerHTML = brands.map((b) => `<button class="chip" data-action="search-chip" data-q="${esc(b)}">${esc(b)}</button>`).join('');
  const inp = $('#searchInput'); inp.value = S.q || ''; renderSearch(inp.value);
  setTimeout(() => inp.focus(), 50);
}
function closeSearch() {
  const o = $('#searchOv'); if (o.hidden) return;
  o.hidden = true; if ($('#modal').hidden && !$('#cartDrawer').classList.contains('open') && !$('#wishDrawer').classList.contains('open')) document.body.style.overflow = '';
}
function renderSearch(q) {
  q = q.trim().toLowerCase();
  const box = $('#searchResults');
  if (CAT.state !== 'ready') {
    box.innerHTML = CAT.state === 'error'
      ? `<p style="padding:22px 10px;color:#55555a">We couldn't load the catalogue. <button class="reset" data-action="retry" style="text-decoration:underline;font-weight:600">Try again</button></p>`
      : '<p style="padding:22px 10px;color:#55555a" role="status">Loading the catalogue…</p>';
    return;
  }
  const matches = CAT.list.filter((p) => !q || q.split(/\s+/).every((t) => (p.brand + ' ' + p.name + ' ' + (CAT_LABEL[p.cat] || '')).toLowerCase().includes(t)));
  if (!matches.length) { box.innerHTML = `<p style="padding:22px 10px;color:#55555a" role="status">No pieces match “${esc(q)}”. Try a brand like Nike, Gucci or Rolex.</p>`; return; }
  const top = (q ? matches : CAT.list.filter((p) => p.days <= 2)).slice(0, 6);
  box.innerHTML = (q || !top.length ? '' : '<div class="eyebrow" style="padding:6px 10px 10px">Just dropped</div>')
    + top.map((p) => `<button class="sr-row" data-action="open-product" data-id="${esc(p.id)}">${img(p.img, 160, p.name)}<span><small>${esc(p.brand)} · ${esc(p.seller ? p.seller.name : '')}</small><strong>${esc(p.name)}</strong></span><span class="p">${inr(p.price)} ${window.BNL_trend ? safe(() => BNL_trend.chip(p)) : ''}</span></button>`).join('')
    + (q ? `<button class="btn btn-dark sr-all" data-action="search-all" data-q="${esc(q)}">See all ${matches.length} result${matches.length === 1 ? '' : 's'} ${ICON.arrow}</button>` : '');
}
function applySearch(q) {
  S.q = q.trim();
  closeSearch();
  Object.keys(S.f).forEach((k) => { if (k !== 'sort') S.f[k] = ''; });
  S.shown = 16;
  if (S.view !== 'home') { S.pendingScroll = 'shop'; if (location.hash === '#/' || !location.hash) renderView(); else location.hash = '#/'; return; }
  syncFilters(); renderGrid(); scrollToId('shop');
}

/* ==========================================================
   INFO MODALS
   ========================================================== */
const INFO = {
  about: ['About Chunky Dunky', '<p>Chunky Dunky (a temporary name) is a curated marketplace for pre-owned luxury and streetwear. It is part thrift store, part streetwear community and part auction house.</p><p>The idea is simple: rare pieces deserve a second life, and you should always know who you are buying from.</p><p><em>This is a demo marketplace. Products, sellers, ratings and prices are demo data, and every payment is simulated.</em></p>'],
  terms: ['Terms & Conditions', '<p>This is a demo marketplace with placeholder terms. Orders, offers, bids and payments here are simulated: no real money is taken and nothing is shipped.</p><p>Brand names are used for illustration of the concept only. Imagery is stock photography and does not depict the listed items.</p>'],
  privacy: ['Privacy Policy', '<p>If you browse as a guest, your wishlist and bag stay in your own browser (localStorage). If you create an account, your name, email, bag, wishlist, offers and demo orders are stored in this demo\'s database so they follow you between devices.</p><p>No analytics are loaded and no real payment details are collected: the card form is a simulation.</p>'],
  instagram: ['Instagram', '<p>Our Instagram page isn\'t live yet. This is a demo, and the handle will appear here once the brand is final.</p>'],
};
function openInfo(key) {
  if (key === 'contact') {
    return openModal(`<h3>Contact</h3><p>Questions about the demo or the idea? Send us a note. (Demo form: nothing is sent.)</p>
      <form id="contactForm"><label for="ctName">Name</label><input id="ctName" type="text" required><label for="ctEmail">Email</label><input id="ctEmail" type="email" required><label for="ctMsg">Message</label><textarea id="ctMsg" required></textarea>
      <button class="btn btn-dark" style="width:100%;margin-top:18px" type="submit">Send message</button></form>`);
  }
  const [t, body] = INFO[key]; openModal(`<h3>${t}</h3>${body}<button class="btn btn-dark" style="margin-top:8px" data-action="close-modal">Got it</button>`);
}

/* ==========================================================
   UI MISC
   ========================================================== */
function closeMenu() { const m = $('#mobileMenu'); m.classList.remove('open'); m.setAttribute('aria-hidden', 'true'); if ($('#modal').hidden && !anyOverlay()) document.body.style.overflow = ''; }
function toggleMenu() {
  const m = $('#mobileMenu'), o = !m.classList.contains('open');
  m.classList.toggle('open', o); m.setAttribute('aria-hidden', !o); document.body.style.overflow = o ? 'hidden' : '';
  const b = $('.burger'); if (b) b.setAttribute('aria-expanded', o);
  if (o) setTimeout(() => { const c = $('.close', m); if (c) c.focus({ preventScroll: true }); }, 80);
}
let io;
function observeReveals() {
  if (io) io.disconnect();
  io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.08, rootMargin: '0px 0px -40px 0px' });
  $$('.reveal').forEach((el) => io.observe(el));
}
function retry() {
  if (S.clientDead) return location.reload();
  const seq = S.seq;
  if (CAT.state === 'error' || CAT.state === 'idle') { CAT.state = 'idle'; return waitCatalog(seq); }
  renderView();
}

/* ---------- action handlers ---------- */
const H = {
  'skip-main': () => app.focus(),
  'go-home': () => { closeMenu(); if (location.hash === '#/' || !location.hash) { S.view === 'home' ? window.scrollTo({ top: 0, behavior: 'smooth' }) : renderView(); } else location.hash = '#/'; },
  'go-shop': () => goSection('shop'),
  'go-auction': () => goSection('auction'),
  'go-flex': () => goSection('collections'),
  'go-sellers': () => goSection('sellers'),
  'shop-all': () => { S.q = ''; Object.keys(S.f).forEach((k) => { if (k !== 'sort') S.f[k] = ''; }); S.shown = 8; setCategory(''); },
  'filter-cat': (t) => { closeMenu(); S.q = ''; setCategory(t.dataset.cat); },
  'filter-brand': (el) => { S.f.brand = el.dataset.brand; S.f.cat = ''; S.shown = 8; syncFilters(); renderGrid(); scrollToId('shop'); },
  'more-products': () => { S.shown += 8; renderGrid(); },
  'reset-filters': () => { S.shown = 8; S.q = ''; Object.keys(S.f).forEach((k) => { S.f[k] = k === 'sort' ? 'featured' : ''; }); syncFilters(); renderGrid(); },
  'clear-search': () => { S.q = ''; renderGrid(); },
  'open-product': (t) => { location.hash = '#/product/' + t.dataset.id; },
  'open-store': (t) => { location.hash = '#/store/' + t.dataset.id; },
  'pd-thumb': (t) => {
    const main = $('#pdImg img'); if (!main) return;
    main.src = IMG(t.dataset.src, 1200);
    $$('.pd-thumb').forEach((b) => { const on = b === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  },
  'tryon-open': (t) => window.BNL_tryon.open(t.dataset.id),
  'go-students': () => { closeMenu(); closeDrawers(); if (location.hash === '#/students') showStudents(); else location.hash = '#/students'; },
  'stu-cat': (t) => { S.sf.cat = t.dataset.cat; showStudents(); },
  'student-logout': studentLogout,
  'student-sell': () => toast('Listing your own items is coming soon. This demo only shows listings.'),
  'wish': (t) => toggleWish(t.dataset.id),
  'add-cart': (t) => addToCart(t.dataset.id),
  'add-deal': (t) => addToCart(t.dataset.id, t.dataset.deal),
  'cart-remove': (t) => removeFromCart(t.dataset.id),
  'cart-reprice': (t) => repriceLine(t.dataset.id),
  'open-cart': () => openDrawer('cart'),
  'open-wishlist': () => openDrawer('wish'),
  'close-drawers': closeDrawers,
  'close-drawers-shop': () => { closeDrawers(); goSection('shop'); },
  'checkout': goCheckout,
  'negotiate': (t) => {
    const p = prodOf(t.dataset.id);
    if (p && p.localCatalog) {
      return openModal(`
        <h3>Make an offer</h3>
        <p>${esc(p.brand)} ${esc(p.name)} · Listed at <strong>${inr(p.price)}</strong></p>
        <form id="localOfferForm">
          <label for="loAmt">Your offer price (INR)</label>
          <input id="loAmt" type="text" inputmode="decimal" value="${esc(Math.round(p.price * 0.9))}" required>
          <label for="loMsg">Message to ${esc(p.seller ? p.seller.name : 'seller')}</label>
          <textarea id="loMsg" placeholder="I need this at this price!">${esc('I need this at ₹' + Math.round(p.price * 0.9).toLocaleString('en-IN') + '.')}</textarea>
          <button class="btn btn-dark" type="submit" style="width:100%;margin-top:16px">Send offer ${ICON.arrow}</button>
        </form>`);
    }
    if (window.BNL_offers && typeof BNL_offers.openNegotiate === 'function') return BNL_offers.openNegotiate(t.dataset.id);
    toast('Negotiating with sellers is coming soon.');
  },
  'open-search': openSearch,
  'close-search': closeSearch,
  'search-chip': (t) => { const i = $('#searchInput'); i.value = t.dataset.q; renderSearch(i.value); i.focus(); },
  'search-all': (t) => applySearch(t.dataset.q),
  'toggle-menu': toggleMenu,
  'toggle-profile': (t, e) => {
    e.stopPropagation();
    const p = $('#profilePop'), open = p.hidden;
    p.hidden = !open; t.setAttribute('aria-expanded', open);
    if (open) updateOfferBadge();
  },
  'info': (t) => { closePopup(); openInfo(t.dataset.key); },
  'close-modal': closeModal,
  'open-auth': (t) => { closePopup(); closeMenu(); openAuth(t.dataset.tab, { email: ($('#authEmail') || {}).value }); },
  'auth-tab': (t) => openAuth(t.dataset.tab, { email: ($('#authEmail') || {}).value }),
  'sign-out': async () => { closePopup(); try { await B.auth.signOut(); toast('You are signed out.'); } catch (e) { fail(e); } },
  'become-seller': () => { closePopup(); closeMenu(); return openSellerApply(); },
  'retry': retry,
  'orders-more': () => loadOrdersPage(S.seq),
  'fill-card': (t) => { const c = $('#coCard'); if (c) { c.value = t.dataset.card; setFieldError('coCard', ''); c.focus(); } },
};

function runAction(fn, t, e) {
  let r;
  try { r = fn(t, e); } catch (err) { console.error(err); return fail(err); }
  if (r && typeof r.then === 'function') {
    const hadFocus = document.activeElement === t;
    t.setAttribute('aria-busy', 'true'); if ('disabled' in t) t.disabled = true;
    r.then(null, (err) => { console.error(err); fail(err); }).finally(() => {
      t.removeAttribute('aria-busy'); if ('disabled' in t) t.disabled = false;
      if (hadFocus && t.isConnected) t.focus({ preventScroll: true });
    });
  }
}
/* ==========================================================
   NAVBAR HOVER DROPDOWN (Category -> Brands -> Models -> Product)
   ========================================================== */
const DROP_CATS = new Set(['sneakers', 'watches', 'clothing', 'accessories']);
let dropState = { cat: '', brand: '', timer: null };

function catProducts(cat) {
  return CAT.list.filter((p) => (cat === 'clothing' ? CLOTHING.includes(p.cat) : p.cat === cat));
}
function renderNavDrop(cat, activeBrand) {
  const drop = $('#navDrop');
  if (!drop) return;
  if (CAT.state !== 'ready') {
    drop.innerHTML = '<div class="nav-drop-in"><p style="color:#55555a;font-size:13px">Loading brands…</p></div>';
    drop.hidden = false;
    loadCatalog().then(() => { if (!drop.hidden && dropState.cat === cat) renderNavDrop(cat, activeBrand); }).catch(() => {});
    return;
  }
  const items = catProducts(cat);
  const byBrand = new Map();
  for (const p of items) {
    if (!byBrand.has(p.brand)) byBrand.set(p.brand, []);
    byBrand.get(p.brand).push(p);
  }
  const brands = [...byBrand.keys()].sort((a, b) => a.localeCompare(b));
  if (!brands.length) { closeNavDrop(); return; }
  const sel = brands.includes(activeBrand) ? activeBrand : brands[0];
  dropState.cat = cat;
  dropState.brand = sel;
  const models = byBrand.get(sel) || [];
  const catName = cat === 'clothing' ? 'Clothing' : (CAT_LABEL[cat] || cat);
  drop.innerHTML = `
    <div class="nav-drop-in">
      <div class="nav-drop-brands" role="menu" aria-label="${esc(catName)} brands">
        <div class="nav-drop-head">${esc(catName)} Brands</div>
        ${brands.map((b) => `<button type="button" class="nav-brand-btn${b === sel ? ' on' : ''}" data-drop-brand="${esc(b)}"><span>${esc(b)}</span><small>${byBrand.get(b).length}</small></button>`).join('')}
      </div>
      <div>
        <div class="nav-drop-head">${esc(sel)} Models (${models.length})</div>
        <div class="nav-drop-models-grid">
          ${models.map((m) => `<a class="nav-model" href="#/product/${encodeURIComponent(m.id)}" data-action="open-product" data-id="${esc(m.id)}">
            <span class="nav-model-img">${img(m.img, 160, m.name)}</span>
            <span><strong>${esc(m.name)}</strong><small>${inr(m.price)}</small></span>
          </a>`).join('')}
        </div>
      </div>
    </div>`;
  drop.hidden = false;
  $$('.nav-links a[data-cat]').forEach((a) => a.classList.toggle('drop-open', a.dataset.cat === cat));
}
function openNavDrop(cat) {
  if (!DROP_CATS.has(cat)) return;
  clearTimeout(dropState.timer);
  const keepBrand = dropState.cat === cat ? dropState.brand : '';
  renderNavDrop(cat, keepBrand);
}
function scheduleCloseNavDrop() {
  clearTimeout(dropState.timer);
  dropState.timer = setTimeout(closeNavDrop, 140);
}
function closeNavDrop() {
  clearTimeout(dropState.timer);
  dropState.cat = '';
  dropState.brand = '';
  const drop = $('#navDrop');
  if (drop) drop.hidden = true;
  $$('.nav-links a.drop-open').forEach((a) => a.classList.remove('drop-open'));
}
const navEl = $('#nav');
if (navEl) {
  navEl.addEventListener('mouseover', (e) => {
    const link = e.target.closest('.nav-links a[data-cat]');
    if (link && DROP_CATS.has(link.dataset.cat)) { openNavDrop(link.dataset.cat); return; }
    if (e.target.closest('#navDrop')) {
      clearTimeout(dropState.timer);
      const bbtn = e.target.closest('[data-drop-brand]');
      if (bbtn && bbtn.dataset.dropBrand !== dropState.brand) renderNavDrop(dropState.cat, bbtn.dataset.dropBrand);
    }
  });
  navEl.addEventListener('mouseleave', scheduleCloseNavDrop);
  navEl.addEventListener('focusin', (e) => {
    const link = e.target.closest('.nav-links a[data-cat]');
    if (link && DROP_CATS.has(link.dataset.cat)) openNavDrop(link.dataset.cat);
    const bbtn = e.target.closest('[data-drop-brand]');
    if (bbtn && bbtn.dataset.dropBrand !== dropState.brand) renderNavDrop(dropState.cat, bbtn.dataset.dropBrand);
  });
  navEl.addEventListener('click', (e) => {
    const bbtn = e.target.closest('[data-drop-brand]');
    if (bbtn && dropState.cat) {
      const cat = dropState.cat, brand = bbtn.dataset.dropBrand;
      closeNavDrop();
      S.f.cat = cat; S.f.brand = brand; S.shown = 16;
      goSectionThen('shop', () => { syncFilters(); renderGrid(); });
      return;
    }
    if (e.target.closest('#navDrop [data-action="open-product"]')) closeNavDrop();
  });
}

document.addEventListener('click', (e) => {
  const cb = e.target.closest('[data-car]');
  if (cb) { const tr = cb.parentElement.querySelector('.car-track'); tr.scrollBy({ left: +cb.dataset.car * tr.clientWidth * 0.9, behavior: 'smooth' }); return; }
  const pop = $('#profilePop'); if (pop && !pop.hidden && !e.target.closest('.profile-wrap')) closePopup();
  const t = e.target.closest('[data-action]'); if (!t) return;
  if (t.tagName === 'A') e.preventDefault();
  if (t.disabled || t.getAttribute('aria-busy') === 'true') return;
  if (pop && !pop.hidden && t.closest('#profilePop')) { const pb = $('#profileBtn'); if (pb) pb.focus({ preventScroll: true }); closePopup(); }   // so a dialog opened from the menu hands focus back to the menu button
  closeNavDrop();
  const fn = H[t.dataset.action]; if (fn) runAction(fn, t, e);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const pop = $('#profilePop'); const popOpen = pop && !pop.hidden;
    closeModal(); closeSearch(); closeDrawers(); closeMenu(); closePopup(); closeNavDrop();
    if (popOpen) { const b = $('#profileBtn'); if (b) b.focus(); }
  }
  trapTab(e);
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.kimg[data-action],.hv[data-action],.pimg[data-action],.tt-visual[data-action],#pdImg')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('change', (e) => {
  const s = e.target.closest('[data-filter]'); if (!s) return;
  S.f[s.dataset.filter] = s.value; S.shown = 16; syncFilters(); renderGrid();
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'searchInput') renderSearch(e.target.value);
  if (e.target.id === 'coCard') { const d = e.target.value.replace(/\D/g, '').slice(0, 19); e.target.value = d.replace(/(.{4})/g, '$1 ').trim(); }
  if (e.target.id === 'coExp') { let d = e.target.value.replace(/\D/g, '').slice(0, 4); if (d.length > 2) d = d.slice(0, 2) + '/' + d.slice(2); e.target.value = d; }
  if (e.target.id === 'coCvc' || e.target.id === 'coPin') e.target.value = e.target.value.replace(/\D/g, '');
  if (e.target.closest && e.target.closest('.field') && e.target.getAttribute('aria-invalid')) setFieldError(e.target.id, '');
});
document.addEventListener('submit', (e) => {
  const id = e.target.id;
  if (id === 'searchForm') { e.preventDefault(); const q = $('#searchInput').value; q.trim() ? applySearch(q) : closeSearch(); }
  else if (id === 'studentForm') { e.preventDefault(); studentLogin(e.target); }
  else if (id === 'contactForm') { e.preventDefault(); closeModal(); toast('Thanks! This is a demo, so nothing was sent.'); }
  else if (id === 'newsletterForm') { e.preventDefault(); e.target.reset(); toast('Thanks! (demo, nothing was sent)'); }
  else if (id === 'authForm') { e.preventDefault(); submitAuth(e.target); }
  else if (id === 'localOfferForm') { e.preventDefault(); closeModal(); toast('Offer sent to the seller!'); }
  else if (id === 'sellerForm') { e.preventDefault(); submitSeller(e.target); }
  else if (id === 'checkoutForm') { e.preventDefault(); placeOrder(e.target); }
});
window.addEventListener('scroll', () => $('#nav').classList.toggle('scrolled', window.scrollY > 10), { passive: true });
window.addEventListener('hashchange', route);

/* ---------- shared with tryon.js, offers-ui.js and auction-ui.js: MERGE into window.BNL, never replace it ---------- */
Object.assign(window.BNL = window.BNL || {}, { openModal, closeModal, toast, addToCart, prodOf, esc, inr, ICON, requireLogin, refreshCart, navigate });

/* ---------- boot ---------- */
$('#footer').innerHTML = footerHTML();
S.wish = new Set(readLocalWish());
S.guestCart = readGuestCart();
renderProfile();
updateBadges();
route();
booted = true;
observeReveals();
$$('#footer .reveal').forEach((el) => io.observe(el));
loadCatalog().catch(() => { /* the views show an error state with a retry */ });
(B.ready || Promise.reject(new Error('The shared client did not load'))).then(() => {
  S.authReady = true;
  if (B.auth) { B.auth.onChange(onAuth); onAuth(B.auth.me); }
  if (S.view === 'gate' || AUTH_VIEWS.has(S.view)) renderView();
}).catch((e) => {
  console.error(e);
  S.clientDead = true; S.authReady = true;
  if (S.view === 'gate') renderView();
});
setInterval(() => { if (S.user && !document.hidden) updateOfferBadge(); }, 60000);
setInterval(() => { if (!document.hidden && CAT.state === 'ready' && Date.now() - CAT.loadedAt > 300000) refreshCatalog(); }, 60000);
})();
