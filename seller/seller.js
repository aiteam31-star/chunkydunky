/* ==========================================================
   CHUNKY DUNKY: seller dashboard (plain JS, no build step)
   Uses /bnl-client.js (BNL) and /shared/dash.js (Dash). Pages: Overview, Products, Orders, Offers, Store profile, Flex Wall.
   Security: every value that comes from the API goes through Dash.esc before it touches innerHTML.
   ========================================================== */
(function () {
  'use strict';

  const { esc, inr } = Dash;
  const fmt = BNL.fmt;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const shortId = (id) => String(id || '').slice(0, 8).toUpperCase();
  const platformFee = () => (BNL.config && BNL.config.platform_fee_pct) || 10;

  /* ---------------------------------------------------------------- friendly errors */
  const FRIENDLY = {
    NETWORK: 'Could not reach the server. Check your connection and try again.',
    UNAUTHENTICATED: 'Your session has ended. Please sign in again.',
    INVALID_LOGIN: 'Wrong email or password.',
    FORBIDDEN: 'You do not have permission to do that.',
    ACCOUNT_SUSPENDED: 'This account is suspended.',
    NOT_FOUND: 'We could not find that. It may have been removed, so reload the page.',
    HAS_ORDERS: 'This piece has already been ordered, so it cannot be deleted. Hide it instead.',
    IN_AUCTION: 'This piece is part of an auction, so it cannot be deleted. Hide it instead.',
    NOT_YOUR_TURN: 'It is not your turn: wait for the buyer to reply first.',
    THREAD_CLOSED: 'This negotiation is already closed, so that is no longer possible.',
    THREAD_NOT_NEGOTIABLE: 'This negotiation can no longer be negotiated.',
    DEAL_EXPIRED: 'This deal has expired.',
    DEAL_INVALID: 'This deal is no longer valid.',
    ITEM_UNAVAILABLE: 'This piece is no longer available.',
    PAYLOAD_TOO_LARGE: 'That file is too large. Photos must be 5 MB or smaller.',
    RATE_LIMITED: 'You are doing that too fast. Wait a minute and try again.',
    UPLOAD_UNAVAILABLE: 'Photo uploads are unavailable right now. Try again shortly.',
    INTERNAL: 'Something went wrong on our side. Please try again.',
    DB_ERROR: 'Something went wrong on our side. Please try again.',
  };
  const FIELD_LABEL = {
    store_name: 'Store name', city: 'City', bio: 'Bio', payout_info: 'Payout details', category: 'Category', brand: 'Brand', name: 'Name',
    description: 'Description', size: 'Size', condition: 'Condition', price: 'Price', retail: 'Original retail price', images: 'Photos',
    tryon_type: 'Try-on type', amount: 'Amount', body: 'Message',
  };
  function errText(e) {
    if (!e) return 'Something went wrong';
    const d = e.details;
    switch (e.code) {
      case 'OFFER_ABOVE_PRICE': return `A counter-offer cannot be higher than the list price${d && d.list_price ? ' of ' + inr(d.list_price) : ''}.`;
      case 'OFFER_TOO_LOW': return `A counter-offer must be at least ${d && d.min_amount ? inr(d.min_amount) : '20% of the list price'}.`;
      case 'VALIDATION': {
        if (Array.isArray(d) && d.length) {
          return d.slice(0, 3).map((x) => (x.path ? `${FIELD_LABEL[x.path.split('.')[0]] || x.path}: ` : '') + x.message).join('. ');
        }
        return e.message && e.message !== 'Invalid input' ? e.message : 'Please check the form and try again.';
      }
      default: return FRIENDLY[e.code] || e.message || 'Something went wrong';
    }
  }
  Dash.errorMessage = errText; // the sign-in gate uses it

  /** A 401/403 means the session ended or the role changed: refresh the profile so the kit swaps in the sign-in / not-authorised gate. */
  function sessionEnded(e) {
    if (e && (e.status === 401 || e.status === 403)) { BNL.auth.refreshMe().catch(() => {}); return true; }
    return false;
  }

  /** Run an async action from a button: disables it, shows friendly errors as a toast, returns the result (undefined on failure). */
  async function run(btn, fn, okMsg) {
    if (btn) btn.disabled = true;
    try { const r = await fn(); if (okMsg) Dash.toast(okMsg, 'ok'); return r; }
    catch (e) {
      Dash.toast(errText(e), 'bad');
      sessionEnded(e);
    } finally { if (btn) btn.disabled = false; }
  }
  /** Wrap a page renderer: a 401/403 means the session or role changed, so refresh the profile (the kit then shows the gate). */
  const guarded = (fn) => async (main, ctx) => {
    try { return await fn(main, ctx); }
    catch (e) { if (e && (e.status === 401 || e.status === 403)) { try { await BNL.auth.refreshMe(); } catch (_) { /* ignore */ } } throw e; }
  };

  /* ---------------------------------------------------------------- page lifecycle */
  let navSeq = 0;
  let cleanups = [];
  let userNavigated = false;
  function onCleanup(fn) { cleanups.push(fn); }
  function teardown() {
    const fns = cleanups; cleanups = [];
    fns.forEach((fn) => { try { fn(); } catch (_) { /* ignore */ } });
  }
  window.addEventListener('hashchange', () => { teardown(); userNavigated = true; });
  /** Call first in every page render. Returns alive(): false once the visitor navigated away (so late responses are dropped). */
  function begin(main, title) {
    teardown();
    const my = ++navSeq;
    document.title = `${title} | Seller | Chunky Dunky`;
    $$('#dNav a').forEach((a) => { if (a.classList.contains('on')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    startBadgeTimer();
    const on = $('#dNav a.on'), nav = $('#dNav');
    if (on && nav && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = Math.max(0, on.offsetLeft - 16); // narrow screens: keep the current section in view
    return () => my === navSeq && main.isConnected;
  }
  /** After a page rendered because the visitor navigated: scroll to top and move focus to the content. */
  function settle(main) {
    if (!userNavigated) return;
    userNavigated = false;
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
  function startPoll(fn, ms, { whenHidden = false } = {}) {
    const t = setInterval(() => {
      if (!document.getElementById('dMain')) { clearInterval(t); return; } // signed out or the gate is showing: stop for good
      if (whenHidden || !document.hidden) fn();
    }, ms);
    onCleanup(() => clearInterval(t));
  }

  /* ---------------------------------------------------------------- shared small builders */
  const note = (html, kind = '') => `<div class="note ${kind}" role="note">${html}</div>`;
  const thumb = (ref, cls = 'pthumb', w = 160) => (ref
    ? `<img class="${cls}" src="${esc(BNL.img(ref, w))}" alt="" loading="lazy">`
    : `<span class="${cls} ph" aria-hidden="true"></span>`);
  const loadingBlock = (msg = 'Loading…') => `<div class="loading" role="status">${esc(msg)}</div>`;
  const errorBlock = (e, retryId = 'retry') => `<div class="card load-error" role="alert"><h2>Could not load this</h2><p class="error-text">${esc(errText(e))}</p><button type="button" class="btn" id="${retryId}">Try again</button></div>`;
  const emptyBlock = (title, text, actionHtml = '') => `<div class="empty"><strong>${esc(title)}</strong>${text ? `<p>${esc(text)}</p>` : ''}${actionHtml ? `<div class="empty-act">${actionHtml}</div>` : ''}</div>`;
  const pagerHtml = (r) => {
    const pages = Math.max(1, Math.ceil((r.total || 0) / (r.page_size || 1)));
    if (pages <= 1) return '';
    return `<nav class="pager" aria-label="Pages"><button type="button" class="btn btn-sm" data-page="${r.page - 1}" ${r.page <= 1 ? 'disabled' : ''}>Previous</button><span class="muted">Page ${r.page} of ${pages}</span><button type="button" class="btn btn-sm" data-page="${r.page + 1}" ${r.page >= pages ? 'disabled' : ''}>Next</button></nav>`;
  };
  const tabsHtml = (label, tabs, current, hrefOf) => `<nav class="tabs tabs-links" aria-label="${esc(label)}">${tabs.map(([key, text]) =>
    `<a href="${esc(hrefOf(key))}" data-tab="${esc(key)}"${key === current ? ' class="on" aria-current="true"' : ''}>${esc(text)}<span class="tab-count" data-count="${esc(key)}" hidden></span></a>`).join('')}</nav>`;
  const setCount = (root, key, n) => { const el = $(`[data-count="${key}"]`, root); if (el) { el.textContent = n; el.hidden = !n; } };
  const compactInr = (n) => {
    n = Number(n) || 0;
    if (n >= 1e7) return '₹' + (n / 1e7).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, '') + 'Cr';
    if (n >= 1e5) return '₹' + (n / 1e5).toFixed(n >= 1e6 ? 0 : 1).replace(/\.0$/, '') + 'L';
    if (n >= 1e3) return '₹' + (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
    return '₹' + Math.round(n);
  };
  const monthLabel = (ym) => {
    const [y, m] = String(ym).split('-').map(Number);
    return new Date(Date.UTC(y, (m || 1) - 1, 1)).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  };
  function parseMoneyInput(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return { empty: true };
    const n = Dash.parseMoney(s);
    if (!Number.isFinite(n)) return { error: 'Enter a number, for example 6499' };
    if (n <= 0) return { error: 'Must be more than zero' };
    if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { error: 'Use at most 2 decimal places' };
    if (n > 9999999999) return { error: 'That amount is too large' };
    return { n };
  }
  const CATEGORIES = [['sneakers', 'Sneakers'], ['jackets', 'Jackets'], ['hoodies', 'Sweatshirts & Hoodies'], ['tshirts', 'T-Shirts'], ['accessories', 'Bags & Accessories']];
  const CONDITIONS = ['Brand New', 'Like New', 'Gently Used', 'Used'];
  const TRYON = [['', 'None'], ['top', 'Top'], ['shoes', 'Shoes'], ['watch', 'Watch'], ['glasses', 'Glasses'], ['bag', 'Bag'], ['belt', 'Belt']];
  const catLabel = (k) => (CATEGORIES.find((c) => c[0] === k) || [k, k])[1];
  const PAYMENT_NOTE = 'Payments are simulated in this version: no real money moves and no payouts are made.';

  /* ---------------------------------------------------------------- sidebar badges */
  function setBadge(id, n) {
    const el = $(`[data-badge="${id}"]`);
    if (!el) return;
    el.textContent = n;
    el.hidden = !n;
    el.setAttribute('aria-label', `${n} need attention`);
  }
  /** Threads awaiting MY reply as the seller: the API counts them exactly with ?role=seller (threads where I am the buyer live in the shop). */
  async function offersBadge() {
    const sum = await BNL.get('/offers/summary', { role: 'seller' });
    return (sum && sum.awaiting_me) || 0;
  }
  async function ordersBadge() {
    const r = await BNL.get('/seller/orders', { fulfillment_status: 'placed', page_size: 1 });
    return r.total || 0;
  }
  async function refreshOffersBadge() { try { setBadge('offers', await offersBadge()); } catch (e) { sessionEnded(e); } }
  async function refreshOrdersBadge() { try { setBadge('orders', await ordersBadge()); } catch (e) { sessionEnded(e); } }
  let badgeTimer = null;
  function startBadgeTimer() {
    if (badgeTimer) return;
    badgeTimer = setInterval(() => {
      if (!$('[data-badge="offers"]')) { clearInterval(badgeTimer); badgeTimer = null; return; } // signed out
      if (document.hidden) return;
      refreshOffersBadge(); refreshOrdersBadge();
    }, 30000);
  }

  /* ==================================================================================================
     OVERVIEW
     ================================================================================================== */
  async function pageOverview(main, ctx) {
    const alive = begin(main, 'Overview');
    const s = await BNL.get('/seller/stats');
    if (!alive()) return;
    const seller = (BNL.auth.me && BNL.auth.me.seller) || {};
    const p = s.products, o = s.orders, of = s.offers;
    const statLink = (href, label, value, extra = '') => `<a class="stat stat-link" href="${href}"><span>${esc(label)}</span><strong>${value}</strong>${extra}</a>`;
    const stat = (label, value, extra = '') => `<div class="stat"><span>${esc(label)}</span><strong>${value}</strong>${extra}</div>`;

    const maxGross = Math.max(1, ...s.by_month.map((m) => m.gross));
    const bars = s.by_month.map((m) => {
      const fee = Math.max(0, m.gross - m.net);
      const h = m.gross > 0 ? Math.max(4, (m.gross / maxGross) * 100) : 0;
      const netShare = m.gross > 0 ? (m.net / m.gross) * 100 : 0;
      return `<div class="bar-col" title="${esc(monthLabel(m.month))}: ${esc(inr(m.net))} net from ${m.items} item${m.items === 1 ? '' : 's'}">
        <span class="bar-val">${m.gross > 0 ? esc(compactInr(m.net)) : '&nbsp;'}</span>
        <div class="bar-track"><div class="bar-stack${m.gross > 0 ? '' : ' zero'}" style="height:${h}%"><i class="bar-fee" style="flex:${(100 - netShare).toFixed(1)}"></i><i class="bar-net" style="flex:${netShare.toFixed(1)}"></i></div></div>
        <span class="bar-lbl">${esc(monthLabel(m.month))}</span></div>`;
    }).join('');
    const tableRows = s.by_month.map((m) => `<tr><th scope="row">${esc(monthLabel(m.month))}</th><td>${m.items}</td><td>${esc(inr(m.gross))}</td><td>${esc(inr(m.net))}</td></tr>`).join('');
    const hasSales = s.by_month.some((m) => m.gross > 0);

    main.innerHTML = `
      ${Dash.pageHead('Overview', seller.store_name ? `${seller.store_name}: how your store is doing` : 'How your store is doing', '<a class="btn btn-primary" href="#/products/new">Add a product</a>')}
      ${p.rejected > 0 ? note(`<strong>${p.rejected} product${p.rejected === 1 ? ' was' : 's were'} rejected.</strong> <a href="#/products/rejected">Read why and fix ${p.rejected === 1 ? 'it' : 'them'}</a>.`, 'bad') : ''}
      <h2 class="sec-h">Products</h2>
      <div class="stat-grid">
        ${statLink('#/products/pending', 'Pending approval', p.pending)}
        ${statLink('#/products/live', 'Live', p.live)}
        ${statLink('#/products/hidden', 'Hidden', p.hidden)}
        ${statLink('#/products/sold', 'Sold', p.sold)}
        ${statLink('#/products/rejected', 'Rejected', p.rejected)}
      </div>
      <h2 class="sec-h">Sales</h2>
      <div class="stat-grid">
        ${statLink('#/orders', 'Items sold', o.items_sold)}
        ${stat('Gross sales', esc(inr(o.gross)))}
        ${stat(`Platform fee (${platformFee()}%)`, esc(inr(o.fee)))}
        ${stat('Net earnings', esc(inr(o.net)))}
      </div>
      <h2 class="sec-h">Needs your attention</h2>
      <div class="stat-grid">
        ${statLink('#/orders/placed', 'Awaiting shipment', o.awaiting_shipment)}
        ${statLink('#/offers/active', 'Open offers', of.open)}
        ${statLink('#/offers/reply', 'Offers awaiting my reply', of.awaiting_me)}
      </div>
      <div class="ov-grid">
        <section class="card" aria-labelledby="ch-title">
          <div class="card-head"><h2 id="ch-title">Earnings, last 6 months</h2>
            <span class="legend"><span><i class="sw sw-net"></i>Net earnings</span><span><i class="sw sw-fee"></i>Platform fee</span></span></div>
          <figure class="chart${hasSales ? '' : ' flat'}">
            <div class="bars" aria-hidden="true">${bars}</div>
            <div class="sr-only"><table><caption>Items sold, gross sales and net earnings by month</caption><thead><tr><th>Month</th><th>Items</th><th>Gross</th><th>Net</th></tr></thead><tbody>${tableRows}</tbody></table></div>
            ${hasSales ? '' : '<figcaption class="muted chart-empty">No sales in the last 6 months yet. Your earnings will show up here once a piece sells.</figcaption>'}
          </figure>
          <p class="muted small-note">${esc(PAYMENT_NOTE)}</p>
        </section>
        <section class="card" aria-labelledby="ql-title">
          <h2 id="ql-title">Quick links</h2>
          <ul class="qlinks" role="list">
            <li><a href="#/products/new"><span>Add a product</span><i aria-hidden="true">→</i></a></li>
            <li><a href="#/orders/placed"><span>Ship orders${o.awaiting_shipment ? ` (${o.awaiting_shipment})` : ''}</span><i aria-hidden="true">→</i></a></li>
            <li><a href="#/offers/reply"><span>Reply to offers${of.awaiting_me ? ` (${of.awaiting_me})` : ''}</span><i aria-hidden="true">→</i></a></li>
            <li><a href="#/store"><span>Edit store profile</span><i aria-hidden="true">→</i></a></li>
            <li><a href="#/flex"><span>Your Flex Wall</span><i aria-hidden="true">→</i></a></li>
            ${seller.slug ? `<li><a href="/#/store/${esc(encodeURIComponent(seller.slug))}" target="_blank" rel="noopener"><span>View your public store<span class="sr-only"> (opens in a new tab)</span></span><i aria-hidden="true">↗</i></a></li>` : ''}
          </ul>
        </section>
      </div>`;
    setBadge('offers', of.awaiting_me);
    setBadge('orders', o.awaiting_shipment);
    settle(main);
  }

  /* ==================================================================================================
     PRODUCTS: list
     ================================================================================================== */
  const P_TABS = [['all', 'All'], ['pending', 'Pending approval'], ['live', 'Live'], ['hidden', 'Hidden'], ['sold', 'Sold'], ['rejected', 'Rejected']];

  async function pageProducts(main, ctx) {
    const p = ctx.param;
    if (p === 'new') return pageProductForm(main, ctx, null);
    if (p && GUID.test(p)) return pageProductForm(main, ctx, p);
    return pageProductList(main, ctx, P_TABS.some((t) => t[0] === p) ? p : 'all');
  }

  function productBadge(p) {
    if (p.status === 'live' && p.is_hidden) return Dash.badge('hidden', 'Hidden');
    const labels = { pending: 'Pending approval', live: 'Live', sold: 'Sold', rejected: 'Rejected' };
    return Dash.badge(p.status, labels[p.status] || p.status);
  }

  function productRow(p) {
    const hidden = p.status === 'live' && p.is_hidden;
    const id = esc(p.id), nm = esc(p.name);
    const acts = [];
    acts.push(`<a class="btn btn-sm" href="#/products/${id}" aria-label="${p.status === 'sold' ? 'Details of' : 'Edit'} ${nm}">${p.status === 'sold' ? 'Details' : 'Edit'}</a>`);
    if (p.status === 'live') acts.push(`<button type="button" class="btn btn-sm" data-act="${hidden ? 'unhide' : 'hide'}" data-id="${id}" aria-label="${hidden ? 'Unhide' : 'Hide'} ${nm}">${hidden ? 'Unhide' : 'Hide'}</button>`);
    if (p.status !== 'sold') acts.push(`<button type="button" class="btn btn-sm btn-danger" data-act="delete" data-id="${id}" aria-label="Delete ${nm}">Delete</button>`);
    if (p.status === 'live' && !hidden) acts.push(`<a class="btn btn-sm" href="/#/product/${esc(encodeURIComponent(p.id))}" target="_blank" rel="noopener" aria-label="View ${nm} in the shop (opens in a new tab)">View in shop</a>`);
    const meta = [p.brand, catLabel(p.category), p.size ? `Size ${p.size}` : '', p.condition].filter(Boolean).map(esc).join(' · ');
    let extra = '';
    if (p.status === 'rejected') extra = `<p class="prow-note bad"><strong>Rejected:</strong> ${esc(p.reject_reason || 'No reason was given.')} <span class="muted">Change the name, description or photos to send it back for review.</span></p>`;
    else if (p.status === 'pending') extra = '<p class="prow-note">Waiting for Chunky Dunky to review it. Shoppers cannot see it yet.</p>';
    else if (hidden) extra = '<p class="prow-note">Hidden: shoppers cannot see it. Unhide it to show it again.</p>';
    return `<li class="prow" data-id="${id}">
      <a class="prow-img" href="#/products/${id}" tabindex="-1" aria-hidden="true">${thumb(p.image || (p.images && p.images[0]))}</a>
      <div class="prow-main">
        <a class="prow-name" href="#/products/${id}">${nm}</a>
        <div class="prow-meta">${meta}</div>
        <div class="prow-flags">${productBadge(p)}${p.in_auction ? '<span class="tag">In auction</span>' : ''}${p.verified ? '<span class="tag">Verified</span>' : ''}<span class="muted">Listed ${esc(fmt.date(p.created_at))}</span></div>
        ${extra}
      </div>
      <div class="prow-price"><strong>${esc(inr(p.price))}</strong>${p.retail ? `<small>Retail ${esc(inr(p.retail))}</small>` : ''}</div>
      <div class="prow-actions">${acts.join('')}</div>
    </li>`;
  }

  async function pageProductList(main, ctx, tab) {
    const alive = begin(main, 'Products');
    let page = 1, q = '', items = [];
    main.innerHTML = `
      ${Dash.pageHead('Products', 'Your listings and where each one stands.', '<a class="btn btn-primary" href="#/products/new">Add a product</a>')}
      ${note('New products, and edits to the name, brand, description, category or photos, are reviewed by Chunky Dunky before they go live. Price, size, condition and hide / unhide changes apply instantly.')}
      ${tabsHtml('Filter products by status', P_TABS, tab, (k) => (k === 'all' ? '#/products' : '#/products/' + k))}
      <form class="toolbar" id="pq-form" role="search"><div class="field"><label for="pq">Search your products</label><input id="pq" type="search" placeholder="Name or brand" autocomplete="off" maxlength="80"></div><button class="btn">Search</button></form>
      <div id="pbox" aria-live="polite" aria-busy="true">${loadingBlock()}</div>`;
    const box = $('#pbox', main);

    async function refreshCounts() {
      try {
        const s = await BNL.get('/seller/stats');
        if (!alive()) return;
        const c = s.products;
        P_TABS.forEach(([k]) => setCount(main, k, k === 'all' ? c.pending + c.live + c.sold + c.rejected + c.hidden : c[k]));
      } catch (_) { /* counts are optional */ }
    }
    async function load() {
      box.setAttribute('aria-busy', 'true');
      try {
        const r = await BNL.get('/seller/products', { status: tab === 'all' ? undefined : tab, q: q || undefined, page, page_size: 20 });
        if (!alive()) return;
        items = r.items;
        if (!items.length && r.total > 0 && page > 1) { page = Math.max(1, Math.ceil(r.total / r.page_size)); return load(); }
        box.innerHTML = items.length
          ? `<ul class="plist" role="list">${items.map(productRow).join('')}</ul>${pagerHtml(r)}`
          : emptyBlock(q ? 'No products match your search' : tab === 'all' ? 'You have not listed anything yet' : `Nothing in "${(P_TABS.find((t) => t[0] === tab) || [])[1]}"`,
            q ? 'Try a different name or brand.' : tab === 'all' ? 'Add your first piece. It goes live after Chunky Dunky approves it.' : '',
            tab === 'all' && !q ? '<a class="btn btn-primary" href="#/products/new">Add a product</a>' : '');
      } catch (e) {
        if (!alive()) return;
        if (sessionEnded(e)) return;
        box.innerHTML = errorBlock(e);
        $('#retry', box).onclick = () => { box.innerHTML = loadingBlock(); load(); };
      } finally { box.setAttribute('aria-busy', 'false'); }
    }

    $('#pq-form', main).addEventListener('submit', (e) => { e.preventDefault(); q = $('#pq', main).value.trim(); page = 1; load(); });
    box.addEventListener('click', async (e) => {
      const pg = e.target.closest('[data-page]');
      if (pg) { page = Number(pg.dataset.page); await load(); $('.tabs', main).scrollIntoView({ block: 'start' }); return; }
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const prod = items.find((x) => x.id === b.dataset.id);
      if (!prod) return;
      if (b.dataset.act === 'hide' || b.dataset.act === 'unhide') {
        const hide = b.dataset.act === 'hide';
        await run(b, () => BNL.patch('/seller/products/' + prod.id, { is_hidden: hide }), hide ? 'Hidden from the shop' : 'Visible in the shop again');
      } else if (b.dataset.act === 'delete') {
        const ok = await Dash.confirm(`Delete "${prod.name}"? This removes the listing for good and cannot be undone. If you only want to pause it, use Hide instead.`, { okText: 'Delete product', danger: true });
        if (!ok) return;
        await run(b, () => BNL.del('/seller/products/' + prod.id), 'Product deleted');
      }
      await Promise.all([load(), refreshCounts()]); // also after an error: the list may be stale (for example it was just ordered)
    });

    await Promise.all([load(), refreshCounts()]);
    settle(main);
  }

  /* ==================================================================================================
     PRODUCTS: create / edit form
     ================================================================================================== */
  const MAX_IMAGES = 8;
  const IMG_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];

  async function pageProductForm(main, ctx, productId) {
    const alive = begin(main, productId ? 'Edit product' : 'New product');
    let p = null;
    if (productId) {
      try { p = (await BNL.get('/seller/products/' + productId)).product; }
      catch (e) {
        if (!alive()) return;
        if (e.status === 404 || e.status === 400) {
          main.innerHTML = `<div class="card"><h2>Product not found</h2><p>This product does not exist or is not yours.</p><a class="btn" href="#/products">Back to products</a></div>`;
          settle(main); return;
        }
        throw e;
      }
      if (!alive()) return;
    }
    const isEdit = !!p;
    const back = '<a class="btn" href="#/products">Back to products</a>';

    if (isEdit && p.status === 'sold') {
      main.innerHTML = `${Dash.pageHead(p.name, `Sold · ${inr(p.price)}`, back)}
        <div class="card"><div class="sold-view">${thumb(p.image || (p.images && p.images[0]), 'pthumb big', 400)}<div>
        <p><strong>This piece has been sold, so it can no longer be edited, hidden or deleted.</strong></p>
        <p class="muted">${esc([p.brand, catLabel(p.category), p.size ? 'Size ' + p.size : '', p.condition].filter(Boolean).join(' · '))}</p>
        <p><a class="btn" href="#/orders">See the order</a></p></div></div></div>`;
      settle(main); return;
    }

    const reviewable = isEdit && (p.status === 'live' || p.status === 'rejected');
    const v = (x) => (x == null ? '' : x);
    const opt = (val, text, cur) => `<option value="${esc(val)}"${String(cur) === String(val) ? ' selected' : ''}>${esc(text)}</option>`;
    const field = (name, label, control, { hint = '', req = false } = {}) => `<div class="field"><label for="pf-${name}">${esc(label)}${req ? '<span class="req" aria-hidden="true"> *</span><span class="sr-only"> (required)</span>' : ''}</label>${control}${hint ? `<div class="hint" id="hint-${name}">${esc(hint)}</div>` : ''}<div class="field-error" id="err-${name}"></div></div>`;
    const dby = (name, hint) => `aria-describedby="${hint ? `hint-${name} ` : ''}err-${name}"`;

    main.innerHTML = `
      ${Dash.pageHead(isEdit ? 'Edit product' : 'New product', isEdit ? p.name : 'List a pre-owned piece for sale.', back)}
      ${isEdit ? `<div class="row status-line"><span class="muted">Status</span> ${productBadge(p)}${p.status === 'live' && !p.is_hidden ? `<a href="/#/product/${esc(encodeURIComponent(p.id))}" target="_blank" rel="noopener">View in shop<span class="sr-only"> (opens in a new tab)</span></a>` : ''}</div>` : ''}
      ${p && p.status === 'rejected' ? note(`<strong>Rejected:</strong> ${esc(p.reject_reason || 'No reason was given.')}<br>Fix the issue, then change the name, description or photos and save to send it back for review. (A price-only change keeps it rejected.)`, 'bad') : ''}
      ${note('<strong>Review rules.</strong> New products, and edits to the name, brand, description, category or photos, are reviewed by Chunky Dunky before they go live: the listing goes back to Pending approval until it is approved. Changes to price, original retail price, size, condition and try-on type apply instantly.')}
      <form id="pf" class="pform" novalidate>
        <section class="card" aria-labelledby="pf-h1">
          <h2 id="pf-h1">Details</h2>
          <div class="form-grid">
            ${field('category', 'Category', `<select id="pf-category" name="category" required ${dby('category')}><option value="">Choose a category</option>${CATEGORIES.map(([k, t]) => opt(k, t, v(p && p.category))).join('')}</select>`, { req: true })}
            ${field('condition', 'Condition', `<select id="pf-condition" name="condition" required ${dby('condition')}><option value="">Choose a condition</option>${CONDITIONS.map((c) => opt(c, c, v(p && p.condition))).join('')}</select>`, { req: true })}
            ${field('brand', 'Brand', `<input id="pf-brand" name="brand" maxlength="80" autocomplete="off" required value="${esc(v(p && p.brand))}" ${dby('brand')}>`, { req: true })}
            ${field('size', 'Size', `<input id="pf-size" name="size" maxlength="40" autocomplete="off" value="${esc(v(p && p.size))}" ${dby('size', true)}>`, { hint: 'For example UK 9, M or 42 mm. Leave empty if it does not apply.' })}
          </div>
          ${field('name', 'Name', `<input id="pf-name" name="name" maxlength="160" autocomplete="off" required value="${esc(v(p && p.name))}" ${dby('name')}>`, { req: true })}
          ${field('description', 'Description', `<textarea id="pf-description" name="description" rows="5" maxlength="4000" ${dby('description', true)}>${esc(v(p && p.description))}</textarea>`, { hint: 'Condition details, flaws, what is included (box, receipt, spare laces).' })}
          <div class="form-grid">
            ${field('price', 'Price (₹)', `<input id="pf-price" name="price" inputmode="decimal" autocomplete="off" required value="${esc(v(p && p.price))}" ${dby('price', true)}>`, { req: true, hint: 'Your asking price. Buyers can negotiate down to 20% of it.' })}
            ${field('retail', 'Original retail price (₹)', `<input id="pf-retail" name="retail" inputmode="decimal" autocomplete="off" value="${esc(v(p && p.retail))}" ${dby('retail', true)}>`, { hint: 'Optional. Shown as the discount against retail.' })}
            ${field('tryon_type', 'Try-on type', `<select id="pf-tryon_type" name="tryon_type" ${dby('tryon_type', true)}>${TRYON.map(([k, t]) => opt(k, t, v(p && p.tryon_type))).join('')}</select>`, { hint: 'Optional. Turns on the virtual try-on for this kind of item.' })}
          </div>
        </section>
        <section class="card" id="pf-photos" aria-labelledby="pf-h2">
          <h2 id="pf-h2">Photos<span class="req" aria-hidden="true"> *</span><span class="sr-only"> (at least one required)</span></h2>
          <p class="hint" id="hint-images">Up to ${MAX_IMAGES} photos. The first one is the cover shoppers see in listings: use the arrows or "Make cover" to reorder. JPG, PNG, WebP, GIF or AVIF, 5 MB each. You can also drop files here.</p>
          <ul class="imgs" id="pf-imgs" role="list" aria-label="Photos"></ul>
          <div class="imgs-add">
            <input class="sr-only" type="file" id="pf-file" accept="${IMG_TYPES.join(',')}" multiple aria-describedby="hint-images err-images">
            <label class="btn" for="pf-file" id="pf-file-label">Add photos</label>
            <span class="muted" id="pf-imgs-count" role="status"></span>
          </div>
          <div class="field-error" id="err-images"></div>
        </section>
        <div class="note warn" id="pf-review" role="status" hidden></div>
        <div class="error-text" id="pf-formerr" role="alert"></div>
        <div class="form-actions">
          <button class="btn btn-primary" id="pf-save">${isEdit ? 'Save changes' : 'Submit for review'}</button>
          <a class="btn" href="#/products">Cancel</a>
          <span class="muted" id="pf-hint" role="status"></span>
        </div>
      </form>`;

    const form = $('#pf', main), saveBtn = $('#pf-save', main);
    const el = (n) => form.elements[n];

    /* ---- photos model */
    let imgs = (p && p.images ? p.images : []).map((ref, i) => ({ id: 'e' + i, url: ref, preview: BNL.img(ref, 400), state: 'ready', file: null }));
    let imgSeq = 0;
    const blobUrls = [];
    onCleanup(() => blobUrls.forEach((u) => URL.revokeObjectURL(u)));
    const list = $('#pf-imgs', main);
    let focusSel = null;

    function renderImgs() {
      list.innerHTML = imgs.map((im, i) => {
        const n = i + 1;
        const state = im.state === 'uploading' ? '<span class="img-state" role="status">Uploading…</span>'
          : im.state === 'error' ? `<span class="img-state err" role="alert">${esc(im.error || 'Upload failed')}</span>` : '';
        return `<li class="img-card${im.state !== 'ready' ? ' is-' + im.state : ''}" data-id="${esc(im.id)}">
          <div class="img-frame"><img src="${esc(im.preview)}" alt="Photo ${n}${i === 0 ? ' (cover)' : ''}">${i === 0 ? '<span class="img-tag">Cover</span>' : ''}${state}</div>
          <div class="img-btns">
            <button type="button" class="btn btn-sm" data-act="left" ${i === 0 ? 'disabled' : ''} aria-label="Move photo ${n} earlier"><span aria-hidden="true">←</span></button>
            <button type="button" class="btn btn-sm" data-act="right" ${i === imgs.length - 1 ? 'disabled' : ''} aria-label="Move photo ${n} later"><span aria-hidden="true">→</span></button>
            ${i > 0 && im.state === 'ready' ? `<button type="button" class="btn btn-sm" data-act="cover" aria-label="Make photo ${n} the cover">Make cover</button>` : ''}
            ${im.state === 'error' ? `<button type="button" class="btn btn-sm" data-act="retry" aria-label="Retry uploading photo ${n}">Retry</button>` : ''}
            <button type="button" class="btn btn-sm btn-danger" data-act="remove" aria-label="Remove photo ${n}">Remove</button>
          </div></li>`;
      }).join('');
      $('#pf-imgs-count', main).textContent = `${imgs.length} of ${MAX_IMAGES} photos`;
      $('#pf-file-label', main).classList.toggle('is-disabled', imgs.length >= MAX_IMAGES);
      $('#pf-file', main).disabled = imgs.length >= MAX_IMAGES;
      if (focusSel) { const t = $(focusSel, list) || $('[data-act]:not([disabled])', list); if (t) t.focus(); focusSel = null; }
      syncSave();
    }
    function syncSave() {
      const up = imgs.filter((i) => i.state === 'uploading').length;
      const bad = imgs.filter((i) => i.state === 'error').length;
      saveBtn.disabled = up > 0 || saving;
      $('#pf-hint', main).textContent = up ? `Waiting for ${up} photo${up === 1 ? '' : 's'} to upload…` : bad ? 'Remove or retry the photos that failed.' : '';
      updateReviewNote();
    }
    async function uploadOne(im) {
      im.state = 'uploading'; im.error = '';
      renderImgs();
      try { im.url = await BNL.upload(im.file, 'product'); im.state = 'ready'; }
      catch (e) { im.state = 'error'; im.error = errText(e); }
      if (alive()) renderImgs();
    }
    function addFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      const room = MAX_IMAGES - imgs.length;
      const added = [];
      for (const f of files) {
        if (added.length >= room) { Dash.toast(`You can add up to ${MAX_IMAGES} photos. Extra files were skipped.`, 'bad'); break; }
        if (!IMG_TYPES.includes(f.type)) { Dash.toast(`"${f.name}" is not a JPG, PNG, WebP, GIF or AVIF image.`, 'bad'); continue; }
        if (f.size > 5 * 1024 * 1024) { Dash.toast(`"${f.name}" is larger than 5 MB.`, 'bad'); continue; }
        const url = URL.createObjectURL(f); blobUrls.push(url);
        added.push({ id: 'n' + (++imgSeq), url: null, preview: url, state: 'uploading', file: f });
      }
      if (!added.length) return;
      imgs = imgs.concat(added);
      $('#err-images', main).textContent = '';
      added.forEach(uploadOne);
    }
    $('#pf-file', main).addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    const dropZone = $('#pf-photos', main);
    dropZone.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); dropZone.classList.add('drag'); } });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag'));
    dropZone.addEventListener('drop', (e) => { e.preventDefault(); dropZone.classList.remove('drag'); addFiles(e.dataTransfer && e.dataTransfer.files); });
    list.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const id = b.closest('.img-card').dataset.id;
      const i = imgs.findIndex((x) => x.id === id);
      if (i < 0) return;
      const act = b.dataset.act;
      if (act === 'left' && i > 0) { [imgs[i - 1], imgs[i]] = [imgs[i], imgs[i - 1]]; focusSel = `[data-id="${id}"] [data-act="left"]:not([disabled])`; }
      else if (act === 'right' && i < imgs.length - 1) { [imgs[i + 1], imgs[i]] = [imgs[i], imgs[i + 1]]; focusSel = `[data-id="${id}"] [data-act="right"]:not([disabled])`; }
      else if (act === 'cover' && i > 0) { const [it] = imgs.splice(i, 1); imgs.unshift(it); focusSel = `[data-id="${id}"] [data-act="right"]`; Dash.toast('Cover photo changed', 'ok'); }
      else if (act === 'remove') { imgs.splice(i, 1); focusSel = '#pf-file-label'; if (!imgs.length) $('#pf-file', main).focus(); }
      else if (act === 'retry') { uploadOne(imgs[i]); return; }
      renderImgs();
    });

    /* ---- values, validation, review note */
    const readyUrls = () => imgs.filter((i) => i.state === 'ready').map((i) => i.url);
    function readValues() {
      return {
        category: el('category').value, condition: el('condition').value, brand: el('brand').value.trim(), name: el('name').value.trim(),
        description: el('description').value.trim(), size: el('size').value.trim(), price: el('price').value, retail: el('retail').value,
        tryon_type: el('tryon_type').value || null, images: readyUrls(),
      };
    }
    function updateReviewNote() {
      const box = $('#pf-review', main);
      if (!reviewable) return;
      const x = readValues();
      const changed = x.name !== p.name || x.brand !== p.brand || x.description !== (p.description || '').trim() || x.category !== p.category
        || JSON.stringify(x.images) !== JSON.stringify(p.images || []);
      box.hidden = !changed;
      box.innerHTML = changed ? (p.status === 'live'
        ? '<strong>This change needs approval.</strong> When you save, the listing goes back to Pending approval and shoppers cannot see it until Chunky Dunky approves it again.'
        : '<strong>This will be sent back for review.</strong> When you save, the listing moves from Rejected to Pending approval.') : '';
    }
    const showErr = (name, msg) => {
      const box = $('#err-' + name, main), inp = el(name);
      if (box) box.textContent = msg || '';
      if (inp) { if (msg) inp.setAttribute('aria-invalid', 'true'); else inp.removeAttribute('aria-invalid'); }
    };
    // editing a field clears its own error straight away (the form is re-validated on submit)
    const clearFieldError = (e) => { const n = e.target && e.target.name; if (n && e.target.getAttribute('aria-invalid') === 'true') showErr(n, ''); };
    form.addEventListener('input', (e) => { clearFieldError(e); updateReviewNote(); });
    form.addEventListener('change', (e) => { clearFieldError(e); updateReviewNote(); });
    const clearErrors = () => { Object.keys(FIELD_LABEL).forEach((n) => showErr(n, '')); $('#pf-formerr', main).textContent = ''; };
    function validate() {
      const x = readValues(); const errs = {};
      if (!x.category) errs.category = 'Choose a category';
      if (!x.condition) errs.condition = 'Choose a condition';
      if (!x.brand) errs.brand = 'Enter the brand';
      if (!x.name) errs.name = 'Enter a name for the listing';
      if (x.description.length > 4000) errs.description = 'Keep the description under 4000 characters';
      const pr = parseMoneyInput(x.price);
      if (pr.empty) errs.price = 'Enter your asking price'; else if (pr.error) errs.price = pr.error; else x.priceN = pr.n;
      const rr = parseMoneyInput(x.retail);
      if (rr.error) errs.retail = rr.error; else if (!rr.empty) x.retailN = rr.n;
      if (!x.images.length && !imgs.some((i) => i.state === 'uploading')) errs.images = imgs.some((i) => i.state === 'error') ? 'Remove or retry the photos that failed to upload' : 'Add at least one photo';
      return { errs, x };
    }
    function focusFirst(errs) {
      const order = ['category', 'condition', 'brand', 'size', 'name', 'description', 'price', 'retail', 'tryon_type'];
      const first = order.find((n) => errs[n]);
      if (first) el(first).focus(); else if (errs.images) $('#pf-file', main).focus();
    }

    /* ---- submit */
    let saving = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      clearErrors();
      const { errs, x } = validate();
      if (Object.keys(errs).length) { Object.entries(errs).forEach(([n, m]) => showErr(n, m)); focusFirst(errs); $('#pf-formerr', main).textContent = 'Please fix the highlighted fields.'; return; }
      if (imgs.some((i) => i.state === 'uploading')) return;
      let body;
      if (!isEdit) {
        body = { category: x.category, brand: x.brand, name: x.name, description: x.description, size: x.size, condition: x.condition, price: x.priceN, images: x.images };
        if (x.retailN) body.retail = x.retailN;
        if (x.tryon_type) body.tryon_type = x.tryon_type;
      } else {
        body = {};
        if (x.category !== p.category) body.category = x.category;
        if (x.condition !== p.condition) body.condition = x.condition;
        if (x.brand !== p.brand) body.brand = x.brand;
        if (x.name !== p.name) body.name = x.name;
        if (x.description !== (p.description || '').trim()) body.description = x.description;
        if (x.size !== (p.size || '').trim()) body.size = x.size;
        if (x.priceN !== Number(p.price)) body.price = x.priceN;
        const oldRetail = p.retail == null ? null : Number(p.retail);
        const newRetail = x.retailN == null ? null : x.retailN;
        if (newRetail !== oldRetail) body.retail = newRetail;
        if ((x.tryon_type || null) !== (p.tryon_type || null)) body.tryon_type = x.tryon_type;
        if (JSON.stringify(x.images) !== JSON.stringify(p.images || [])) body.images = x.images;
        if (!Object.keys(body).length) { Dash.toast('Nothing was changed.'); return; }
      }
      saving = true; saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
      try {
        const r = isEdit ? await BNL.patch('/seller/products/' + p.id, body) : await BNL.post('/seller/products', body);
        const np = r.product;
        if (!isEdit) Dash.toast('Submitted. Chunky Dunky will review it before it goes live.', 'ok');
        else if (np.status === 'pending' && p.status !== 'pending') Dash.toast('Saved. The listing is back in review and hidden until it is approved.', 'ok');
        else Dash.toast('Changes saved.', 'ok');
        const dest = np.status === 'live' && np.is_hidden ? 'hidden' : np.status;
        location.hash = '#/products/' + dest;
      } catch (err) {
        if (err.code === 'VALIDATION' && Array.isArray(err.details)) {
          let any = false;
          err.details.forEach((d) => { const n = String(d.path || '').split('.')[0]; if (FIELD_LABEL[n] && (el(n) || n === 'images')) { showErr(n, d.message); any = true; } });
          if (any) { $('#pf-formerr', main).textContent = 'Please fix the highlighted fields.'; }
          else $('#pf-formerr', main).textContent = errText(err);
        } else $('#pf-formerr', main).textContent = errText(err);
        sessionEnded(err);
      } finally {
        saving = false; saveBtn.textContent = isEdit ? 'Save changes' : 'Submit for review'; syncSave();
      }
    });

    renderImgs();
    settle(main);
  }

  /* ==================================================================================================
     ORDERS
     ================================================================================================== */
  const O_TABS = [['all', 'All'], ['placed', 'To ship'], ['shipped', 'Shipped'], ['delivered', 'Delivered']];
  const O_LABEL = { placed: 'To ship', shipped: 'Shipped', delivered: 'Delivered' };

  function addressHtml(s) {
    if (!s || typeof s !== 'object') return '<span class="muted">No address</span>';
    const line = [s.line1, s.line2].filter(Boolean).map(esc).join(', ');
    const place = [s.city, [s.state, s.pincode].filter(Boolean).join(' ')].filter(Boolean).map(esc).join(', ');
    return `${s.name ? `<b>${esc(s.name)}</b><br>` : ''}${line}${line ? '<br>' : ''}${place}${s.phone ? `<br>Phone ${esc(s.phone)}` : ''}`;
  }
  function orderRow(it) {
    const next = it.fulfillment_status === 'placed' ? ['shipped', 'Mark shipped'] : it.fulfillment_status === 'shipped' ? ['delivered', 'Mark delivered'] : null;
    return `<li class="orow" data-id="${esc(it.id)}">
      <div class="orow-item">${thumb(it.image)}<div>
        <strong>${esc(it.title)}</strong>
        <div class="muted">${esc(it.brand || '')}</div>
        <div class="muted mono">Order ${esc(shortId(it.order_id))} · ${esc(fmt.date(it.ordered_at))}</div>
      </div></div>
      <div class="orow-ship"><span class="lbl">Buyer and ship to</span><div class="addr"><b>${esc(it.buyer_name)}</b><br>${addressHtml(it.shipping)}</div></div>
      <dl class="orow-money"><div><dt>Price</dt><dd>${esc(inr(it.price))}</dd></div><div><dt>Fee (${platformFee()}%)</dt><dd>${esc(inr(it.fee))}</dd></div><div><dt>You earn</dt><dd><strong>${esc(inr(it.net))}</strong></dd></div></dl>
      <div class="orow-act">${Dash.badge(it.fulfillment_status, O_LABEL[it.fulfillment_status] || it.fulfillment_status)}
        ${next ? `<button type="button" class="btn btn-sm ${next[0] === 'shipped' ? 'btn-primary' : 'btn-ok'}" data-act="${next[0]}" data-id="${esc(it.id)}" aria-label="${esc(next[1])}: ${esc(it.title)}">${esc(next[1])}</button>` : '<span class="muted">Complete</span>'}
      </div></li>`;
  }

  async function pageOrders(main, ctx) {
    const alive = begin(main, 'Orders');
    const tab = O_TABS.some((t) => t[0] === ctx.param) ? ctx.param : 'all';
    let page = 1, items = [];
    main.innerHTML = `
      ${Dash.pageHead('Orders', 'Pieces you have sold. Mark each one shipped, then delivered.')}
      ${note(esc(PAYMENT_NOTE) + ` Chunky Dunky keeps a ${platformFee()}% fee on each sale: the "You earn" figure is what you would be paid.`)}
      ${tabsHtml('Filter orders by status', O_TABS, tab, (k) => (k === 'all' ? '#/orders' : '#/orders/' + k))}
      <div id="obox" aria-live="polite" aria-busy="true">${loadingBlock()}</div>`;
    const box = $('#obox', main);

    async function load() {
      box.setAttribute('aria-busy', 'true');
      try {
        const r = await BNL.get('/seller/orders', { fulfillment_status: tab === 'all' ? undefined : tab, page, page_size: 20 });
        if (!alive()) return;
        items = r.items;
        if (!items.length && r.total > 0 && page > 1) { page = Math.max(1, Math.ceil(r.total / r.page_size)); return load(); }
        box.innerHTML = items.length
          ? `<p class="muted count-line">${r.total} item${r.total === 1 ? '' : 's'}</p><ul class="olist" role="list">${items.map(orderRow).join('')}</ul>${pagerHtml(r)}`
          : emptyBlock(tab === 'all' ? 'No orders yet' : `Nothing in "${O_LABEL[tab]}"`, tab === 'all' ? 'When a shopper buys one of your pieces it appears here with their shipping address.' : '');
      } catch (e) {
        if (!alive()) return;
        if (sessionEnded(e)) return;
        box.innerHTML = errorBlock(e);
        $('#retry', box).onclick = () => { box.innerHTML = loadingBlock(); load(); };
      } finally { box.setAttribute('aria-busy', 'false'); }
    }
    box.addEventListener('click', async (e) => {
      const pg = e.target.closest('[data-page]');
      if (pg) { page = Number(pg.dataset.page); await load(); $('.tabs', main).scrollIntoView({ block: 'start' }); return; }
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const it = items.find((x) => x.id === b.dataset.id);
      if (!it) return;
      const to = b.dataset.act;
      const ok = await Dash.confirm(`Mark "${it.title}" as ${to}? Fulfilment only moves forward (to ship, shipped, delivered), so this cannot be undone.`, { okText: to === 'shipped' ? 'Mark shipped' : 'Mark delivered' });
      if (!ok) return;
      await run(b, () => BNL.patch('/seller/orders/' + it.id, { fulfillment_status: to }), `Marked ${to}`);
      await load(); refreshOrdersBadge();
    });
    await load();
    settle(main);
  }

  /* ==================================================================================================
     OFFERS: inbox
     ================================================================================================== */
  const OF_TABS = [['reply', 'Needs my reply'], ['active', 'Active'], ['closed', 'Closed']];
  const isActive = (t) => t.effective_status === 'open' || t.effective_status === 'accepted';
  const KIND_LABEL = { product: 'Product offer', flex: 'Flex Wall quote', auction: 'Auction' };

  async function fetchAllThreads() {
    let out = [], page = 1, total = 0;
    do {
      const r = await BNL.get('/seller/offers', { page, page_size: 100 });
      out = out.concat(r.items); total = r.total; page += 1;
    } while (out.length < total && page <= 5);
    return out;
  }
  function threadRow(t) {
    const meId = BNL.auth.me && BNL.auth.me.id;
    const st = t.effective_status;
    let amtLabel = 'Last offer', amt = t.last_offer_amount;
    if (st === 'accepted' || st === 'completed') { amtLabel = 'Agreed price'; amt = t.agreed_price != null ? t.agreed_price : amt; }
    else if (st === 'open') amtLabel = t.last_offer_by === meId ? 'Your counter' : 'Their offer';
    return `<li><a class="trow${t.my_turn ? ' needs' : ''}" href="#/offers/${esc(t.id)}">
      ${thumb(t.subject && t.subject.image)}
      <span class="trow-main"><strong>${esc((t.subject && t.subject.title) || 'Item')}</strong>
        <span class="muted">${esc((t.subject && t.subject.brand) || '')}${t.subject && t.subject.brand ? ' · ' : ''}from ${esc(t.buyer.name)}</span>
        <span class="trow-tags"><span class="tag">${esc(KIND_LABEL[t.kind] || t.kind)}</span>${Dash.badge(st)}${t.my_turn ? '<span class="badge b-warn">Your turn</span>' : ''}</span></span>
      <span class="trow-money"><span class="lbl">${esc(amtLabel)}</span><strong>${amt != null ? esc(inr(amt)) : '-'}</strong>${t.list_price != null ? `<small>List ${esc(inr(t.list_price))}</small>` : ''}</span>
      <span class="trow-time muted">${esc(fmt.ago(t.last_message_at))}</span>
    </a></li>`;
  }

  async function pageOffers(main, ctx) {
    if (ctx.param && GUID.test(ctx.param)) return pageThread(main, ctx, ctx.param);
    const alive = begin(main, 'Offers');
    let threads = await fetchAllThreads();
    if (!alive()) return;
    let tab = OF_TABS.some((t) => t[0] === ctx.param) ? ctx.param : (threads.some((t) => isActive(t) && t.my_turn) ? 'reply' : 'active');
    let shown = 25;
    main.innerHTML = `
      ${Dash.pageHead('Offers', 'Negotiations on your products and quotes on your Flex Wall pieces.')}
      ${note('Accepting an offer on a product locks that price for the buyer for 48 hours. Payments are simulated in this version.')}
      ${tabsHtml('Filter offers', OF_TABS, tab, (k) => '#/offers/' + k)}
      <div id="tbox" aria-live="polite"></div>`;
    const box = $('#tbox', main);
    const part = {
      reply: () => threads.filter((t) => isActive(t) && t.my_turn),
      active: () => threads.filter(isActive),
      closed: () => threads.filter((t) => !isActive(t)),
    };
    function draw() {
      OF_TABS.forEach(([k]) => setCount(main, k, part[k]().length));
      const rows = part[tab]();
      if (!rows.length) {
        box.innerHTML = !threads.length
          ? emptyBlock('No negotiations yet', 'When a shopper makes an offer on one of your pieces, or sends a quote on your Flex Wall, it shows up here.')
          : emptyBlock(tab === 'reply' ? 'Nothing needs your reply' : tab === 'active' ? 'No active negotiations' : 'No closed negotiations', tab === 'reply' ? 'You are all caught up.' : '');
        return;
      }
      box.innerHTML = `<ul class="tlist" role="list">${rows.slice(0, shown).map(threadRow).join('')}</ul>${rows.length > shown ? `<div class="pager"><button type="button" class="btn" id="more">Show more (${rows.length - shown} left)</button></div>` : ''}`;
      const more = $('#more', box);
      if (more) more.onclick = () => { shown += 25; draw(); };
    }
    draw();
    const sigOf = (arr) => arr.map((x) => `${x.id}|${x.effective_status}|${x.my_turn}|${x.last_message_at}`).join(';');
    startPoll(async () => {
      try {
        const t = await fetchAllThreads();
        if (!alive() || sigOf(t) === sigOf(threads)) return; // unchanged: leave the list (and keyboard focus) alone
        threads = t; draw(); setBadge('offers', part.reply().length);
      } catch (e) { sessionEnded(e); /* otherwise keep what is shown */ }
    }, 15000);
    setBadge('offers', part.reply().length);
    settle(main);
  }

  /* ==================================================================================================
     OFFERS: one thread
     ================================================================================================== */
  function msgHtml(m, t) {
    if (m.kind === 'system' || m.sender_role === 'system') {
      return `<li class="msg sys" data-seq="${m.seq}"><span>${esc(m.body)}</span><time datetime="${esc(m.created_at)}">${esc(fmt.dateTime(m.created_at))}</time></li>`;
    }
    const who = m.mine ? 'You' : m.sender_role === 'buyer' ? t.buyer.name : m.sender_role === 'seller' ? 'Seller' : 'Chunky Dunky';
    const amt = m.amount != null && (m.kind === 'offer' || m.kind === 'counter')
      ? `<div class="msg-amt"><span class="lbl">${m.kind === 'offer' ? 'Offer' : 'Counter-offer'}</span><strong>${esc(inr(m.amount))}</strong></div>` : '';
    return `<li class="msg ${m.mine ? 'mine' : 'theirs'}" data-seq="${m.seq}"><div class="bubble"><div class="msg-who">${esc(who)}</div>${amt}${m.body ? `<p>${esc(m.body)}</p>` : ''}<time datetime="${esc(m.created_at)}">${esc(fmt.dateTime(m.created_at))}</time></div></li>`;
  }

  async function pageThread(main, ctx, threadId) {
    const alive = begin(main, 'Offer');
    let data;
    try { data = await BNL.get('/offers/' + threadId); }
    catch (e) {
      if (!alive()) return;
      if (e.status === 404 || e.status === 400) {
        main.innerHTML = `<div class="card"><h2>Negotiation not found</h2><p>This negotiation does not exist, or it is not on your store.</p><a class="btn" href="#/offers">Back to offers</a></div>`;
        settle(main); return;
      }
      throw e;
    }
    if (!alive()) return;
    let t = data.thread, msgs = data.messages;
    const meId = BNL.auth.me && BNL.auth.me.id;
    if (t.my_role !== 'seller') {
      main.innerHTML = `<div class="card"><h2>This is one of your purchases</h2><p>You started this negotiation as a buyer, so it lives in the shop, not in your seller dashboard.</p><a class="btn btn-primary" href="/#/offers/${esc(encodeURIComponent(t.id))}">Open it in the shop</a> <a class="btn" href="#/offers">Back to offers</a></div>`;
      settle(main); return;
    }

    main.innerHTML = `<div id="thr-root">
      <div class="page-head"><div><a class="back" href="#/offers">← All offers</a><h1 id="thr-title"></h1><p id="thr-sub"></p></div><div class="row" id="thr-links"></div></div>
      <div class="thr">
        <div class="thr-side">
          <section class="card" id="thr-info" aria-label="Deal summary"></section>
          <section class="card" id="thr-offer" aria-label="Respond to the offer"></section>
        </div>
        <section class="card thr-chat" aria-label="Conversation">
          <ol class="log" id="thr-log" role="log" aria-live="polite" aria-label="Conversation with ${esc(t.buyer.name)}" tabindex="0"></ol>
          <div id="thr-chat"></div>
        </section>
      </div></div>`;
    const root = $('#thr-root', main);
    const info = $('#thr-info', main), offerBox = $('#thr-offer', main), log = $('#thr-log', main), chatBox = $('#thr-chat', main);
    const rendered = new Set();
    let offerSig = null, chatSig = null;
    const eff = () => t.effective_status;
    const canAct = () => t.my_turn && eff() === 'open';
    const canDecline = () => eff() === 'open' || eff() === 'accepted';
    const canChat = () => ['open', 'accepted', 'completed'].includes(eff());
    const minPct = () => (BNL.config && BNL.config.min_offer_pct) || 20;

    function renderHeader() {
      $('#thr-title', main).textContent = (t.subject && t.subject.title) || 'Negotiation';
      $('#thr-sub', main).textContent = `${KIND_LABEL[t.kind] || 'Negotiation'} from ${t.buyer.name}`;
      $('#thr-links', main).innerHTML = t.kind === 'product' && t.subject && t.subject.id
        ? `<a class="btn btn-sm" href="/#/product/${esc(encodeURIComponent(t.subject.id))}" target="_blank" rel="noopener">View product<span class="sr-only"> (opens in a new tab)</span></a>` : '';
    }
    function renderInfo() {
      const st = eff();
      const facts = [['Buyer', esc(t.buyer.name)], ['Type', esc(KIND_LABEL[t.kind] || t.kind)], ['Status', Dash.badge(st)]];
      if (t.list_price != null) facts.push([t.kind === 'flex' ? 'Estimated value' : 'List price', esc(inr(t.list_price))]);
      if (t.last_offer_amount != null) facts.push(['Latest offer', `${esc(inr(t.last_offer_amount))} <small>${t.last_offer_by === meId ? '(yours)' : '(from the buyer)'}</small>`]);
      if (t.agreed_price != null) facts.push(['Agreed price', `<strong>${esc(inr(t.agreed_price))}</strong>`]);
      let banner = '';
      if (st === 'open') banner = t.my_turn ? '<p class="turn yes"><strong>Your move.</strong> Accept the offer, send a counter-offer, or decline.</p>'
        : '<p class="turn"><strong>Waiting for the buyer</strong> to answer. You can still chat or decline.</p>';
      else if (st === 'accepted') {
        banner = t.kind === 'product'
          ? `<p class="turn yes"><strong>Deal agreed at ${esc(inr(t.agreed_price))}.</strong> The price is locked for the buyer until <time datetime="${esc(t.expires_at || '')}">${esc(fmt.dateTime(t.expires_at))}</time> (<span id="cd" class="mono"></span> left). If they do not buy in time, the deal expires.</p>`
          : `<p class="turn yes"><strong>Quote accepted at ${esc(inr(t.agreed_price))}.</strong> The agreed price is recorded. Continue the conversation in the chat.</p>`;
      } else if (st === 'completed') banner = '<p class="turn"><strong>Sold.</strong> The buyer bought this piece at the agreed price.</p>';
      else if (st === 'expired') banner = `<p class="turn"><strong>Expired.</strong> The buyer did not buy within the 48-hour window${t.expires_at ? ` (ended ${esc(fmt.dateTime(t.expires_at))})` : ''}.</p>`;
      else if (st === 'declined') banner = '<p class="turn"><strong>Declined.</strong> This negotiation is closed.</p>';
      info.innerHTML = `<h2>Summary</h2>${banner}<dl class="facts">${facts.map(([k, val]) => `<div><dt>${esc(k)}</dt><dd>${val}</dd></div>`).join('')}</dl>`;
      tickCountdown();
    }
    function tickCountdown() {
      const c = $('#cd', main);
      if (!c || !t.expires_at) return;
      const cd = fmt.countdown(new Date(t.expires_at).getTime() - BNL.clock.now());
      c.textContent = cd.done ? 'expired' : `${cd.d ? cd.d + 'd ' : ''}${cd.h}h ${String(cd.m).padStart(2, '0')}m ${String(cd.s).padStart(2, '0')}s`;
    }

    function renderOffer() {
      const sig = `${eff()}|${t.my_turn}|${t.last_offer_amount}|${t.last_offer_by}|${t.list_price}`;
      if (sig === offerSig) return;
      offerSig = sig;
      if (!canDecline()) { offerBox.hidden = true; offerBox.innerHTML = ''; return; }
      offerBox.hidden = false;
      const acting = canAct();
      const lo = t.list_price != null ? Math.ceil((t.list_price * minPct()) / 100) : null;
      const range = t.list_price != null ? `Between ${inr(lo)} (${minPct()}% of the ${t.kind === 'flex' ? 'estimated value' : 'list price'}) and ${inr(t.list_price)}.` : 'Enter the amount you propose.';
      offerBox.innerHTML = `
        <h2>${acting ? 'Your move' : 'Respond'}</h2>
        ${acting ? '' : `<p class="muted">${eff() === 'accepted' ? 'The deal is agreed. You can still withdraw it if you cannot go ahead.' : 'Accept and counter unlock when the buyer makes an offer or counters.'}</p>`}
        ${eff() === 'open' ? `
        <div class="row act-row">
          <button type="button" class="btn btn-ok" id="btn-accept" ${acting ? '' : 'disabled'}>Accept ${t.last_offer_amount != null ? esc(inr(t.last_offer_amount)) : 'offer'}</button>
        </div>
        <form id="counter-form" novalidate>
          <div class="field"><label for="cnt-amt">Counter-offer (₹)</label><input id="cnt-amt" inputmode="decimal" autocomplete="off" ${acting ? '' : 'disabled'} aria-describedby="cnt-hint cnt-err"><div class="hint" id="cnt-hint">${esc(range)}</div><div class="field-error" id="cnt-err"></div></div>
          <div class="field"><label for="cnt-note">Note with your counter (optional)</label><input id="cnt-note" maxlength="2000" autocomplete="off" ${acting ? '' : 'disabled'}></div>
          <button class="btn btn-primary" id="btn-counter" ${acting ? '' : 'disabled'}>Send counter-offer</button>
        </form>` : ''}
        <div class="row act-row"><button type="button" class="btn btn-danger" id="btn-decline">${eff() === 'accepted' ? 'Withdraw this deal' : 'Decline'}</button></div>`;
    }

    function renderLog() {
      const stick = !rendered.size || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      const fresh = msgs.filter((m) => !rendered.has(m.id));
      if (!fresh.length) return;
      log.insertAdjacentHTML('beforeend', fresh.map((m) => msgHtml(m, t)).join(''));
      fresh.forEach((m) => rendered.add(m.id));
      if (stick) log.scrollTop = log.scrollHeight;
    }
    function renderChat() {
      const sig = String(canChat());
      if (sig === chatSig) return;
      chatSig = sig;
      chatBox.innerHTML = canChat() ? `
        <form id="chat-form" class="chat-form" novalidate>
          <label class="sr-only" for="chat-body">Message to ${esc(t.buyer.name)}</label>
          <textarea id="chat-body" rows="2" maxlength="2000" placeholder="Write a message to ${esc(t.buyer.name)}…"></textarea>
          <button class="btn btn-primary" id="btn-chat">Send</button>
        </form><div class="field-error" id="chat-err"></div>`
        : '<p class="muted closed-note">This negotiation is closed, so messages can no longer be sent.</p>';
    }
    const lastSeq = () => msgs.reduce((mx, m) => Math.max(mx, m.seq), 0);
    function apply(nt, nm) {
      t = nt; msgs = nm;
      renderHeader(); renderInfo(); renderOffer(); renderLog(); renderChat();
    }
    apply(t, msgs);

    /* ---- actions */
    const afterAction = (r) => { apply(r.thread, r.messages); refreshOffersBadge(); };
    root.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'btn-accept') {
        const ok = await Dash.confirm(`Accept ${inr(t.last_offer_amount)} for "${(t.subject && t.subject.title) || 'this piece'}"?${t.kind === 'product' ? ' The buyer will be able to buy it at this price for 48 hours.' : ' The agreed price will be recorded.'}`, { okText: 'Accept offer' });
        if (!ok) return;
        const r = await run(b, () => BNL.post(`/offers/${t.id}/accept`), 'Offer accepted');
        if (r) afterAction(r); else reloadThread();
      } else if (b.id === 'btn-decline') {
        const reason = await Dash.prompt(eff() === 'accepted' ? 'Withdraw this deal' : 'Decline this offer', { label: 'Message to the buyer (optional)', okText: eff() === 'accepted' ? 'Withdraw deal' : 'Decline offer' });
        if (reason === null) return;
        const r = await run(b, () => BNL.post(`/offers/${t.id}/decline`, reason ? { body: reason } : {}), 'Negotiation closed');
        if (r) afterAction(r); else reloadThread();
      }
    });
    root.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (e.target.id === 'counter-form') {
        const inp = $('#cnt-amt', main), err = $('#cnt-err', main), btn = $('#btn-counter', main);
        err.textContent = ''; inp.removeAttribute('aria-invalid');
        const m = parseMoneyInput(inp.value);
        let msg = '';
        if (m.empty) msg = 'Enter your counter-offer';
        else if (m.error) msg = m.error;
        else if (t.list_price != null && m.n > t.list_price) msg = `A counter cannot be higher than ${inr(t.list_price)}`;
        else if (t.list_price != null && m.n < (t.list_price * minPct()) / 100) msg = `A counter must be at least ${inr(Math.ceil((t.list_price * minPct()) / 100))} (${minPct()}% of ${t.kind === 'flex' ? 'the estimated value' : 'the list price'})`;
        if (msg) { err.textContent = msg; inp.setAttribute('aria-invalid', 'true'); inp.focus(); return; }
        const note2 = $('#cnt-note', main).value.trim();
        const r = await run(btn, () => BNL.post(`/offers/${t.id}/counter`, note2 ? { amount: m.n, body: note2 } : { amount: m.n }), 'Counter-offer sent');
        if (r) afterAction(r); else reloadThread();
      } else if (e.target.id === 'chat-form') {
        const ta = $('#chat-body', main), btn = $('#btn-chat', main), err = $('#chat-err', main);
        err.textContent = '';
        const body = ta.value.trim();
        if (!body) { err.textContent = 'Write a message first'; ta.focus(); return; }
        const r = await run(btn, () => BNL.post(`/offers/${t.id}/messages`, { body }));
        if (r) { ta.value = ''; afterAction(r); ta.focus(); } else reloadThread();
      }
    });
    root.addEventListener('input', (e) => {
      if (e.target.id === 'cnt-amt' && e.target.getAttribute('aria-invalid') === 'true') { e.target.removeAttribute('aria-invalid'); const er = $('#cnt-err', main); if (er) er.textContent = ''; }
      if (e.target.id === 'chat-body') { const er = $('#chat-err', main); if (er) er.textContent = ''; }
    });
    root.addEventListener('keydown', (e) => {
      if (e.target.id === 'chat-body' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('#chat-form', main).requestSubmit(); }
    });
    // after a failed action the screen may be stale (for example the buyer just declined): refresh quietly
    async function reloadThread() {
      try { const full = await BNL.get('/offers/' + threadId); if (alive()) apply(full.thread, full.messages); } catch (_) { /* poll will retry */ }
    }

    /* ---- live updates: poll for newer messages every 4 s while this thread is open */
    let busy = false;
    startPoll(async () => {
      if (busy || !alive()) return;
      busy = true;
      try {
        const r = await BNL.get(`/offers/${threadId}/messages`, { after_seq: lastSeq() });
        if (!alive()) return;
        if (r.items && r.items.length) {
          const full = await BNL.get('/offers/' + threadId);
          if (alive()) { apply(full.thread, full.messages); refreshOffersBadge(); }
        }
      } catch (e) { sessionEnded(e); /* otherwise transient: try again on the next tick */ } finally { busy = false; }
    }, 4000);
    startPoll(tickCountdown, 1000, { whenHidden: true });
    settle(main);
  }

  /* ==================================================================================================
     STORE PROFILE
     ================================================================================================== */
  async function pageStore(main, ctx) {
    const alive = begin(main, 'Store profile');
    const { seller } = await BNL.get('/seller/me');
    if (!alive()) return;
    const po = (seller.payout_info && typeof seller.payout_info === 'object') ? seller.payout_info : {};
    const link = `${location.origin}/#/store/${encodeURIComponent(seller.slug)}`;
    main.innerHTML = `
      ${Dash.pageHead('Store profile', 'How your store looks to shoppers.')}
      <div class="grid c2 store-grid">
        <section class="card" aria-labelledby="sp-h1">
          <h2 id="sp-h1">Public store</h2>
          <dl class="facts">
            <div><dt>Approval status</dt><dd>${Dash.badge(seller.status)}</dd></div>
            <div><dt>Verified seller</dt><dd>${seller.verified ? 'Yes' : 'Not yet'}</dd></div>
            <div><dt>Rating</dt><dd>${seller.rating != null ? esc(seller.rating) + ' / 5' : '-'}${seller.reviews_count ? ` <small>(${esc(seller.reviews_count)} reviews)</small>` : ''}</dd></div>
            <div><dt>Selling since</dt><dd>${esc(seller.since || '-')}</dd></div>
          </dl>
          <div class="field"><label for="sp-link">Your public store link</label>
            <div class="copy-row"><input id="sp-link" class="input" readonly value="${esc(link)}"><button type="button" class="btn" id="sp-copy">Copy link</button></div>
          </div>
          <a class="btn" href="/#/store/${esc(encodeURIComponent(seller.slug))}" target="_blank" rel="noopener">Open public store<span class="sr-only"> (opens in a new tab)</span></a>
        </section>
        <form class="card" id="sp-form" novalidate aria-labelledby="sp-h2">
          <h2 id="sp-h2">Edit details</h2>
          <div class="field"><label for="sp-store_name">Store name<span class="req" aria-hidden="true"> *</span><span class="sr-only"> (required)</span></label><input id="sp-store_name" name="store_name" maxlength="60" required autocomplete="organization" value="${esc(seller.store_name)}" aria-describedby="sp-err-store_name"><div class="field-error" id="sp-err-store_name"></div></div>
          <div class="field"><label for="sp-city">City</label><input id="sp-city" name="city" maxlength="60" autocomplete="address-level2" value="${esc(seller.city || '')}"></div>
          <div class="field"><label for="sp-bio">Bio</label><textarea id="sp-bio" name="bio" rows="4" maxlength="500" aria-describedby="sp-bio-count">${esc(seller.bio || '')}</textarea><div class="hint" id="sp-bio-count" aria-live="off"></div></div>
          <fieldset class="payout">
            <legend>Payout details</legend>
            <p class="note warn inline" role="note"><strong>Not used in this version.</strong> There are no payouts yet and payments are simulated, so nothing here is used to pay you. Do not enter bank account numbers.</p>
            <div class="field"><label for="sp-payee">Payee name</label><input id="sp-payee" maxlength="80" autocomplete="off" value="${esc(po.payee_name || '')}"></div>
            <div class="field"><label for="sp-upi">UPI ID</label><input id="sp-upi" maxlength="80" autocomplete="off" value="${esc(po.upi_id || '')}" aria-describedby="sp-err-upi"><div class="field-error" id="sp-err-upi"></div></div>
            <div class="field"><label for="sp-pnote">Note</label><input id="sp-pnote" maxlength="200" autocomplete="off" value="${esc(po.note || '')}"></div>
          </fieldset>
          <div class="error-text" id="sp-formerr" role="alert"></div>
          <div class="form-actions"><button class="btn btn-primary" id="sp-save">Save changes</button></div>
        </form>
      </div>`;
    const bio = $('#sp-bio', main), cnt = $('#sp-bio-count', main);
    const upd = () => { cnt.textContent = `${bio.value.length} / 500 characters`; };
    bio.addEventListener('input', upd); upd();
    $('#sp-copy', main).addEventListener('click', async (e) => {
      const input = $('#sp-link', main);
      try { await navigator.clipboard.writeText(input.value); Dash.toast('Store link copied', 'ok'); }
      catch (_) { input.select(); try { document.execCommand('copy'); Dash.toast('Store link copied', 'ok'); } catch (__) { Dash.toast('Press Ctrl+C to copy the selected link'); } }
    });
    const form = $('#sp-form', main);
    form.addEventListener('input', (e) => {
      const t = e.target;
      if (t.getAttribute && t.getAttribute('aria-invalid') === 'true') { t.removeAttribute('aria-invalid'); const er = $('#sp-err-' + t.id.replace('sp-', ''), main); if (er) er.textContent = ''; }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#sp-save', main);
      $('#sp-formerr', main).textContent = '';
      ['store_name', 'upi'].forEach((n) => { $('#sp-err-' + n, main).textContent = ''; const i = $('#sp-' + (n === 'upi' ? 'upi' : n), main); i.removeAttribute('aria-invalid'); });
      const name = $('#sp-store_name', main).value.trim(), upi = $('#sp-upi', main).value.trim();
      let bad = null;
      if (name.length < 2) bad = ['store_name', 'Your store name needs at least 2 characters'];
      else if (upi && !/^[\w.\-]{2,}@[A-Za-z][\w.\-]*$/.test(upi)) bad = ['upi', 'That does not look like a UPI ID (for example name@bank)'];
      if (bad) { const i = $('#sp-' + bad[0], main); $('#sp-err-' + bad[0], main).textContent = bad[1]; i.setAttribute('aria-invalid', 'true'); i.focus(); return; }
      const payout = { ...po };
      [['payee_name', '#sp-payee'], ['upi_id', '#sp-upi'], ['note', '#sp-pnote']].forEach(([k, sel]) => { const val = $(sel, main).value.trim(); if (val) payout[k] = val; else delete payout[k]; });
      const body = { store_name: name, city: $('#sp-city', main).value.trim(), bio: bio.value.trim(), payout_info: payout };
      btn.disabled = true;
      try {
        await BNL.patch('/seller/me', body);
        Dash.toast('Store profile saved', 'ok');
        BNL.auth.refreshMe().catch(() => {});
        ctx.reload();
      } catch (err) { $('#sp-formerr', main).textContent = errText(err); btn.disabled = false; sessionEnded(err); }
    });
    settle(main);
  }

  /* ==================================================================================================
     FLEX WALL
     ================================================================================================== */
  async function pageFlex(main, ctx) {
    const alive = begin(main, 'Flex Wall');
    let me = BNL.auth.me;
    try { me = (await BNL.auth.refreshMe()) || me; } catch (_) { /* use the cached profile */ }
    if (!alive()) return;
    const handle = me && me.flex_handle;
    main.innerHTML = `
      ${Dash.pageHead('Flex Wall', 'The collector community: show off your own pieces and take quotes.')}
      <div class="grid c2">
        <section class="card" aria-labelledby="fx-h1">
          <h2 id="fx-h1">Manage your wall</h2>
          <p>${handle ? 'Add pieces from your own collection, set them public or private, and see who sent quotes.' : 'You have not set up a Flex Wall yet. Pick a handle and add your first piece.'}</p>
          <p class="muted">Quotes from collectors land in your <a href="#/offers">Offers</a> inbox, next to your product offers.</p>
          <a class="btn btn-primary" href="/flex/?me=1">${handle ? 'Manage my wall' : 'Set up my wall'}</a>
        </section>
        <section class="card" aria-labelledby="fx-h2">
          <h2 id="fx-h2">Your public wall</h2>
          ${handle
    ? `<p>Collectors can find you at <strong class="mono">@${esc(handle)}</strong>.</p><a class="btn" href="/flex/?u=${esc(encodeURIComponent(handle))}">Open my public wall</a>`
    : '<p class="muted">Your public wall appears here once you have chosen a handle.</p>'}
          <p><a href="/flex/">Browse the community Flex Wall</a></p>
        </section>
      </div>`;
    settle(main);
  }

  /* ==================================================================================================
     accessibility patches for the shared kit (labels, modal focus), applied from here so /shared stays untouched
     ================================================================================================== */
  let uid = 0;
  function fixLabels(root) {
    $$('.field', root).forEach((f) => {
      const l = f.querySelector('label:not([for])'), c = f.querySelector('input,select,textarea');
      if (!l || !c) return;
      if (!c.id) c.id = 'fld-' + (++uid);
      l.htmlFor = c.id;
    });
  }
  // The page is hash-routed, so the skip link must NOT change location.hash (the router would bounce to Overview): move focus instead.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a.skip-link');
    if (!a) return;
    e.preventDefault();
    const m = $('#dMain');
    if (m) { m.focus(); m.scrollIntoView({ block: 'start' }); }
  });
  let lastOutside = null;
  document.addEventListener('focusin', (e) => { if (!e.target.closest('.dmodal')) lastOutside = e.target; });
  document.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.classList.add('broken'); }, true);
  new MutationObserver((muts) => {
    for (const m of muts) {
      m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        if (n.classList.contains('dmodal')) {
          fixLabels(n);
          const card = $('.dmodal-card', n), h = $('h2', n);
          if (h) { h.id = h.id || 'dm-title'; card.setAttribute('aria-labelledby', h.id); }
          n.addEventListener('keydown', (e) => {
            if (e.key !== 'Tab') return;
            const f = $$('button,input,textarea,select,a[href]', card).filter((x) => !x.disabled);
            if (!f.length) return;
            const first = f[0], last = f[f.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
          });
        } else if (n.matches('.gate, .field') || n.querySelector('.field')) fixLabels(n.parentNode || n);
      });
      m.removedNodes.forEach((n) => {
        if (n.nodeType === 1 && n.classList.contains('dmodal') && lastOutside) {
          const t = lastOutside.isConnected ? lastOutside : $('#dMain');
          if (t) t.focus({ preventScroll: true });
        }
      });
    }
  }).observe(document.body, { childList: true, subtree: true });

  /* ---------------------------------------------------------------- go */
  Dash.boot({
    role: 'seller',
    sub: 'Seller',
    defaultPage: 'overview',
    pages: [
      { id: 'overview', label: 'Overview', render: guarded(pageOverview) },
      { id: 'products', label: 'Products', render: guarded(pageProducts) },
      { id: 'orders', label: 'Orders', badge: ordersBadge, render: guarded(pageOrders) },
      { id: 'offers', label: 'Offers', badge: offersBadge, render: guarded(pageOffers) },
      { id: 'store', label: 'Store profile', render: guarded(pageStore) },
      { id: 'flex', label: 'Flex Wall', render: guarded(pageFlex) },
    ],
  }).catch((e) => {
    const app = document.getElementById('app');
    app.innerHTML = `<div class="gate"><div class="card"><div class="gate-brand"><img src="/assets/brand/chunky-dunky-logo.png" alt="Chunky Dunky" width="146" height="70"><span class="gate-sub">Seller Portal</span></div><h1 class="sr-only">Chunky Dunky Seller</h1><p class="error-text">${esc(errText(e) || 'The dashboard could not start.')}</p><button class="btn" onclick="location.reload()">Reload</button></div></div>`;
  });
})();
