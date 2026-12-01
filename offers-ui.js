/* ==========================================================
   CHUNKY DUNKY: negotiation UI (Storefront 2, tag SF2)
   Implements window.BNL_offers = { openNegotiate(productId), mount(el, threadId|null) -> cleanup(), badge() -> Promise<number> }
   (docs/API_CONTRACT.md section 7).

   Calls window.BNL.{openModal, closeModal, toast, requireLogin, refreshCart, navigate} when SF1 provides them and falls
   back to small built-ins when it does not (so this file also works on its own).
   Every value that comes from the API is escaped before it reaches innerHTML.
   Styles: extra.css, all classes start with .ofr-
   ========================================================== */
(function () {
  'use strict';

  // The shared client. Captured now: SF1 merges its helpers INTO this object, but a stale build that replaced window.BNL
  // wholesale must not take the client away from us.
  const C = window.BNL;
  const F = (C && C.fmt) || {};
  const esc = F.esc || ((s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const inr = F.inr || ((n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })));
  const dateTime = F.dateTime || ((iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''));
  const ago = F.ago || (() => '');
  const imgUrl = (ref, w) => (C && C.img ? C.img(ref, w) : ref || '');
  const clockNow = () => (C && C.clock ? C.clock.now() : Date.now());
  const me = () => (C && C.auth ? C.auth.me : null);
  const api = (method, path, body) => C.api(method, path, body);

  /* ---------- host helpers (SF1) with graceful fallbacks ---------- */
  const host = (name) => (window.BNL && typeof window.BNL[name] === 'function' ? window.BNL[name] : null);

  let fbToasts = null;
  function toast(msg) {
    const f = host('toast');
    if (f) return f(msg);
    if (!fbToasts) {
      fbToasts = document.createElement('div');
      fbToasts.className = 'ofr-fb-toasts';
      fbToasts.setAttribute('aria-live', 'polite');
      document.body.appendChild(fbToasts);
    }
    const t = document.createElement('div');
    t.className = 'ofr-fb-toast';
    t.textContent = msg;
    fbToasts.appendChild(t);
    setTimeout(() => t.remove(), 3200);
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
    const first = fbModal.querySelector('input,textarea,button.btn');
    if (first) setTimeout(() => first.focus({ preventScroll: true }), 40);
  }
  function closeModal() { const f = host('closeModal'); if (f) f(); else fbClose(); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && fbModal) fbClose(); });

  function navigate(hash) {
    const f = host('navigate');
    if (f) f(hash); else location.hash = hash;
  }
  function refreshCart() { const f = host('refreshCart'); if (f) { try { f(); } catch (_) { /* cart badge is cosmetic */ } } }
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
  function friendly(e, ctx) {
    const code = e && e.code;
    const d = (e && e.details) || {};
    ctx = ctx || {};
    switch (code) {
      case 'OFFER_TOO_LOW': return `That offer is too low. The lowest offer we can send is ${inr(d.min_amount)} (20% of the list price).`;
      case 'OFFER_ABOVE_PRICE': return `An offer can't be higher than the list price of ${inr(d.list_price)}. Add the item to your cart to pay the list price.`;
      case 'OFFER_EXISTS': return 'You already have an open negotiation on this piece.';
      case 'ITEM_UNAVAILABLE': return 'Sorry, this piece has just been sold or is no longer available.';
      case 'IN_AUCTION': return 'This piece is part of an auction, so it can only be won there. Offers are switched off while it is in an auction.';
      case 'OWN_ITEM': return "This is your own listing. You can't negotiate on your own item.";
      case 'NOT_YOUR_TURN': return "It's not your turn: wait for the other side to answer the latest offer.";
      case 'THREAD_CLOSED': return 'This negotiation is closed, so it cannot be changed any more.';
      case 'THREAD_NOT_NEGOTIABLE': return 'Auction deals have a fixed price. You can chat or pay, but not counter.';
      case 'NOT_AUCTION_DEAL': return "This isn't an auction deal.";
      case 'DEAL_EXPIRED': return 'This deal has expired, so the locked price is gone. Make a new offer to negotiate again.';
      case 'DEAL_INVALID': return "This deal can't be used for that item.";
      case 'PAYMENT_FAILED': return 'The (simulated) payment was declined. Nothing was charged. Try again with a different test card number.';
      case 'TOTAL_MISMATCH': return d.total != null ? `The price has changed to ${inr(d.total)}. Please review it and try again.` : 'The price has changed. Please review it and try again.';
      case 'VALIDATION': {
        const list = Array.isArray(d) ? d.map((x) => x && x.message).filter(Boolean) : [];
        return list.length ? 'Please check your input: ' + list.join('; ') + '.' : 'Please check your input and try again.';
      }
      case 'UNAUTHENTICATED': return 'Your session has ended. Please sign in again.';
      case 'ACCOUNT_SUSPENDED': return 'This account is suspended and cannot make offers.';
      case 'FORBIDDEN': return ctx.admin ? "Admin accounts can't negotiate or buy." : "You don't have access to do that.";
      case 'NOT_FOUND': return "We can't find that. It may have been removed, or it isn't yours to see.";
      case 'RATE_LIMITED': return "You're going a little fast. Wait a moment and try again.";
      case 'PAYLOAD_TOO_LARGE': return 'That message is too long.';
      case 'NETWORK': return 'Network problem: check your connection and try again.';
      default: return (e && e.message) || 'Something went wrong. Please try again.';
    }
  }

  /* ---------- small helpers ---------- */
  const ICON = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
  };
  const KIND = { product: 'Product', auction: 'Auction deal', flex: 'Flex quote' };
  const STATUS = { open: 'Open', accepted: 'Accepted', declined: 'Declined', expired: 'Expired', completed: 'Completed' };
  const isClosed = (s) => s === 'declined' || s === 'expired' || s === 'completed';
  const parseAmount = (s) => {
    const t = String(s == null ? '' : s).replace(/[₹,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    const n = Number(t);
    return n > 0 ? n : null;
  };
  const minOffer = (list) => (list > 0 ? Math.ceil(list * 0.2) : null);
  const pad2 = (n) => String(n).padStart(2, '0');
  const split = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    return { h: Math.floor(t / 3600), m: Math.floor((t % 3600) / 60), s: t % 60, done: t <= 0 };
  };
  const otherName = (t) => (t.my_role === 'seller' ? t.buyer.name : (t.seller.store_name || t.seller.name));
  const counterpart = (t) => {
    if (t.my_role === 'buyer') return t.seller.store_name || t.seller.name;
    if (t.my_role === 'seller') return t.buyer.name;
    return `${t.buyer.name} and ${t.seller.store_name || t.seller.name}`;
  };
  const chip = (status, kind) => {
    const label = kind === 'auction' && status === 'completed' ? 'Paid' : (STATUS[status] || status);
    return `<span class="ofr-chip st-${esc(status)}">${esc(label)}</span>`;
  };
  const thumb = (ref, w) => `<span class="ofr-thumb">${ref ? `<img src="${esc(imgUrl(ref, w || 200))}" alt="" loading="lazy" decoding="async">` : ''}</span>`;
  // a broken image must not leave an ugly icon: hide it and let the tile background show
  const watchImages = (root) => root.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.classList.add('is-broken'); }, true);

  /* ---------- modals with their own handlers (document-level delegation, keyed by a token) ---------- */
  const modals = new Map();
  let modalSeq = 0;
  const modalRoot = (token) => document.querySelector(`[data-o-modal-id="${token}"]`);
  function openOwnModal(inner, handlers, opts) {
    for (const t of [...modals.keys()]) if (!modalRoot(t)) modals.delete(t);
    const token = 'om' + (++modalSeq);
    modals.set(token, handlers || {});
    opts = opts || {};
    openModal(`<div class="ofr-modal" data-o-modal-id="${token}">${inner}</div>`, !!opts.dark, 'ofr-mc' + (opts.extra ? ' ' + opts.extra : ''));
    return { token, root: () => modalRoot(token), close() { closeModal(); modals.delete(token); } };
  }
  document.addEventListener('click', (e) => {
    const root = e.target.closest && e.target.closest('[data-o-modal-id]');
    if (!root) return;
    const h = modals.get(root.dataset.oModalId);
    const t = e.target.closest('[data-o]');
    if (h && h.click && t && root.contains(t)) h.click(t.dataset.o, t, e);
  });
  document.addEventListener('submit', (e) => {
    const root = e.target.closest && e.target.closest('[data-o-modal-id]');
    if (!root) return;
    e.preventDefault();
    const h = modals.get(root.dataset.oModalId);
    if (h && h.submit) h.submit(e.target.dataset.oForm, e.target, e);
  });
  document.addEventListener('input', (e) => {
    const root = e.target.closest && e.target.closest('[data-o-modal-id]');
    if (!root) return;
    const h = modals.get(root.dataset.oModalId);
    if (h && h.input) h.input(e.target, e);
  });

  const setBusy = (btn, on, busyText) => {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); if (busyText) btn.textContent = busyText; }
    else { btn.disabled = false; btn.removeAttribute('aria-busy'); if (btn.dataset.label != null) { btn.innerHTML = btn.dataset.label; delete btn.dataset.label; } }
  };
  const showErr = (box, msg) => { if (!box) return; box.textContent = msg || ''; box.hidden = !msg; };

  /* ==========================================================
     1. TALK TO THE SELLER (modal)
     ========================================================== */
  function suggestions(price) {
    const step = price < 5000 ? 10 : price < 20000 ? 50 : price < 100000 ? 500 : 5000;
    const min = minOffer(price);
    const seen = new Set();
    return [90, 80, 70].map((pct) => {
      let v = Math.round((price * pct) / 100 / step) * step;
      v = Math.min(price, Math.max(min, v));
      return { pct, v };
    }).filter((x) => (seen.has(x.v) ? false : seen.add(x.v)));
  }

  async function openNegotiate(productId) {
    const pid = String(productId || '');
    if (!pid) return;
    const user = await requireLogin();
    if (!user) return;
    if (user.role === 'admin') { toast("Admin accounts can't negotiate. Sign in as a customer to make an offer."); return; }

    const modal = openOwnModal(`<h3>Talk to the seller</h3><div class="ofr-loading" role="status"><span class="ofr-spin" aria-hidden="true"></span> Loading the piece…</div>`, {
      click(act, el) {
        if (act === 'close') modal.close();
        else if (act === 'open-thread') { const id = el.dataset.id; modal.close(); navigate('#/offers/' + id); }
        else if (act === 'quick') {
          const input = modal.root().querySelector('#ofrAmount');
          input.value = Number(el.dataset.v).toLocaleString('en-IN');
          showErr(modal.root().querySelector('[data-o-err]'), '');
          input.focus();
        }
      },
      submit(name, form) { if (name === 'offer') submitOffer(form); },
    });

    let data;
    try { data = await api('GET', '/products/' + encodeURIComponent(pid)); }
    catch (e) {
      const root = modal.root(); if (!root) return;
      root.innerHTML = `<h3>Talk to the seller</h3><p class="ofr-state">${esc(e.code === 'NOT_FOUND' ? "We can't find that piece. It may have been removed." : friendly(e))}</p><button class="btn btn-dark" type="button" data-o="close">Close</button>`;
      return;
    }
    const root = modal.root();
    if (!root) return; // closed while loading
    const p = data.product;
    const summary = `<div class="ofr-sum">${thumb(p.image, 160)}<div><small>${esc(p.brand)}</small><b>${esc(p.name)}</b><span>Listed at <strong>${inr(p.price)}</strong>${p.seller ? ` · ${esc(p.seller.store_name)}` : ''}</span></div></div>`;
    const stop = (msg, extra) => { root.innerHTML = `<h3>Talk to the seller</h3>${summary}<p class="ofr-state" role="status">${esc(msg)}</p>${extra || ''}<button class="btn btn-dark" type="button" data-o="close">Close</button>`; };

    if (data.my_offer && data.my_offer.thread_id) {
      stop('You already have a negotiation going on this piece. Pick up where you left off.',
        `<button class="btn btn-dark" type="button" data-o="open-thread" data-id="${esc(data.my_offer.thread_id)}" style="margin-right:8px">Open my negotiation</button>`);
      return;
    }
    if (p.status !== 'live') return stop(friendly({ code: 'ITEM_UNAVAILABLE' }));
    if (p.in_auction) return stop(friendly({ code: 'IN_AUCTION' }));
    if (p.seller_id === user.id) return stop(friendly({ code: 'OWN_ITEM' }));

    const min = minOffer(p.price);
    const sug = suggestions(p.price);
    root.innerHTML = `
      <h3>Talk to the seller</h3>
      ${summary}
      <form data-o-form="offer" novalidate>
        <div class="ofr-f">
          <label for="ofrAmount">Your offer</label>
          <div class="ofr-money"><span aria-hidden="true">₹</span><input id="ofrAmount" name="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="${esc(Math.round(p.price * 0.85).toLocaleString('en-IN'))}" aria-describedby="ofrAmountHint" required></div>
          <p class="ofr-hint" id="ofrAmountHint">Offers start at ${inr(min)} (20% of the list price) and go up to ${inr(p.price)}.</p>
          <div class="ofr-quick" role="group" aria-label="Suggested offers">${sug.map((s) => `<button type="button" class="ofr-qbtn" data-o="quick" data-v="${s.v}">${inr(s.v)} <small>${s.pct}%</small></button>`).join('')}</div>
        </div>
        <div class="ofr-f">
          <label for="ofrMsg">Message to the seller <span class="ofr-opt">optional</span></label>
          <textarea id="ofrMsg" name="message" rows="3" maxlength="2000" placeholder="Anything the seller should know?"></textarea>
        </div>
        <p class="ofr-err" role="alert" data-o-err hidden></p>
        <button class="btn btn-dark ofr-wide" type="submit">Send offer</button>
        <p class="ofr-fine">Sending an offer is free and takes no payment. If the seller accepts, the price is locked for you for 48 hours so you can add the piece to your cart. Payments in this demo are simulated.</p>
      </form>`;
    const input = root.querySelector('#ofrAmount');
    if (input) input.focus({ preventScroll: true });

    async function submitOffer(form) {
      const err = root.querySelector('[data-o-err]');
      const btn = form.querySelector('button[type=submit]');
      const amount = parseAmount(form.amount.value);
      showErr(err, '');
      form.amount.removeAttribute('aria-invalid');
      const bad = (msg) => { showErr(err, msg); form.amount.setAttribute('aria-invalid', 'true'); form.amount.focus(); };
      if (amount === null) return bad('Enter your offer as a number, for example ' + Math.round(p.price * 0.85).toLocaleString('en-IN') + '.');
      if (amount > p.price) return bad(friendly({ code: 'OFFER_ABOVE_PRICE', details: { list_price: p.price } }));
      if (amount < min) return bad(friendly({ code: 'OFFER_TOO_LOW', details: { min_amount: min } }));
      setBusy(btn, true, 'Sending…');
      try {
        const res = await api('POST', '/products/' + encodeURIComponent(pid) + '/offers', { amount, message: form.message.value.trim() || undefined });
        modal.close();
        toast('Offer sent to ' + (p.seller ? p.seller.store_name : 'the seller'));
        navigate('#/offers/' + res.thread.id);
      } catch (e) {
        setBusy(btn, false);
        if (!modalRoot(modal.token)) return;
        if (e.code === 'OFFER_EXISTS' && e.details && e.details.thread_id) {
          modal.close();
          toast('You already have a negotiation on this piece. Opening it.');
          navigate('#/offers/' + e.details.thread_id);
          return;
        }
        if (e.code === 'UNAUTHENTICATED') { modal.close(); requireLogin().then((u) => { if (u) openNegotiate(pid); }); return; }
        showErr(err, friendly(e, { admin: user.role === 'admin' }));
        if (e.code === 'OFFER_TOO_LOW' || e.code === 'OFFER_ABOVE_PRICE' || e.code === 'VALIDATION') form.amount.setAttribute('aria-invalid', 'true');
      }
    }
  }

  /* ==========================================================
     2. MOUNT: inbox or thread
     ========================================================== */
  function mount(el, threadId) {
    if (!el) return () => {};
    return threadId ? mountThread(el, String(threadId)) : mountInbox(el);
  }

  /* ---------- sign-in gate / error / skeleton shared by both views ---------- */
  const shell = (inner) => `<section class="ofr ofr-page"><div class="wrap">${inner}</div></section>`;
  const gateHTML = () => shell(`<div class="ofr-empty"><span class="eyebrow">Negotiations</span><h1 class="display">Sign in to see your offers</h1><p>Your offers, counter-offers and locked prices live here once you are signed in.</p><button class="btn btn-dark" type="button" data-o="signin">Sign in</button></div>`);
  const isMissing = (e) => !!e && (e.code === 'NOT_FOUND' || e.code === 'VALIDATION'); // a malformed id can never exist either
  const errorHTML = (e, backLink) => shell(`<div class="ofr-empty" role="alert"><span class="eyebrow">Negotiations</span><h1 class="display">${isMissing(e) ? 'Not found' : 'Could not load'}</h1><p>${esc(isMissing(e) ? "This negotiation doesn't exist, or it isn't yours to see." : friendly(e))}</p><div class="ofr-empty-act">${isMissing(e) ? '' : '<button class="btn btn-dark" type="button" data-o="retry">Try again</button>'}${backLink ? '<a class="btn btn-line" href="#/offers">All my offers</a>' : ''}</div></div>`);

  /* ==========================================================
     2a. INBOX
     ========================================================== */
  function mountInbox(el) {
    let alive = true, items = null, error = null, filter = 'all', timer = null, inflight = false, sig = '', total = 0;
    const FILTERS = [
      ['all', 'All', () => true],
      ['turn', 'Needs my reply', (t) => t.my_turn],
      ['active', 'Active', (t) => t.effective_status === 'open' || t.effective_status === 'accepted'],
      ['closed', 'Closed', (t) => isClosed(t.effective_status)],
    ];
    const unsub = C.auth && C.auth.onChange ? C.auth.onChange(() => { if (alive) { items = null; error = null; load(); } }) : null;
    const onVis = () => { if (!document.hidden && alive && items) refresh(); };
    document.addEventListener('visibilitychange', onVis);
    watchImages(el);

    el.addEventListener('click', onClick);
    async function onClick(e) {
      const t = e.target.closest('[data-o]'); if (!t || !el.contains(t)) return;
      const act = t.dataset.o;
      if (act === 'filter') { filter = t.dataset.f; draw(); const b = el.querySelector(`[data-f="${filter}"]`); if (b) b.focus(); }
      else if (act === 'retry') { items = null; error = null; load(); }
      else if (act === 'signin') { const u = await requireLogin(); if (u && alive) load(); }
    }

    function rowHTML(t) {
      const eff = t.effective_status;
      const who = counterpart(t);
      let label = 'Latest offer', amount = t.last_offer_amount;
      if (t.kind === 'auction') { label = eff === 'completed' ? 'Paid' : 'Winning bid'; amount = t.agreed_price != null ? t.agreed_price : t.last_offer_amount; }
      else if (eff === 'accepted' || (eff === 'completed' && t.agreed_price != null)) { label = eff === 'completed' ? 'Bought at' : 'Agreed price'; amount = t.agreed_price; }
      else if (isClosed(eff)) label = 'Last offer';
      else if (t.last_offer_by) label = t.last_offer_by === (me() && me().id) ? 'Your offer' : 'Their offer';
      const payDue = t.kind === 'auction' && t.my_role === 'buyer' && (eff === 'open' || eff === 'accepted');
      const turn = t.my_turn
        ? '<span class="ofr-chip turn"><i aria-hidden="true"></i>Your turn</span>'
        : payDue ? '<span class="ofr-chip turn"><i aria-hidden="true"></i>Payment due</span>' : '';
      const note = eff === 'accepted' && t.kind === 'product' && t.expires_at ? `Price locked until ${esc(dateTime(t.expires_at))}` : `Updated ${esc(ago(t.last_message_at))}`;
      const title = [t.subject.brand, t.subject.title].filter(Boolean).join(' · ');
      return `<li><a class="ofr-row${t.my_turn || payDue ? ' is-turn' : ''}" href="#/offers/${esc(t.id)}">
        ${thumb(t.subject.image, 200)}
        <span class="ofr-main">
          <span class="ofr-meta"><span class="ofr-kind">${esc(KIND[t.kind] || t.kind)}</span>${chip(eff, t.kind)}${turn}</span>
          <strong class="ofr-title">${esc(title || 'Item')}</strong>
          <span class="ofr-with">${t.my_role === 'seller' ? 'Buyer' : t.my_role === 'buyer' ? 'Seller' : 'Between'}: ${esc(who)} · ${note}</span>
        </span>
        <span class="ofr-amt"><small>${esc(label)}</small><b>${amount != null ? inr(amount) : '—'}</b>${t.list_price != null && t.kind === 'product' ? `<s>${inr(t.list_price)}</s>` : ''}</span>
      </a></li>`;
    }

    function draw() {
      if (!alive) return;
      if (!me()) { el.innerHTML = gateHTML(); return; }
      if (error && !items) { el.innerHTML = errorHTML(error, false); return; }
      const head = `<header class="ofr-head"><span class="eyebrow">Negotiations</span><h1 class="display">My offers</h1><p>Offers you have made, and offers made to you. When a price is agreed it is locked for 48 hours. Payments in this demo are simulated.</p></header>`;
      let body;
      if (!items) {
        body = `<ul class="ofr-list" aria-busy="true" aria-label="Loading negotiations">${'<li><div class="ofr-row ofr-skel" aria-hidden="true"><span class="ofr-thumb"></span><span class="ofr-main"><span class="sk sk1"></span><span class="sk sk2"></span><span class="sk sk3"></span></span></div></li>'.repeat(3)}</ul>`;
        el.innerHTML = shell(head + body);
        return;
      }
      const fdef = FILTERS.find((f) => f[0] === filter) || FILTERS[0];
      const shown = items.filter(fdef[2]);
      const tabs = FILTERS.map(([key, label, fn]) => {
        const n = items.filter(fn).length;
        return `<button type="button" class="ofr-tab" data-o="filter" data-f="${key}" aria-pressed="${key === filter}">${esc(label)} <b>${n}</b></button>`;
      }).join('');
      if (shown.length) body = `<ul class="ofr-list">${shown.map(rowHTML).join('')}</ul>`;
      else {
        const msg = items.length === 0
          ? ['No negotiations yet', 'Find a piece you love and tap “Talk to the seller” to make your first offer.']
          : filter === 'turn' ? ['Nothing needs your reply', 'You are all caught up. We will highlight a conversation here when it is your turn.']
            : filter === 'active' ? ['No active negotiations', 'Open and accepted deals show up here.']
              : ['No closed negotiations', 'Declined, expired and completed deals show up here.'];
        body = `<div class="ofr-empty"><h2 class="display">${esc(msg[0])}</h2><p>${esc(msg[1])}</p>${items.length === 0 ? '<a class="btn btn-dark" href="#/">Browse the collection</a>' : ''}</div>`;
      }
      const more = items.length < total ? `<p class="ofr-fine">Showing the ${items.length} most recent of ${total} negotiations.</p>` : '';
      const focused = document.activeElement && el.contains(document.activeElement) ? document.activeElement.getAttribute('data-f') : null;
      el.innerHTML = shell(`${head}<div class="ofr-tabs" role="group" aria-label="Filter negotiations">${tabs}</div><div aria-live="polite">${body}</div>${more}`);
      if (focused) { const b = el.querySelector(`[data-f="${focused}"]`); if (b) b.focus(); }
    }

    async function fetchAll() {
      const out = [];
      let page = 1, t = 0;
      do {
        const r = await api('GET', '/offers', { page, page_size: 100 });
        t = r.total;
        out.push(...r.items);
        page++;
      } while (out.length < t && page <= 5);
      return { items: out, total: t };
    }
    async function load() {
      if (!alive) return;
      draw();
      try { await C.ready; } catch (_) { /* handled below by the API error */ }
      if (!alive) return;
      if (!me()) { draw(); return; }
      await refresh(true);
      schedule();
    }
    async function refresh(first) {
      if (inflight || !alive) return;
      inflight = true;
      try {
        const r = await fetchAll();
        if (!alive) return;
        const s = JSON.stringify(r.items.map((t) => [t.id, t.effective_status, t.last_message_at, t.my_turn, t.last_offer_amount]));
        const changed = s !== sig || items === null;
        sig = s; items = r.items; total = r.total; error = null;
        if (changed) draw();
      } catch (e) {
        if (!alive) return;
        if (first || !items) { error = e; items = items || null; draw(); }
      } finally { inflight = false; }
    }
    function schedule() {
      clearTimeout(timer);
      if (!alive) return;
      timer = setTimeout(async () => {
        if (!document.hidden) await refresh();
        schedule();
      }, 8000);
    }
    load();
    return function cleanup() {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
      el.removeEventListener('click', onClick);
      if (unsub) unsub();
      modals.clear();
    };
  }

  /* ==========================================================
     2b. THREAD
     ========================================================== */
  function mountThread(el, threadId) {
    let alive = true, thread = null, lastSeq = 0, built = false, busy = false, fails = 0, lastFull = 0;
    let pollTimer = null, cdTimer = null, expiredFetched = false, paidOrder = null, cartAdded = false;
    const msgs = new Map();
    const rendered = new Set();
    let log = null;
    const unsub = C.auth && C.auth.onChange ? C.auth.onChange(() => { if (alive) { built = false; thread = null; start(); } }) : null;
    const part = (n) => el.querySelector(`[data-part="${n}"]`);
    const cache = {};
    // only touch the DOM when the markup really changed: keeps focus, the countdown digits and text selection intact
    const setPart = (n, html) => { const box = part(n); if (box && cache[n] !== html) { cache[n] = html; box.innerHTML = html; return true; } return false; };
    watchImages(el);

    el.addEventListener('click', onClick);
    el.addEventListener('submit', onSubmit);
    el.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVis);

    /* ----- data ----- */
    function addMsgs(list) {
      const fresh = [];
      for (const m of list || []) {
        if (!msgs.has(m.seq)) { msgs.set(m.seq, m); fresh.push(m); }
        if (m.seq > lastSeq) lastSeq = m.seq;
      }
      return fresh;
    }
    // GET /offers/:id reads the thread row and the messages in two queries, so right after a status change it can return the new
    // system message together with the OLD thread row. Messages carry the truth about time: when the newest message is newer than
    // the thread's last_message_at, the thread copy is stale and we fetch it again shortly (a few tries at most).
    let staleTries = 0, staleTimer = null;
    function apply(d) {
      thread = d.thread;
      lastFull = Date.now();
      addMsgs(d.messages);
      if (built) renderAll();
      const newest = Math.max(0, ...[...msgs.values()].map((m) => Date.parse(m.created_at) || 0));
      const stale = thread.last_message_at && newest > Date.parse(thread.last_message_at) + 50;
      if (stale && staleTries < 4 && alive) { staleTries++; clearTimeout(staleTimer); staleTimer = setTimeout(() => { staleTimer = null; if (alive) refreshThread(); }, 600 * staleTries); }
      else if (!stale) staleTries = 0;
    }

    async function start() {
      if (!alive) return;
      el.innerHTML = shell(`<div class="ofr-loading" role="status"><span class="ofr-spin" aria-hidden="true"></span> Loading the conversation…</div>`);
      try { await C.ready; } catch (_) { /* surfaced by the call below */ }
      if (!alive) return;
      if (!me()) { el.innerHTML = gateHTML(); return; }
      try {
        const d = await api('GET', '/offers/' + encodeURIComponent(threadId));
        if (!alive) return;
        msgs.clear(); rendered.clear(); lastSeq = 0;
        thread = d.thread; addMsgs(d.messages); lastFull = Date.now();
        build();
        renderAll();
        startTimers();
      } catch (e) {
        if (!alive) return;
        el.innerHTML = errorHTML(e, true);
      }
    }

    async function refreshThread() {
      try {
        const d = await api('GET', '/offers/' + encodeURIComponent(threadId));
        if (alive) apply(d);
      } catch (e) {
        if (alive && (e.code === 'NOT_FOUND' || e.code === 'UNAUTHENTICATED')) { stopTimers(); el.innerHTML = errorHTML(e, true); }
      }
    }

    /* ----- polling every 3 s with after_seq; paused while the tab is hidden ----- */
    function startTimers() {
      stopTimers();
      schedulePoll();
      cdTimer = setInterval(tickCountdown, 1000);
    }
    function stopTimers() { clearTimeout(pollTimer); pollTimer = null; clearInterval(cdTimer); cdTimer = null; clearTimeout(staleTimer); staleTimer = null; }
    function schedulePoll(ms) {
      clearTimeout(pollTimer);
      pollTimer = null;
      if (!alive) return;
      pollTimer = setTimeout(poll, ms || 3000);
    }
    async function poll() {
      pollTimer = null;
      if (!alive) return;
      // paused while the tab is hidden: no request is made, the timer just keeps checking (visibilitychange resumes at once)
      if (document.hidden) { schedulePoll(); return; }
      try {
        const r = await api('GET', `/offers/${encodeURIComponent(threadId)}/messages`, { after_seq: lastSeq });
        if (!alive) return;
        setNet(true);
        fails = 0;
        const fresh = addMsgs(r.items);
        if (fresh.length) { await refreshThread(); if (alive) announce(fresh); }
        else if (Date.now() - lastFull > 10000) await refreshThread(); // slow safety net (turn / status / expiry)
      } catch (e) {
        if (!alive) return;
        if (e.code === 'NOT_FOUND' || e.code === 'UNAUTHENTICATED') { stopTimers(); el.innerHTML = errorHTML(e, true); return; }
        fails++;
        if (fails >= 2) setNet(false);
      }
      schedulePoll();
    }
    function onVis() {
      if (!alive || !built) return;
      if (!document.hidden) { schedulePoll(200); tickCountdown(); }
    }
    function setNet(ok) { const n = part('net'); if (n) n.hidden = ok; }
    function announce(fresh) {
      const theirs = fresh.filter((m) => !m.mine && m.kind !== 'system');
      if (theirs.length && document.hidden === false) { const n = part('live'); if (n) n.textContent = `New message from ${otherName(thread)}`; }
    }

    /* ----- countdown for an accepted product deal ----- */
    function tickCountdown() {
      if (!alive || !thread) return;
      const box = part('deal'); if (!box) return;
      const cd = box.querySelector('[data-cd]'); if (!cd || !thread.expires_at) return;
      const left = Date.parse(thread.expires_at) - clockNow();
      const p = split(left);
      cd.querySelector('[data-u="h"]').textContent = pad2(p.h);
      cd.querySelector('[data-u="m"]').textContent = pad2(p.m);
      cd.querySelector('[data-u="s"]').textContent = pad2(p.s);
      cd.setAttribute('aria-label', `${p.h} hours ${p.m} minutes ${p.s} seconds left`);
      if (p.done && !expiredFetched) { expiredFetched = true; refreshThread(); }
    }

    /* ----- skeleton (built once, so the composer keeps its text) ----- */
    function build() {
      built = true;
      for (const k of Object.keys(cache)) delete cache[k];
      const id = threadId.slice(0, 8);
      el.innerHTML = shell(`
        <a class="ofr-back" href="#/offers">${ICON.back}<span>All offers</span></a>
        <div class="ofr-thread">
          <aside class="ofr-side" aria-label="Item and deal">
            <div data-part="head"></div>
            <div data-part="deal"></div>
          </aside>
          <div class="ofr-chat">
            <div class="ofr-logwrap">
              <div class="ofr-log" data-part="log" role="log" aria-live="polite" aria-label="Conversation" tabindex="0"></div>
              <button type="button" class="ofr-jump" data-o="jump" hidden>${ICON.down}<span>New messages</span></button>
            </div>
            <p class="ofr-net" data-part="net" role="status" hidden>Connection lost. Trying again…</p>
            <p class="ofr-sr" data-part="live" role="status" aria-live="polite"></p>
            <div class="ofr-compose" data-part="compose">
              <div class="ofr-act" data-part="actions" hidden>
                <div class="ofr-act-row">
                  <button class="btn btn-dark btn-sm" type="button" data-o="accept" data-part="accept">Accept</button>
                  <div class="ofr-counter">
                    <label for="ofrCounter${id}">Counter-offer</label>
                    <div class="ofr-money sm"><span aria-hidden="true">₹</span><input id="ofrCounter${id}" data-part="counterAmt" type="text" inputmode="decimal" autocomplete="off" placeholder="Amount" aria-describedby="ofrHint${id}"></div>
                    <button class="btn btn-line btn-sm" type="button" data-o="counter" data-part="counter">Counter</button>
                  </div>
                  <button class="btn btn-line btn-sm" type="button" data-o="decline" data-part="decline">Decline</button>
                </div>
                <p class="ofr-hint" id="ofrHint${id}" data-part="hint"></p>
              </div>
              <form class="ofr-msgform" data-o-form="send" data-part="msgform" novalidate>
                <label class="ofr-lbl" for="ofrMsg${id}">Message</label>
                <div class="ofr-sendrow">
                  <textarea id="ofrMsg${id}" data-part="msg" rows="2" maxlength="2000" placeholder="Write a message…"></textarea>
                  <button class="btn btn-dark btn-sm" type="submit" data-part="send">Send</button>
                </div>
              </form>
              <p class="ofr-err" role="alert" data-part="err" hidden></p>
              <p class="ofr-fine" data-part="note"></p>
            </div>
          </div>
        </div>`);
      log = part('log');
      log.addEventListener('scroll', () => { if (nearBottom()) { const j = part('jump'); if (j) j.hidden = true; } }, { passive: true });
    }
    const nearBottom = () => !log || log.scrollHeight - log.scrollTop - log.clientHeight < 140;

    function renderAll() {
      if (!alive || !built || !thread) return;
      renderHead();
      renderDeal();
      renderLog();
      renderCompose();
      tickCountdown();
    }

    /* ----- header: item, prices ----- */
    function renderHead() {
      const t = thread, eff = t.effective_status;
      const title = [t.subject.brand, t.subject.title].filter(Boolean).join(' · ') || 'Item';
      const link = t.kind === 'product' && t.subject.id ? `#/product/${esc(t.subject.id)}` : '';
      const mine = me() && me().id;
      const lastBy = t.last_offer_by ? (t.last_offer_by === mine ? 'by you' : `by ${esc(t.last_offer_by === t.buyer.id ? t.buyer.name : (t.seller.store_name || t.seller.name))}`) : '';
      const rows = [];
      if (t.kind === 'product') rows.push(['List price', inr(t.list_price)]);
      if (t.kind === 'auction') rows.push(['Winning bid', inr(t.list_price != null ? t.list_price : t.agreed_price)]);
      if (t.kind !== 'auction' && t.last_offer_amount != null) rows.push([isClosed(eff) || eff === 'accepted' ? 'Last offer' : 'Latest offer', `${inr(t.last_offer_amount)}${lastBy ? ` <small>${lastBy}</small>` : ''}`]);
      rows.push(['Agreed price', t.agreed_price != null ? `<strong>${inr(t.agreed_price)}</strong>` : '<span class="ofr-none">Not agreed yet</span>']);
      setPart('head', `
        <div class="ofr-item">
          ${link ? `<a class="ofr-item-img" href="${link}" aria-label="View ${esc(title)}">${thumb(t.subject.image, 300)}</a>` : `<span class="ofr-item-img">${thumb(t.subject.image, 300)}</span>`}
          <div class="ofr-item-txt">
            <div class="ofr-meta"><span class="ofr-kind">${esc(KIND[t.kind] || t.kind)}</span>${chip(eff, t.kind)}</div>
            <h1 class="ofr-h">${esc(title)}</h1>
            <p class="ofr-with">${t.my_role === 'seller' ? 'Buyer' : t.my_role === 'buyer' ? 'Seller' : 'Between'}: <strong>${esc(counterpart(t))}</strong>${link ? ` · <a href="${link}">View item</a>` : ''}</p>
          </div>
        </div>
        <dl class="ofr-prices">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`);
    }

    /* ----- deal panel: locked price + countdown + add to cart, or pay for a lot ----- */
    function renderDeal() {
      const t = thread, eff = t.effective_status, box = part('deal');
      const price = t.agreed_price;
      const buyer = t.my_role === 'buyer';
      let html = '';
      if (t.kind === 'product' && eff === 'accepted') {
        const exp = t.expires_at ? dateTime(t.expires_at) : '';
        html = `<div class="ofr-deal"><span class="eyebrow">${ICON.lock} Price locked</span><p class="ofr-deal-price">${inr(price)}</p>
          <div class="ofr-cd" data-cd role="timer" aria-live="off"><div><b data-u="h">00</b><span>hrs</span></div><div><b data-u="m">00</b><span>min</span></div><div><b data-u="s">00</b><span>sec</span></div></div>
          <p class="ofr-fine">${buyer ? `Locked for you until ${esc(exp)}. After that it goes back to the list price.` : `Locked for the buyer until ${esc(exp)}. They can add the piece to their cart at this price.`}</p>
          ${buyer ? `<button class="btn btn-dark ofr-wide" type="button" data-o="addcart" data-part="addcart">${cartAdded ? 'Added: add again' : `Add to cart at ${inr(price)}`}</button>${cartAdded ? `<p class="ofr-ok" role="status">${ICON.check} In your cart at ${inr(price)}. Open your bag to check out.</p>` : ''}<p class="ofr-err" role="alert" data-part="dealerr" hidden></p>` : ''}
          <button class="ofr-link" type="button" data-o="decline" data-withdraw="1">${buyer ? 'Withdraw from this deal' : 'Cancel this deal'}</button></div>`;
      } else if (t.kind === 'product' && eff === 'expired') {
        html = `<div class="ofr-deal is-off"><span class="eyebrow">Deal expired</span><p>The 48 hour price lock ran out${price != null ? ` (it was ${inr(price)})` : ''}. ${buyer ? 'You can make a fresh offer from the product page.' : ''}</p>${buyer && t.subject.id ? `<a class="btn btn-dark ofr-wide" href="#/product/${esc(t.subject.id)}">Back to the product</a>` : ''}</div>`;
      } else if (t.kind === 'auction' && (eff === 'open' || eff === 'accepted')) {
        html = buyer
          ? `<div class="ofr-deal"><span class="eyebrow">You won this lot</span><p class="ofr-deal-price">${inr(price)}</p><p class="ofr-fine">Chat with the Chunky Dunky team if you have questions, then pay to complete your purchase. Payments in this demo are simulated.</p><button class="btn btn-dark ofr-wide" type="button" data-o="pay" data-part="pay">Pay for this lot</button></div>`
          : `<div class="ofr-deal"><span class="eyebrow">Auction deal</span><p>Waiting for the winner to pay ${inr(price)}.</p></div>`;
      } else if (eff === 'completed') {
        html = `<div class="ofr-deal is-done"><span class="eyebrow">${ICON.check} ${t.kind === 'auction' ? 'Paid' : 'Completed'}</span><p>${price != null ? `${inr(price)} · ` : ''}${paidOrder ? 'Your order has been placed.' : 'This deal is complete.'}</p>${buyer ? `<a class="btn btn-line ofr-wide" href="#/orders${paidOrder ? '/' + esc(paidOrder) : ''}">View my order${paidOrder ? '' : 's'}</a>` : ''}</div>`;
      } else if (t.kind === 'flex' && eff === 'accepted') {
        html = `<div class="ofr-deal"><span class="eyebrow">${ICON.check} Quote accepted</span><p class="ofr-deal-price">${inr(price)}</p><p class="ofr-fine">The price is agreed. Use the chat to arrange the next steps. Nothing is charged here.</p><button class="ofr-link" type="button" data-o="decline" data-withdraw="1">Close this deal</button></div>`;
      } else if (eff === 'declined') {
        html = `<div class="ofr-deal is-off"><span class="eyebrow">Closed</span><p>This negotiation was declined or withdrawn. ${t.kind === 'product' && buyer && t.subject.id ? 'You can start a new one from the product page.' : ''}</p>${t.kind === 'product' && buyer && t.subject.id ? `<a class="btn btn-line ofr-wide" href="#/product/${esc(t.subject.id)}">Back to the product</a>` : ''}</div>`;
      }
      const prevErr = box.querySelector('[data-part="dealerr"]');
      const keepErr = prevErr && !prevErr.hidden ? prevErr.textContent : '';
      if (setPart('deal', html) && keepErr) { const n = box.querySelector('[data-part="dealerr"]'); if (n) showErr(n, keepErr); }
    }

    /* ----- transcript ----- */
    function msgHTML(m) {
      const t = thread;
      const side = t.my_role ? (m.mine ? 'me' : 'them') : (m.sender_role === 'buyer' ? 'them' : 'me');
      const when = `<time datetime="${esc(m.created_at)}">${esc(dateTime(m.created_at))}</time>`;
      if (m.kind === 'system') {
        return `<div class="ofr-sys" data-seq="${m.seq}"><span>${esc(m.body)}</span>${when}</div>`;
      }
      const who = m.mine ? 'You' : m.sender_role === 'buyer' ? t.buyer.name : m.sender_role === 'seller' ? (t.seller.store_name || t.seller.name) : 'Chunky Dunky';
      if (m.kind === 'offer' || m.kind === 'counter') {
        return `<div class="ofr-msg ${side}" data-seq="${m.seq}"><span class="ofr-who">${esc(who)}</span><div class="ofr-offer" data-offer><span class="ofr-offer-k">${m.kind === 'offer' ? 'Offer' : 'Counter-offer'}</span><b>${inr(m.amount)}</b>${m.body ? `<p>${esc(m.body)}</p>` : ''}</div>${when}</div>`;
      }
      return `<div class="ofr-msg ${side}" data-seq="${m.seq}"><span class="ofr-who">${esc(who)}</span><div class="ofr-bub"><p>${esc(m.body)}</p></div>${when}</div>`;
    }
    function renderLog() {
      const wasNear = nearBottom();
      const all = [...msgs.values()].sort((a, b) => a.seq - b.seq);
      const fresh = all.filter((m) => !rendered.has(m.seq));
      if (!all.length) { log.innerHTML = '<p class="ofr-nomsg">No messages yet.</p>'; return; }
      const empty = log.querySelector('.ofr-nomsg'); if (empty) empty.remove();
      if (fresh.length) {
        log.insertAdjacentHTML('beforeend', fresh.map(msgHTML).join(''));
        fresh.forEach((m) => rendered.add(m.seq));
        const mineNew = fresh.some((m) => m.mine);
        if (wasNear || mineNew || fresh.length === all.length) log.scrollTop = log.scrollHeight;
        else { const j = part('jump'); if (j) j.hidden = false; }
      }
      // tag the latest offer card while the negotiation is open
      log.querySelectorAll('.ofr-offer.is-latest').forEach((n) => { n.classList.remove('is-latest'); const tag = n.querySelector('.ofr-latest'); if (tag) tag.remove(); });
      if (thread.effective_status === 'open') {
        const cards = log.querySelectorAll('[data-offer]');
        const last = cards[cards.length - 1];
        if (last) { last.classList.add('is-latest'); last.insertAdjacentHTML('afterbegin', '<span class="ofr-latest">Latest</span>'); }
      }
    }

    /* ----- composer: toggled in place so typed text is never lost ----- */
    function renderCompose() {
      const t = thread, eff = t.effective_status, role = t.my_role;
      const actions = part('actions'), form = part('msgform'), note = part('note'), hint = part('hint');
      const canChat = !!role && (eff === 'open' || eff === 'accepted' || eff === 'completed');
      form.hidden = !role;
      part('msg').disabled = !canChat || busy;
      part('send').disabled = !canChat || busy;
      part('msg').placeholder = canChat ? 'Write a message…' : 'This negotiation is closed';

      const negotiable = !!role && t.kind !== 'auction' && eff === 'open';
      actions.hidden = !negotiable;
      if (negotiable) {
        const turn = t.my_turn && !busy;
        const acc = part('accept'), ctr = part('counter'), dec = part('decline'), amt = part('counterAmt');
        acc.textContent = `Accept at ${inr(t.last_offer_amount)}`;
        acc.disabled = !turn; ctr.disabled = !turn; dec.disabled = !turn; amt.disabled = !turn;
        const who = esc(otherName(t));
        if (t.my_turn) {
          const lo = t.kind === 'product' ? minOffer(t.list_price) : null;
          hint.innerHTML = `${who} offered <strong>${inr(t.last_offer_amount)}</strong>. Accept it, counter${lo ? ` with an amount between ${inr(lo)} and ${inr(t.list_price)}` : ''}, or decline.`;
        } else {
          hint.innerHTML = `Waiting for ${who} to answer your ${inr(t.last_offer_amount)} offer. These buttons unlock when it is your turn. <button class="ofr-link" type="button" data-o="decline" data-withdraw="1">Withdraw my offer</button>`;
        }
      }
      if (!role) note.textContent = 'You are viewing this negotiation as an administrator (read only).';
      else if (eff === 'declined' || eff === 'expired') note.textContent = 'This negotiation is closed. Start a new one from the item page if you still want it.';
      else if (t.kind === 'auction' && (eff === 'open' || eff === 'accepted')) note.textContent = 'Auction deals have a fixed price: you can chat with the Chunky Dunky team, or pay.';
      else note.textContent = '';
    }

    /* ----- actions ----- */
    const errBox = () => part('err');
    function setBusyAll(on) {
      busy = on;
      if (thread) renderCompose();
    }
    async function write(fn, okMsg) {
      if (busy) return false;
      setBusyAll(true);
      showErr(errBox(), '');
      try {
        const d = await fn();
        if (!alive) return true;
        busy = false;
        apply(d);
        if (okMsg) toast(okMsg);
        schedulePoll(1500);
        return true;
      } catch (e) {
        if (!alive) return false;
        busy = false;
        renderCompose();
        showErr(errBox(), friendly(e));
        if (['NOT_YOUR_TURN', 'THREAD_CLOSED', 'DEAL_EXPIRED', 'ITEM_UNAVAILABLE'].includes(e.code)) refreshThread();
        return false;
      }
    }
    async function send() {
      const ta = part('msg'); const body = ta.value.trim();
      if (!body) { ta.focus(); return; }
      const ok = await write(() => api('POST', `/offers/${encodeURIComponent(threadId)}/messages`, { body }));
      if (ok) { ta.value = ''; ta.focus(); }
    }
    async function accept() {
      const amt = thread.last_offer_amount;
      await write(() => api('POST', `/offers/${encodeURIComponent(threadId)}/accept`), `Accepted at ${inr(amt)}`);
    }
    async function counter() {
      const input = part('counterAmt');
      const amount = parseAmount(input.value);
      const t = thread;
      const bad = (m) => { showErr(errBox(), m); input.setAttribute('aria-invalid', 'true'); input.focus(); };
      input.removeAttribute('aria-invalid');
      if (amount === null) return bad('Enter your counter-offer as a number.');
      if (t.kind === 'product') {
        const lo = minOffer(t.list_price);
        if (amount > t.list_price) return bad(friendly({ code: 'OFFER_ABOVE_PRICE', details: { list_price: t.list_price } }));
        if (lo && amount < lo) return bad(friendly({ code: 'OFFER_TOO_LOW', details: { min_amount: lo } }));
      }
      if (amount === t.last_offer_amount) return bad('That is the same amount as the current offer: use Accept instead.');
      const ok = await write(() => api('POST', `/offers/${encodeURIComponent(threadId)}/counter`, { amount }), `Counter-offer of ${inr(amount)} sent`);
      if (ok) input.value = '';
    }
    function askDecline(withdraw) {
      const t = thread;
      const title = withdraw ? (t.effective_status === 'accepted' ? 'Close this deal?' : 'Withdraw your offer?') : 'Decline this offer?';
      const text = t.effective_status === 'accepted'
        ? 'The negotiation will be closed for both of you' + (t.kind === 'product' ? ' and the locked price will no longer be available' : '') + '.'
        : withdraw ? 'The negotiation will be closed and the other side is told.' : `You are declining ${inr(t.last_offer_amount)}. The negotiation will be closed and the other side is told.`;
      const m = openOwnModal(`<h3>${esc(title)}</h3><p class="ofr-state">${esc(text)}</p>
        <form data-o-form="decline" novalidate><div class="ofr-f"><label for="ofrWhy">Reason <span class="ofr-opt">optional</span></label><textarea id="ofrWhy" rows="3" maxlength="2000" placeholder="Tell them why (optional)"></textarea></div>
        <div class="ofr-btns"><button class="btn btn-line" type="button" data-o="close">Keep it open</button><button class="btn btn-dark" type="submit">${withdraw ? 'Yes, close it' : 'Yes, decline'}</button></div></form>`, {
        click(act) { if (act === 'close') m.close(); },
        async submit(name, form) {
          if (name !== 'decline') return;
          const body = form.querySelector('textarea').value.trim();
          const btn = form.querySelector('button[type=submit]');
          setBusy(btn, true, 'Closing…');
          m.close();
          await write(() => api('POST', `/offers/${encodeURIComponent(threadId)}/decline`, body ? { body } : {}), 'Negotiation closed');
        },
      });
    }
    async function addToCart() {
      const t = thread, btn = part('addcart'), err = part('dealerr');
      showErr(err, '');
      setBusy(btn, true, 'Adding…');
      try {
        await api('POST', '/cart', { product_id: t.subject.id, deal_id: t.id });
        if (!alive) return;
        cartAdded = true;
        refreshCart();
        toast(`Added to cart at ${inr(t.agreed_price)}`);
        renderDeal();
      } catch (e) {
        if (!alive) return;
        setBusy(btn, false);
        showErr(part('dealerr'), friendly(e));
        if (e.code === 'DEAL_EXPIRED' || e.code === 'ITEM_UNAVAILABLE' || e.code === 'DEAL_INVALID') refreshThread();
      }
    }

    /* ----- pay for an auction lot (simulated) ----- */
    function openPay() {
      const t = thread, price = t.agreed_price, profile = me() || {};
      const f = (id, label, attrs, hint) => `<div class="ofr-f"><label for="${id}">${label}</label><input id="${id}" ${attrs}><small class="ofr-ferr" id="${id}-e" hidden></small>${hint || ''}</div>`;
      const m = openOwnModal(`
        <h3>Pay for this lot</h3>
        <p class="ofr-state">Simulated payment: no real money moves in this demo.</p>
        <div class="ofr-sum">${thumb(t.subject.image, 160)}<div><small>${esc(t.subject.brand || '')}</small><b>${esc(t.subject.title || 'Lot')}</b><span>Winning bid</span></div><strong>${inr(price)}</strong></div>
        <form data-o-form="pay" novalidate>
          <fieldset class="ofr-fs"><legend>Shipping address</legend>
            ${f('payName', 'Full name', `name="name" type="text" autocomplete="name" maxlength="80" required value="${esc(profile.name || '')}"`)}
            ${f('payPhone', 'Phone', 'name="phone" type="tel" autocomplete="tel" maxlength="20" required placeholder="+91 98765 43210"')}
            ${f('payL1', 'Address line 1', 'name="line1" type="text" autocomplete="address-line1" maxlength="200" required')}
            ${f('payL2', 'Address line 2 <span class="ofr-opt">optional</span>', 'name="line2" type="text" autocomplete="address-line2" maxlength="200"')}
            <div class="ofr-grid2">
              ${f('payCity', 'City', 'name="city" type="text" autocomplete="address-level2" maxlength="80" required')}
              ${f('payState', 'State', 'name="state" type="text" autocomplete="address-level1" maxlength="80" required')}
            </div>
            ${f('payPin', 'Pincode', 'name="pincode" type="text" inputmode="numeric" autocomplete="postal-code" maxlength="6" required placeholder="560001"')}
          </fieldset>
          <fieldset class="ofr-fs"><legend>Payment (simulated)</legend>
            ${f('payCard', 'Test card number <span class="ofr-opt">optional</span>', 'name="card" type="text" inputmode="numeric" autocomplete="off" maxlength="23" placeholder="4242 4242 4242 4242"', '<p class="ofr-hint">Leave it empty or type any test number. 4000 0000 0000 0002 is always declined. Never enter a real card.</p>')}
          </fieldset>
          <p class="ofr-err" role="alert" data-o-err hidden></p>
          <button class="btn btn-dark ofr-wide" type="submit">Pay ${inr(price)} (simulated)</button>
        </form>`, {
        click(act) { if (act === 'close') m.close(); },
        async submit(name, form) {
          if (name !== 'pay') return;
          const root = m.root(); const err = root.querySelector('[data-o-err]');
          const v = (k) => String(form[k].value || '').trim();
          const rules = [
            ['name', v('name').length > 0, 'Enter your full name.'],
            ['phone', /^[+0-9][0-9 ()-]{6,19}$/.test(v('phone')), 'Enter a valid phone number.'],
            ['line1', v('line1').length > 0, 'Enter your address.'],
            ['city', v('city').length > 0, 'Enter your city.'],
            ['state', v('state').length > 0, 'Enter your state.'],
            ['pincode', /^\d{6}$/.test(v('pincode')), 'Pincode must be 6 digits.'],
            ['card', v('card') === '' || /^[0-9 -]{6,32}$/.test(v('card')), 'Card numbers contain digits only.'],
          ];
          let first = null;
          const fields = { name: 'payName', phone: 'payPhone', line1: 'payL1', city: 'payCity', state: 'payState', pincode: 'payPin', card: 'payCard' };
          for (const [k, ok, msg] of rules) {
            const fe = root.querySelector('#' + fields[k] + '-e'), inp = form[k];
            fe.hidden = ok; fe.textContent = ok ? '' : msg;
            if (ok) inp.removeAttribute('aria-invalid'); else { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', fields[k] + '-e'); if (!first) first = inp; }
          }
          showErr(err, '');
          if (first) { first.focus(); return; }
          const btn = form.querySelector('button[type=submit]');
          setBusy(btn, true, 'Paying…');
          try {
            const shipping = { name: v('name'), phone: v('phone'), line1: v('line1'), city: v('city'), state: v('state'), pincode: v('pincode') };
            if (v('line2')) shipping.line2 = v('line2');
            const payment = { method: 'simulated' };
            if (v('card')) payment.card_number = v('card');
            const d = await api('POST', `/offers/${encodeURIComponent(threadId)}/pay`, { shipping, payment, amount: price });
            m.close();
            if (!alive) return;
            paidOrder = d.order && d.order.id;
            toast('Payment received (simulated). Order placed.');
            apply(d);
          } catch (e) {
            setBusy(btn, false);
            if (!m.root()) return;
            showErr(err, friendly(e));
            if (e.code === 'TOTAL_MISMATCH' || e.code === 'THREAD_CLOSED') { refreshThread(); }
          }
        },
      });
    }

    /* ----- delegated events inside the page ----- */
    async function onClick(e) {
      const t = e.target.closest('[data-o]'); if (!t || !el.contains(t)) return;
      switch (t.dataset.o) {
        case 'accept': return accept();
        case 'counter': return counter();
        case 'decline': return askDecline(t.dataset.withdraw === '1');
        case 'addcart': return addToCart();
        case 'pay': return openPay();
        case 'jump': { log.scrollTop = log.scrollHeight; t.hidden = true; return; }
        case 'retry': return start();
        case 'signin': { const u = await requireLogin(); if (u && alive) start(); return; }
        default:
      }
    }
    function onSubmit(e) {
      if (e.target.dataset && e.target.dataset.oForm === 'send') { e.preventDefault(); send(); }
    }
    function onKey(e) {
      if (e.target.matches && e.target.matches('[data-part="msg"]') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
      else if (e.target.matches && e.target.matches('[data-part="counterAmt"]') && e.key === 'Enter') { e.preventDefault(); if (!part('counter').disabled) counter(); }
    }

    start();

    return function cleanup() {
      alive = false;
      stopTimers();
      document.removeEventListener('visibilitychange', onVis);
      el.removeEventListener('click', onClick);
      el.removeEventListener('submit', onSubmit);
      el.removeEventListener('keydown', onKey);
      if (unsub) unsub();
      modals.clear();
    };
  }

  /* ==========================================================
     3. BADGE: threads where it is my turn
     ========================================================== */
  async function badge() {
    try {
      await C.ready;
      if (!me()) return 0;
      const s = await api('GET', '/offers/summary');
      return Number(s && s.awaiting_me) || 0;
    } catch (_) { return 0; }
  }

  window.BNL_offers = { openNegotiate, mount, badge };
})();
