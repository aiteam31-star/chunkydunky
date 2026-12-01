/* ==========================================================
   CHUNKY DUNKY: Flex Wall (public community pages)   OWNER: Flex UI worker
     /flex/            community feed + top collectors
     /flex/?u=handle   one collector's wall (profile)
     /flex/?me=1       manage my wall (profile + pieces)
   Plain JS, no build step. Needs, in this order: supabase-js (CDN), /bnl-client.js, then this file.
   SECURITY: every value from the API goes through esc() before it is placed in innerHTML.
   ========================================================== */
(() => {
  'use strict';
  const BNL = window.BNL;
  const { esc, inr, date } = BNL.fmt;

  /* ---------- constants ---------- */
  const HANDLE_RE = /^[a-z0-9_]{3,24}$/;
  const RESERVED = ['me', 'top', 'items', 'follow', 'admin', 'api', 'feed'];
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const IMG_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
  const MAX_IMAGES = 4;
  const PAGE_SIZE = 24;
  const MAX_QUOTE = 1000000000;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ---------- icons (decorative: always aria-hidden) ---------- */
  const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" ${extra}>${d}</svg>`;
  const I = {
    heart: svg('<path d="M12 20.5s-7.5-4.6-9-9.4C2 7.8 4 5 7 5c2 0 3.5 1.1 5 3 1.5-1.9 3-3 5-3 3 0 5 2.8 4 6.1-1.5 4.8-9 9.4-9 9.4z"/>'),
    lock: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>'),
    arrow: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
    check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    x: svg('<path d="M5 5l14 14M19 5L5 19"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    pencil: svg('<path d="M4 20l4-1 11-11-3-3L5 16l-1 4z"/><path d="M14 7l3 3"/>'),
    trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
    camera: svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
    alert: svg('<path d="M12 4l9 16H3z"/><path d="M12 10v5M12 18v.01"/>'),
  };

  /* ---------- formatting helpers ---------- */
  const fullInr = (n) => inr(n);
  const compactInr = (n) => {
    n = Number(n) || 0;
    return n >= 10000000 ? `₹${(n / 10000000).toFixed(1)} Cr` : n >= 100000 ? `₹${(n / 100000).toFixed(1)} L` : inr(n);
  };
  const initials = (name) => (String(name ?? '').trim().split(/\s+/).map((w) => Array.from(w)[0] || '').join('').slice(0, 2).toUpperCase() || '?');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const img = (ref, w = 640) => (ref ? BNL.img(ref, w) : '');
  const isPhoto = (ref) => !!ref && !/^assets\//.test(ref); // site cut-outs are shown "contained", real photos "covered"
  const profileHref = (h) => '/flex/?u=' + encodeURIComponent(h);

  const me = () => BNL.auth.me;
  const isAdmin = () => !!me() && me().role === 'admin';
  const myHandle = () => (me() && me().flex_handle) || null;
  const isMine = (it) => !!myHandle() && !!it.owner && it.owner.handle === myHandle();
  const loginHref = () => '/#/login?next=' + encodeURIComponent(location.pathname + location.search);
  const inboxHref = () => (me() && me().role === 'seller' ? '/seller/#/offers' : '/#/offers');
  const threadHref = (id) => (UUID_RE.test(String(id || '')) ? '/#/offers/' + encodeURIComponent(id) : '/#/offers');

  function avatarHTML(name, url, size = '') {
    return `<span class="fw-av ${size}" aria-hidden="true">${url ? `<img src="${esc(img(url, 160))}" alt="" loading="lazy" decoding="async">` : esc(initials(name))}</span>`;
  }

  /* ---------- friendly error text (branch on error.code, see API contract section 2) ---------- */
  function errText(e, fallback = 'Something went wrong. Please try again.') {
    if (!e) return fallback;
    switch (e.code) {
      case 'NETWORK': return 'Network problem: check your connection and try again.';
      case 'UNAUTHENTICATED': return 'Your session has ended. Please sign in again.';
      case 'ACCOUNT_SUSPENDED': return 'This account is suspended, so it cannot do that.';
      case 'RATE_LIMITED': return 'You are going a little fast. Wait a minute and try again.';
      case 'NOT_FOUND': return 'That piece or wall is no longer available.';
      case 'OWN_ITEM': return 'That is your own piece, so you cannot send yourself a quote.';
      case 'HANDLE_TAKEN': return 'That handle is already taken. Try another one.';
      case 'PAYLOAD_TOO_LARGE': return 'That is too large to send. Try smaller images.';
      case 'VALIDATION': {
        const d = Array.isArray(e.details) && e.details[0];
        return d && d.message ? `Please check the form: ${d.message}` : e.message || 'Please check the form and try again.';
      }
      default: return e.status >= 500 || !e.message ? fallback : e.message;
    }
  }
  const fieldErrors = (e) => {
    const out = {};
    if (e && e.code === 'VALIDATION' && Array.isArray(e.details)) {
      for (const d of e.details) if (d && d.path && !out[d.path]) out[d.path] = d.message || 'Invalid value';
    }
    return out;
  };

  /* ---------- toast (uses the storefront's .toasts / .toast) ---------- */
  function toast(msg, ms = 3600) {
    const box = $('#toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = '<i>✦</i><span></span>';
    t.lastChild.textContent = msg;
    box.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
  }

  /* ---------- modal with focus trap ---------- */
  let modal = null;
  const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

  function closeModal() { if (modal) modal.close(); }

  /** html must contain an element with id="fwDlgTitle" (the dialog's name). Returns { card, close, lock(bool), replace(html) }. */
  function openModal(html, { wide = false, onClose } = {}) {
    const opener = modal ? modal.opener : document.activeElement;
    if (modal) modal.close(true);
    const root = document.createElement('div');
    root.className = 'fw-modal';
    root.innerHTML = `<div class="fw-scrim"></div>
      <div class="fw-dialog${wide ? ' is-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="fwDlgTitle">
        <button class="fw-x" type="button" data-act="close" aria-label="Close dialog">${I.x}</button>
        <div class="fw-dialog-body"></div>
      </div>`;
    const card = $('.fw-dialog', root);
    const body = $('.fw-dialog-body', root);
    body.innerHTML = html;
    let locked = false;
    const m = {
      root, card, opener,
      lock(v) { locked = !!v; card.classList.toggle('is-busy', locked); },
      replace(h) { body.innerHTML = h; focusFirst(); },
      close(silent) {
        if (modal !== m) return;
        modal = null;
        document.removeEventListener('keydown', onKey, true);
        root.remove();
        document.documentElement.classList.remove('fw-lock');
        if (onClose) onClose();
        if (!silent && opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
      },
    };
    function focusFirst() {
      const f = $('[data-autofocus]', card) || $(FOCUSABLE.replace('button:not([disabled]),', 'button:not([disabled]):not(.fw-x),'), card) || $('.fw-x', card);
      if (f) f.focus({ preventScroll: true });
    }
    function onKey(e) {
      if (e.key === 'Escape') { if (!locked) { e.stopPropagation(); m.close(); } return; }
      if (e.key !== 'Tab') return;
      const els = $$(FOCUSABLE, card).filter((x) => x.offsetParent !== null || x === document.activeElement);
      if (!els.length) return;
      const first = els[0], last = els[els.length - 1];
      if (e.shiftKey && (document.activeElement === first || !card.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !card.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
    root.addEventListener('mousedown', (e) => { if (!locked && e.target.classList.contains('fw-scrim')) m.close(); });
    document.addEventListener('keydown', onKey, true);
    $('#fwModalRoot').appendChild(root);
    document.documentElement.classList.add('fw-lock');
    modal = m;
    focusFirst();
    return m;
  }

  /* ---------- sign-in gate ---------- */
  function signInPrompt(what) {
    openModal(`<h2 class="fw-dtitle" id="fwDlgTitle">Sign in to ${esc(what)}</h2>
      <p class="fw-p">Create a free account or sign in to like pieces, follow collectors and send price quotes. It only takes a moment, and you come straight back here.</p>
      <div class="fw-dlg-actions">
        <a class="btn btn-dark" href="${esc(loginHref())}" data-autofocus>Sign in or register</a>
        <button class="btn btn-line" type="button" data-act="close">Not now</button>
      </div>`);
  }

  /** true when the visitor may act; otherwise explains why and returns false. */
  function gate(what, short) {
    const m = me();
    if (!m) { signInPrompt(what); return false; }
    if (m.role === 'admin') { toast(`Admin accounts can browse the Flex Wall but cannot ${short || what}.`); return false; }
    return true;
  }

  /* ---------- confirm dialog ---------- */
  function confirmDialog({ title, text, okText = 'Confirm', danger = false }) {
    return new Promise((resolve) => {
      let answered = false;
      const done = (v) => { if (!answered) { answered = true; resolve(v); } };
      const m = openModal(`<h2 class="fw-dtitle" id="fwDlgTitle">${esc(title)}</h2>
        <p class="fw-p">${esc(text)}</p>
        <div class="fw-dlg-actions">
          <button class="btn ${danger ? 'btn-danger' : 'btn-dark'}" type="button" data-ok>${esc(okText)}</button>
          <button class="btn btn-line" type="button" data-cancel data-autofocus>Cancel</button>
        </div>`, { onClose: () => done(false) });
      $('[data-ok]', m.card).addEventListener('click', () => { done(true); m.close(); });
      $('[data-cancel]', m.card).addEventListener('click', () => m.close());
    });
  }

  /* ==========================================================
     STATE
     ========================================================== */
  const store = new Map();          // item id -> item (single source of truth for like state across cards + dialogs)
  const pendingLike = new Set();
  let renderSeq = 0;
  let renderedFor;                  // user id the current view was rendered for
  let current = { name: 'feed' };   // { name, profile?, handle? }
  let manage = null;                // { profile, items } while the "my wall" view is shown

  const feed = { items: [], seen: new Set(), page: 0, total: 0, busy: false, alive: () => false };

  function setTitle(t) { document.title = t ? `${t} | Chunky Dunky` : 'Flex Wall | Chunky Dunky'; }

  /* ==========================================================
     HEADER
     ========================================================== */
  function renderNav(route) {
    const m = me();
    const links = [
      ['/', 'Shop', ''],
      ['/flex/', 'Feed', 'feed'],
      ['/flex/?me=1', 'My wall', 'me'],
    ];
    if (m && m.role !== 'admin') links.push([inboxHref(), 'My offers', '']);
    $('#fwNav').innerHTML = links.map(([href, label, key]) => {
      const on = key && ((key === 'feed' && route.name === 'feed') || (key === 'me' && (route.name === 'me' || (route.name === 'profile' && route.mine))));
      return `<a href="${esc(href)}"${on ? ' class="is-on" aria-current="page"' : ''}>${esc(label)}</a>`;
    }).join('');
  }

  function renderAuth() {
    const m = me();
    const box = $('#fwAuth');
    if (!m) { box.innerHTML = `<a class="btn btn-dark btn-sm" href="${esc(loginHref())}">Sign in</a>`; return; }
    const first = String(m.name || m.email || 'You').split(/\s+/)[0];
    box.innerHTML = `
      ${m.role === 'admin' ? '<a class="fw-link" href="/admin/">Admin</a>' : ''}
      <span class="fw-who">${avatarHTML(m.name || m.email, null, 'sm')}<span class="fw-who-name">${esc(first)}</span></span>
      <button class="fw-link-btn" type="button" data-act="signout">Sign out</button>`;
  }

  /* ==========================================================
     SHARED COMPONENTS
     ========================================================== */
  const likeBtnHTML = (it) => `<button class="fw-like" type="button" data-act="like" data-id="${esc(it.id)}" aria-pressed="${it.liked_by_me ? 'true' : 'false'}">${I.heart}<span class="fw-sr">Like ${esc(it.title)}. </span><span class="fw-like-n">${Number(it.like_count) || 0}</span><span class="fw-sr"> likes</span></button>`;

  function quoteBtnHTML(it) {
    if (it.status === 'removed') return '';
    if (isMine(it)) return '<span class="fw-yours">Your piece</span>';
    return `<button class="btn btn-dark btn-sm fw-want" type="button" data-act="quote" data-id="${esc(it.id)}"><span>I need this at this price</span></button>`;
  }

  function paintLikes(id) {
    const it = store.get(id);
    if (!it) return;
    $$(`.fw-like[data-id="${CSS.escape(id)}"]`).forEach((b) => {
      b.setAttribute('aria-pressed', it.liked_by_me ? 'true' : 'false');
      $('.fw-like-n', b).textContent = String(Number(it.like_count) || 0);
      b.disabled = pendingLike.has(id);
    });
  }

  async function toggleLike(id) {
    const it = store.get(id);
    if (!it || pendingLike.has(id)) return;
    if (!gate('like pieces', 'like pieces')) return;
    const prev = { liked: it.liked_by_me, n: it.like_count };
    it.liked_by_me = !prev.liked;                                   // optimistic
    it.like_count = Math.max(0, prev.n + (it.liked_by_me ? 1 : -1));
    pendingLike.add(id);
    paintLikes(id);
    try {
      const r = it.liked_by_me ? await BNL.post(`/flex/items/${encodeURIComponent(id)}/like`) : await BNL.del(`/flex/items/${encodeURIComponent(id)}/like`);
      it.liked_by_me = !!r.liked;
      it.like_count = r.like_count;
    } catch (e) {
      it.liked_by_me = prev.liked;                                  // roll back
      it.like_count = prev.n;
      toast(errText(e, 'Could not update your like. Please try again.'));
    } finally {
      pendingLike.delete(id);
      paintLikes(id);
    }
  }

  function valueLine(it) {
    return Number(it.est_value) > 0 ? `<span class="fw-val-l">Est. value</span> <strong>${esc(fullInr(it.est_value))}</strong>` : '<span class="fw-val-l">Value not shared</span>';
  }

  /** One piece as a grid card. opts.owner: show the owner line (feed); false on the owner's own wall. */
  function cardHTML(it, { owner = true } = {}) {
    store.set(it.id, it);
    const priv = it.visibility === 'private';
    const removed = it.status === 'removed';
    const n = (it.images || []).length;
    return `<li class="fw-li"><article class="fw-card${removed ? ' is-removed' : ''}">
      <button class="fw-media${isPhoto(it.image) ? ' is-photo' : ''}" type="button" data-act="open" data-id="${esc(it.id)}" aria-label="View ${esc(it.title)}">
        ${it.image ? `<img src="${esc(img(it.image, 640))}" alt="" loading="lazy" decoding="async" width="640" height="640">` : '<span class="fw-noimg">No photo</span>'}
        ${priv ? `<span class="fw-badge">${I.lock} Private</span>` : ''}
        ${removed ? '<span class="fw-badge is-warn">Removed</span>' : ''}
        ${n > 1 ? `<span class="fw-photos">${n} photos</span>` : ''}
      </button>
      <div class="fw-card-body">
        ${it.brand ? `<p class="fw-brand">${esc(it.brand)}</p>` : ''}
        <h3 class="fw-title">${esc(it.title)}</h3>
        ${owner && it.owner && it.owner.handle ? `<a class="fw-owner" href="${esc(profileHref(it.owner.handle))}">${avatarHTML(it.owner.name, it.owner.avatar_url, 'xs')}<span><b>${esc(it.owner.name)}</b><small>@${esc(it.owner.handle)}</small></span></a>` : ''}
        <p class="fw-val">${valueLine(it)}</p>
        <div class="fw-actions">${likeBtnHTML(it)}${quoteBtnHTML(it)}</div>
      </div>
    </article></li>`;
  }

  const skelCards = (n) => `<ul class="fw-grid" aria-hidden="true">${'<li class="fw-li"><div class="fw-card is-skel"><div class="fw-media"></div><div class="fw-card-body"><i></i><i></i><i></i></div></div></li>'.repeat(n)}</ul>`;

  const stateBlock = ({ title, text, actions = '', kind = '' }) => `<div class="fw-state ${kind}" ${kind === 'is-error' ? 'role="alert"' : ''}><h2 class="fw-state-h">${esc(title)}</h2><p>${esc(text)}</p><div class="fw-state-act">${actions}</div></div>`;
  const retryBtn = '<button class="btn btn-dark btn-sm" type="button" data-act="retry">Try again</button>';

  /* ==========================================================
     ITEM DETAIL DIALOG
     ========================================================== */
  function openItem(id) {
    const it = store.get(id);
    if (!it) return;
    const imgs = it.images && it.images.length ? it.images : [];
    const priv = it.visibility === 'private';
    const m = openModal(`
      <div class="fw-detail">
        <div class="fw-gallery">
          <div class="fw-gal-main${imgs[0] && isPhoto(imgs[0]) ? ' is-photo' : ''}" id="fwGalMain">
            ${imgs[0] ? `<img id="fwGalImg" src="${esc(img(imgs[0], 900))}" alt="${esc(it.title)}, photo 1 of ${imgs.length}">` : '<span class="fw-noimg">No photo</span>'}
          </div>
          ${imgs.length > 1 ? `<div class="fw-thumbs" role="group" aria-label="Photos of ${esc(it.title)}">${imgs.map((u, i) => `<button type="button" class="fw-thumb" data-act="gal" data-i="${i}" ${i === 0 ? 'aria-current="true"' : ''} aria-label="Show photo ${i + 1} of ${imgs.length}"><img src="${esc(img(u, 160))}" alt=""></button>`).join('')}</div>` : ''}
        </div>
        <div class="fw-detail-info">
          ${it.brand ? `<p class="fw-brand">${esc(it.brand)}</p>` : ''}
          <h2 class="fw-dtitle" id="fwDlgTitle">${esc(it.title)}</h2>
          ${it.owner && it.owner.handle ? `<a class="fw-owner" href="${esc(profileHref(it.owner.handle))}">${avatarHTML(it.owner.name, it.owner.avatar_url, 'xs')}<span><b>${esc(it.owner.name)}</b><small>@${esc(it.owner.handle)}</small></span></a>` : ''}
          <p class="fw-val is-big">${valueLine(it)}</p>
          ${it.note ? `<p class="fw-note-text">${esc(it.note)}</p>` : ''}
          <div class="fw-actions">${likeBtnHTML(it)}${quoteBtnHTML(it)}</div>
          <p class="fw-fine">${priv ? `${I.lock} Private: only you can see this piece. ` : ''}${it.status === 'removed' ? 'Removed by a moderator. ' : ''}Added ${esc(date(it.created_at))}.${it.quote_count != null ? ` ${esc(plural(Number(it.quote_count) || 0, 'quote'))} received.` : ''}</p>
        </div>
      </div>`, { wide: true });
    const main = $('#fwGalImg', m.card);
    if (main) {
      m.card.addEventListener('click', (e) => {
        const b = e.target.closest('[data-act="gal"]');
        if (!b) return;
        const i = Number(b.dataset.i);
        main.src = img(imgs[i], 900);
        main.alt = `${it.title}, photo ${i + 1} of ${imgs.length}`;
        $('#fwGalMain', m.card).classList.toggle('is-photo', isPhoto(imgs[i]));
        $$('.fw-thumb', m.card).forEach((t) => { if (t === b) t.setAttribute('aria-current', 'true'); else t.removeAttribute('aria-current'); });
      });
    }
  }

  /* ==========================================================
     QUOTE DIALOG: "I want this at ₹X"
     ========================================================== */
  function parseMoney(raw) {
    const s = String(raw ?? '').replace(/[₹,\s]/g, '');
    if (!s) return { empty: true };
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(s)) return { invalid: true };
    return { value: Number(s) };
  }

  const storeProducts = new Map();

  function openQuote(id, kind = 'flex') {
    const it = kind === 'product' ? storeProducts.get(id) : store.get(id);
    if (!it) return;
    if (me() && me().role === 'admin') { toast('Admin accounts can browse the Flex Wall but cannot send offers.'); return; }
    if (kind === 'flex' && isMine(it)) { toast('That is your own piece, so you cannot send yourself a quote.'); return; }
    const valNum = kind === 'product' ? Number(it.price) : Number(it.est_value);
    const title = kind === 'product' ? it.name : it.title;
    const ownerLabel = kind === 'product' ? (it.seller ? it.seller.store_name : 'seller') : (it.owner ? '@' + it.owner.handle : 'collector');
    const pre = valNum > 0 ? String(valNum) : '';
    const m = openModal(`
      <form id="fwQuoteForm" novalidate>
        <p class="eyebrow">Offer for ${esc(ownerLabel)}</p>
        <h2 class="fw-dtitle" id="fwDlgTitle">I need this at this price</h2>
        <div class="fw-mini">
          ${it.image ? `<img src="${esc(img(it.image, 160))}" alt="">` : ''}
          <div><b>${esc(title)}</b><small>${esc(it.brand || '')}${valNum > 0 ? ` &middot; listed at ${esc(fullInr(valNum))}` : ''}</small></div>
        </div>
        <div class="fw-field">
          <label for="fwQAmount">Your price (INR)</label>
          <div class="fw-input-pre"><span aria-hidden="true">₹</span><input id="fwQAmount" name="amount" type="text" inputmode="decimal" autocomplete="off" value="${esc(pre)}" aria-describedby="fwQAmountErr" data-autofocus></div>
          <p class="fw-err" id="fwQAmountErr" role="alert"></p>
        </div>
        <div class="fw-field">
          <label for="fwQMsg">Message to the owner <span class="fw-opt">(optional)</span></label>
          <textarea id="fwQMsg" name="message" rows="3" maxlength="1000" placeholder="I need this at this price — let me know if this works!" aria-describedby="fwQMsgErr"></textarea>
          <p class="fw-err" id="fwQMsgErr" role="alert"></p>
        </div>
        <div class="fw-alert" id="fwQAlert" role="alert" hidden></div>
        <p class="fw-fine">Tell the owner the price you would pay. Nothing is charged unless an offer is accepted and you check out (payments on Chunky Dunky are simulated).</p>
        <div class="fw-dlg-actions">
          <button class="btn btn-dark" type="submit" id="fwQSubmit">${me() ? 'Send offer' : 'Sign in & send offer'}</button>
          <button class="btn btn-line" type="button" data-act="close">Cancel</button>
        </div>
      </form>`);
    const form = $('#fwQuoteForm', m.card);
    const amountEl = $('#fwQAmount', form), msgEl = $('#fwQMsg', form), alertEl = $('#fwQAlert', form), submit = $('#fwQSubmit', form);
    const setErr = (inputEl, errId, text) => { $('#' + errId, form).textContent = text || ''; if (text) inputEl.setAttribute('aria-invalid', 'true'); else inputEl.removeAttribute('aria-invalid'); };
    amountEl.addEventListener('input', () => setErr(amountEl, 'fwQAmountErr', ''));   // a fixed field stops shouting at once
    msgEl.addEventListener('input', () => setErr(msgEl, 'fwQMsgErr', ''));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      alertEl.hidden = true;
      setErr(amountEl, 'fwQAmountErr', ''); setErr(msgEl, 'fwQMsgErr', '');
      const a = parseMoney(amountEl.value);
      let bad = '';
      if (a.empty) bad = 'Enter the price you would pay.';
      else if (a.invalid) bad = 'Enter an amount like 25000 (rupees, up to 2 decimals).';
      else if (!(a.value > 0)) bad = 'The price must be more than zero.';
      else if (a.value > MAX_QUOTE) bad = 'That amount is too large.';
      if (bad) { setErr(amountEl, 'fwQAmountErr', bad); amountEl.focus(); return; }
      if (!me()) {
        try { sessionStorage.setItem('bnl_pending_flex_offer', JSON.stringify({ id: it.id, kind, amount: a.value, message: msgEl.value.trim() })); } catch (_) {}
        location.href = loginHref();
        return;
      }
      submit.disabled = true; submit.textContent = 'Sending…'; m.lock(true);
      try {
        const endpoint = kind === 'product'
          ? `/products/${encodeURIComponent(it.id)}/offers`
          : `/flex/items/${encodeURIComponent(it.id)}/quote`;
        const r = await BNL.post(endpoint, { amount: a.value, message: msgEl.value.trim() });
        quoteSent(m, { ...it, title }, a.value, r && r.thread);
      } catch (err) {
        if (err.code === 'OFFER_EXISTS') {
          const tid = err.details && err.details.thread_id;
          alertEl.innerHTML = `${I.alert}<span>You already have a quote open on this piece. <a href="${esc(threadHref(tid))}">Open that conversation</a> to keep talking with the owner.</span>`;
          alertEl.hidden = false;
        } else if (err.code === 'VALIDATION') {
          const fe = fieldErrors(err);
          if (fe.amount) setErr(amountEl, 'fwQAmountErr', fe.amount);
          if (fe.message) setErr(msgEl, 'fwQMsgErr', fe.message);
          if (!fe.amount && !fe.message) { alertEl.innerHTML = `${I.alert}<span>${esc(errText(err))}</span>`; alertEl.hidden = false; }
          else (fe.amount ? amountEl : msgEl).focus();
        } else {
          alertEl.innerHTML = `${I.alert}<span>${esc(errText(err, 'Could not send your quote. Please try again.'))}</span>`;
          alertEl.hidden = false;
          if (err.code === 'UNAUTHENTICATED') { renderAuth(); }
        }
      } finally {
        submit.disabled = false; submit.textContent = me() ? 'Send offer' : 'Sign in & send offer'; m.lock(false);
      }
    });
  }

  function quoteSent(m, it, amount, thread) {
    const tid = thread && thread.id;
    m.replace(`
      <div class="fw-success">
        <span class="fw-tick">${I.check}</span>
        <h2 class="fw-dtitle" id="fwDlgTitle">Quote sent</h2>
        <p class="fw-p">You offered <strong>${esc(fullInr(amount))}</strong> for <strong>${esc(it.title)}</strong>. ${esc(it.owner ? it.owner.name : 'The owner')} will reply in their offers inbox, and you can read the answer and keep chatting from your own offers inbox. Nothing has been charged: payments on Chunky Dunky are simulated.</p>
        <div class="fw-dlg-actions">
          <a class="btn btn-dark" href="${esc(threadHref(tid))}" data-autofocus>Open the conversation ${I.arrow}</a>
          <button class="btn btn-line" type="button" data-act="close">Keep browsing</button>
        </div>
      </div>`);
    toast('Quote sent to the owner');
  }

  /* ==========================================================
     VIEW: FEED
     ========================================================== */
  async function viewFeed(main, alive) {
    feed.items = []; feed.seen = new Set(); feed.page = 0; feed.total = 0; feed.busy = false; feed.alive = alive;
    setTitle('');
    main.innerHTML = `
    <div class="fw-wrap">
      <section class="fw-hero" aria-labelledby="fwH1">
        <p class="eyebrow">Collector community</p>
        <h1 class="display fw-h1" id="fwH1">The Flex <em>Wall</em></h1>
        <p class="fw-lede">Collectors show off their best pre-owned pieces. Like what you love, follow the walls you rate, and tell an owner what you would pay. Payments here are simulated, so you can talk prices without spending a rupee.</p>
        <div class="fw-hero-cta">
          <a class="btn btn-dark" href="/flex/?me=1">Start my wall ${I.arrow}</a>
          <a class="btn btn-line" href="#fwTop" data-jump="fwTop">Top collections</a>
        </div>
      </section>
      <section class="fw-top" id="fwTop" aria-labelledby="fwTopH" hidden>
        <div class="fw-bar"><h2 class="fw-h2" id="fwTopH">Top collections</h2><a class="fw-link" href="/#collections">Full leaderboard on the shop</a></div>
        <ol class="fw-top-list" id="fwTopList"></ol>
      </section>
      <section class="fw-feed" aria-labelledby="fwFeedH">
        <div class="fw-bar"><h2 class="fw-h2" id="fwFeedH">Latest pieces</h2><p class="fw-count" id="fwCount"></p></div>
        <div id="fwFeedBody" aria-live="polite" aria-busy="true">${skelCards(8)}</div>
        <div class="fw-more"><button class="btn btn-line" type="button" id="fwMore" data-act="more" hidden>Load more</button></div>
        <p class="fw-sr" id="fwLive" role="status"></p>
      </section>
    </div>`;
    loadTop(alive);
    await loadFeed(alive, true);
    if (alive()) resumePendingOffer();
  }

  async function loadTop(alive) {
    try {
      const { items } = await BNL.get('/flex/top', { limit: 5 });
      if (!alive() || !items || !items.length) return;
      const box = $('#fwTop');
      if (!box) return;
      $('#fwTopList').innerHTML = items.map((c) => `
        <li><a class="fw-top-card" href="${esc(profileHref(c.handle))}">
          <span class="fw-rank">${String(Number(c.rank) || 0).padStart(2, '0')}</span>
          ${avatarHTML(c.name, c.avatar_url)}
          <span class="fw-top-txt"><b>${esc(c.name)}</b><small>${esc(c.headline || '@' + c.handle)}</small></span>
          <span class="fw-top-val" title="${esc(fullInr(c.value))}">${esc(compactInr(c.value))}<small>${esc(plural(Number(c.pieces) || 0, 'piece'))}</small></span>
        </a></li>`).join('');
      box.hidden = false;
    } catch (_) { /* the strip is optional: the feed still works without it */ }
  }

  async function loadFeed(alive, first) {
    if (feed.busy) return;
    feed.busy = true;
    const body = $('#fwFeedBody'), more = $('#fwMore'), count = $('#fwCount'), live = $('#fwLive');
    if (!body) { feed.busy = false; return; }
    if (!first) { more.disabled = true; more.textContent = 'Loading…'; }
    try {
      const data = await BNL.get('/flex', { page: feed.page + 1, page_size: PAGE_SIZE });
      if (!alive()) return;
      feed.page = data.page || feed.page + 1;
      feed.total = Number(data.total) || 0;
      const fresh = (data.items || []).filter((it) => !feed.seen.has(it.id));
      fresh.forEach((it) => feed.seen.add(it.id));
      feed.items.push(...fresh);
      body.removeAttribute('aria-busy');
      if (!feed.items.length) {
        body.innerHTML = stateBlock({ title: 'The wall is empty', text: 'No one has shared a piece yet. Be the first to flex something.', actions: '<a class="btn btn-dark btn-sm" href="/flex/?me=1">Start my wall</a>' });
        more.hidden = true; count.textContent = '';
        return;
      }
      let ul = $('#fwGrid', body);
      if (!ul) { body.innerHTML = '<ul class="fw-grid" id="fwGrid"></ul>'; ul = $('#fwGrid', body); }
      const before = ul.children.length;
      ul.insertAdjacentHTML('beforeend', fresh.map((it) => cardHTML(it)).join(''));
      count.textContent = `Showing ${feed.items.length} of ${plural(feed.total, 'piece')}`;
      const done = feed.items.length >= feed.total || !data.items.length;
      const wasFocused = document.activeElement === more;
      more.hidden = done;
      if (!first) {
        live.textContent = `Loaded ${plural(fresh.length, 'more piece')}. Showing ${feed.items.length} of ${feed.total}.`;
        if (done && wasFocused) { const f = ul.children[before] && $('.fw-media', ul.children[before]); if (f) f.focus(); }
      }
    } catch (e) {
      if (!alive()) return;
      if (first) body.innerHTML = stateBlock({ title: 'Could not load the wall', text: errText(e, 'The feed did not load. Check your connection and try again.'), actions: retryBtn, kind: 'is-error' });
      else toast(errText(e, 'Could not load more pieces.'));
      body.removeAttribute('aria-busy');
    } finally {
      if (alive()) { feed.busy = false; if (more) { more.disabled = false; more.textContent = 'Load more'; } }
    }
  }

  /* ==========================================================
     VIEW: PROFILE (a collector's wall)
     ========================================================== */
  function notFoundView(main, handle) {
    setTitle('Wall not found');
    main.innerHTML = `<div class="fw-wrap">${stateBlock({
      title: 'No wall here',
      text: handle ? `We could not find a public wall for @${handle}. The handle may be misspelt, or the collector may have made their wall private.` : 'That wall does not exist.',
      actions: '<a class="btn btn-dark btn-sm" href="/flex/">Back to the feed</a><a class="btn btn-line btn-sm" href="/flex/?me=1">Start my wall</a>',
      kind: 'is-big',
    }).replace('<h2 class="fw-state-h">', '<h1 class="fw-state-h">').replace('</h2>', '</h1>')}</div>`;
  }

  const profile = { data: null, busy: false };

  async function viewProfile(main, handle, alive) {
    profile.data = null; profile.busy = false;
    setTitle(`@${handle}`);
    main.innerHTML = `<div class="fw-wrap"><div class="fw-pf is-skel" aria-hidden="true"><span class="fw-av xl"></span><div><i></i><i></i><i></i></div></div>${skelCards(4)}</div>`;
    // Reserved words (me, top, items, follow, ...) are API routes, not walls: never send them to GET /flex/:handle.
    if (!HANDLE_RE.test(handle) || RESERVED.includes(handle)) return notFoundView(main, '');
    let data;
    try { data = await BNL.get('/flex/' + encodeURIComponent(handle)); }
    catch (e) {
      if (!alive()) return;
      if (e.status === 404) return notFoundView(main, handle);
      main.innerHTML = `<div class="fw-wrap">${stateBlock({ title: 'Could not load this wall', text: errText(e), actions: retryBtn + '<a class="btn btn-line btn-sm" href="/flex/">Back to the feed</a>', kind: 'is-error' })}</div>`;
      return;
    }
    if (!alive()) return;
    if (!data || !data.profile || data.profile.handle !== handle) return notFoundView(main, handle);
    const p = data.profile;
    profile.data = p;
    current.mine = !!p.is_me;
    renderNav({ name: 'profile', mine: !!p.is_me });
    setTitle(`${p.name} (@${p.handle})`);
    const items = data.items || [];
    const privCount = items.filter((i) => i.visibility === 'private').length;
    const bits = [`@${esc(p.handle)}`, p.city ? esc(p.city) : ''].filter(Boolean).join(' <span aria-hidden="true">&middot;</span> ');

    main.innerHTML = `
    <div class="fw-wrap">
      <nav class="fw-crumbs" aria-label="Breadcrumb"><a href="/flex/">Flex Wall</a><span aria-hidden="true">/</span><span aria-current="page">@${esc(p.handle)}</span></nav>
      <section class="fw-pf" aria-labelledby="fwH1">
        <div class="fw-pf-id">
          ${avatarHTML(p.name, p.avatar_url, 'xl')}
          <div class="fw-pf-text">
            <p class="eyebrow">${bits}</p>
            <h1 class="display fw-pf-name" id="fwH1">${esc(p.name)}</h1>
            ${p.headline ? `<p class="fw-pf-head">${esc(p.headline)}</p>` : ''}
          </div>
        </div>
        ${p.bio ? `<p class="fw-pf-bio">${esc(p.bio)}</p>` : ''}
        <ul class="fw-stats" aria-label="Wall statistics">
          <li><strong>${Number(p.item_count) || 0}</strong><span>${(Number(p.item_count) || 0) === 1 ? 'Piece' : 'Pieces'}</span></li>
          <li><strong id="fwFollowers" aria-live="polite">${Number(p.follower_count) || 0}</strong><span>${(Number(p.follower_count) || 0) === 1 ? 'Follower' : 'Followers'}</span></li>
          <li><strong>${Number(p.following_count) || 0}</strong><span>Following</span></li>
          <li><strong title="${esc(fullInr(p.total_value))}">${esc(compactInr(p.total_value))}</strong><span>Total value</span></li>
        </ul>
        <div class="fw-pf-actions" id="fwPfActions"></div>
      </section>
      ${p.is_me && p.hidden_by_admin ? `<div class="fw-alert" role="note">${I.alert}<span>A Chunky Dunky moderator has hidden this wall. Only you and the moderators can see it, and it is not on the feed or the leaderboard. You cannot make it public again yourself.</span></div>`
        : p.is_me && !p.is_public ? `<div class="fw-alert is-info" role="note">${I.lock}<span>Only you can see this wall. Switch on <b>Public wall</b> in <a href="/flex/?me=1">My wall</a> to appear on the feed and the leaderboard.</span></div>` : ''}
      <section class="fw-feed" aria-labelledby="fwPiecesH">
        <div class="fw-bar"><h2 class="fw-h2" id="fwPiecesH">Pieces</h2><p class="fw-count">${esc(plural(items.length, 'piece'))}${p.is_me && privCount ? ` (${privCount} private, visible only to you)` : ''}</p></div>
        ${items.length
          ? `<ul class="fw-grid" id="fwGrid">${items.map((it) => cardHTML(it, { owner: false })).join('')}</ul>`
          : stateBlock({ title: p.is_me ? 'Your wall is empty' : 'Nothing here yet', text: p.is_me ? 'Add your first piece and show the community what you are collecting.' : `${p.name} has not shown any pieces yet. Follow to see them first.`, actions: p.is_me ? '<a class="btn btn-dark btn-sm" href="/flex/?me=1">Add a piece</a>' : '' })}
      </section>
      <section class="fw-feed" id="fwStoreSec" aria-labelledby="fwStoreH" hidden>
        <div class="fw-bar"><h2 class="fw-h2" id="fwStoreH">Store catalog</h2><p class="fw-count" id="fwStoreCount"></p></div>
        <ul class="fw-grid" id="fwStoreGrid"></ul>
      </section>
    </div>`;
    paintProfileActions();
    loadStoreCollection(p, alive);
    resumePendingOffer();
  }

  function resumePendingOffer() {
    if (!me()) return;
    let raw = '';
    try { raw = sessionStorage.getItem('bnl_pending_flex_offer') || ''; } catch (_) { return; }
    if (!raw) return;
    try { sessionStorage.removeItem('bnl_pending_flex_offer'); } catch (_) {}
    try {
      const d = JSON.parse(raw);
      if (d && d.id) openQuote(d.id, d.kind || 'flex');
      const amt = $('#fwQAmount'), msg = $('#fwQMsg');
      if (amt && d.amount) amt.value = String(d.amount);
      if (msg && d.message) msg.value = String(d.message);
    } catch (_) {}
  }

  async function loadStoreCollection(p, alive) {
    try {
      const sellers = (await BNL.get('/sellers')).items || [];
      if (!alive()) return;
      const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const match = sellers.find((s) => norm(s.slug) === norm(p.handle) || norm(s.store_name) === norm(p.handle) || norm(s.store_name) === norm(p.name));
      if (!match) return;
      const sr = await BNL.get('/sellers/' + encodeURIComponent(match.slug));
      if (!alive()) return;
      const prods = sr.products || [];
      if (!prods.length) return;
      prods.forEach((sp) => storeProducts.set(sp.id, sp));
      const sec = $('#fwStoreSec'), grid = $('#fwStoreGrid'), cnt = $('#fwStoreCount');
      if (!sec || !grid) return;
      cnt.textContent = plural(prods.length, 'listing');
      grid.innerHTML = prods.map((sp) => {
        const image = sp.image || (sp.images && sp.images[0]) || '';
        return `<li class="fw-li"><article class="fw-card">
          <a class="fw-media${isPhoto(image) ? ' is-photo' : ''}" href="/#/product/${encodeURIComponent(sp.id)}">
            ${image ? `<img src="${esc(img(image, 640))}" alt="${esc(sp.name)}" loading="lazy" decoding="async">` : '<span class="fw-noimg">No photo</span>'}
          </a>
          <div class="fw-card-body">
            ${sp.brand ? `<p class="fw-brand">${esc(sp.brand)}</p>` : ''}
            <h3 class="fw-title">${esc(sp.name)}</h3>
            <p class="fw-val"><span class="fw-val-l">List price</span> <strong>${esc(fullInr(sp.price))}</strong></p>
            <div class="fw-actions">
              <a class="btn btn-line btn-sm" href="/#/product/${encodeURIComponent(sp.id)}">View</a>
              ${sp.in_auction ? '' : `<button class="btn btn-dark btn-sm fw-want" type="button" data-act="store-offer" data-id="${esc(sp.id)}"><span>I need this at this price</span></button>`}
            </div>
          </div>
        </article></li>`;
      }).join('');
      sec.hidden = false;
    } catch (_) { /* optional store catalog extension */ }
  }

  function paintProfileActions() {
    const p = profile.data, box = $('#fwPfActions');
    if (!p || !box) return;
    if (p.is_me) {
      box.innerHTML = `<a class="btn btn-dark btn-sm" href="/flex/?me=1">Edit my wall</a><a class="btn btn-line btn-sm" href="${esc(inboxHref())}">Offers inbox</a>`;
    } else {
      box.innerHTML = `<button class="btn ${p.followed_by_me ? 'btn-line' : 'btn-dark'} btn-sm" type="button" data-act="follow" id="fwFollow"${profile.busy ? ' disabled' : ''}>${p.followed_by_me ? 'Unfollow' : 'Follow'}<span class="fw-sr"> @${esc(p.handle)}</span></button>`;
    }
    const f = $('#fwFollowers');
    if (f) { f.textContent = String(Number(p.follower_count) || 0); if (f.nextElementSibling) f.nextElementSibling.textContent = (Number(p.follower_count) || 0) === 1 ? 'Follower' : 'Followers'; }
  }

  async function toggleFollow() {
    const p = profile.data;
    if (!p || p.is_me || profile.busy) return;
    if (!gate('follow collectors', 'follow collectors')) return;
    const prev = { f: p.followed_by_me, n: p.follower_count };
    p.followed_by_me = !prev.f;                                      // optimistic
    p.follower_count = Math.max(0, prev.n + (p.followed_by_me ? 1 : -1));
    profile.busy = true;
    paintProfileActions();
    try {
      const path = '/flex/follow/' + encodeURIComponent(p.handle);
      const r = p.followed_by_me ? await BNL.post(path) : await BNL.del(path);
      p.followed_by_me = !!r.following;
      p.follower_count = r.follower_count;
      toast(p.followed_by_me ? `You now follow ${p.name}` : `You unfollowed ${p.name}`);
    } catch (e) {
      p.followed_by_me = prev.f; p.follower_count = prev.n;           // roll back
      toast(errText(e, 'Could not update your follow. Please try again.'));
    } finally {
      profile.busy = false;
      paintProfileActions();
      const b = $('#fwFollow'); if (b && !modal) b.focus({ preventScroll: true });
    }
  }

  /* ==========================================================
     VIEW: MY WALL (manage)
     ========================================================== */
  function handleHint(h) {
    if (!h) return { ok: false, idle: true, text: '3 to 24 characters: lowercase letters, numbers and underscores. This becomes your wall link.' };
    if (/[A-Z]/.test(h) && /^[A-Za-z0-9_]+$/.test(h)) return { ok: false, text: `Lowercase letters only, please. Try "${h.toLowerCase()}".` };
    if (!/^[a-z0-9_]*$/.test(h)) return { ok: false, text: 'Only lowercase letters, numbers and underscores are allowed (no spaces, dashes or symbols).' };
    if (h.length < 3) return { ok: false, text: `Too short: ${h.length} of at least 3 characters.` };
    if (h.length > 24) return { ok: false, text: `Too long: ${h.length} characters, the limit is 24.` };
    if (RESERVED.includes(h)) return { ok: false, text: `"${h}" is reserved by Chunky Dunky. Pick another handle.` };
    return { ok: true, text: `Looks good. Your wall will live at /flex/?u=${h}` };
  }

  /** Image picker: up to `max` photos, each uploaded straight away with BNL.upload(file, kind). */
  function createUploader({ initial = [], max = MAX_IMAGES, kind = 'flex', label = 'photos', cover = true } = {}) {
    let tiles = initial.map((u) => ({ key: Math.random().toString(36).slice(2), url: u, preview: img(u, 240), state: 'done' }));
    const root = document.createElement('div');
    root.className = 'fw-up';
    const live = document.createElement('p'); live.className = 'fw-sr'; live.setAttribute('role', 'status');
    const grid = document.createElement('ul'); grid.className = 'fw-up-grid';
    const bar = document.createElement('div'); bar.className = 'fw-up-bar';
    const input = document.createElement('input');
    input.type = 'file'; input.accept = IMG_TYPES.join(','); input.multiple = max > 1; input.hidden = true; input.id = 'fw-up-' + Math.random().toString(36).slice(2, 7);
    const pick = document.createElement('button'); pick.type = 'button'; pick.className = 'btn btn-line btn-sm fw-up-pick';
    pick.addEventListener('click', () => input.click());
    const hintEl = document.createElement('p'); hintEl.className = 'fw-hint';
    root.append(grid, bar, live);
    bar.append(pick, hintEl, input);
    let change = () => {};

    const room = () => Math.max(0, max - tiles.length);
    function paint() {
      grid.innerHTML = tiles.map((t, i) => `<li class="fw-up-tile${t.state === 'error' ? ' is-bad' : ''}" data-key="${esc(t.key)}">
        <img src="${esc(t.preview)}" alt="${esc(label)} ${i + 1}">
        ${cover && i === 0 && t.state !== 'error' && tiles.length > 1 ? '<span class="fw-up-cover">Cover</span>' : ''}
        ${t.state === 'uploading' ? '<span class="fw-up-state" role="status">Uploading…</span>' : ''}
        ${t.state === 'error' ? `<span class="fw-up-state is-bad">${I.alert} ${esc(t.error || 'Upload failed')}</span>` : ''}
        <button class="fw-up-x" type="button" data-key="${esc(t.key)}" aria-label="Remove ${esc(label)} ${i + 1}">${I.x}</button>
      </li>`).join('');
      const full = max > 1 && room() === 0;
      const noun = max > 1 ? label : label.replace(/s$/, '');
      pick.innerHTML = `${I.camera}<span>${max === 1 ? (tiles.length ? `Change ${noun}` : `Add ${noun}`) : tiles.length ? 'Add more' : `Add ${noun}`}</span>`;
      pick.disabled = full;
      hintEl.textContent = max === 1 ? 'JPEG, PNG, WebP, GIF or AVIF, up to 5 MB.' : full ? `You can add up to ${max} ${label}.` : `${tiles.length} of ${max} ${label}. JPEG, PNG, WebP, GIF or AVIF, up to 5 MB each.${cover ? ' The first photo is the cover.' : ''}`;
      change();
    }
    grid.addEventListener('click', (e) => {
      const b = e.target.closest('.fw-up-x');
      if (!b) return;
      const t = tiles.find((x) => x.key === b.dataset.key);
      if (!t) return;
      if (t.preview.startsWith('blob:')) URL.revokeObjectURL(t.preview);
      t.removed = true;
      tiles = tiles.filter((x) => x !== t);
      live.textContent = `Removed ${label.replace(/s$/, '')}.`;
      paint();
      pick.focus();
    });
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []);
      input.value = '';
      if (!files.length) return;
      if (max === 1) { tiles.forEach((t) => { if (t.preview.startsWith('blob:')) URL.revokeObjectURL(t.preview); t.removed = true; }); tiles = []; files.length = 1; }
      let slots = room();
      if (slots === 0) { live.textContent = `You can add up to ${max} ${label}.`; return; }
      const jobs = [];
      for (const f of files) {
        if (slots === 0) { toast(`Only ${max} ${label} fit. Extra files were skipped.`); break; }
        const t = { key: Math.random().toString(36).slice(2), url: '', preview: '', state: 'uploading' };
        if (!IMG_TYPES.includes(f.type)) { t.state = 'error'; t.error = 'Use a JPEG, PNG, WebP, GIF or AVIF image'; t.preview = 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27/%3E'; }
        else if (f.size > 5 * 1024 * 1024) { t.state = 'error'; t.error = 'Larger than 5 MB'; t.preview = URL.createObjectURL(f); }
        else t.preview = URL.createObjectURL(f);
        tiles.push(t); slots--;
        if (t.state === 'uploading') jobs.push((async () => {
          try { t.url = await BNL.upload(f, kind); t.state = 'done'; }
          catch (e) { t.state = 'error'; t.error = errText(e, 'Upload failed'); }
          if (!t.removed) paint();
        })());
      }
      paint();
      await Promise.all(jobs);
      const bad = tiles.filter((t) => t.state === 'error').length;
      live.textContent = bad ? `${plural(bad, 'file')} could not be uploaded. Remove it and try again.` : 'Upload complete.';
    });
    paint();
    return {
      el: root,
      urls: () => tiles.filter((t) => t.state === 'done' && t.url).map((t) => t.url),
      busy: () => tiles.some((t) => t.state === 'uploading'),
      failed: () => tiles.some((t) => t.state === 'error'),
      onChange(fn) { change = fn; },
      destroy() { tiles.forEach((t) => { if (t.preview.startsWith('blob:')) URL.revokeObjectURL(t.preview); }); },
    };
  }

  const manageHead = (sub) => `<section class="fw-hero fw-hero-sm" aria-labelledby="fwH1"><p class="eyebrow">Your collection</p><h1 class="display fw-h1" id="fwH1">My Flex <em>Wall</em></h1>${sub ? `<p class="fw-lede">${esc(sub)}</p>` : ''}</section>`;

  async function viewMe(main, alive) {
    setTitle('My wall');
    const m = me();
    const head = manageHead;
    if (!m) {
      main.innerHTML = `<div class="fw-wrap">${head('Show off what you collect, and hear what other collectors would pay for it.')}
        <div class="fw-state"><h2 class="fw-state-h">Sign in to manage your wall</h2><p>Your wall is tied to your Chunky Dunky account. Sign in or register, and you will come straight back here.</p>
        <div class="fw-state-act"><a class="btn btn-dark" href="${esc(loginHref())}">Sign in or register</a><a class="btn btn-line" href="/flex/">Browse the feed</a></div></div></div>`;
      return;
    }
    if (m.role === 'admin') {
      main.innerHTML = `<div class="fw-wrap">${head('')}${stateBlock({ title: 'Admins cannot have a wall', text: 'Admin accounts moderate the Flex Wall, so they cannot own a wall, like, follow or send quotes. Use a customer or seller account to flex your own pieces.', actions: '<a class="btn btn-dark btn-sm" href="/admin/">Open the admin dashboard</a><a class="btn btn-line btn-sm" href="/flex/">Browse the feed</a>' })}</div>`;
      return;
    }
    if (BNL.config && BNL.config.flex_customers_enabled === false && m.role !== 'seller') {
      main.innerHTML = `<div class="fw-wrap">${head('')}${stateBlock({ title: 'Walls are for sellers right now', text: 'The Flex Wall is currently open to approved sellers only. You can still browse, like, follow and send quotes.', actions: '<a class="btn btn-dark btn-sm" href="/flex/">Browse the feed</a>' })}</div>`;
      return;
    }
    main.innerHTML = `<div class="fw-wrap">${head('Your public wall, your pieces, and the quotes that come in.')}<div class="fw-panel"><p class="fw-loading" role="status">Loading your wall&hellip;</p></div></div>`;
    let data;
    try { data = await BNL.get('/flex/me'); }
    catch (e) {
      if (!alive()) return;
      main.innerHTML = `<div class="fw-wrap">${head('')}${stateBlock({ title: e.code === 'FORBIDDEN' ? 'Walls are not open to this account' : 'Could not load your wall', text: errText(e), actions: e.code === 'FORBIDDEN' ? '<a class="btn btn-dark btn-sm" href="/flex/">Browse the feed</a>' : retryBtn, kind: 'is-error' })}</div>`;
      return;
    }
    if (!alive()) return;
    manage = { profile: data.profile, items: data.items || [] };
    manage.items.forEach((it) => store.set(it.id, it));
    renderManage(main, alive, head);
  }

  function renderManage(main, alive, head) {
    const has = !!manage.profile;
    main.innerHTML = `<div class="fw-wrap">${head(has ? 'Edit your wall, add pieces, and keep an eye on the quotes coming in.' : 'Pick a handle and tell collectors who you are. Then add your first piece.')}
      <div class="fw-manage${has ? '' : ' is-solo'}">
        <section class="fw-panel" aria-labelledby="fwPfH"><h2 class="fw-h2" id="fwPfH">${has ? 'Your profile' : 'Create your wall'}</h2><div id="fwProfileHost"></div></section>
        ${has ? '<section class="fw-panel" aria-labelledby="fwItemsH"><div id="fwItemsHost"></div></section>' : ''}
      </div></div>`;
    mountProfileForm(alive);
    if (has) paintItems();
  }

  function mountProfileForm(alive) {
    const host = $('#fwProfileHost');
    const p = manage.profile;
    const has = !!p;
    const up = createUploader({ initial: p && p.avatar_url ? [p.avatar_url] : [], max: 1, kind: 'avatar', label: 'photo', cover: false });
    const modHidden = !!(p && p.hidden_by_admin);
    host.innerHTML = `
      ${modHidden ? `<div class="fw-alert" role="note">${I.alert}<span><b>A moderator has hidden your wall.</b> Only you and the moderators can see it, and it stays off the feed and the leaderboard. You cannot switch it back to public yourself. You can still edit your profile and pieces.</span></div>` : ''}
      ${has ? `<p class="fw-p">Your ${modHidden ? '' : 'public '}link: <a href="${esc(profileHref(p.handle))}">/flex/?u=${esc(p.handle)}</a></p>` : ''}
      <form class="fw-form" id="fwProfileForm" novalidate>
        <div class="fw-field">
          <label for="pfHandle">Handle</label>
          <div class="fw-input-pre"><span aria-hidden="true">@</span><input id="pfHandle" name="handle" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(p ? p.handle : '')}" aria-describedby="pfHandleHint pfHandleErr" required></div>
          <p class="fw-hint" id="pfHandleHint" aria-live="polite"></p>
          <p class="fw-err" id="pfHandleErr" role="alert"></p>
        </div>
        <div class="fw-field">
          <label for="pfHeadline">Headline <span class="fw-opt">(optional)</span></label>
          <input id="pfHeadline" name="headline" type="text" maxlength="120" value="${esc(p ? p.headline : '')}" placeholder="The Grail Room" aria-describedby="pfHeadlineErr">
          <p class="fw-err" id="pfHeadlineErr" role="alert"></p>
        </div>
        <div class="fw-field">
          <label for="pfCity">City <span class="fw-opt">(optional)</span></label>
          <input id="pfCity" name="city" type="text" maxlength="60" value="${esc(p ? p.city : '')}" autocomplete="address-level2" aria-describedby="pfCityErr">
          <p class="fw-err" id="pfCityErr" role="alert"></p>
        </div>
        <div class="fw-field">
          <label for="pfBio">Bio <span class="fw-opt">(optional)</span></label>
          <textarea id="pfBio" name="bio" rows="4" maxlength="1000" aria-describedby="pfBioCount pfBioErr">${esc(p ? p.bio : '')}</textarea>
          <p class="fw-hint" id="pfBioCount"></p>
          <p class="fw-err" id="pfBioErr" role="alert"></p>
        </div>
        <div class="fw-field">
          <span class="fw-label" id="pfAvLabel">Profile photo <span class="fw-opt">(optional)</span></span>
          <div id="pfAvHost" role="group" aria-labelledby="pfAvLabel"></div>
        </div>
        <div class="fw-field fw-check">
          <label class="fw-checkbox"><input type="checkbox" id="pfPublic" name="is_public" ${modHidden ? 'disabled' : !p || p.is_public ? 'checked' : ''}><span><b>Public wall</b><small>${modHidden ? 'Unavailable while a moderator has hidden your wall.' : 'Show my wall and public pieces on the feed and the leaderboard. Switch off to hide the whole wall.'}</small></span></label>
        </div>
        <div class="fw-alert" id="pfAlert" role="alert" hidden></div>
        <div class="fw-form-actions"><button class="btn btn-dark" type="submit" id="pfSubmit">${has ? 'Save profile' : 'Create my wall'}</button>${has ? `<a class="btn btn-line" href="${esc(profileHref(p.handle))}">View my wall</a>` : ''}</div>
      </form>`;
    $('#pfAvHost', host).appendChild(up.el);
    const form = $('#fwProfileForm', host);
    const hEl = $('#pfHandle', form), hint = $('#pfHandleHint', form), bioEl = $('#pfBio', form), count = $('#pfBioCount', form);
    const submit = $('#pfSubmit', form), alertEl = $('#pfAlert', form);
    const setErr = (name, text) => { const input = form.elements[name]; const err = $('#' + (name === 'handle' ? 'pfHandleErr' : name === 'headline' ? 'pfHeadlineErr' : name === 'city' ? 'pfCityErr' : 'pfBioErr'), form); if (err) err.textContent = text || ''; if (input) { if (text) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); } };

    const paintHint = () => {
      const h = handleHint(hEl.value);
      hint.textContent = (h.ok ? '✓ ' : h.idle ? '' : '✕ ') + h.text;
      hint.className = 'fw-hint' + (h.ok ? ' is-ok' : h.idle ? '' : ' is-bad');
    };
    const paintCount = () => { count.textContent = `${bioEl.value.length} of 1000 characters`; };
    hEl.addEventListener('input', () => { paintHint(); setErr('handle', ''); });
    bioEl.addEventListener('input', paintCount);
    ['headline', 'city', 'bio'].forEach((n) => form.elements[n].addEventListener('input', () => setErr(n, '')));
    paintHint(); paintCount();
    up.onChange(() => { submit.disabled = up.busy(); });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      ['handle', 'headline', 'city', 'bio'].forEach((n) => setErr(n, ''));
      alertEl.hidden = true;
      const h = hEl.value.trim();
      const hh = handleHint(h);
      if (!hh.ok) { setErr('handle', h ? hh.text : 'Pick a handle for your wall.'); hEl.focus(); return; }
      if (up.failed()) { alertEl.innerHTML = `${I.alert}<span>A photo failed to upload. Remove it or try again.</span>`; alertEl.hidden = false; return; }
      const body = {
        handle: h,
        headline: form.elements.headline.value.trim(),
        city: form.elements.city.value.trim(),
        bio: bioEl.value.trim(),
        avatar_url: up.urls()[0] || null,
      };
      if (!modHidden) body.is_public = $('#pfPublic', form).checked;   // a moderator-hidden wall keeps its flag: never send is_public then
      submit.disabled = true; const label = submit.textContent; submit.textContent = 'Saving…';
      try {
        const r = await BNL.put('/flex/me', body);
        const created = !manage.profile;
        manage.profile = r.profile;
        BNL.auth.refreshMe().catch(() => {});
        toast(created ? 'Your wall is live' : 'Profile saved');
        if (!alive()) return;
        if (created) { renderManage($('#fwMain'), alive, manageHead); const n = $('#fwAddItem'); if (n) n.focus(); }
        else { mountProfileForm(alive); const f = $('#pfHandle'); if (f) f.focus(); }
      } catch (err) {
        if (err.code === 'HANDLE_TAKEN') { setErr('handle', errText(err)); hEl.focus(); }
        else if (err.code === 'VALIDATION') {
          const fe = fieldErrors(err);
          const names = ['handle', 'headline', 'city', 'bio'];
          let any = false;
          for (const n of names) if (fe[n]) { setErr(n, fe[n]); any = true; }
          if (!any) { alertEl.innerHTML = `${I.alert}<span>${esc(errText(err))}</span>`; alertEl.hidden = false; }
          else { const first = names.find((n) => fe[n]); form.elements[first].focus(); }
        } else { alertEl.innerHTML = `${I.alert}<span>${esc(errText(err, 'Could not save your profile. Please try again.'))}</span>`; alertEl.hidden = false; }
        submit.disabled = up.busy(); submit.textContent = label;
      }
    });
  }

  /* ----- my pieces ----- */
  function rowHTML(it) {
    const removed = it.status === 'removed';
    const priv = it.visibility === 'private';
    const q = it.quote_count == null ? 0 : Number(it.quote_count) || 0;
    return `<li class="fw-row${removed ? ' is-removed' : ''}" data-item="${esc(it.id)}">
      <button class="fw-row-img${it.image && isPhoto(it.image) ? ' is-photo' : ''}" type="button" data-act="open" data-id="${esc(it.id)}" aria-label="View ${esc(it.title)}">${it.image ? `<img src="${esc(img(it.image, 240))}" alt="" loading="lazy">` : '<span class="fw-noimg">No photo</span>'}</button>
      <div class="fw-row-body">
        <h3 class="fw-row-title">${esc(it.title)}</h3>
        <p class="fw-row-meta">${esc([it.brand, Number(it.est_value) > 0 ? fullInr(it.est_value) : 'No value set'].filter(Boolean).join(' · '))}</p>
        <p class="fw-row-tags">
          ${removed ? '<span class="fw-badge is-warn">Removed by a moderator</span>' : priv ? `<span class="fw-badge">${I.lock} Private</span>` : '<span class="fw-badge is-pub">Public</span>'}
          <span>${Number(it.like_count) || 0} ${(Number(it.like_count) || 0) === 1 ? 'like' : 'likes'}</span>
          ${q ? `<a href="${esc(inboxHref())}">${esc(plural(q, 'quote'))}: open inbox</a>` : '<span>No quotes yet</span>'}
        </p>
      </div>
      <div class="fw-row-actions">
        ${removed ? '' : `<button class="btn btn-line btn-sm" type="button" data-act="edit-item" data-id="${esc(it.id)}">${I.pencil}<span>Edit<span class="fw-sr"> ${esc(it.title)}</span></span></button>`}
        <button class="btn btn-line btn-sm fw-danger" type="button" data-act="delete-item" data-id="${esc(it.id)}">${I.trash}<span>Delete<span class="fw-sr"> ${esc(it.title)}</span></span></button>
      </div>
    </li>`;
  }

  function paintItems() {
    const host = $('#fwItemsHost');
    if (!host || !manage) return;
    const items = manage.items;
    host.innerHTML = `
      <div class="fw-panel-head"><h2 class="fw-h2" id="fwItemsH">My pieces <span class="fw-count-pill">${items.length}</span></h2><button class="btn btn-dark btn-sm" type="button" id="fwAddItem" data-act="add-item">${I.plus}<span>Add a piece</span></button></div>
      <div class="fw-inbox"><b>Quotes land in your offers inbox.</b> When a collector says "I want this", reply, counter or accept from there. <a href="${esc(inboxHref())}">Open my offers inbox ${I.arrow}</a></div>
      ${items.length ? `<ul class="fw-rows">${items.map(rowHTML).join('')}</ul>` : stateBlock({ title: 'No pieces yet', text: 'Add a piece with photos, a note and what you think it is worth. Public pieces appear on the feed; private ones stay with you.', actions: `<button class="btn btn-dark btn-sm" type="button" data-act="add-item">${I.plus}<span>Add your first piece</span></button>` })}`;
  }

  function openItemForm(item) {
    const editing = !!item;
    const up = createUploader({ initial: item ? item.images || [] : [], max: Math.max(MAX_IMAGES, item && item.images ? item.images.length : 0), label: 'photos' });
    const m = openModal(`
      <form id="fwItemForm" novalidate>
        <p class="eyebrow">${editing ? 'Edit piece' : 'New piece'}</p>
        <h2 class="fw-dtitle" id="fwDlgTitle">${editing ? 'Edit this piece' : 'Add a piece'}</h2>
        <div class="fw-field">
          <label for="fiTitle">Title</label>
          <input id="fiTitle" name="title" type="text" maxlength="120" required value="${esc(item ? item.title : '')}" placeholder="Air Jordan 1 Retro High OG" aria-describedby="fiTitleErr" data-autofocus>
          <p class="fw-err" id="fiTitleErr" role="alert"></p>
        </div>
        <div class="fw-two">
          <div class="fw-field">
            <label for="fiBrand">Brand <span class="fw-opt">(optional)</span></label>
            <input id="fiBrand" name="brand" type="text" maxlength="60" value="${esc(item ? item.brand : '')}" aria-describedby="fiBrandErr">
            <p class="fw-err" id="fiBrandErr" role="alert"></p>
          </div>
          <div class="fw-field">
            <label for="fiValue">Estimated value <span class="fw-opt">(optional)</span></label>
            <div class="fw-input-pre"><span aria-hidden="true">₹</span><input id="fiValue" name="est_value" type="text" inputmode="decimal" autocomplete="off" value="${esc(item && Number(item.est_value) > 0 ? item.est_value : '')}" aria-describedby="fiValueErr"></div>
            <p class="fw-err" id="fiValueErr" role="alert"></p>
          </div>
        </div>
        <div class="fw-field">
          <label for="fiNote">Note <span class="fw-opt">(optional)</span></label>
          <textarea id="fiNote" name="note" rows="3" maxlength="500" aria-describedby="fiNoteCount fiNoteErr">${esc(item ? item.note : '')}</textarea>
          <p class="fw-hint" id="fiNoteCount"></p>
          <p class="fw-err" id="fiNoteErr" role="alert"></p>
        </div>
        <fieldset class="fw-field fw-radios">
          <legend>Who can see it</legend>
          <label class="fw-radio"><input type="radio" name="visibility" value="public" ${!item || item.visibility === 'public' ? 'checked' : ''}><span><b>Public</b><small>On the feed and your wall. Collectors can like it and send quotes.</small></span></label>
          <label class="fw-radio"><input type="radio" name="visibility" value="private" ${item && item.visibility === 'private' ? 'checked' : ''}><span><b>Private</b><small>Only you can see it. Good for pieces you are not ready to show.</small></span></label>
        </fieldset>
        <div class="fw-field">
          <span class="fw-label" id="fiPhotosLabel">Photos</span>
          <div id="fiPhotosHost" role="group" aria-labelledby="fiPhotosLabel"></div>
        </div>
        <div class="fw-alert" id="fiAlert" role="alert" hidden></div>
        <div class="fw-dlg-actions">
          <button class="btn btn-dark" type="submit" id="fiSubmit">${editing ? 'Save changes' : 'Add to my wall'}</button>
          <button class="btn btn-line" type="button" data-act="close">Cancel</button>
        </div>
      </form>`, { wide: true, onClose: () => up.destroy() });
    const form = $('#fwItemForm', m.card);
    $('#fiPhotosHost', form).appendChild(up.el);
    const submit = $('#fiSubmit', form), alertEl = $('#fiAlert', form), noteEl = $('#fiNote', form), count = $('#fiNoteCount', form);
    const errIds = { title: 'fiTitleErr', brand: 'fiBrandErr', est_value: 'fiValueErr', note: 'fiNoteErr' };
    const setErr = (name, text) => { const input = form.elements[name]; const err = $('#' + errIds[name], form); if (err) err.textContent = text || ''; if (input) { if (text) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); } };
    const paintCount = () => { count.textContent = `${noteEl.value.length} of 500 characters`; };
    noteEl.addEventListener('input', paintCount); paintCount();
    Object.keys(errIds).forEach((n) => form.elements[n].addEventListener('input', () => setErr(n, '')));
    up.onChange(() => { submit.disabled = up.busy(); if (up.busy()) submit.textContent = 'Uploading photos…'; else submit.textContent = editing ? 'Save changes' : 'Add to my wall'; });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      Object.keys(errIds).forEach((n) => setErr(n, ''));
      alertEl.hidden = true;
      const title = form.elements.title.value.trim();
      const val = parseMoney(form.elements.est_value.value);
      if (!title) { setErr('title', 'Give the piece a title.'); form.elements.title.focus(); return; }
      if (val.invalid || (!val.empty && val.value > 9999999999.99)) { setErr('est_value', 'Enter an amount like 25000 (rupees, up to 2 decimals), or leave it empty.'); form.elements.est_value.focus(); return; }
      if (up.failed()) { alertEl.innerHTML = `${I.alert}<span>A photo failed to upload. Remove it or try again.</span>`; alertEl.hidden = false; return; }
      const body = {
        title,
        brand: form.elements.brand.value.trim(),
        note: noteEl.value.trim(),
        est_value: val.empty ? 0 : val.value,
        visibility: form.elements.visibility.value,
        images: up.urls(),
      };
      submit.disabled = true; submit.textContent = 'Saving…'; m.lock(true);
      try {
        const r = editing ? await BNL.patch(`/flex/items/${encodeURIComponent(item.id)}`, body) : await BNL.post('/flex/items', body);
        const saved = r.item;
        store.set(saved.id, saved);
        if (editing) manage.items = manage.items.map((x) => (x.id === saved.id ? saved : x));
        else manage.items = [saved, ...manage.items];
        m.lock(false);
        m.close(true);
        paintItems();
        toast(editing ? 'Piece updated' : 'Piece added to your wall');
        const rowBtn = $(`.fw-row[data-item="${CSS.escape(saved.id)}"] .fw-row-img`) || $('#fwAddItem');
        if (rowBtn) rowBtn.focus({ preventScroll: false });
      } catch (err) {
        if (err.code === 'VALIDATION') {
          const fe = fieldErrors(err);
          const mapName = { images: null };
          let first = null;
          for (const n of Object.keys(errIds)) if (fe[n]) { setErr(n, fe[n]); first = first || n; }
          if (!first || fe.images || fe.visibility) { alertEl.innerHTML = `${I.alert}<span>${esc(fe.images || fe.visibility || errText(err))}</span>`; alertEl.hidden = false; }
          if (first && form.elements[first]) form.elements[first].focus();
          void mapName;
        } else if (err.code === 'BAD_STATE' || err.code === 'NOT_FOUND') {
          alertEl.innerHTML = `${I.alert}<span>${esc(err.code === 'NOT_FOUND' ? 'This piece no longer exists. Close this and refresh your wall.' : errText(err))}</span>`; alertEl.hidden = false;
        } else {
          alertEl.innerHTML = `${I.alert}<span>${esc(errText(err, 'Could not save this piece. Please try again.'))}</span>`; alertEl.hidden = false;
        }
        submit.disabled = up.busy(); submit.textContent = editing ? 'Save changes' : 'Add to my wall'; m.lock(false);
      }
    });
  }

  async function deleteItem(id, btn) {
    const it = store.get(id);
    if (!it) return;
    const ok = await confirmDialog({ title: 'Delete this piece?', text: `"${it.title}" will be removed from your wall for good, along with its likes. This cannot be undone.`, okText: 'Delete piece', danger: true });
    if (!ok) return;
    if (btn) btn.disabled = true;
    try {
      await BNL.del(`/flex/items/${encodeURIComponent(id)}`);
      manage.items = manage.items.filter((x) => x.id !== id);
      store.delete(id);
      paintItems();
      toast('Piece deleted');
      const add = $('#fwAddItem'); if (add) add.focus();
    } catch (e) {
      if (btn) btn.disabled = false;
      toast(errText(e, 'Could not delete the piece. Please try again.'));
    }
  }

  /* ==========================================================
     ROUTER + BOOT
     ========================================================== */
  function parseRoute() {
    const p = new URLSearchParams(location.search);
    if (p.has('me') && !['0', 'false', ''].includes(p.get('me'))) return { name: 'me' };
    if (p.has('u')) return { name: 'profile', handle: (p.get('u') || '').trim().replace(/^@/, '').toLowerCase() };
    return { name: 'feed' };
  }

  async function render() {
    const seq = ++renderSeq;
    const alive = () => seq === renderSeq;
    closeModal();
    manage = null;
    const route = parseRoute();
    current = route;
    renderNav(route);
    renderAuth();
    renderedFor = me() ? me().id : null;
    const main = $('#fwMain');
    main.removeAttribute('aria-busy');
    try {
      if (route.name === 'profile') await viewProfile(main, route.handle, alive);
      else if (route.name === 'me') await viewMe(main, alive);
      else await viewFeed(main, alive);
    } catch (e) {
      console.error(e);
      if (alive()) main.innerHTML = `<div class="fw-wrap">${stateBlock({ title: 'Something went wrong', text: 'This page hit an unexpected problem. Please try again.', actions: retryBtn, kind: 'is-error' })}</div>`;
    }
  }

  function go(url) {
    if (url !== location.pathname + location.search) history.pushState({}, '', url);
    window.scrollTo(0, 0);
    render().then(() => { const mn = $('#fwMain'); if (mn) mn.focus({ preventScroll: true }); });
  }

  function onClick(e) {
    // 1. same-page navigation inside /flex/ without a full reload
    const a = e.target.closest('a[href]');
    if (a && !e.defaultPrevented && e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) && (!a.target || a.target === '_self') && !a.hasAttribute('download')) {
      let u;
      try { u = new URL(a.href, location.href); } catch (_) { u = null; }
      if (u && u.origin === location.origin && (u.pathname === '/flex/' || u.pathname === '/flex')) {
        if (a.dataset.jump) {
          e.preventDefault();
          const t = document.getElementById(a.dataset.jump);
          if (t && !t.hidden) { t.scrollIntoView({ behavior: 'smooth', block: 'start' }); t.setAttribute('tabindex', '-1'); t.focus({ preventScroll: true }); }
          else $('#fwFeedH') && $('#fwFeedH').scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        if (!u.hash) { e.preventDefault(); closeModal(); go(u.pathname + u.search); return; }
      }
    }
    // 2. actions
    const t = e.target.closest('[data-act]');
    if (!t) return;
    switch (t.dataset.act) {
      case 'open': e.preventDefault(); openItem(t.dataset.id); break;
      case 'like': toggleLike(t.dataset.id); break;
      case 'quote': openQuote(t.dataset.id, 'flex'); break;
      case 'store-offer': openQuote(t.dataset.id, 'product'); break;
      case 'follow': toggleFollow(); break;
      case 'more': loadFeed(feed.alive, false); break;
      case 'retry': render(); break;
      case 'close': closeModal(); break;
      case 'add-item': openItemForm(null); break;
      case 'edit-item': { const it = store.get(t.dataset.id); if (it) openItemForm(it); break; }
      case 'delete-item': deleteItem(t.dataset.id, t); break;
      case 'signout':
        t.disabled = true;
        BNL.auth.signOut().then(() => toast('Signed out')).catch((err) => { t.disabled = false; toast(errText(err, 'Could not sign out.')); });
        break;
      default: break;
    }
  }

  async function boot() {
    document.addEventListener('click', onClick);
    window.addEventListener('popstate', () => render());
    try {
      await BNL.ready;
    } catch (e) {
      $('#fwMain').innerHTML = `<div class="fw-wrap">${stateBlock({ title: 'The Flex Wall is unavailable', text: 'We could not reach Chunky Dunky just now. Check your connection and try again.', actions: '<button class="btn btn-dark btn-sm" type="button" onclick="location.reload()">Reload</button>', kind: 'is-error' })}</div>`;
      renderNav({ name: 'feed' });
      return;
    }
    BNL.auth.onChange(() => {
      renderAuth();
      renderNav(current);
      const id = me() ? me().id : null;
      if (id !== renderedFor) render();   // signed in or out (possibly in another tab): reload the view for the new identity
    });
    await render();
  }

  boot();
})();
