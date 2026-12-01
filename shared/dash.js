/* Chunky Dunky dashboard kit (plain JS). OWNER: manager. Used by /admin, /seller (and optionally /flex manage screens).
   Requires, in this order:  supabase-js (CDN)  ->  /bnl-client.js  ->  /shared/dash.js  ->  your page script.

   SECURITY RULE: build HTML with Dash.esc() for EVERY value that came from the API (names, titles, messages...).
   Never put raw user text into innerHTML.

   Dash.boot({
     role: 'admin' | 'seller',
     sub: 'Admin',                       // small label under the logo; omit `brand` to get the BOOTnLOOT logo (a custom brand string is shown verbatim)
     pages: [{ id: 'overview', label: 'Overview', badge: async () => 3, render: async (main, ctx) => { main.innerHTML = ... } }],
     defaultPage: 'overview',
   });
   ctx = { me, param, navigate(id, param), reload(), pageHead(title, subtitle, actionsHtml) }
   Routes are  #/<page>  or  #/<page>/<param>.
*/
(function () {
  'use strict';
  const { esc, inr, date, dateTime, ago } = BNL.fmt;
  const Dash = (window.Dash = { esc, inr, date, dateTime, ago });
  const $ = (sel, root = document) => root.querySelector(sel);

  /* ---------- toast ---------- */
  Dash.toast = (msg, kind = '') => {
    let box = $('.toasts');
    if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.remove(), kind === 'bad' ? 6000 : 3500);
  };
  Dash.errorMessage = (e) => (e && e.message) || 'Something went wrong';

  /** Run an async action from a button: disables it, shows errors as a toast, returns the result (or undefined). */
  Dash.run = async (btn, fn, okMsg) => {
    if (btn) btn.disabled = true;
    try { const r = await fn(); if (okMsg) Dash.toast(okMsg, 'ok'); return r; }
    catch (e) { Dash.toast(Dash.errorMessage(e), 'bad'); }
    finally { if (btn) btn.disabled = false; }
  };

  /* ---------- modal / confirm ---------- */
  /** Kit forms build <label> without `for`: pair each label with the control in the same .field so screen readers announce it. */
  let labelSeq = 0;
  function fixLabels(root) {
    root.querySelectorAll('.field').forEach((f) => {
      const lab = f.querySelector('label:not([for])');
      const ctl = f.querySelector('input:not([type=hidden]),select,textarea');
      if (lab && ctl) { ctl.id = ctl.id || 'fld-' + (++labelSeq); lab.setAttribute('for', ctl.id); }
    });
  }
  Dash.fixLabels = fixLabels;

  /** html = inner HTML (already escaped). Returns { el, close }. Esc or a click outside closes it. Accessible dialog:
      labelled by its first heading, Tab stays inside, focus returns to whatever opened it. */
  let dialogSeq = 0;
  // true for controls that are actually rendered and focusable (checkVisibility also sees through collapsed <details>)
  const visible = (x) => (typeof x.checkVisibility === 'function' ? x.checkVisibility({ checkVisibilityCSS: true }) : x.offsetParent !== null);
  Dash.modal = (html, { wide = false } = {}) => {
    const prev = document.activeElement;
    const el = document.createElement('div');
    el.className = 'dmodal';
    el.innerHTML = `<div class="dmodal-card ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`;
    const card = el.firstElementChild;
    const heading = card.querySelector('h1,h2,h3');
    if (heading) { heading.id = heading.id || 'dm-h-' + (++dialogSeq); card.setAttribute('aria-labelledby', heading.id); }
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const close = () => {
      if (!el.isConnected) return;
      el.remove();
      document.removeEventListener('keydown', onKey);
      if (prev && prev.isConnected && typeof prev.focus === 'function') prev.focus();
    };
    el.addEventListener('mousedown', (e) => { if (e.target === el) close(); });
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = [...card.querySelectorAll('button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),a[href],summary,[tabindex]:not([tabindex="-1"])')].filter(visible);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1], ae = document.activeElement;
      if (!card.contains(ae)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (ae === first || ae === card)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && ae === last) { e.preventDefault(); first.focus(); }
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(el);
    fixLabels(el);
    // focus the first control; if it could not take focus (for example it sits in a collapsed <details>), focus the dialog itself
    const firstControl = el.querySelector('input,textarea,select,button');
    if (firstControl) firstControl.focus({ preventScroll: true });
    if (!card.contains(document.activeElement)) card.focus({ preventScroll: true });
    card.scrollTop = 0;
    return { el, close };
  };
  Dash.confirm = (message, { okText = 'Confirm', danger = false } = {}) => new Promise((resolve) => {
    const m = Dash.modal(`<h2>Are you sure?</h2><p>${esc(message)}</p>
      <div class="dmodal-actions"><button class="btn" data-x="no">Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-x="yes">${esc(okText)}</button></div>`);
    m.el.addEventListener('click', (e) => {
      const x = e.target.closest('[data-x]');
      if (x) { m.close(); resolve(x.dataset.x === 'yes'); }
    });
  });
  /** Ask for a short text (reason, message). Resolves to the string, or null if cancelled. */
  Dash.prompt = (title, { label = '', placeholder = '', okText = 'Save', value = '', multiline = true } = {}) => new Promise((resolve) => {
    const field = multiline ? `<textarea name="v" placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input name="v" value="${esc(value)}" placeholder="${esc(placeholder)}">`;
    const m = Dash.modal(`<h2>${esc(title)}</h2><form><div class="field"><label>${esc(label)}</label>${field}</div>
      <div class="dmodal-actions"><button type="button" class="btn" data-x="no">Cancel</button><button class="btn btn-primary">${esc(okText)}</button></div></form>`);
    m.el.addEventListener('click', (e) => { if (e.target.closest('[data-x="no"]')) { m.close(); resolve(null); } });
    m.el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const v = e.target.v.value.trim(); m.close(); resolve(v); });
  });

  /* ---------- small HTML builders (all return strings; values are escaped here) ---------- */
  const BADGE = {
    live: 'ok', approved: 'ok', active: 'ok', paid: 'ok', accepted: 'ok', delivered: 'ok', completed: 'ok', sold: 'info', ended: 'muted',
    pending: 'warn', open: 'warn', scheduled: 'info', draft: 'muted', shipped: 'info', placed: 'warn', hidden: 'muted', expired: 'muted',
    rejected: 'bad', declined: 'bad', suspended: 'bad', removed: 'bad', cancelled: 'bad', unsold: 'muted',
  };
  Dash.badge = (status, label) => `<span class="badge b-${BADGE[status] || 'muted'}">${esc(label || status)}</span>`;
  Dash.thumb = (ref) => (ref ? `<img class="thumb" src="${esc(BNL.img(ref, 120))}" alt="" loading="lazy">` : '<span class="thumb"></span>');

  /** Dash.table({ columns: [{ label, key?, render?(row) -> html, num?: true }], rows, empty, rowAttrs?(row) -> 'data-id="x"' }) */
  Dash.table = ({ columns, rows, empty = 'Nothing here yet.', rowAttrs }) => {
    if (!rows || !rows.length) return `<div class="empty"><strong>${esc(empty)}</strong></div>`;
    const head = columns.map((c) => `<th${c.num ? ' class="num"' : ''}>${esc(c.label)}</th>`).join('');
    const body = rows.map((r) => `<tr ${rowAttrs ? rowAttrs(r) : ''}>${columns.map((c) => `<td${c.num ? ' class="num"' : ''}>${c.render ? c.render(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('');
    return `<div class="table-wrap"><table class="dtable"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  };
  Dash.pageHead = (title, subtitle = '', actionsHtml = '') =>
    `<div class="page-head"><div><h1>${esc(title)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div><div class="row">${actionsHtml}</div></div>`;

  /** Read a <form> into an object: trims text, checkbox -> boolean, input[type=number] / data-type=number -> Number ('' -> undefined). */
  Dash.formData = (form) => {
    const out = {};
    for (const el of form.elements) {
      if (!el.name || el.disabled) continue;
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else if (el.type === 'file') continue;
      else {
        const v = typeof el.value === 'string' ? el.value.trim() : el.value;
        if (el.type === 'number' || el.dataset.type === 'number') out[el.name] = v === '' ? undefined : Number(v);
        else out[el.name] = v;
      }
    }
    return out;
  };
  /** "2,50,000" or "₹2,50,000" -> 250000 */
  Dash.parseMoney = (s) => Number(String(s).replace(/[₹,\s]/g, ''));

  /* ---------- boot: auth gate + shell + hash router ---------- */
  const roleOk = (role, me) => !!me && (role === 'admin' ? me.role === 'admin' : me.role === 'seller' && me.seller && me.seller.status === 'approved');

  /* DEMO SHORTCUT: the admin/seller sign-in form below accepts anything typed (or nothing) and signs
     in with these seeded demo accounts instead, picked by which dashboard is open. Whatever the visitor
     types in the password field is ignored outright; typing "2" anywhere in the email field (e.g. "2",
     "seller2") gets the second seller, Neha Arora / The Luxury Rack, instead of the default first seller.
     Remove this block (and use BNL.auth.signIn(d.email, d.password) directly) to require real passwords
     again, e.g. once the demo passwords are rotated for a public deploy. */
  const DEMO_LOGIN = {
    admin: { email: 'admin@bootnloot.demo', password: 'BootDemo#2026' },
    seller: { email: 'seller1@bootnloot.demo', password: 'BootDemo#2026' },
    seller2: { email: 'seller2@bootnloot.demo', password: 'BootDemo#2026' },
  };

  Dash.boot = async function boot(cfg) {
    const app = document.getElementById('app');
    app.innerHTML = '<div class="gate"><div class="loading">Loading…</div></div>';
    await BNL.ready;
    BNL.auth.onChange((p) => { if (!p || !roleOk(cfg.role, p)) renderGate(); });
    if (roleOk(cfg.role, BNL.auth.me)) renderShell(); else renderGate();

    function renderGate() {
      const me = BNL.auth.me;
      let notice = '';
      if (me) {
        if (cfg.role === 'seller' && me.seller && me.seller.status === 'pending') notice = 'Your seller application is waiting for approval by the Chunky Dunky team.';
        else if (cfg.role === 'seller' && me.seller && me.seller.status === 'suspended') notice = 'Your seller account is suspended.';
        else notice = `You are signed in as ${me.email} (${me.role}). This area is for ${cfg.role} accounts.`;
      }
      app.innerHTML = `<div class="gate"><div class="card">
        <div class="gate-brand">${cfg.brand ? `<strong>${esc(cfg.brand)}</strong>` : '<img src="/assets/brand/chunky-dunky-logo.png" alt="Chunky Dunky" width="146" height="70">'}${cfg.sub ? `<span class="gate-sub">${esc(cfg.sub)} Portal</span>` : ''}</div>
        <h1 class="sr-only">${esc(cfg.brand || 'Chunky Dunky')} ${esc(cfg.sub || '')}</h1>
        ${me ? `<h2 class="gate-denied" role="alert">Not authorised</h2><p>${esc(notice)}</p><div class="row"><button class="btn" id="gSignOut">Sign out</button><a class="btn" href="/">Back to the shop</a></div>` : `
        <p>Demo sign-in: type anything (or leave it blank) and press Sign in.</p>
        <form id="gForm" novalidate>
          <div class="field"><label>Email</label><input name="email" type="text" autocomplete="username"></div>
          <div class="field"><label>Password</label><input name="password" type="password" autocomplete="current-password"></div>
          <div class="error-text" id="gErr" role="alert"></div>
          <button class="btn btn-primary" style="width:100%;justify-content:center">Sign in</button>
        </form>`}
      </div></div>`;
      Dash.fixLabels(app);
      const out = $('#gSignOut'); if (out) out.onclick = () => BNL.auth.signOut().then(renderGate);
      const form = $('#gForm');
      if (form) form.onsubmit = async (e) => {
        e.preventDefault();
        const d = Dash.formData(form);
        const btn = form.querySelector('button'); btn.disabled = true; $('#gErr').textContent = '';
        // DEMO SHORTCUT: whatever was typed above is ignored; sign in with the seeded demo account instead (see DEMO_LOGIN above).
        const demo = cfg.role === 'seller' && /2/.test(d.email || '') ? DEMO_LOGIN.seller2 : DEMO_LOGIN[cfg.role];
        try { await BNL.auth.signIn(demo.email, demo.password); roleOk(cfg.role, BNL.auth.me) ? renderShell() : renderGate(); }
        catch (err) { $('#gErr').textContent = Dash.errorMessage(err) + ' (demo sign-in failed — have the demo passwords been rotated?)'; btn.disabled = false; }
      };
    }

    function renderShell() {
      const me = BNL.auth.me;
      app.innerHTML = `<div class="dash">
        <aside class="dash-side">
          <a class="dash-brand" href="/" title="Back to Chunky Dunky storefront">${cfg.brand ? esc(cfg.brand) : '<span class="dash-brand-pill"><img src="/assets/brand/chunky-dunky-logo.png" alt="Chunky Dunky" width="132" height="63"></span>'}<small>${esc(cfg.sub ? cfg.sub + ' Portal' : '')}</small></a>
          <nav class="dash-nav" id="dNav" aria-label="Sections">${cfg.pages.map((p) => `<a href="#/${esc(p.id)}" data-p="${esc(p.id)}"><span>${esc(p.label)}</span><span class="count" data-badge="${esc(p.id)}" hidden></span></a>`).join('')}</nav>
          <div class="dash-user"><b>${esc(me.name)}</b><small>${esc(me.email)}</small><a href="/">Shop</a><a href="#" id="dOut">Sign out</a></div>
        </aside>
        <main class="dash-main" id="dMain" tabindex="-1"></main></div>`;
      $('#dOut').onclick = (e) => { e.preventDefault(); BNL.auth.signOut().then(renderGate); };
      const main = $('#dMain');
      let seq = 0;

      const ctx = {
        me,
        navigate(id, param) { location.hash = '#/' + id + (param ? '/' + encodeURIComponent(param) : ''); },
        reload() { return route(); },
        pageHead: Dash.pageHead,
      };
      async function route() {
        const [, rawId, rawParam] = (location.hash.match(/^#\/([^/]+)(?:\/(.+))?$/) || []);
        const id = rawId && !cfg.pages.some((p) => p.id === rawId) && cfg.pages.some((p) => p.id === rawId + 's') ? rawId + 's' : rawId;
        const page = cfg.pages.find((p) => p.id === id) || cfg.pages.find((p) => p.id === cfg.defaultPage) || cfg.pages[0];
        if (!rawId) return ctx.navigate(page.id);
        const my = ++seq;
        document.querySelectorAll('#dNav a').forEach((a) => a.classList.toggle('on', a.dataset.p === page.id));
        main.innerHTML = '<div class="loading">Loading…</div>';
        try {
          await page.render(main, { ...ctx, param: rawParam ? decodeURIComponent(rawParam) : null });
        } catch (e) {
          if (my !== seq) return;
          if (e && (e.status === 401 || e.status === 403)) { renderGate(); return; }
          main.innerHTML = `<div class="card"><h2>Could not load this page</h2><p class="error-text">${esc(Dash.errorMessage(e))}</p><button class="btn" id="dRetry">Try again</button></div>`;
          $('#dRetry').onclick = route;
        }
        refreshBadges();
      }
      async function refreshBadges() {
        for (const p of cfg.pages) {
          if (!p.badge) continue;
          try {
            const n = await p.badge();
            const el = document.querySelector(`[data-badge="${p.id}"]`);
            if (el) { el.textContent = n; el.hidden = !n; }
          } catch (_) { /* badges are optional */ }
        }
      }
      window.onhashchange = route;
      route();
    }
  };
})();
