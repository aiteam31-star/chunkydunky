/* Chunky Dunky admin dashboard.
   Plain JS on top of the shared kit: /bnl-client.js (BNL) and /shared/dash.js (Dash).
   Pages (hash routes): #/overview  #/sellers  #/products  #/auctions[/<id>]  #/orders  #/offers[/<id>]  #/users  #/flex  #/audit

   SECURITY: every value that came from the API goes through esc() before it reaches innerHTML.
   Payments in this build are simulated: no real money moves anywhere. */
(function () {
  'use strict';

  const app = document.getElementById('app');
  if (!window.BNL || !window.Dash) {
    app.innerHTML = '<div class="gate"><div class="card"><div class="gate-brand"><img src="/assets/brand/chunky-dunky-logo.png" alt="Chunky Dunky" width="146" height="70"><span class="gate-sub">Admin Portal</span></div><h1 class="sr-only">Chunky Dunky Admin</h1><p class="error-text">The dashboard scripts did not load. Check your connection and reload.</p></div></div>';
    return;
  }

  const { esc, inr } = Dash;
  const enc = encodeURIComponent;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const DASH = '–';
  const when = (iso) => (iso ? BNL.fmt.dateTime(iso) : DASH);
  const day = (iso) => (iso ? BNL.fmt.date(iso) : DASH);
  const fullDate = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : DASH);
  const shortId = (id) => String(id || '').slice(0, 8).toUpperCase();
  const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'your local time'; } catch (_) { return 'your local time'; } })();

  /* ------------------------------------------------------------------ friendly API errors */
  const FIELD = {
    title: 'Title', description: 'Description', brand: 'Brand', starts_at: 'Start time', ends_at: 'End time', pass_token_amount: 'Pass amount',
    starting_bid: 'Starting bid', base_bid: 'Reserve', min_increment: 'Minimum increment', images: 'Images', cover_image: 'Cover image',
    snipe_window_seconds: 'Anti-sniping window', snipe_extension_seconds: 'Anti-sniping extension', reject_reason: 'Reason', body: 'Message', status: 'Status',
  };
  function friendly(e) {
    if (!e) return 'Something went wrong. Please try again.';
    const d = e.details;
    switch (e.code) {
      case 'NETWORK': return 'Network problem: check your connection and try again.';
      case 'UNAUTHENTICATED': return 'Your session has expired. Please sign in again.';
      case 'ACCOUNT_SUSPENDED': return 'This account is suspended.';
      case 'RATE_LIMITED': return 'Too many requests. Wait a moment, then try again.';
      case 'NOT_FOUND': return 'That record was not found. It may have been removed: refresh the page.';
      case 'HAS_PASSES': return 'Passes have already been sold for this auction, so this cannot be changed.';
      case 'HAS_ORDERS': return 'This item already has orders, so it cannot be deleted.';
      case 'NO_LOTS': return 'Add at least one lot before publishing the auction.';
      case 'IN_AUCTION': return 'That product is already in another auction lot.';
      case 'ITEM_UNAVAILABLE': return 'One of the linked products is no longer available.';
      case 'THREAD_CLOSED': return 'This negotiation is closed, so no more messages can be sent.';
      case 'PAYLOAD_TOO_LARGE': return 'That upload is too large.';
      case 'INTERNAL': case 'DB_ERROR': case 'SERVER_MISCONFIGURED': return 'The server had a problem. Please try again in a moment.';
      case 'UPLOAD_UNAVAILABLE': return 'Uploads are unavailable right now. Please try again later.';
      case 'VALIDATION': {
        let extra = '';
        if (Array.isArray(d) && d.length) extra = d.map((x) => `${FIELD[x.path] || x.path || 'Value'}: ${x.message}`).join('; ');
        else if (d && d.field) extra = `${FIELD[d.field] || d.field} is not valid`;
        const base = e.message && !/^validation/i.test(e.message) ? e.message : 'Please check the form.';
        return extra && !base.includes(extra) ? `${base} (${extra})` : base;
      }
      default: return (e.message && !/^HTTP_/.test(e.message) ? e.message : '') || (e.status >= 500 ? 'The server had a problem. Please try again.' : 'Something went wrong. Please try again.');
    }
  }
  Dash.errorMessage = friendly; // used by Dash.run, the sign-in gate and the page-load error card

  /** Session lost or role changed mid-session: let the kit notice (it re-renders the gate when the profile no longer fits). */
  function sessionCheck(e) {
    if (e && (e.status === 401 || e.status === 403 || e.code === 'ACCOUNT_SUSPENDED')) BNL.auth.refreshMe().catch(() => {});
  }

  /** Run an async action from a button: disables it while running, reports errors in `errEl` (modals) or as a toast. */
  async function act(btn, fn, okMsg, errEl) {
    if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
    if (errEl) errEl.textContent = '';
    try {
      const r = await fn();
      if (okMsg) Dash.toast(okMsg, 'ok');
      return r === undefined ? true : r;
    } catch (e) {
      if (!(e instanceof BNL.ApiError)) console.error(e);
      if (errEl) errEl.textContent = friendly(e); else Dash.toast(friendly(e), 'bad');
      sessionCheck(e);
      return undefined;
    } finally {
      if (btn && btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
    }
  }

  /* ------------------------------------------------------------------ small building blocks */
  const timers = new Set();
  let renderSeq = 0;
  function every(fn, ms) { const t = setInterval(fn, ms); timers.add(t); return t; }
  function stopTimer(t) { clearInterval(t); timers.delete(t); }
  function stopTimers() { timers.forEach(clearInterval); timers.clear(); }
  BNL.auth.onChange((p) => { if (!p) stopTimers(); });
  /** Call first in every page render. Returns alive(): false once the person navigated away (drop late async results). */
  function begin(main) {
    stopTimers();
    const my = ++renderSeq;
    return () => my === renderSeq && main.isConnected;
  }

  /** Make tables readable on phones: each cell gets its column label (CSS turns rows into cards under 700px). */
  function enhance(root) {
    $$('table.dtable', root).forEach((t) => {
      t.classList.add('stack');
      const heads = $$('thead th', t).map((th) => th.textContent.trim());
      $$('tbody tr', t).forEach((tr) => $$('td', tr).forEach((td, i) => { td.setAttribute('data-label', heads[i] || ''); }));
    });
    return root;
  }
  function setHtml(el, html) { el.innerHTML = html; return enhance(el); }

  /** Load -> draw with loading and error states. Out-of-order answers are ignored. opts.quiet keeps the old content while reloading. */
  async function paint(el, load, draw, opts = {}) {
    const my = (el._seq = (el._seq || 0) + 1);
    if (!opts.quiet) { el.innerHTML = '<div class="loading" role="status">Loading…</div>'; }
    el.setAttribute('aria-busy', 'true');
    try {
      const data = await load();
      if (my !== el._seq || !el.isConnected) return;
      draw(data);
      enhance(el);
    } catch (e) {
      if (my !== el._seq || !el.isConnected) return;
      if (!(e instanceof BNL.ApiError)) console.error(e);
      sessionCheck(e);
      el.innerHTML = `<div class="card err-card" role="alert"><h2>Could not load this list</h2><p class="error-text">${esc(friendly(e))}</p><button type="button" class="btn" data-retry>Try again</button></div>`;
      $('[data-retry]', el).onclick = () => paint(el, load, draw, opts);
    } finally {
      if (my === el._seq) el.removeAttribute('aria-busy');
    }
  }

  function on(root, evt, selector, fn) {
    root.addEventListener(evt, (e) => {
      const t = e.target.closest(selector);
      if (t && root.contains(t)) fn(t, e);
    });
  }

  const tabsHtml = (tabs, cur, label) =>
    `<div class="tabs" role="group" aria-label="${esc(label)}">${tabs.map((t) =>
      `<button type="button" data-tab="${esc(t.id)}" class="${t.id === cur ? 'on' : ''}" aria-pressed="${t.id === cur}">${esc(t.label)}${t.count != null ? ` <span class="tab-count">${esc(t.count)}</span>` : ''}</button>`).join('')}</div>`;

  function pagerHtml(total, page, size) {
    const pages = Math.max(1, Math.ceil(total / size));
    if (pages <= 1) return total ? `<p class="pager-note">${plural(total, 'result')}</p>` : '';
    return `<nav class="pager" aria-label="Pagination"><button type="button" class="btn btn-sm" data-pg="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Previous</button>
      <span>Page ${page} of ${pages} · ${total} total</span>
      <button type="button" class="btn btn-sm" data-pg="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next</button></nav>`;
  }

  const chip = (cls, label) => `<span class="badge b-${cls}">${esc(label)}</span>`;
  const roleChip = (role) => `<span class="badge ${role === 'admin' ? 'b-dark' : role === 'seller' ? 'b-info' : 'b-muted'}">${esc(role)}</span>`;
  const person = (name, email, extra = '') => `<div class="who"><span class="t">${esc(name || DASH)}</span>${email ? `<small>${esc(email)}</small>` : ''}${extra}</div>`;
  const cardHead = (title, right = '', id = '') => `<div class="card-head"><h2${id ? ` id="${id}"` : ''}>${esc(title)}</h2>${right}</div>`;

  /** "Rs 1.2L" style compact money for chart labels. */
  function compactInr(n) {
    n = Number(n) || 0;
    if (n >= 1e7) return '₹' + (n / 1e7).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, '') + 'Cr';
    if (n >= 1e5) return '₹' + (n / 1e5).toFixed(n >= 1e6 ? 0 : 1).replace(/\.0$/, '') + 'L';
    if (n >= 1e3) return '₹' + (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
    return '₹' + Math.round(n);
  }

  /* local datetime <-> ISO (datetime-local inputs are in the browser's time zone) */
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const fromLocalInput = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

  function fmtCountdown(ms) {
    const t = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(t / 86400), h = Math.floor((t % 86400) / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return (d ? d + 'd ' : '') + `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  function tickCountdowns(root) {
    $$('.cd', root).forEach((el) => {
      const end = Date.parse(el.dataset.end);
      if (!Number.isFinite(end)) { el.textContent = DASH; return; }
      const ms = end - BNL.clock.now();
      el.textContent = ms <= 0 ? (el.dataset.zero || '00:00:00') : fmtCountdown(ms);
    });
  }

  // (accessible dialogs, label pairing and the 'Not authorised' heading now live in shared/dash.js)

  $('#skipLink').addEventListener('click', (e) => { e.preventDefault(); const m = document.getElementById('dMain'); if (m) m.focus(); });

  /* ------------------------------------------------------------------ sidebar badges (pending sellers / pending products) */
  const isAdmin = () => !!BNL.auth.me && BNL.auth.me.role === 'admin';
  const badgeFns = {
    sellers: async () => (isAdmin() ? (await BNL.get('/admin/sellers', { status: 'pending', page_size: 1 })).total : 0),
    products: async () => (isAdmin() ? (await BNL.get('/admin/products', { status: 'pending', page_size: 1 })).total : 0),
  };
  async function updateBadges() {
    for (const [id, fn] of Object.entries(badgeFns)) {
      try {
        const n = await fn();
        const el = $(`[data-badge="${id}"]`);
        if (el) { el.textContent = n; el.hidden = !n; el.setAttribute('aria-label', `${n} pending`); }
      } catch (_) { /* badges are optional */ }
    }
  }

  /* ------------------------------------------------------------------ UI state that survives tab switches */
  const UI = {
    sellers: { tab: 'pending', page: 1 },
    products: { tab: 'pending', q: '', page: 1 },
    auctions: { tab: 'all' },
    orders: { page: 1 },
    offers: { kind: '', status: '', page: 1 },
    users: { role: '', q: '', page: 1 },
    flex: { tab: 'items', status: '', q: '', page: 1 },
    audit: { page: 1 },
  };
  let lastHash = null;
  function after(main, title) {
    document.title = `${title} | Admin | Chunky Dunky`;
    if (lastHash !== null && lastHash !== location.hash) { const h = $('h1', main); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
    lastHash = location.hash;
    // on phones the section bar scrolls sideways: keep the current section in view
    const cur = $('#dNav a.on');
    if (cur && cur.scrollIntoView) { try { cur.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_) { /* old browsers */ } }
  }

  /* ================================================================== OVERVIEW */
  function statCard({ label, value, parts, href }) {
    return `<a class="stat stat-link" href="${esc(href)}"><span>${esc(label)}</span><strong>${value}</strong>
      <small class="stat-parts">${parts.map(([k, v, hot]) => `<em${hot ? ' class="hot"' : ''}>${v === '' ? '' : `<b>${v}</b> `}${esc(k)}</em>`).join('')}</small></a>`;
  }
  function chartHtml(days, metric) {
    const vals = days.map((d) => (metric === 'gmv' ? d.total : d.count));
    const max = Math.max(0, ...vals);
    const H = 120;
    const label = (d) => new Date(d.day + 'T00:00:00Z');
    return `<ol class="bars" aria-label="${metric === 'gmv' ? 'Sales value' : 'Orders'} per day, last 14 days">${days.map((d, i) => {
      const v = vals[i];
      const h = max > 0 ? Math.max(v > 0 ? 4 : 1, Math.round((v / max) * H)) : 1;
      const dt = label(d);
      const dn = dt.getUTCDate();
      const mon = dt.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
      return `<li class="${v > 0 ? 'has' : ''}"><span class="bv">${v > 0 ? (metric === 'gmv' ? compactInr(v) : v) : ''}</span>
        <span class="bar" style="height:${h}px"></span>
        <span class="bd">${dn}<small>${i === 0 || dn === 1 ? esc(mon) : ''}</small><span class="sr-only"> ${esc(mon)}: ${plural(d.count, 'order')}, ${esc(inr(d.total))}</span></span></li>`;
    }).join('')}</ol>`;
  }

  async function renderOverview(main) {
    const alive = begin(main);
    const [s, dbAuc] = await Promise.all([BNL.get('/admin/stats'), BNL.get('/admin/auctions').catch(() => ({ items: [] }))]);
    if (!alive()) return;
    const u = s.users, sl = s.sellers, pr = s.products, of = s.offers, fx = s.flex;
    const localAucs = window.BNL_SCHEDULE ? window.BNL_SCHEDULE.getAdminList(BNL.clock.now(), (dbAuc && dbAuc.items) || []) : [];
    const au = {
      scheduled: (s.auctions.scheduled || 0) + localAucs.filter((a) => statusOf(a) === 'scheduled').length,
      live: (s.auctions.live || 0) + localAucs.filter((a) => statusOf(a) === 'live').length,
      ended: (s.auctions.ended || 0) + localAucs.filter((a) => statusOf(a) === 'ended').length,
    };
    const totalOrders = s.orders_by_day.reduce((n, d) => n + d.count, 0);
    const totalGmv = s.orders_by_day.reduce((n, d) => n + d.total, 0);
    let metric = 'orders';

    main.innerHTML = `<div class="page">
      ${Dash.pageHead('Overview', 'The marketplace at a glance. Payments are simulated, so order values are demo money.', '<button type="button" class="btn" id="ovRefresh">Refresh</button>')}
      <div class="stat-grid">
        ${statCard({ label: 'Users', value: u.customers + u.sellers + u.admins, href: '#/users', parts: [['customers', u.customers], ['sellers', u.sellers], ['admins', u.admins]] })}
        ${statCard({ label: 'Sellers', value: sl.pending + sl.approved + sl.suspended, href: '#/sellers', parts: [['pending', sl.pending, sl.pending > 0], ['approved', sl.approved], ['suspended', sl.suspended]] })}
        ${statCard({ label: 'Products', value: pr.pending + pr.live + pr.sold + pr.rejected, href: '#/products', parts: [['pending', pr.pending, pr.pending > 0], ['live', pr.live], ['sold', pr.sold], ['rejected', pr.rejected]] })}
        ${statCard({ label: 'Orders', value: s.orders.count, href: '#/orders', parts: [['in the last 14 days', totalOrders]] })}
        ${statCard({ label: 'GMV (simulated)', value: esc(inr(s.orders.gmv)), href: '#/orders', parts: [['average order', esc(inr(s.orders.count ? s.orders.gmv / s.orders.count : 0))]] })}
        ${statCard({ label: 'Offers', value: of.open + of.accepted, href: '#/offers', parts: [['open', of.open], ['accepted', of.accepted]] })}
        ${statCard({ label: 'Auctions', value: au.scheduled + au.live, href: '#/auctions', parts: [['scheduled', au.scheduled], ['live', au.live, au.live > 0], ['ended', au.ended]] })}
        ${statCard({ label: 'Flex Wall', value: fx.items, href: '#/flex', parts: [['profiles', fx.profiles], ['active items', fx.items], ['open quotes', fx.open_quotes]] })}
      </div>
      <section class="card" aria-labelledby="chTitle">
        <div class="card-head"><h2 id="chTitle">Orders, last 14 days</h2>
          <div class="seg" role="group" aria-label="Chart metric"><button type="button" data-m="orders" aria-pressed="true" class="on">Orders</button><button type="button" data-m="gmv" aria-pressed="false">Sales value</button></div></div>
        <div id="chart"></div>
        <p class="chart-note" id="chartNote"></p>
      </section>
      <div class="grid c2 mt">
        <section class="card" aria-labelledby="roTitle">${cardHead('Recent orders', '<a class="btn btn-sm" href="#/orders">All orders</a>', 'roTitle')}<div id="recentOrders"></div></section>
        <section class="card" aria-labelledby="rsTitle">${cardHead('Recent sign-ups', '<a class="btn btn-sm" href="#/users">All users</a>', 'rsTitle')}<div id="recentSignups"></div></section>
      </div></div>`;
    const page = main.firstElementChild;

    const drawChart = () => {
      $('#chart', main).innerHTML = chartHtml(s.orders_by_day, metric);
      $('#chartNote', main).textContent = totalOrders
        ? `${plural(totalOrders, 'order')} worth ${inr(totalGmv)} in the last 14 days.`
        : 'No orders in the last 14 days yet. Bars appear here as soon as customers check out.';
    };
    drawChart();
    on(page, 'click', '.seg [data-m]', (b) => {
      metric = b.dataset.m;
      $$('.seg button', page).forEach((x) => { const on_ = x === b; x.classList.toggle('on', on_); x.setAttribute('aria-pressed', on_); });
      drawChart();
    });
    $('#ovRefresh', main).onclick = () => { renderOverview(main); updateBadges(); };

    setHtml($('#recentOrders', main), Dash.table({
      empty: 'No orders yet',
      rows: s.recent.orders,
      columns: [
        { label: 'Order', render: (o) => `<button type="button" class="btn-link mono" data-order="${esc(o.id)}">#${esc(shortId(o.id))}</button>` },
        { label: 'Buyer', render: (o) => person(o.buyer && o.buyer.name, o.buyer && o.buyer.email) },
        { label: 'Total', num: true, render: (o) => esc(inr(o.total)) },
        { label: 'Placed', render: (o) => esc(when(o.created_at)) },
      ],
    }));
    on($('#recentOrders', main), 'click', '[data-order]', (b) => {
      const o = s.recent.orders.find((x) => x.id === b.dataset.order);
      if (o) orderModal(o);
    });
    setHtml($('#recentSignups', main), Dash.table({
      empty: 'No sign-ups yet',
      rows: s.recent.signups,
      columns: [
        { label: 'User', render: (x) => person(x.name, x.email) },
        { label: 'Role', render: (x) => roleChip(x.role) },
        { label: 'Status', render: (x) => Dash.badge(x.status) },
        { label: 'Joined', render: (x) => esc(when(x.created_at)) },
      ],
    }));
    after(main, 'Overview');
  }

  /* ================================================================== SELLERS */
  const SELLER_TABS = [{ id: 'pending', label: 'Pending' }, { id: 'approved', label: 'Approved' }, { id: 'suspended', label: 'Suspended' }, { id: 'all', label: 'All' }];

  async function renderSellers(main) {
    const alive = begin(main);
    const st = UI.sellers;
    const PAGE = 50;
    main.innerHTML = `<div class="page">${Dash.pageHead('Sellers', 'Approve applications, suspend stores and mark trusted sellers as verified.')}
      <div id="tabs"></div><div id="list"></div></div>`;
    const tabs = $('#tabs', main), list = $('#list', main);
    let items = [];
    const drawTabs = () => { tabs.innerHTML = tabsHtml(SELLER_TABS, st.tab, 'Seller status'); };
    const load = (quiet) => paint(list, () => BNL.get('/admin/sellers', { status: st.tab === 'all' ? undefined : st.tab, page: st.page, page_size: PAGE }), (r) => {
      items = r.items;
      setHtml(list, Dash.table({
        empty: st.tab === 'pending' ? 'No applications waiting' : 'No sellers in this view',
        rows: items,
        columns: [
          { label: 'Store', render: (x) => `<div class="who"><span class="t">${esc(x.seller.store_name)}</span><small>${esc(x.seller.slug)}${x.seller.city ? ' · ' + esc(x.seller.city) : ''}</small></div>` },
          { label: 'Owner', render: (x) => person(x.owner.name, x.owner.email) },
          { label: 'Products', render: (x) => `<span class="mono nums"><span>${x.product_counts.live} live</span><span>${x.product_counts.pending} pending</span><span>${x.product_counts.sold} sold</span></span>` },
          { label: 'Verified', render: (x) => (x.seller.verified ? chip('ok', 'Verified') : chip('muted', 'Not verified')) },
          { label: 'Status', render: (x) => Dash.badge(x.seller.status) },
          { label: 'Actions', render: (x) => sellerActions(x) },
        ],
      }) + pagerHtml(r.total, r.page, r.page_size));
    }, { quiet });
    function sellerActions(x) {
      const id = esc(x.seller.id), name = esc(x.seller.store_name), s = x.seller.status;
      const b = [];
      if (s === 'pending') b.push(`<button type="button" class="btn btn-sm btn-ok" data-act="approve" data-id="${id}" aria-label="Approve ${name}">Approve</button>`);
      if (s === 'suspended') b.push(`<button type="button" class="btn btn-sm btn-ok" data-act="reinstate" data-id="${id}" aria-label="Reinstate ${name}">Reinstate</button>`);
      if (s !== 'suspended') b.push(`<button type="button" class="btn btn-sm btn-danger" data-act="suspend" data-id="${id}" aria-label="Suspend ${name}">Suspend</button>`);
      b.push(x.seller.verified
        ? `<button type="button" class="btn btn-sm" data-act="unverify" data-id="${id}" aria-label="Remove verified badge from ${name}">Remove verified</button>`
        : `<button type="button" class="btn btn-sm" data-act="verify" data-id="${id}" aria-label="Mark ${name} as verified">Mark verified</button>`);
      return `<div class="row actions">${b.join('')}</div>`;
    }
    drawTabs();
    await load();
    if (!alive()) return;
    on(tabs, 'click', '[data-tab]', (b) => { st.tab = b.dataset.tab; st.page = 1; drawTabs(); load(); });
    on(list, 'click', '[data-pg]', (b) => { st.page = Number(b.dataset.pg); load(); });
    on(list, 'click', '[data-act]', async (b) => {
      const x = items.find((i) => i.seller.id === b.dataset.id);
      if (!x) return;
      const a = b.dataset.act, name = x.seller.store_name;
      const patch = (body, ok) => act(b, () => BNL.patch('/admin/sellers/' + enc(x.seller.id), body), ok);
      let r;
      if (a === 'approve') r = await patch({ status: 'approved' }, `${name} approved. They can now list products.`);
      else if (a === 'reinstate') r = await patch({ status: 'approved' }, `${name} reinstated.`);
      else if (a === 'verify') r = await patch({ verified: true }, `${name} marked as verified.`);
      else if (a === 'unverify') r = await patch({ verified: false }, `Verified badge removed from ${name}.`);
      else if (a === 'suspend') {
        const ok = await Dash.confirm(`Suspend ${name}? Their products disappear from the shop and they lose access to the seller dashboard until you reinstate them.`, { okText: 'Suspend store', danger: true });
        if (!ok) return;
        r = await patch({ status: 'suspended' }, `${name} suspended.`);
      }
      load(true);
      if (r) updateBadges();
    });
    after(main, 'Sellers');
  }

  /* ================================================================== PRODUCTS */
  const PRODUCT_TABS = [{ id: 'pending', label: 'Pending approval' }, { id: 'live', label: 'Live' }, { id: 'sold', label: 'Sold' }, { id: 'rejected', label: 'Rejected' }, { id: 'all', label: 'All' }];

  function productBadges(p) {
    return `${Dash.badge(p.status)}${p.verified ? ' ' + chip('ok', 'Chunky Dunky verified') : ''}${p.is_hidden ? ' ' + chip('muted', 'Hidden by seller') : ''}${p.in_auction ? ' ' + chip('info', 'In auction') : ''}`;
  }
  function productActions(p, { modal = false } = {}) {
    const id = esc(p.id), n = esc(p.name);
    if (p.status === 'sold') return '<span class="muted">Sold: read-only</span>';
    const b = [];
    if (p.status === 'pending' || p.status === 'rejected') b.push(`<button type="button" class="btn btn-sm btn-ok" data-pact="approve" data-id="${id}" aria-label="Approve ${n}">Approve</button>`);
    if (p.status === 'pending' || p.status === 'live') b.push(`<button type="button" class="btn btn-sm btn-danger" data-pact="reject" data-id="${id}" aria-label="Reject ${n}">Reject</button>`);
    b.push(p.verified
      ? `<button type="button" class="btn btn-sm" data-pact="unverify" data-id="${id}" aria-label="Remove verified badge from ${n}">Remove verified</button>`
      : `<button type="button" class="btn btn-sm" data-pact="verify" data-id="${id}" aria-label="Mark ${n} as Chunky Dunky verified">Mark verified</button>`);
    if (!modal) b.unshift(`<button type="button" class="btn btn-sm" data-pview="${id}" aria-label="Review ${n}">Review</button>`);
    return `<div class="row actions">${b.join('')}</div>`;
  }
  async function askReason(name) {
    let label = `Reason for rejecting “${name}” (the seller will see it)`;
    for (;;) {
      const v = await Dash.prompt('Reject product', { label, placeholder: 'e.g. Photos are too dark: please add a clear front view', okText: 'Reject product' });
      if (v === null) return null;
      if (v) return v;
      Dash.toast('A reason is required to reject a product.', 'bad');
      label = `A reason is required. Why are you rejecting “${name}”?`;
    }
  }
  /** Shared by the table and the review dialog. Resolves true when something changed. */
  async function runProductAction(btn, p, action) {
    const patch = (body, ok) => act(btn, () => BNL.patch('/admin/products/' + enc(p.id), body), ok);
    if (action === 'approve') return !!(await patch({ status: 'live' }, `“${clip(p.name, 40)}” is now live in the shop.`));
    if (action === 'reject') {
      const reason = await askReason(p.name);
      if (reason === null) return false;
      return !!(await patch({ status: 'rejected', reject_reason: reason }, 'Product rejected. The seller can see your reason.'));
    }
    if (action === 'verify') return !!(await patch({ verified: true }, 'Marked as Chunky Dunky verified.'));
    if (action === 'unverify') return !!(await patch({ verified: false }, 'Verified badge removed.'));
    return false;
  }
  function productModal(p, onChange) {
    const imgs = (p.images && p.images.length ? p.images : p.image ? [p.image] : []);
    const m = Dash.modal(`<h2>Review product</h2>
      <div class="review">
        <div class="gallery">${imgs.length ? imgs.map((r, i) => `<img src="${esc(BNL.img(r, 700))}" alt="${esc(p.name)}, photo ${i + 1}" loading="lazy">`).join('') : '<div class="empty">No photos</div>'}</div>
        <div>
          <p class="mono muted">${esc(p.brand)} · ${esc(p.category)}</p>
          <h3 class="review-name">${esc(p.name)}</h3>
          <p>${productBadges(p)}</p>
          <dl class="kv">
            <dt>Price</dt><dd>${esc(inr(p.price))}${p.retail ? ` <small>(retail ${esc(inr(p.retail))}, ${esc(p.discount_pct)}% off)</small>` : ''}</dd>
            <dt>Size</dt><dd>${esc(p.size || DASH)}</dd>
            <dt>Condition</dt><dd>${esc(p.condition || DASH)}</dd>
            <dt>Seller</dt><dd>${esc(p.seller && p.seller.store_name)} <small>${esc(p.seller && p.seller.slug)}</small></dd>
            <dt>Listed</dt><dd>${esc(fullDate(p.created_at))}</dd>
            ${p.reject_reason ? `<dt>Rejected because</dt><dd>${esc(p.reject_reason)}</dd>` : ''}
          </dl>
          <h3>Description</h3>
          <p class="pre">${esc(p.description || 'No description.')}</p>
        </div>
      </div>
      <div class="dmodal-actions"><button type="button" class="btn" data-x="close">Close</button><span id="pmActs">${productActions(p, { modal: true })}</span></div>`, { wide: true });
    on(m.el, 'click', '[data-x="close"]', () => m.close());
    on(m.el, 'click', '[data-pact]', async (b) => {
      if (await runProductAction(b, p, b.dataset.pact)) { m.close(); onChange(); }
    });
  }

  async function renderProducts(main) {
    const alive = begin(main);
    const st = UI.products;
    const PAGE = 24;
    main.innerHTML = `<div class="page">${Dash.pageHead('Products', 'The approval queue and every listing. New seller listings stay hidden until you approve them.')}
      <div id="tabs"></div>
      <form class="toolbar" id="pSearch" role="search"><div class="field"><label for="pq">Search name or brand</label><input id="pq" name="q" type="search" value="${esc(st.q)}" placeholder="e.g. Jordan"></div><button class="btn">Search</button></form>
      <div id="list"></div></div>`;
    const tabs = $('#tabs', main), list = $('#list', main);
    let items = [];
    const drawTabs = () => { tabs.innerHTML = tabsHtml(PRODUCT_TABS, st.tab, 'Product status'); };
    const load = (quiet) => paint(list, () => BNL.get('/admin/products', { status: st.tab, q: st.q || undefined, page: st.page, page_size: PAGE }), (r) => {
      items = r.items;
      setHtml(list, Dash.table({
        empty: st.tab === 'pending' ? 'The approval queue is empty' : 'No products match',
        rows: items,
        columns: [
          { label: 'Product', render: (p) => `<div class="cell-main">${Dash.thumb(p.image)}<div class="who"><button type="button" class="btn-link t" data-pview="${esc(p.id)}">${esc(p.name)}</button><small>${esc(p.brand)} · ${esc(p.category)}</small></div></div>` },
          { label: 'Seller', render: (p) => person(p.seller && p.seller.store_name, p.seller && p.seller.slug) },
          { label: 'Size / condition', render: (p) => `${esc(p.size || DASH)}<small>${esc(p.condition || '')}</small>` },
          { label: 'Price', num: true, render: (p) => `${esc(inr(p.price))}${p.retail ? `<small>retail ${esc(inr(p.retail))}</small>` : ''}` },
          { label: 'Status', render: (p) => `<div class="stat-col">${productBadges(p)}${p.reject_reason ? `<small>Reason: ${esc(clip(p.reject_reason, 90))}</small>` : ''}</div>` },
          { label: 'Listed', render: (p) => esc(day(p.created_at)) },
          { label: 'Actions', render: (p) => productActions(p) },
        ],
      }) + pagerHtml(r.total, r.page, r.page_size));
    }, { quiet });
    drawTabs();
    await load();
    if (!alive()) return;
    on(tabs, 'click', '[data-tab]', (b) => { st.tab = b.dataset.tab; st.page = 1; drawTabs(); load(); });
    $('#pSearch', main).addEventListener('submit', (e) => { e.preventDefault(); st.q = $('#pq', main).value.trim(); st.page = 1; load(); });
    on(list, 'click', '[data-pg]', (b) => { st.page = Number(b.dataset.pg); load(); });
    const refresh = () => { load(true); updateBadges(); };
    on(list, 'click', '[data-pview]', (b) => { const p = items.find((x) => x.id === b.dataset.pview); if (p) productModal(p, refresh); });
    on(list, 'click', '[data-pact]', async (b) => {
      const p = items.find((x) => x.id === b.dataset.id);
      if (p && (await runProductAction(b, p, b.dataset.pact))) refresh();
      else if (p) load(true); // an error (for example the product was sold meanwhile): show the real state
    });
    after(main, 'Products');
  }

  /* ================================================================== AUCTIONS */
  const statusOf = (a) => (a.raw_status === 'draft' ? 'draft' : a.status);
  const AUCTION_TABS = ['all', 'draft', 'scheduled', 'live', 'ended'];

  function auctionFields(a, { passLocked = false } = {}) {
    const startDefault = a ? toLocalInput(a.starts_at) : '';
    const endDefault = a ? toLocalInput(a.ends_at) : '';
    return `
      <div class="field"><label for="af-title">Title</label><input id="af-title" name="title" maxlength="120" required value="${esc(a ? a.title : '')}" placeholder="e.g. The Vault Auction"></div>
      <div class="field"><label for="af-desc">Description</label><textarea id="af-desc" name="description" maxlength="4000" placeholder="What is special about this auction?">${esc(a ? a.description : '')}</textarea></div>
      <div class="field cover-field"><label for="af-cover">Cover image</label>
        <div class="cover-row"><div class="cover-prev" id="coverPrev"></div>
          <div><input type="file" id="af-cover" accept="image/png,image/jpeg,image/webp,image/gif,image/avif">
            <div class="hint" id="coverMsg" role="status">PNG, JPEG, WebP, GIF or AVIF up to 5 MB.</div>
            <button type="button" class="btn btn-sm" id="coverClear" hidden>Remove cover</button></div></div>
        <input type="hidden" name="cover_image" value="${esc(a && a.cover_image ? a.cover_image : '')}"></div>
      <div class="form-grid">
        <div class="field"><label for="af-start">Starts (${esc(TZ)})</label><input id="af-start" name="starts_at" type="datetime-local" required value="${esc(startDefault)}"></div>
        <div class="field"><label for="af-end">Ends (${esc(TZ)})</label><input id="af-end" name="ends_at" type="datetime-local" required value="${esc(endDefault)}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label for="af-pass">Pass amount (₹)</label><input id="af-pass" name="pass_token_amount" type="number" min="0" step="0.01" required value="${esc(a ? a.pass_token_amount : 2500)}" ${passLocked ? 'disabled' : ''}>
          <span class="hint">${passLocked ? 'Locked: passes have already been sold.' : 'Simulated token payment that unlocks bidding. 0 makes passes free.'}</span></div>
        <div class="field"><label for="af-sw">Anti-sniping window (seconds)</label><input id="af-sw" name="snipe_window_seconds" type="number" min="0" max="86400" step="1" value="${esc(a ? a.snipe_window_seconds : 120)}">
          <span class="hint">A bid this close to the end extends the lot.</span></div>
        <div class="field"><label for="af-se">Extension (seconds)</label><input id="af-se" name="snipe_extension_seconds" type="number" min="0" max="86400" step="1" value="${esc(a ? a.snipe_extension_seconds : 120)}">
          <span class="hint">New time left after such a bid.</span></div>
      </div>`;
  }
  /** Cover image uploader wired to the hidden `cover_image` input inside `form`. */
  function wireCover(form) {
    const hidden = form.elements.cover_image;
    const file = $('#af-cover', form), prev = $('#coverPrev', form), msg = $('#coverMsg', form), clear = $('#coverClear', form);
    const show = () => {
      prev.innerHTML = hidden.value ? `<img src="${esc(BNL.img(hidden.value, 300))}" alt="Cover image preview">` : '<span class="muted">No cover</span>';
      clear.hidden = !hidden.value;
    };
    show();
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      if (!/^image\//.test(f.type)) { msg.textContent = 'Please choose an image file.'; msg.className = 'hint error-text'; file.value = ''; return; }
      msg.className = 'hint'; msg.textContent = 'Uploading…'; file.disabled = true; form.dataset.uploading = '1';
      try { hidden.value = await BNL.upload(f, 'auction'); msg.textContent = 'Uploaded.'; show(); }
      catch (e) { msg.className = 'hint error-text'; msg.textContent = friendly(e); sessionCheck(e); }
      finally { file.disabled = false; file.value = ''; delete form.dataset.uploading; }
    });
    clear.onclick = () => { hidden.value = ''; msg.className = 'hint'; msg.textContent = 'Cover removed. Save to apply.'; show(); };
  }
  /** Reads + validates the auction form. Returns { body } or { error }. `initial` (edit) limits the body to changed fields. */
  function readAuctionForm(form, initial) {
    if (form.dataset.uploading) return { error: 'Wait for the image upload to finish.' };
    const d = Dash.formData(form);
    if (!d.title) return { error: 'Give the auction a title.' };
    if (!d.starts_at || !d.ends_at) return { error: 'Choose a start and an end time.' };
    const s = fromLocalInput(d.starts_at), e = fromLocalInput(d.ends_at);
    if (!s || !e) return { error: 'Those dates are not valid.' };
    if (Date.parse(e) <= Date.parse(s)) return { error: 'The end time must be after the start time.' };
    if (d.pass_token_amount !== undefined && !form.elements.pass_token_amount.disabled && (!(d.pass_token_amount >= 0))) return { error: 'The pass amount must be 0 or more.' };
    for (const k of ['snipe_window_seconds', 'snipe_extension_seconds']) if (d[k] !== undefined && !(d[k] >= 0 && Number.isInteger(d[k]))) return { error: 'Anti-sniping values must be whole seconds, 0 or more.' };
    const full = { title: d.title, description: d.description || '', cover_image: d.cover_image || '', starts_at: s, ends_at: e };
    if (!form.elements.pass_token_amount.disabled) full.pass_token_amount = d.pass_token_amount;
    if (d.snipe_window_seconds !== undefined) full.snipe_window_seconds = d.snipe_window_seconds;
    if (d.snipe_extension_seconds !== undefined) full.snipe_extension_seconds = d.snipe_extension_seconds;
    if (!initial) return { body: full };
    const body = {};
    if (d.title !== initial.title) body.title = d.title;
    if ((d.description || '') !== (initial.description || '')) body.description = d.description || '';
    if ((d.cover_image || '') !== (initial.cover_image || '')) body.cover_image = d.cover_image || '';
    if (d.starts_at !== toLocalInput(initial.starts_at)) body.starts_at = s;
    if (d.ends_at !== toLocalInput(initial.ends_at)) body.ends_at = e;
    if (full.pass_token_amount !== undefined && Number(full.pass_token_amount) !== Number(initial.pass_token_amount)) body.pass_token_amount = full.pass_token_amount;
    if (full.snipe_window_seconds !== undefined && full.snipe_window_seconds !== initial.snipe_window_seconds) body.snipe_window_seconds = full.snipe_window_seconds;
    if (full.snipe_extension_seconds !== undefined && full.snipe_extension_seconds !== initial.snipe_extension_seconds) body.snipe_extension_seconds = full.snipe_extension_seconds;
    return { body };
  }

  function newAuctionModal(ctx) {
    const start = new Date(Date.now() + 24 * 3600 * 1000); start.setMinutes(Math.ceil(start.getMinutes() / 5) * 5, 0, 0);
    const end = new Date(start.getTime() + 3 * 3600 * 1000);
    const m = Dash.modal(`<h2>New auction</h2>
      <p class="muted mb">It starts as a draft: nothing is visible to customers until you add lots and publish.</p>
      <form id="aNew" novalidate>${auctionFields(null)}
        <div class="error-text" id="aNewErr" role="alert"></div>
        <div class="dmodal-actions"><button type="button" class="btn" data-x="cancel">Cancel</button><button class="btn btn-primary">Create draft</button></div></form>`, { wide: true });
    const form = $('#aNew', m.el);
    form.elements.starts_at.value = toLocalInput(start.toISOString());
    form.elements.ends_at.value = toLocalInput(end.toISOString());
    wireCover(form);
    on(m.el, 'click', '[data-x="cancel"]', () => m.close());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#aNewErr', m.el), btn = form.querySelector('.btn-primary');
      const r = readAuctionForm(form, null);
      if (r.error) { err.textContent = r.error; return; }
      const res = await act(btn, () => BNL.post('/admin/auctions', r.body), 'Draft created. Add lots, then publish.', err);
      if (res && res.auction) { m.close(); ctx.navigate('auctions', res.auction.id); }
    });
  }

  async function syncScheduleAuctionToDb(localId) {
    if (!window.BNL_SCHEDULE) return null;
    const det = window.BNL_SCHEDULE.getAdminDetail(localId, BNL.clock.now());
    if (!det) return null;
    const a = det.auction;
    const body = {
      title: a.title,
      description: a.description || '',
      cover_image: a.cover_image || '',
      starts_at: a.starts_at,
      ends_at: a.ends_at,
      pass_token_amount: Number(a.pass_token_amount || 0),
      snipe_window_seconds: Number(a.snipe_window_seconds ?? 120),
      snipe_extension_seconds: Number(a.snipe_extension_seconds ?? 120),
    };
    const createdRes = await BNL.post('/admin/auctions', body);
    const created = createdRes.auction;
    for (const l of det.lots) {
      await BNL.post(`/admin/auctions/${enc(created.id)}/lots`, {
        title: l.title,
        brand: l.brand || '',
        description: l.description || '',
        images: Array.isArray(l.images) ? l.images.slice(0, 4) : (l.image ? [l.image] : []),
        starting_bid: Number(l.starting_bid),
        base_bid: Number(l.base_bid != null ? l.base_bid : l.starting_bid),
        min_increment: Number(l.min_increment || 100),
      });
    }
    if (a.raw_status !== 'draft' && det.lots.length > 0) {
      await BNL.post(`/admin/auctions/${enc(created.id)}/publish`);
      if (a.raw_status === 'live') await BNL.post(`/admin/auctions/${enc(created.id)}/start`).catch(() => {});
    }
    window.BNL_SCHEDULE.deleteAuction(localId);
    return created;
  }

  async function renderAuctions(main, ctx) {
    if (ctx.param) return renderAuctionDetail(main, ctx);
    const alive = begin(main);
    const st = UI.auctions;
    main.innerHTML = `<div class="page">${Dash.pageHead('Auctions', 'Synced with customer Auction Rooms (coming Sunday & upcoming 11 am – 1 pm drops). Manage lots, passes, live bids, and settlement.', '<span id="aSyncWrap"></span><button type="button" class="btn btn-primary" id="aNewBtn">New auction</button>')}
      <div id="tabs"></div><div id="list"></div></div>`;
    const tabs = $('#tabs', main), list = $('#list', main), syncWrap = $('#aSyncWrap', main);
    let items = [], localItems = [];
    const sortList = (arr) => {
      const rank = (x) => (statusOf(x) === 'live' ? 0 : statusOf(x) === 'scheduled' ? 1 : statusOf(x) === 'draft' ? 2 : 3);
      return [...arr].sort((x, y) => {
        const d = rank(x) - rank(y);
        if (d !== 0) return d;
        return statusOf(x) === 'ended'
          ? Date.parse(y.starts_at) - Date.parse(x.starts_at)
          : Date.parse(x.starts_at) - Date.parse(y.starts_at);
      });
    };
    const counts = () => Object.fromEntries(AUCTION_TABS.map((t) => [t, t === 'all' ? items.length : items.filter((a) => statusOf(a) === t).length]));
    const drawTabs = () => {
      const c = counts();
      tabs.innerHTML = tabsHtml(AUCTION_TABS.map((t) => ({ id: t, label: t[0].toUpperCase() + t.slice(1), count: c[t] })), st.tab, 'Auction status');
    };
    const drawSync = () => {
      syncWrap.innerHTML = localItems.length
        ? `<button type="button" class="btn" id="aSyncDbBtn">Sync schedule to DB (${localItems.length})</button>`
        : '';
      const sb = $('#aSyncDbBtn', syncWrap);
      if (sb) sb.onclick = async () => {
        const ok = await Dash.confirm(`Push ${localItems.length} customer-portal auction schedule drop${localItems.length === 1 ? '' : 's'} into the live database so all browsers see them?`, { okText: 'Sync to DB' });
        if (!ok) return;
        let synced = 0;
        await act(sb, async () => {
          for (const a of localItems) {
            await syncScheduleAuctionToDb(a.id);
            synced++;
          }
        }, null);
        if (synced) Dash.toast(`Synced ${plural(synced, 'auction')} to the live database.`, 'ok');
        await loadAll();
      };
    };
    const drawList = () => {
      const rows = st.tab === 'all' ? items : items.filter((a) => statusOf(a) === st.tab);
      setHtml(list, Dash.table({
        empty: items.length ? 'No auctions in this view' : 'No auctions yet: create the first one',
        rows,
        rowAttrs: (a) => `class="click" data-id="${esc(a.id)}"`,
        columns: [
          { label: 'Auction', render: (a) => `<div class="cell-main">${Dash.thumb(a.cover_image)}<div class="who"><a class="t" href="#/auctions/${esc(enc(a.id))}">${esc(a.title)}</a><small>${esc(plural(a.lot_count, 'lot'))}${a.is_preview ? ' · customer schedule' : ''}</small></div></div>` },
          { label: 'Status', render: (a) => Dash.badge(statusOf(a)) },
          { label: 'Starts', render: (a) => esc(fullDate(a.starts_at)) },
          { label: 'Ends', render: (a) => esc(fullDate(a.ends_at)) },
          { label: 'Pass', num: true, render: (a) => esc(inr(a.pass_token_amount)) },
          { label: 'Passes sold', num: true, render: (a) => `${a.pass_count}<small>${esc(inr(a.pass_revenue))}</small>` },
          { label: 'Bids', num: true, render: (a) => esc(a.bid_count) },
        ],
      }));
    };
    const loadAll = () => paint(list, async () => {
      const dbItems = (await BNL.get('/admin/auctions')).items || [];
      localItems = window.BNL_SCHEDULE ? window.BNL_SCHEDULE.getAdminList(BNL.clock.now(), dbItems) : [];
      return sortList([...dbItems, ...localItems]);
    }, (r) => { items = r; drawSync(); drawTabs(); drawList(); });
    $('#aNewBtn', main).onclick = () => newAuctionModal(ctx);
    await loadAll();
    if (!alive()) return;
    on(tabs, 'click', '[data-tab]', (b) => { st.tab = b.dataset.tab; drawTabs(); drawList(); });
    on(list, 'click', 'tr.click', (tr, e) => { if (!e.target.closest('a,button')) ctx.navigate('auctions', tr.dataset.id); });
    after(main, 'Auctions');
  }

  /* ---------- auction detail ---------- */
  const LIFE = {
    publish: { label: 'Publish', ok: 'Auction published', okText: 'Publish', danger: false, msg: 'Publishing makes this auction visible to customers as scheduled. They can buy passes straight away, and it goes live automatically at the start time. You can still edit it until the first pass is sold or the auction starts.' },
    unpublish: { label: 'Unpublish', ok: 'Auction moved back to draft', okText: 'Unpublish', danger: false, msg: 'This hides the auction from customers and returns it to draft so you can keep editing. It is only possible while no pass has been sold.' },
    start: { label: 'Start now', ok: 'Auction is live', okText: 'Start now', danger: false, msg: 'The auction goes live immediately: its start time moves to now and everyone holding a pass can bid right away.' },
    stop: { label: 'Stop now', ok: 'Auction stopped', okText: 'Stop and settle', danger: true, msg: 'This ends the auction now and settles every lot. Lots whose reserve was met go to the highest bidder, who gets a deal thread with Chunky Dunky to pay; the rest are marked unsold. This cannot be undone.' },
  };

  async function renderAuctionDetail(main, ctx) {
    const alive = begin(main);
    const id = ctx.param;
    const isLocal = !!(window.BNL_SCHEDULE && window.BNL_SCHEDULE.isLocalId(id));
    let data;
    try {
      if (isLocal) {
        data = window.BNL_SCHEDULE.getAdminDetail(id, BNL.clock.now());
        if (!data) throw { code: 'NOT_FOUND', message: 'Auction not found' };
      } else {
        data = await BNL.get('/admin/auctions/' + enc(id));
      }
    }
    catch (e) {
      if (!alive()) return;
      if (e.code === 'NOT_FOUND' || e.code === 'BAD_REQUEST') {
        main.innerHTML = `<div class="page"><div class="card"><h2>Auction not found</h2><p>It may have been deleted.</p><a class="btn" href="#/auctions">Back to auctions</a></div></div>`;
        after(main, 'Auction');
        return;
      }
      throw e;
    }
    if (!alive()) return;

    main.innerHTML = `<div class="page auction-page">
      <p class="crumbs"><a href="#/auctions">← All auctions</a></p>
      <div id="aHead"></div><div id="aSettings"></div><div id="aLots"></div><div id="aMonitor"></div><div id="aResults"></div>
      <div class="sr-only" id="aSay" role="status" aria-live="polite"></div></div>`;
    const el = { head: $('#aHead', main), settings: $('#aSettings', main), lots: $('#aLots', main), monitor: $('#aMonitor', main), results: $('#aResults', main), say: $('#aSay', main) };
    const A = () => data.auction;
    const editable = () => ['draft', 'scheduled'].includes(A().raw_status);
    let deals = null; // lot id -> deal thread (after the auction ended)
    let seen = new Map(); // lot id -> bid_count last painted (to flash new bids)
    let pollTimer = null, fetchSeq = 0;

    /* ----- header + lifecycle ----- */
    function paintHead() {
      const a = A(), raw = a.raw_status, st = statusOf(a);
      const b = (key, extra = '', disabled = false) => `<button type="button" class="btn ${extra}" data-life="${key}" ${disabled ? 'disabled aria-disabled="true"' : ''}>${esc(LIFE[key] ? LIFE[key].label : key)}</button>`;
      const hints = [];
      let btns = '';
      if (raw === 'draft') {
        btns += b('publish', 'btn-primary', data.lots.length === 0);
        btns += `<button type="button" class="btn btn-danger" data-life="delete">Delete</button>`;
        if (!data.lots.length) hints.push('Add at least one lot to publish.');
      } else if (raw === 'scheduled') {
        btns += b('start', 'btn-primary');
        btns += b('unpublish', '', a.pass_count > 0);
        btns += `<button type="button" class="btn btn-danger" data-life="delete" ${a.pass_count > 0 ? 'disabled aria-disabled="true"' : ''}>Delete</button>`;
        if (a.pass_count > 0) hints.push('Passes have been sold, so Unpublish and Delete are locked.');
      } else if (raw === 'live') btns += b('stop', 'btn-danger');
      if (isLocal) btns += `<button type="button" class="btn" data-life="sync-db">Sync to DB</button>`;
      el.head.innerHTML = `<div class="page-head"><div><h1>${esc(a.title)}</h1>
        <p class="meta-line">${Dash.badge(st)} <span>${esc(plural(a.lot_count, 'lot'))}</span> <span>Pass ${esc(inr(a.pass_token_amount))}</span> <span>${esc(fullDate(a.starts_at))} to ${esc(fullDate(a.ends_at))}</span></p></div>
        <div class="row lifecycle">${btns}</div></div>${hints.length ? `<p class="hint-line" id="lifeHint">${esc(hints.join(' '))}</p>` : ''}`;
    }
    on(el.head, 'click', '[data-life]', async (btn) => {
      const key = btn.dataset.life;
      if (key === 'sync-db' && isLocal) {
        const ok = await Dash.confirm(`Save “${A().title}” and its lots to the live Supabase database?`, { okText: 'Sync to DB' });
        if (!ok) return;
        const created = await act(btn, () => syncScheduleAuctionToDb(id), 'Synced to live database');
        if (created) ctx.navigate('auctions', created.id);
        return;
      }
      if (key === 'delete') {
        const ok = await Dash.confirm(`Delete “${A().title}” and all of its lots? This cannot be undone.`, { okText: 'Delete auction', danger: true });
        if (!ok) return;
        const r = await act(btn, () => (isLocal ? window.BNL_SCHEDULE.deleteAuction(id) : BNL.del('/admin/auctions/' + enc(id))), 'Auction deleted');
        if (r) ctx.navigate('auctions');
        return;
      }
      const L = LIFE[key];
      if (!(await Dash.confirm(L.msg, { okText: L.okText, danger: L.danger }))) return;
      const r = await act(btn, () => (isLocal ? window.BNL_SCHEDULE.lifecycleAction(id, key, BNL.clock.now()) : BNL.post(`/admin/auctions/${enc(id)}/${key}`)), null);
      if (!r) { reload(); return; }
      Dash.toast(key === 'stop' && r.result ? `Auction stopped: ${plural(r.result.sold, 'lot')} sold, ${r.result.unsold} unsold.` : L.ok, 'ok');
      await reload();
    });

    /* ----- settings ----- */
    function paintSettings() {
      const a = A();
      if (!editable()) {
        el.settings.innerHTML = `<section class="card">${cardHead('Details')}
          <dl class="kv wide">
            <dt>Description</dt><dd class="pre">${esc(a.description || DASH)}</dd>
            <dt>Starts</dt><dd>${esc(fullDate(a.starts_at))}</dd><dt>Ends</dt><dd>${esc(fullDate(a.ends_at))}</dd>
            <dt>Pass</dt><dd>${esc(inr(a.pass_token_amount))} <small>(simulated payment)</small></dd>
            <dt>Anti-sniping</dt><dd>A bid in the last ${esc(a.snipe_window_seconds)} s extends the lot to ${esc(a.snipe_extension_seconds)} s left.</dd>
          </dl>${a.cover_image ? `<img class="cover-big" src="${esc(BNL.img(a.cover_image, 700))}" alt="Cover image">` : ''}</section>`;
        return;
      }
      el.settings.innerHTML = `<section class="card"><details id="setDet" ${data.lots.length ? '' : 'open'}><summary class="card-sum"><h2>Auction details</h2><span class="muted">Edit while ${esc(a.raw_status)}</span></summary>
        <form id="aEdit" novalidate>${auctionFields(a, { passLocked: a.pass_count > 0 })}
          <div class="error-text" id="aEditErr" role="alert"></div>
          <div class="row"><button class="btn btn-primary">Save details</button></div></form></details></section>`;
      const form = $('#aEdit', el.settings);
      wireCover(form);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = $('#aEditErr', form), btn = form.querySelector('.btn-primary');
        const r = readAuctionForm(form, A());
        if (r.error) { err.textContent = r.error; return; }
        if (!Object.keys(r.body).length) { err.textContent = ''; Dash.toast('No changes to save.'); return; }
        const res = await act(btn, () => (isLocal ? window.BNL_SCHEDULE.updateAuction(id, r.body) : BNL.patch('/admin/auctions/' + enc(id), r.body)), 'Auction details saved', err);
        if (res) await reload();
      });
    }

    /* ----- lots ----- */
    function paintLots() {
      const a = A(), lots = data.lots, canEdit = editable();
      setHtml(el.lots, `<section class="card">${cardHead(`Lots (${lots.length})`, canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="addLot">Add lot</button>' : '')}
        <p class="muted mb">The reserve is the hidden minimum price: customers never see it. ${canEdit ? 'Lots can be edited or deleted until they receive a bid.' : 'Lots are locked now that the auction has started.'}</p>
        ${Dash.table({
          empty: canEdit ? 'No lots yet: add the first lot' : 'This auction has no lots',
          rows: lots,
          columns: [
            { label: '#', render: (l) => esc(l.position) },
            { label: 'Lot', render: (l) => `<div class="cell-main">${Dash.thumb(l.image)}<div class="who"><span class="t">${esc(l.title)}</span><small>${esc(l.brand || '')}${l.product_id ? ' · from a store product' : ''}</small></div></div>` },
            { label: 'Starting bid', num: true, render: (l) => esc(inr(l.starting_bid)) },
            { label: 'Reserve (hidden)', num: true, render: (l) => esc(l.base_bid === null ? DASH : inr(l.base_bid)) },
            { label: 'Min. increment', num: true, render: (l) => esc(inr(l.min_increment)) },
            { label: 'Bids', num: true, render: (l) => esc(l.bid_count) },
            { label: 'Status', render: (l) => Dash.badge(l.status) },
            { label: 'Actions', render: (l) => {
              if (!canEdit) return '<span class="muted">Locked</span>';
              const locked = l.bid_count > 0;
              return `<div class="row actions"><button type="button" class="btn btn-sm" data-lot-edit="${esc(l.id)}" ${locked ? 'disabled aria-disabled="true"' : ''} aria-label="Edit ${esc(l.title)}">Edit</button>
                <button type="button" class="btn btn-sm btn-danger" data-lot-del="${esc(l.id)}" ${locked ? 'disabled aria-disabled="true"' : ''} aria-label="Delete ${esc(l.title)}">Delete</button></div>`;
            } },
          ],
        })}</section>`);
      const add = $('#addLot', el.lots);
      if (add) add.onclick = () => lotModal(null);
    }
    on(el.lots, 'click', '[data-lot-edit]', (b) => { const l = data.lots.find((x) => x.id === b.dataset.lotEdit); if (l) lotModal(l); });
    on(el.lots, 'click', '[data-lot-del]', async (b) => {
      const l = data.lots.find((x) => x.id === b.dataset.lotDel);
      if (!l) return;
      if (!(await Dash.confirm(`Delete the lot “${l.title}”?`, { okText: 'Delete lot', danger: true }))) return;
      const r = await act(b, () => (isLocal ? window.BNL_SCHEDULE.deleteLot(id, l.id) : BNL.del('/admin/lots/' + enc(l.id))), 'Lot deleted');
      if (r) await reload(); else reload();
    });

    /* ----- lot add/edit dialog ----- */
    function lotModal(lot) {
      const editing = !!lot;
      const imgs = (lot ? lot.images : []).slice(0, 4);
      let productId = null, uploading = 0;
      const m = Dash.modal(`<h2>${editing ? 'Edit lot' : 'Add lot'}</h2>
        <form id="lotForm" novalidate>
          ${editing ? '' : `<details class="picker" id="pk"><summary>Start from an existing product (optional)</summary>
            <div class="toolbar"><div class="field"><label for="pkq">Search the shop</label><input id="pkq" class="input" type="search" placeholder="Name or brand"></div><button type="button" class="btn btn-sm" id="pkGo">Search</button></div>
            <div id="pkList" class="pk-list" aria-live="polite"></div></details>
            <p class="hint" id="pkNote" hidden></p>`}
          <div class="form-grid">
            <div class="field"><label for="lt">Title</label><input id="lt" name="title" maxlength="160" required value="${esc(lot ? lot.title : '')}"></div>
            <div class="field"><label for="lb">Brand</label><input id="lb" name="brand" maxlength="80" value="${esc(lot ? lot.brand : '')}"></div>
          </div>
          <div class="field"><label for="ld">Description</label><textarea id="ld" name="description" maxlength="4000">${esc(lot ? lot.description : '')}</textarea></div>
          <fieldset class="field imgs"><legend>Images (up to 4)</legend><div id="lotImgs" class="img-row"></div>
            <input type="file" id="lotFile" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" multiple aria-label="Add images">
            <div class="hint" id="lotUp" role="status">PNG, JPEG, WebP, GIF or AVIF up to 5 MB each.</div></fieldset>
          <div class="form-grid">
            <div class="field"><label for="ls">Starting bid (₹)</label><input id="ls" name="starting_bid" type="number" min="1" step="0.01" required value="${esc(lot ? lot.starting_bid : '')}"></div>
            <div class="field"><label for="lr">Reserve / base bid (₹)</label><input id="lr" name="base_bid" type="number" min="1" step="0.01" required value="${esc(lot && lot.base_bid !== null ? lot.base_bid : '')}"><span class="hint">Hidden from customers. Must be at least the starting bid.</span></div>
            <div class="field"><label for="li">Minimum increment (₹)</label><input id="li" name="min_increment" type="number" min="1" step="0.01" required value="${esc(lot ? lot.min_increment : '')}"></div>
          </div>
          <div class="error-text" id="lotErr" role="alert"></div>
          <div class="dmodal-actions"><button type="button" class="btn" data-x="cancel">Cancel</button><button class="btn btn-primary">${editing ? 'Save lot' : 'Add lot'}</button></div>
        </form>`, { wide: true });
      const form = $('#lotForm', m.el), imgBox = $('#lotImgs', m.el), up = $('#lotUp', m.el), fileIn = $('#lotFile', m.el);
      const drawImgs = () => {
        imgBox.innerHTML = imgs.length ? imgs.map((r, i) => `<div class="img-tile"><img src="${esc(BNL.img(r, 200))}" alt="Lot image ${i + 1}"><button type="button" class="btn btn-sm" data-rm="${i}" aria-label="Remove image ${i + 1}">Remove</button></div>`).join('') : '<span class="muted">No images yet</span>';
        fileIn.disabled = imgs.length >= 4;
      };
      drawImgs();
      on(imgBox, 'click', '[data-rm]', (b) => { imgs.splice(Number(b.dataset.rm), 1); drawImgs(); });
      fileIn.addEventListener('change', async () => {
        const files = Array.from(fileIn.files || []).slice(0, 4 - imgs.length);
        fileIn.value = '';
        for (const f of files) {
          up.className = 'hint'; up.textContent = `Uploading ${f.name}…`; uploading++;
          try { imgs.push(await BNL.upload(f, 'auction')); drawImgs(); up.textContent = 'Uploaded.'; }
          catch (e) { up.className = 'hint error-text'; up.textContent = friendly(e); sessionCheck(e); }
          finally { uploading--; }
        }
      });
      on(m.el, 'click', '[data-x="cancel"]', () => m.close());

      if (!editing) { // product picker
        const list = $('#pkList', m.el), q = $('#pkq', m.el), note = $('#pkNote', m.el);
        let prods = [];
        const search = async () => {
          list.innerHTML = '<div class="loading">Searching…</div>';
          try {
            const r = await BNL.get('/products', { q: q.value.trim() || undefined, page_size: 8 });
            prods = r.items;
            list.innerHTML = prods.length ? prods.map((p) => `<button type="button" class="pk-item" data-pid="${esc(p.id)}" ${p.in_auction ? 'disabled aria-disabled="true"' : ''}>${Dash.thumb(p.image)}<span class="who"><span class="t">${esc(p.name)}</span><small>${esc(p.brand)} · ${esc(inr(p.price))}${p.in_auction ? ' · already in an auction' : ''}</small></span></button>`).join('') : '<p class="muted">No live products match.</p>';
          } catch (e) { list.innerHTML = `<p class="error-text" role="alert">${esc(friendly(e))}</p>`; }
        };
        $('#pkGo', m.el).onclick = search;
        q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
        $('#pk', m.el).addEventListener('toggle', (e) => { if (e.target.open && !prods.length) search(); });
        on(list, 'click', '[data-pid]', (b) => {
          const p = prods.find((x) => x.id === b.dataset.pid);
          if (!p) return;
          productId = p.id;
          form.elements.title.value = p.name; form.elements.brand.value = p.brand || ''; form.elements.description.value = p.description || '';
          imgs.splice(0, imgs.length, ...(p.images && p.images.length ? p.images : p.image ? [p.image] : []).slice(0, 4)); drawImgs();
          const price = Number(p.price) || 0;
          form.elements.base_bid.value = price;
          form.elements.starting_bid.value = Math.max(100, Math.round((price * 0.5) / 100) * 100);
          form.elements.min_increment.value = Math.max(100, Math.round((price * 0.02) / 100) * 100);
          note.hidden = false;
          note.textContent = `Linked to “${p.name}”. Suggested: starting bid at about 50% of the list price, reserve at the list price. Adjust as you like.`;
          $('#pk', m.el).open = false;
        });
      }

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = $('#lotErr', m.el), btn = form.querySelector('.btn-primary');
        if (uploading) { err.textContent = 'Wait for the image upload to finish.'; return; }
        const d = Dash.formData(form);
        if (!d.title) { err.textContent = 'Give the lot a title.'; return; }
        for (const [k, label] of [['starting_bid', 'starting bid'], ['base_bid', 'reserve'], ['min_increment', 'minimum increment']]) {
          if (!(d[k] > 0)) { err.textContent = `Enter a ${label} greater than 0.`; return; }
        }
        if (d.base_bid < d.starting_bid) { err.textContent = 'The reserve cannot be lower than the starting bid.'; return; }
        const body = { title: d.title, brand: d.brand || '', description: d.description || '', images: imgs.slice(0, 4), starting_bid: d.starting_bid, base_bid: d.base_bid, min_increment: d.min_increment };
        if (!editing && productId) body.product_id = productId;
        const res = await act(btn, () => (isLocal
          ? window.BNL_SCHEDULE.upsertLot(id, editing ? lot.id : null, body)
          : (editing ? BNL.patch('/admin/lots/' + enc(lot.id), body) : BNL.post(`/admin/auctions/${enc(id)}/lots`, body))), editing ? 'Lot saved' : 'Lot added', err);
        if (res) { m.close(); await reload(); }
      });
    }

    /* ----- live monitor ----- */
    function lotById(lotId) { return data.lots.find((l) => l.id === lotId); }
    function paintMonitor() {
      const a = A(), raw = a.raw_status;
      if (raw === 'draft') {
        el.monitor.innerHTML = `<section class="card">${cardHead('Live monitor')}<p class="muted">Publish the auction to open passes. The monitor then shows bids, passes and countdowns live.</p></section>`;
        return;
      }
      const st = a.status;
      const running = st === 'scheduled' || st === 'live';
      const target = st === 'scheduled' ? a.starts_at : a.ends_at;
      const stateText = st === 'scheduled' ? 'Starts in' : st === 'live' ? 'Ends in' : 'Ended';
      const prevSeen = seen;
      const nowSeen = new Map(data.lots.map((l) => [l.id, l.bid_count]));
      setHtml(el.monitor, `<section class="card" aria-labelledby="monTitle"><div class="card-head"><h2 id="monTitle">Live monitor</h2>
          <div class="live-state" id="liveState">${running ? '<i class="dot" aria-hidden="true"></i><span id="liveTxt">Live: refreshes every 3 s</span>' : '<span>Final figures</span>'}</div></div>
        <div class="stat-grid mon-stats">
          <div class="stat"><span>${esc(stateText)}</span><strong${running ? '' : ' class="small"'}>${running ? `<span class="cd" data-end="${esc(target)}" data-zero="${st === 'scheduled' ? 'Starting…' : 'Ending…'}">…</span>` : esc(fullDate(a.ends_at))}</strong></div>
          <div class="stat"><span>Passes sold</span><strong>${esc(a.pass_count)}</strong></div>
          <div class="stat"><span>Pass revenue</span><strong>${esc(inr(a.pass_revenue))}</strong></div>
          <div class="stat"><span>Bids placed</span><strong>${esc(a.bid_count)}</strong></div>
        </div>
        ${Dash.table({
          empty: 'No lots to monitor',
          rows: data.lots,
          rowAttrs: (l) => `data-lot="${esc(l.id)}"`,
          columns: [
            { label: 'Lot', render: (l) => `<div class="who"><span class="t">#${esc(l.position)} ${esc(l.title)}</span><small>${esc(l.brand || '')}</small></div>` },
            { label: 'Current bid', num: true, render: (l) => (l.current_bid === null ? '<span class="muted">No bids yet</span>' : `<strong class="bid">${esc(inr(l.current_bid))}</strong>`) + `<small>next ${esc(inr(l.min_next_bid))}</small>` },
            { label: 'Bids', num: true, render: (l) => esc(l.bid_count) },
            { label: 'Reserve', render: (l) => `${l.reserve_met ? chip('ok', 'Met') : chip('warn', 'Not met')}<small>${esc(inr(l.base_bid))}</small>` },
            { label: 'Leading bidder', render: (l) => (l.current_bidder ? person(l.current_bidder.name, l.current_bidder.email) : '<span class="muted">' + DASH + '</span>') },
            { label: running ? 'Time left' : 'Result', render: (l) => (l.status === 'open'
              ? (running ? `<span class="cd mono" data-end="${esc(l.ends_at)}" data-zero="Ended">…</span>` : '<span class="muted">Ended</span>')
              : `${Dash.badge(l.status)}${l.final_price !== null ? `<small>${esc(inr(l.final_price))}</small>` : ''}`) },
          ],
        })}
        <div class="grid c2 mt">
          <div><h3 class="sub">Passes (${esc(data.passes.length)})</h3>${Dash.table({
            empty: 'No passes sold yet',
            rows: data.passes.slice(0, 30),
            columns: [
              { label: 'Customer', render: (p) => person(p.user && p.user.name, p.user && p.user.email) },
              { label: 'Amount', num: true, render: (p) => esc(inr(p.amount)) },
              { label: 'Bought', render: (p) => esc(when(p.created_at)) },
            ],
          })}${data.passes.length > 30 ? `<p class="muted">Showing the latest 30 of ${esc(data.passes.length)}.</p>` : ''}</div>
          <div><h3 class="sub">Recent bids (${esc(data.bids.length)})</h3>${Dash.table({
            empty: 'No bids yet',
            rows: data.bids.slice(0, 30),
            columns: [
              { label: 'Time', render: (b) => esc(new Date(b.created_at).toLocaleTimeString('en-IN')) },
              { label: 'Lot', render: (b) => esc(clip((lotById(b.lot_id) || {}).title || DASH, 28)) },
              { label: 'Bidder', render: (b) => person(b.bidder && b.bidder.name, b.bidder && b.bidder.email) },
              { label: 'Amount', num: true, render: (b) => esc(inr(b.amount)) },
            ],
          })}</div>
        </div></section>`);
      // flash lots that received bids since the last paint, and announce them for screen readers
      const said = [];
      for (const l of data.lots) {
        const before = prevSeen.get(l.id);
        if (before !== undefined && l.bid_count > before) {
          const row = $(`tr[data-lot="${CSS.escape(l.id)}"]`, el.monitor);
          if (row) row.classList.add('flash');
          said.push(`New bid on ${l.title}: ${inr(l.current_bid)}${l.current_bidder ? ' by ' + l.current_bidder.name : ''}`);
        }
      }
      if (said.length) el.say.textContent = said.join('. ');
      seen = nowSeen;
      tickCountdowns(el.monitor);
    }

    /* ----- results after the auction ended ----- */
    async function loadDeals() {
      if (isLocal) { deals = new Map(); return; }
      try {
        const r = await BNL.get('/admin/offers', { kind: 'auction', page_size: 100 });
        deals = new Map(r.items.filter((t) => t.subject && t.subject.type === 'lot').map((t) => [t.subject.id, t]));
      } catch (e) { deals = new Map(); }
    }
    async function paintResults() {
      const a = A();
      if (a.status !== 'ended') { el.results.innerHTML = ''; return; }
      if (!deals) { el.results.innerHTML = '<section class="card"><div class="loading">Loading results…</div></section>'; await loadDeals(); if (!alive()) return; }
      setHtml(el.results, `<section class="card">${cardHead('Results')}
        <p class="muted mb">Winners get a deal thread with Chunky Dunky and pay from it. You can chat with them there.</p>
        ${Dash.table({
          empty: 'No lots',
          rows: data.lots,
          columns: [
            { label: 'Lot', render: (l) => `<span class="t">#${esc(l.position)} ${esc(l.title)}</span>` },
            { label: 'Outcome', render: (l) => (l.status === 'sold' ? Dash.badge('sold') : l.bid_count > 0 ? `${Dash.badge('unsold')}<small>Reserve not met</small>` : `${Dash.badge('unsold')}<small>No bids</small>`) },
            { label: 'Winner', render: (l) => (l.winner ? person(l.winner.name, l.winner.email) : '<span class="muted">' + DASH + '</span>') },
            { label: 'Final price', num: true, render: (l) => esc(l.final_price === null ? DASH : inr(l.final_price)) },
            { label: 'Deal thread', render: (l) => {
              if (l.status !== 'sold') return '<span class="muted">' + DASH + '</span>';
              if (isLocal) return chip('ok', 'Demo settlement');
              const t = deals.get(l.id);
              return t ? `<a class="btn btn-sm" href="#/offers/${esc(enc(t.id))}">Open deal thread</a> ${Dash.badge(t.effective_status)}` : '<span class="muted">Thread not found</span>';
            } },
          ],
        })}</section>`);
    }

    /* ----- data refresh ----- */
    function paintAll() { paintHead(); paintSettings(); paintLots(); paintMonitor(); paintResults(); syncPoll(); }
    async function fetchData() {
      const my = ++fetchSeq;
      const d = isLocal ? window.BNL_SCHEDULE.getAdminDetail(id, BNL.clock.now()) : await BNL.get('/admin/auctions/' + enc(id));
      if (my !== fetchSeq || !alive()) return null;
      return d;
    }
    async function reload() {
      try { const d = await fetchData(); if (!d) return; deals = null; data = d; paintAll(); }
      catch (e) { Dash.toast(friendly(e), 'bad'); sessionCheck(e); }
    }
    /** A first pass was sold while the details form is open: lock the pass amount in place (keeps whatever else is being typed). */
    function lockPassField() {
      const f = $('#af-pass', el.settings);
      if (!f || f.disabled) return;
      f.disabled = true;
      const hint = f.parentElement && $('.hint', f.parentElement);
      if (hint) hint.textContent = 'Locked: passes have already been sold.';
    }
    const lotSig = (d) => d.lots.map((l) => `${l.id}:${l.status}:${l.bid_count > 0 ? 1 : 0}`).join('|');
    function setLive(ok, text) {
      const s = $('#liveState', el.monitor); if (!s) return;
      s.classList.toggle('stale', !ok);
      const t = $('#liveTxt', s); if (t) t.textContent = ok ? `Live: refreshed ${new Date().toLocaleTimeString('en-IN')}` : `Paused: ${text}. Retrying…`;
    }
    async function poll() {
      if (document.hidden) return;
      try {
        const d = await fetchData();
        if (!d) return;
        const prev = data;
        data = d;
        const statusChanged = prev.auction.raw_status !== d.auction.raw_status || prev.auction.status !== d.auction.status;
        if (statusChanged) { deals = null; paintAll(); return; }
        if (lotSig(prev) !== lotSig(d)) paintLots();
        if (prev.auction.pass_count !== d.auction.pass_count || prev.auction.lot_count !== d.auction.lot_count) paintHead();
        if (prev.auction.pass_count === 0 && d.auction.pass_count > 0) lockPassField();
        paintMonitor();
        setLive(true);
      } catch (e) { setLive(false, friendly(e)); sessionCheck(e); }
    }
    function syncPoll() {
      const running = ['scheduled', 'live'].includes(A().status);
      if (running && !pollTimer) pollTimer = every(poll, 3000);
      if (!running && pollTimer) { stopTimer(pollTimer); pollTimer = null; }
    }
    every(() => tickCountdowns(el.monitor), 1000);
    paintAll();
    after(main, A().title);
  }

  /* ================================================================== ORDERS */
  function fulfilChip(s) { return Dash.badge(s); }
  function orderModal(o) {
    const sh = o.shipping || {};
    const addr = [sh.name, sh.phone, sh.line1, sh.line2, [sh.city, sh.state].filter(Boolean).join(', '), sh.pincode].filter(Boolean);
    const m = Dash.modal(`<h2>Order #${esc(shortId(o.id))}</h2>
      <p class="meta-line">${Dash.badge(o.status)} ${fulfilChip(o.fulfillment)} <span>${esc(fullDate(o.created_at))}</span></p>
      ${Dash.table({
        rows: o.items,
        columns: [
          { label: 'Item', render: (i) => `<div class="cell-main">${Dash.thumb(i.image)}<div class="who"><span class="t">${esc(i.title)}</span><small>${esc(i.brand || '')}${i.deal_id ? ' · negotiated deal' : ''}${i.lot_id ? ' · auction lot' : ''}</small></div></div>` },
          { label: 'Seller', render: (i) => esc(i.seller ? i.seller.store_name : 'Chunky Dunky') },
          { label: 'Price', num: true, render: (i) => esc(inr(i.price)) },
          { label: 'Fulfilment', render: (i) => fulfilChip(i.fulfillment_status) },
        ],
      })}
      <div class="grid c2 mt">
        <div><h3 class="sub">Buyer</h3>${person(o.buyer && o.buyer.name, o.buyer && o.buyer.email)}
          <h3 class="sub">Ship to</h3>${addr.length ? `<address class="addr">${addr.map((l) => esc(l)).join('<br>')}</address>` : '<p class="muted">No address recorded.</p>'}</div>
        <div><h3 class="sub">Payment</h3>
          <dl class="kv"><dt>Total</dt><dd><strong>${esc(inr(o.total))}</strong></dd><dt>Provider</dt><dd>${esc(o.payment_provider || DASH)}</dd><dt>Reference</dt><dd class="mono">${esc(o.payment_ref || DASH)}</dd></dl>
          <p class="hint">Payments are simulated: no real money moved.</p></div>
      </div>
      <div class="dmodal-actions"><button type="button" class="btn" data-x="close">Close</button></div>`, { wide: true });
    on(m.el, 'click', '[data-x="close"]', () => m.close());
  }

  async function renderOrders(main) {
    const alive = begin(main);
    const st = UI.orders, PAGE = 25;
    main.innerHTML = `<div class="page">${Dash.pageHead('Orders', 'Every order across the marketplace. Payments are simulated.')}<div id="list"></div></div>`;
    const list = $('#list', main);
    let items = [];
    const load = (quiet) => paint(list, () => BNL.get('/admin/orders', { page: st.page, page_size: PAGE }), (r) => {
      items = r.items;
      setHtml(list, Dash.table({
        empty: 'No orders yet',
        rows: items,
        columns: [
          { label: 'Order', render: (o) => `<button type="button" class="btn-link mono" data-order="${esc(o.id)}">#${esc(shortId(o.id))}</button>` },
          { label: 'Buyer', render: (o) => person(o.buyer && o.buyer.name, o.buyer && o.buyer.email) },
          { label: 'Items', render: (o) => `${esc(plural(o.items.length, 'item'))}<small>${esc(clip(o.items.map((i) => i.title).join(', '), 70))}</small>` },
          { label: 'Total', num: true, render: (o) => esc(inr(o.total)) },
          { label: 'Payment', render: (o) => Dash.badge(o.status) },
          { label: 'Fulfilment', render: (o) => fulfilChip(o.fulfillment) },
          { label: 'Placed', render: (o) => esc(when(o.created_at)) },
          { label: 'Details', render: (o) => `<button type="button" class="btn btn-sm" data-order="${esc(o.id)}" aria-label="View order ${esc(shortId(o.id))}">View</button>` },
        ],
      }) + pagerHtml(r.total, r.page, r.page_size));
    }, { quiet });
    await load();
    if (!alive()) return;
    on(list, 'click', '[data-pg]', (b) => { st.page = Number(b.dataset.pg); load(); });
    on(list, 'click', '[data-order]', (b) => { const o = items.find((x) => x.id === b.dataset.order); if (o) orderModal(o); });
    after(main, 'Orders');
  }

  /* ================================================================== OFFERS (negotiations) */
  const OFFER_STATUS = ['', 'open', 'accepted', 'declined', 'expired', 'completed'];
  const KIND_LABEL = { product: 'Product offer', auction: 'Auction deal', flex: 'Flex quote' };

  async function renderOffers(main, ctx) {
    if (ctx.param) return renderThread(main, ctx);
    const alive = begin(main);
    const st = UI.offers, PAGE = 25;
    main.innerHTML = `<div class="page">${Dash.pageHead('Offers', 'Every negotiation on the marketplace, read-only. Open one to read the conversation.')}
      <form class="toolbar" id="oFilters">
        <div class="field"><label for="ok">Type</label><select id="ok" name="kind"><option value="">All types</option>${Object.entries(KIND_LABEL).map(([k, v]) => `<option value="${k}" ${st.kind === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
        <div class="field"><label for="os">Status</label><select id="os" name="status">${OFFER_STATUS.map((s) => `<option value="${s}" ${st.status === s ? 'selected' : ''}>${s ? esc(s[0].toUpperCase() + s.slice(1)) : 'All statuses'}</option>`).join('')}</select></div>
      </form><div id="list"></div></div>`;
    const list = $('#list', main);
    const load = () => paint(list, () => BNL.get('/admin/offers', { kind: st.kind || undefined, status: st.status || undefined, page: st.page, page_size: PAGE }), (r) => {
      setHtml(list, Dash.table({
        empty: 'No negotiations match these filters',
        rows: r.items,
        columns: [
          { label: 'Item', render: (t) => `<div class="cell-main">${Dash.thumb(t.subject && t.subject.image)}<div class="who"><a class="t" href="#/offers/${esc(enc(t.id))}">${esc(t.subject ? t.subject.title : 'Item')}</a><small>${esc(t.subject ? t.subject.brand : '')}</small></div></div>` },
          { label: 'Type', render: (t) => esc(KIND_LABEL[t.kind] || t.kind) },
          { label: 'Buyer', render: (t) => esc(t.buyer.name) },
          { label: 'Seller', render: (t) => esc(t.seller.store_name || t.seller.name) },
          { label: 'Status', render: (t) => Dash.badge(t.effective_status) },
          { label: 'Price', num: true, render: (t) => `${t.agreed_price !== null ? `<strong>${esc(inr(t.agreed_price))}</strong><small>agreed</small>` : t.last_offer_amount !== null ? `${esc(inr(t.last_offer_amount))}<small>last offer</small>` : DASH}${t.list_price !== null ? `<small>list ${esc(inr(t.list_price))}</small>` : ''}` },
          { label: 'Last activity', render: (t) => esc(when(t.last_message_at)) },
        ],
      }) + pagerHtml(r.total, r.page, r.page_size));
    });
    await load();
    if (!alive()) return;
    $('#oFilters', main).addEventListener('change', (e) => { st[e.target.name] = e.target.value; st.page = 1; load(); });
    $('#oFilters', main).addEventListener('submit', (e) => e.preventDefault());
    on(list, 'click', '[data-pg]', (b) => { st.page = Number(b.dataset.pg); load(); });
    after(main, 'Offers');
  }

  async function renderThread(main, ctx) {
    const alive = begin(main);
    const tid = ctx.param;
    let view;
    try { view = await BNL.get('/offers/' + enc(tid)); }
    catch (e) {
      if (!alive()) return;
      if (e.code === 'NOT_FOUND' || e.code === 'BAD_REQUEST') {
        main.innerHTML = '<div class="page"><div class="card"><h2>Negotiation not found</h2><p>It may have been removed.</p><a class="btn" href="#/offers">Back to offers</a></div></div>';
        after(main, 'Offer');
        return;
      }
      throw e;
    }
    if (!alive()) return;
    let { thread: t, messages } = view;
    const canChat = () => t.my_role === 'seller' && ['open', 'accepted', 'completed'].includes(t.status);
    const label = (m) => (m.sender_role === 'buyer' ? t.buyer.name : m.sender_role === 'seller' ? (t.kind === 'auction' ? 'Chunky Dunky' : t.seller.store_name || t.seller.name) : 'Notice');
    const msgHtml = (m) => (m.sender_role === 'system' || m.kind === 'system'
      ? `<li class="msg system" data-seq="${esc(m.seq)}"><span>${esc(m.body)}</span><small>${esc(when(m.created_at))}</small></li>`
      : `<li class="msg ${esc(m.sender_role)}${m.mine ? ' mine' : ''}" data-seq="${esc(m.seq)}"><div class="msg-meta"><b>${esc(label(m))}</b> <span class="role">${esc(m.sender_role)}</span> · ${esc(when(m.created_at))}</div>
        <div class="msg-body">${m.amount !== null && m.amount !== undefined ? `<b class="msg-amt">${m.kind === 'counter' ? 'Counter-offer' : 'Offer'} ${esc(inr(m.amount))}</b>` : ''}${m.body ? `<span class="pre">${esc(m.body)}</span>` : ''}</div></li>`);

    main.innerHTML = `<div class="page thread-page">
      <p class="crumbs"><a href="#/offers">← All negotiations</a></p>
      <div id="tHead"></div>
      <section class="card"><div class="card-head"><h2>Conversation</h2><button type="button" class="btn btn-sm" id="tRefresh">Refresh</button></div>
        <ol class="msgs" id="tMsgs" role="log" aria-label="Messages" aria-live="off"></ol>
        <div id="tForm"></div></section></div>`;
    const head = $('#tHead', main), box = $('#tMsgs', main), formBox = $('#tForm', main);
    const paintHead = () => {
      head.innerHTML = `<div class="page-head"><div class="thread-title">${Dash.thumb(t.subject && t.subject.image)}<div><h1>${esc(t.subject ? t.subject.title : 'Negotiation')}</h1>
        <p class="meta-line">${Dash.badge(t.effective_status)} <span>${esc(KIND_LABEL[t.kind] || t.kind)}</span> <span>${esc(t.subject ? t.subject.brand : '')}</span></p></div></div></div>
        <div class="card"><dl class="kv wide">
          <dt>Buyer</dt><dd>${esc(t.buyer.name)}</dd><dt>Seller</dt><dd>${esc(t.kind === 'auction' ? 'Chunky Dunky' : t.seller.store_name || t.seller.name)}</dd>
          <dt>List price</dt><dd>${t.list_price !== null ? esc(inr(t.list_price)) : DASH}</dd><dt>Last offer</dt><dd>${t.last_offer_amount !== null ? esc(inr(t.last_offer_amount)) : DASH}</dd>
          <dt>Agreed price</dt><dd>${t.agreed_price !== null ? `<strong>${esc(inr(t.agreed_price))}</strong>` : DASH}</dd>
          ${t.expires_at ? `<dt>Deal expires</dt><dd>${esc(fullDate(t.expires_at))}</dd>` : ''}
          <dt>Started</dt><dd>${esc(fullDate(t.created_at))}</dd></dl></div>`;
    };
    const paintForm = () => {
      if (canChat()) {
        formBox.innerHTML = `<form id="tChat" class="chat-form"><div class="field"><label for="tBody">Message to ${esc(t.buyer.name)}</label><textarea id="tBody" name="body" maxlength="2000" placeholder="Write a message…"></textarea></div>
          <div class="error-text" id="tErr" role="alert"></div><button class="btn btn-primary">Send message</button></form>`;
        $('#tChat', formBox).addEventListener('submit', async (e) => {
          e.preventDefault();
          const body = $('#tBody', formBox).value.trim();
          const err = $('#tErr', formBox);
          if (!body) { err.textContent = 'Write a message first.'; return; }
          const r = await act(e.target.querySelector('button'), () => BNL.post('/offers/' + enc(tid) + '/messages', { body }), null, err);
          if (r && r.messages) { $('#tBody', formBox).value = ''; t = r.thread || t; messages = r.messages; paintMsgs(true); paintHead(); }
        });
      } else {
        formBox.innerHTML = `<p class="readonly-note">${t.my_role === 'seller'
          ? 'This negotiation is closed, so no more messages can be sent.'
          : 'Read-only view. Admins can read every negotiation, and can chat only in auction deal threads where Chunky Dunky is the seller.'}</p>`;
      }
    };
    const paintMsgs = (scroll) => {
      box.innerHTML = messages.length ? messages.map(msgHtml).join('') : '<li class="empty"><strong>No messages yet</strong></li>';
      if (scroll) box.scrollTop = box.scrollHeight;
    };
    const mergeNew = (items) => {
      const have = new Set(messages.map((m) => m.seq));
      const fresh = items.filter((m) => !have.has(m.seq));
      if (!fresh.length) return false;
      messages = messages.concat(fresh).sort((a, b) => a.seq - b.seq);
      return true;
    };
    paintHead(); paintMsgs(true); paintForm();
    const refresh = async (btn) => {
      const r = await act(btn, () => BNL.get('/offers/' + enc(tid)));
      if (r && alive()) { t = r.thread; messages = r.messages; paintHead(); paintMsgs(true); paintForm(); }
    };
    $('#tRefresh', main).onclick = (e) => refresh(e.currentTarget);
    if (canChat()) {
      every(async () => {
        if (document.hidden || !alive()) return;
        try {
          const last = messages.length ? messages[messages.length - 1].seq : 0;
          const r = await BNL.get(`/offers/${enc(tid)}/messages`, { after_seq: last });
          if (alive() && mergeNew(r.items)) paintMsgs(true);
        } catch (_) { /* keep trying */ }
      }, 3000);
    }
    after(main, t.subject ? t.subject.title : 'Offer');
  }

  /* ================================================================== USERS */
  async function renderUsers(main) {
    const alive = begin(main);
    const st = UI.users, PAGE = 25;
    main.innerHTML = `<div class="page">${Dash.pageHead('Users', 'Search accounts and suspend or reactivate them. Suspended people are signed out of every call.')}
      <form class="toolbar" id="uFilters" role="search">
        <div class="field grow"><label for="uq">Search name or email</label><input id="uq" name="q" type="search" value="${esc(st.q)}" placeholder="e.g. aarav@"></div>
        <div class="field"><label for="ur">Role</label><select id="ur" name="role"><option value="">All roles</option>${['customer', 'seller', 'admin'].map((r) => `<option value="${r}" ${st.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
        <button class="btn">Search</button></form>
      <div id="list"></div></div>`;
    const list = $('#list', main);
    let items = [];
    const me = ctx_me();
    const load = (quiet) => paint(list, () => BNL.get('/admin/users', { q: st.q || undefined, role: st.role || undefined, page: st.page, page_size: PAGE }), (r) => {
      items = r.items;
      setHtml(list, Dash.table({
        empty: 'No users match',
        rows: items,
        columns: [
          { label: 'User', render: (u) => person(u.name, u.email, u.id === me ? '<small>This is you</small>' : '') },
          { label: 'Role', render: (u) => roleChip(u.role) },
          { label: 'Status', render: (u) => Dash.badge(u.status) },
          { label: 'Joined', render: (u) => esc(day(u.created_at)) },
          { label: 'Actions', render: (u) => userAction(u) },
        ],
      }) + pagerHtml(r.total, r.page, r.page_size));
    }, { quiet });
    function userAction(u) {
      const n = esc(u.name || u.email);
      if (u.id === me) return '<span class="muted">Your account</span>';
      if (u.role === 'admin') return '<span class="muted">Admins are protected</span>';
      return u.status === 'suspended'
        ? `<button type="button" class="btn btn-sm btn-ok" data-ua="reactivate" data-id="${esc(u.id)}" aria-label="Reactivate ${n}">Reactivate</button>`
        : `<button type="button" class="btn btn-sm btn-danger" data-ua="suspend" data-id="${esc(u.id)}" aria-label="Suspend ${n}">Suspend</button>`;
    }
    await load();
    if (!alive()) return;
    $('#uFilters', main).addEventListener('submit', (e) => { e.preventDefault(); st.q = $('#uq', main).value.trim(); st.role = $('#ur', main).value; st.page = 1; load(); });
    $('#ur', main).addEventListener('change', (e) => { st.role = e.target.value; st.q = $('#uq', main).value.trim(); st.page = 1; load(); });
    on(list, 'click', '[data-pg]', (b) => { st.page = Number(b.dataset.pg); load(); });
    on(list, 'click', '[data-ua]', async (b) => {
      const u = items.find((x) => x.id === b.dataset.id);
      if (!u) return;
      const name = u.name || u.email;
      if (b.dataset.ua === 'suspend') {
        if (!(await Dash.confirm(`Suspend ${name}? They are blocked from every signed-in action straight away (API calls answer "account suspended") until you reactivate them.`, { okText: 'Suspend account', danger: true }))) return;
      }
      const status = b.dataset.ua === 'suspend' ? 'suspended' : 'active';
      const r = await act(b, () => BNL.patch('/admin/users/' + enc(u.id), { status }), status === 'suspended' ? `${name} suspended.` : `${name} reactivated.`);
      load(true);
      if (r && u.role === 'seller') updateBadges();
    });
    after(main, 'Users');
  }
  function ctx_me() { return BNL.auth.me ? BNL.auth.me.id : null; }

  /* ================================================================== FLEX WALL MODERATION */
  async function renderFlex(main) {
    const alive = begin(main);
    const st = UI.flex, PAGE = 24;
    const TABS = [{ id: 'items', label: 'Items' }, { id: 'profiles', label: 'Profiles' }, { id: 'quotes', label: 'Recent quotes' }];
    main.innerHTML = `<div class="page">${Dash.pageHead('Flex Wall', 'Moderate the collector community: remove items that break the rules, hide whole walls, and watch quotes.')}
      <div id="tabs"></div><div id="bar"></div><div id="list"></div></div>`;
    const tabs = $('#tabs', main), bar = $('#bar', main), list = $('#list', main);
    let items = [];
    const drawTabs = () => { tabs.innerHTML = tabsHtml(TABS, st.tab, 'Flex Wall section'); };
    const drawBar = () => {
      if (st.tab === 'quotes') { bar.innerHTML = ''; return; }
      bar.innerHTML = `<form class="toolbar" id="fBar" role="search">
        <div class="field grow"><label for="fq">Search</label><input id="fq" name="q" type="search" value="${esc(st.q)}" placeholder="${st.tab === 'items' ? 'Item, brand, owner or handle' : 'Handle, name, email or city'}"></div>
        ${st.tab === 'items' ? `<div class="field"><label for="fs">Status</label><select id="fs" name="status">${[['', 'All'], ['active', 'Active'], ['removed', 'Removed']].map(([v, l]) => `<option value="${v}" ${st.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>` : ''}
        <button class="btn">Search</button></form>`;
      $('#fBar', bar).addEventListener('submit', (e) => { e.preventDefault(); st.q = $('#fq', bar).value.trim(); const s = $('#fs', bar); if (s) st.status = s.value; st.page = 1; load(); });
      const s = $('#fs', bar); if (s) s.addEventListener('change', () => { st.status = s.value; st.q = $('#fq', bar).value.trim(); st.page = 1; load(); });
    };
    const handleLink = (h) => (h ? `<a href="/flex/?u=${esc(enc(h))}" target="_blank" rel="noopener">@${esc(h)}</a>` : '');
    const path = () => (st.tab === 'items' ? '/admin/flex/items' : st.tab === 'profiles' ? '/admin/flex/profiles' : '/admin/flex/quotes');
    const load = (quiet) => paint(list, () => BNL.get(path(), { q: st.tab === 'quotes' ? undefined : st.q || undefined, status: st.tab === 'items' ? st.status || undefined : undefined, page: st.page, page_size: PAGE }), (r) => {
      items = r.items;
      let table;
      if (st.tab === 'items') {
        table = Dash.table({
          empty: 'No Flex Wall items match',
          rows: items,
          columns: [
            { label: 'Item', render: (i) => `<div class="cell-main">${Dash.thumb(i.image)}<div class="who"><span class="t">${esc(i.title)}</span><small>${esc(i.brand || '')}${i.note ? ' · ' + esc(clip(i.note, 60)) : ''}</small></div></div>` },
            { label: 'Owner', render: (i) => person(i.owner_name, i.owner_email, `<small>${handleLink(i.owner && i.owner.handle)}</small>`) },
            { label: 'Est. value', num: true, render: (i) => esc(i.est_value ? inr(i.est_value) : DASH) },
            { label: 'Likes', num: true, render: (i) => esc(i.like_count) },
            { label: 'Visibility', render: (i) => chip(i.visibility === 'public' ? 'info' : 'muted', i.visibility) },
            { label: 'Status', render: (i) => Dash.badge(i.status) },
            { label: 'Actions', render: (i) => (i.status === 'removed'
              ? `<button type="button" class="btn btn-sm btn-ok" data-fx="restore" data-id="${esc(i.id)}" aria-label="Restore ${esc(i.title)}">Restore</button>`
              : `<button type="button" class="btn btn-sm btn-danger" data-fx="remove" data-id="${esc(i.id)}" aria-label="Remove ${esc(i.title)}">Remove</button>`) },
          ],
        });
      } else if (st.tab === 'profiles') {
        table = Dash.table({
          empty: 'No Flex profiles match',
          rows: items,
          columns: [
            { label: 'Collector', render: (p) => person(p.name, p.email, `<small>${handleLink(p.handle)}</small>`) },
            { label: 'Headline', render: (p) => `${esc(clip(p.headline || DASH, 60))}<small>${esc(p.city || '')}</small>` },
            { label: 'Items', num: true, render: (p) => esc(p.item_count) },
            { label: 'Followers', num: true, render: (p) => esc(p.follower_count) },
            { label: 'Value', num: true, render: (p) => esc(inr(p.total_value)) },
            { label: 'Wall', render: (p) => (p.hidden_by_admin ? `${chip('bad', 'Hidden by moderators')}` : p.is_public ? chip('ok', 'Public') : `${chip('muted', 'Private')}<small>Owner's choice</small>`) },
            { label: 'Actions', render: (p) => (p.hidden_by_admin
              ? `<button type="button" class="btn btn-sm btn-ok" data-fp="show" data-id="${esc(p.user_id)}" aria-label="Show the wall of ${esc(p.name)} again">Show wall</button>`
              : `<button type="button" class="btn btn-sm btn-danger" data-fp="hide" data-id="${esc(p.user_id)}" aria-label="Hide the wall of ${esc(p.name)}">Hide wall</button>`) },
          ],
        });
      } else {
        table = Dash.table({
          empty: 'No quotes yet',
          rows: items,
          columns: [
            { label: 'Item', render: (q) => `<span class="t">${esc(q.item_title)}</span>` },
            { label: 'Quote', num: true, render: (q) => esc(inr(q.amount)) },
            { label: 'From', render: (q) => esc(q.buyer.name) },
            { label: 'To', render: (q) => esc(q.owner.name) },
            { label: 'Status', render: (q) => Dash.badge(q.status) },
            { label: 'Message', render: (q) => esc(clip(q.message || DASH, 80)) },
            { label: 'When', render: (q) => esc(when(q.created_at)) },
            { label: 'Thread', render: (q) => (q.thread_id ? `<a class="btn btn-sm" href="#/offers/${esc(enc(q.thread_id))}">Open thread</a>` : '') },
          ],
        });
      }
      setHtml(list, table + pagerHtml(r.total, r.page, r.page_size));
    }, { quiet });
    drawTabs(); drawBar();
    await load();
    if (!alive()) return;
    on(tabs, 'click', '[data-tab]', (b) => { st.tab = b.dataset.tab; st.page = 1; st.q = ''; st.status = ''; drawTabs(); drawBar(); load(); });
    on(list, 'click', '[data-pg]', (b) => { st.page = Number(b.dataset.pg); load(); });
    on(list, 'click', '[data-fx]', async (b) => {
      const i = items.find((x) => x.id === b.dataset.id);
      if (!i) return;
      if (b.dataset.fx === 'remove') {
        if (!(await Dash.confirm(`Remove “${i.title}” from the Flex Wall? It disappears from the public feed and its owner cannot publish it again, but you can restore it.`, { okText: 'Remove item', danger: true }))) return;
      }
      const status = b.dataset.fx === 'remove' ? 'removed' : 'active';
      await act(b, () => BNL.patch('/admin/flex/items/' + enc(i.id), { status }), status === 'removed' ? 'Item removed from the Flex Wall.' : 'Item restored.');
      load(true);
    });
    on(list, 'click', '[data-fp]', async (b) => {
      const p = items.find((x) => x.user_id === b.dataset.id);
      if (!p) return;
      if (b.dataset.fp === 'hide') {
        if (!(await Dash.confirm(`Hide ${p.name}'s whole wall (@${p.handle})? Nothing of theirs shows on the Flex Wall, and the owner cannot make it public again, until you show it again.`, { okText: 'Hide wall', danger: true }))) return;
      }
      const is_public = b.dataset.fp === 'show';
      await act(b, () => BNL.patch('/admin/flex/profiles/' + enc(p.user_id), { is_public }), is_public ? 'Moderator hold lifted: the wall is public again.' : 'Wall hidden by moderators.');
      load(true);
    });
    after(main, 'Flex Wall');
  }

  /* ================================================================== AUDIT LOG */
  function metaText(meta) {
    if (meta === null || meta === undefined || (typeof meta === 'object' && !Object.keys(meta).length)) return DASH;
    if (typeof meta !== 'object') return String(meta);
    return Object.entries(meta).map(([k, v]) => `${k}: ${v === null ? 'null' : typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ');
  }
  async function renderAudit(main) {
    const alive = begin(main);
    const st = UI.audit, PAGE = 50;
    main.innerHTML = `<div class="page">${Dash.pageHead('Audit log', 'Every change made by an admin, newest first.', '<button type="button" class="btn" id="auRefresh">Refresh</button>')}<div id="list"></div></div>`;
    const list = $('#list', main);
    const load = (quiet) => paint(list, () => BNL.get('/admin/audit', { page: st.page, page_size: PAGE }), (r) => {
      setHtml(list, Dash.table({
        empty: 'No audit entries yet',
        rows: r.items,
        columns: [
          { label: 'When', render: (a) => `<span class="nowrap">${esc(fullDate(a.created_at))}</span>` },
          { label: 'Actor', render: (a) => esc(a.actor ? a.actor.name : 'System') },
          { label: 'Action', render: (a) => `<code class="act">${esc(a.action)}</code>` },
          { label: 'Entity', render: (a) => `${esc(a.entity)}<small class="mono">${esc(shortId(a.entity_id))}</small>` },
          { label: 'Details', render: (a) => `<span class="meta" title="${esc(JSON.stringify(a.meta ?? {}))}">${esc(clip(metaText(a.meta), 160))}</span>` },
        ],
      }) + pagerHtml(r.total, r.page, r.page_size));
    }, { quiet });
    await load();
    if (!alive()) return;
    on(list, 'click', '[data-pg]', (b) => { st.page = Number(b.dataset.pg); load(); });
    $('#auRefresh', main).onclick = () => load(true);
    after(main, 'Audit log');
  }

  /* ================================================================== BOOT */
  /** A page that fails with 401/403 means the session or role changed mid-use: refresh the cached profile first so the gate tells the truth. */
  const guard = (fn) => async (main, ctx) => {
    try { return await fn(main, ctx); }
    catch (e) {
      if (e && (e.status === 401 || e.status === 403 || e.code === 'ACCOUNT_SUSPENDED')) { try { await BNL.auth.refreshMe(); } catch (_) { /* gate handles it */ } }
      throw e;
    }
  };
  Dash.boot({
    role: 'admin',
    sub: 'Admin',
    defaultPage: 'overview',
    pages: [
      { id: 'overview', label: 'Overview', render: guard(renderOverview) },
      { id: 'sellers', label: 'Sellers', badge: badgeFns.sellers, render: guard(renderSellers) },
      { id: 'products', label: 'Products', badge: badgeFns.products, render: guard(renderProducts) },
      { id: 'auctions', label: 'Auctions', render: guard(renderAuctions) },
      { id: 'orders', label: 'Orders', render: guard(renderOrders) },
      { id: 'offers', label: 'Offers', render: guard(renderOffers) },
      { id: 'users', label: 'Users', render: guard(renderUsers) },
      { id: 'flex', label: 'Flex Wall', render: guard(renderFlex) },
      { id: 'audit', label: 'Audit log', render: guard(renderAudit) },
    ],
  }).catch((e) => {
    console.error(e);
    app.innerHTML = `<div class="gate"><div class="card"><div class="gate-brand"><img src="/assets/brand/chunky-dunky-logo.png" alt="Chunky Dunky" width="146" height="70"><span class="gate-sub">Admin Portal</span></div><h1 class="sr-only">Chunky Dunky Admin</h1><p class="error-text" role="alert">${esc(friendly(e) || 'The dashboard could not start.')}</p><button type="button" class="btn" onclick="location.reload()">Reload</button></div></div>`;
  });
})();
