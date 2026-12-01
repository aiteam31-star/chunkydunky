/* ==========================================================
   CHUNKY DUNKY: "Flex Wall" leaderboard
   Ranked leaderboard of the community's best collectors, fed by GET /api/flex/top.
   Interface used by the storefront home page (app.js):  window.BNL_flex = { html(), init() }
     html()  -> markup of the section (loading skeleton, or the last result while it refreshes)
     init()  -> call after the markup is mounted: fetches the ranking and renders the rows
   OWNER: Flex UI worker. Every API value is escaped before it reaches innerHTML.
   ========================================================== */
(() => {
  'use strict';

  const LIMIT = 20;          // rows requested from the API
  const FIRST = 10;          // rows visible before "See more"
  const FRESH_MS = 5 * 60e3; // how long the last result may be shown instantly while a new one loads
  const TIMEOUT_MS = 15000;

  let rows = null;           // last good result (array) or null
  let rowsAt = 0;
  let expanded = false;
  let loadSeq = 0;           // guards against a slow response painting into a page the visitor already left

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fullInr = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const inr = (n) => {
    n = Number(n) || 0;
    return n >= 10000000 ? `₹${(n / 10000000).toFixed(1)} Cr` : n >= 100000 ? `₹${(n / 100000).toFixed(1)} L` : fullInr(n);
  };
  const initials = (name) => (String(name ?? '').trim().split(/\s+/).map((w) => Array.from(w)[0] || '').join('').slice(0, 2).toUpperCase() || '?');
  const imgSrc = (ref, w) => {
    if (!ref) return '';
    if (window.BNL && typeof window.BNL.img === 'function') return window.BNL.img(ref, w);
    if (/^https?:\/\//i.test(ref)) return ref;
    if (ref.includes('/')) return '/' + String(ref).replace(/^\/+/, '');
    return `https://images.unsplash.com/photo-${ref}?auto=format&fit=crop&w=${w}&q=75`;
  };
  const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const profileHref = (handle) => '/flex/?u=' + encodeURIComponent(handle);

  /* The row/section classes (.col-*) live in styles.css. These few extras (stretched link, skeleton, states, buttons) are
     scoped to #collections and injected once, so this file works without touching the storefront stylesheet. */
  function ensureStyle() {
    if (document.getElementById('bnl-flex-col-css')) return;
    const st = document.createElement('style');
    st.id = 'bnl-flex-col-css';
    st.textContent = `
#collections .col-row{position:relative;grid-template-columns:44px 40px minmax(120px,1.1fr) minmax(140px,1.2fr) auto 96px auto;flex-wrap:wrap}
#collections .col-link{color:inherit;text-decoration:none}
#collections .col-link::after{content:'';position:absolute;inset:0;z-index:1}
#collections .col-link:focus-visible{outline:none}
#collections .col-row:focus-within{outline:2px solid var(--ink);outline-offset:-2px}
#collections .col-peek{position:relative;z-index:2;padding:9px 14px;font-size:11px}
#collections .col-who,#collections .col-title{min-width:0}
#collections .col-who strong,#collections .col-title em,#collections .col-who small,#collections .col-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#collections .col-av{overflow:hidden;flex:none}
#collections .col-av img{width:100%;height:100%;object-fit:cover}
#collections .col-thumbs{width:112px;justify-content:flex-start}
#collections .col-thumbs img{min-width:44px;mix-blend-mode:multiply}
#collections .col-val{white-space:nowrap}
#collections .col-drawer{grid-column:1 / -1;position:relative;z-index:2;margin-top:12px;padding:18px;border-radius:var(--radius);background:var(--bg);border:1.5px solid var(--line)}
#collections .col-drawer-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}
#collections .col-drawer-head h3{font-family:var(--f-display);font-weight:400;font-size:24px;text-transform:uppercase;line-height:1}
#collections .col-drawer-head p{font-size:13px;color:#55555a}
#collections .col-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr));gap:14px}
#collections .col-pcard{background:#fbfaf7;border:1.5px solid var(--line);border-radius:var(--radius);overflow:hidden;display:flex;flex-direction:column}
#collections .col-pimg{aspect-ratio:1/1;background:var(--tile,#ebe8e1);display:grid;place-items:center;overflow:hidden}
#collections .col-pimg img{width:100%;height:100%;object-fit:contain;padding:10%;mix-blend-mode:multiply}
#collections .col-pbody{padding:12px;display:flex;flex-direction:column;gap:6px;flex:1}
#collections .col-pbody small{font-family:var(--f-mono);font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--grey)}
#collections .col-pbody h4{font-size:14.5px;font-weight:600;line-height:1.25}
#collections .col-pbody p{font-size:12.5px;color:#55555a;line-height:1.4}
#collections .col-pprice{font-family:var(--f-display);font-size:22px;line-height:1;margin-top:auto;padding-top:6px}
#collections .col-pbody .btn{width:100%;margin-top:8px;padding:10px 12px;font-size:11px}
@media(max-width:760px){#collections .col-row{grid-template-columns:34px 36px 1fr auto;gap:10px}#collections .col-peek{grid-column:1 / -1;justify-self:start}}
#collections .col-more{gap:12px;flex-wrap:wrap;align-items:center}
#collections .col-more .btn svg{width:16px;height:16px}
#collections .col-skel i{display:block;height:14px;border-radius:7px;background:linear-gradient(100deg,var(--bg-2) 30%,#f6f3ee 50%,var(--bg-2) 70%);background-size:200% 100%;animation:colShim 1.3s linear infinite}
#collections .col-skel .col-rank i{width:26px;height:26px}
#collections .col-skel .col-av{border-color:transparent;background:var(--bg-2)}
#collections .col-skel .col-who i:first-child,#collections .col-skel .col-title i:first-child{width:80%;margin-bottom:8px}
#collections .col-skel .col-who i:last-child,#collections .col-skel .col-title i:last-child{width:45%;height:10px}
#collections .col-skel .col-val i{width:60px;margin-left:auto}
@keyframes colShim{from{background-position:100% 0}to{background-position:-100% 0}}
#collections .col-msg{border:1.5px dashed var(--line);border-radius:var(--radius);padding:44px 20px;text-align:center}
#collections .col-msg h3{font-family:var(--f-display);font-weight:400;font-size:clamp(26px,4vw,38px);text-transform:uppercase;margin-bottom:8px}
#collections .col-msg p{color:#55555a;margin:0 auto 18px;max-width:420px}
#collections .col-msg .btn{margin:0 4px 6px}
@media (prefers-reduced-motion:reduce){#collections .col-skel i{animation:none}}
`;
    document.head.appendChild(st);
  }

  /* ---------- markup ---------- */
  function rowHTML(c, i) {
    const extra = i >= FIRST;
    const thumbs = (Array.isArray(c.thumbs) ? c.thumbs : []).slice(0, 3);
    const title = c.headline && String(c.headline).trim() ? c.headline : '@' + c.handle;
    const pieces = Number(c.pieces) || 0;
    const av = c.avatar_url
      ? `<img src="${esc(imgSrc(c.avatar_url, 96))}" alt="" loading="lazy" decoding="async">`
      : esc(initials(c.name));
    return `
    <li class="col-row${extra ? ' extra' : ''}" data-handle="${esc(c.handle)}" ${extra && !expanded ? 'hidden' : ''}>
      <span class="col-rank">${String(Number(c.rank) || i + 1).padStart(2, '0')}</span>
      <span class="col-av" aria-hidden="true">${av}</span>
      <div class="col-who"><strong><a class="col-link" href="${esc(profileHref(c.handle))}">${esc(c.name)}</a></strong><small>${esc(c.city || '')}</small></div>
      <div class="col-title"><em>${esc(title)}</em><small>${pieces} piece${pieces === 1 ? '' : 's'}</small></div>
      <div class="col-thumbs" aria-hidden="true">${thumbs.map((t) => `<img src="${esc(imgSrc(t, 160))}" alt="" width="44" height="44" loading="lazy" decoding="async">`).join('')}</div>
      <span class="col-val" title="${esc(fullInr(c.value))}">${esc(inr(c.value))}</span>
      <button type="button" class="btn btn-line btn-sm col-peek" data-col-peek="${esc(c.handle)}" aria-expanded="false">View collection</button>
    </li>`;
  }

  function skeletonHTML() {
    const one = `<li class="col-row col-skel" aria-hidden="true">
      <span class="col-rank"><i></i></span><span class="col-av"></span>
      <div class="col-who"><i></i><i></i></div><div class="col-title"><i></i><i></i></div>
      <div class="col-thumbs"></div><span class="col-val"><i></i></span></li>`;
    return one.repeat(6);
  }

  function messageHTML(kind) {
    if (kind === 'error') {
      return `<div class="col-msg" role="alert"><h3>Collections are taking a break</h3>
        <p>We could not load the ranking just now. Check your connection and try again.</p>
        <button class="btn btn-dark btn-sm" type="button" data-col-retry>Try again</button></div>`;
    }
    return `<div class="col-msg"><h3>No collections yet</h3>
      <p>Nobody has put a collection on the Flex Wall yet. Start yours and be number one.</p>
      <a class="btn btn-dark btn-sm" href="/flex/?me=1">Start my wall</a></div>`;
  }

  function html() {
    ensureStyle();
    const cached = rows && Date.now() - rowsAt < FRESH_MS && rows.length;
    return `
    <section class="section collections" id="collections" aria-labelledby="colHead">
      <div class="wrap">
        <div class="sec-head reveal"><h2 class="display" id="colHead">Flex <em>Wall</em></h2><p>The community's best collectors, ranked by the total value of what they own.</p></div>
        <ol class="col-list reveal" id="colList" ${cached ? '' : 'aria-busy="true"'}>${cached ? rows.map(rowHTML).join('') : skeletonHTML()}</ol>
        <div id="colMsg" aria-live="polite"></div>
        <div class="col-more reveal">
          <button class="btn btn-line" id="colMore" type="button" aria-expanded="false" aria-controls="colList" ${cached && rows.length > FIRST ? '' : 'hidden'}>See more</button>
          <a class="btn btn-dark" id="colOpen" href="/flex/">Open the Flex Wall ${arrow}</a>
        </div>
      </div>
    </section>`;
  }

  /* ---------- rendering into the mounted section ---------- */
  function paint(list, data, seq) {
    if (seq !== loadSeq || !list.isConnected) return false;
    const msg = document.getElementById('colMsg');
    const btn = document.getElementById('colMore');
    list.removeAttribute('aria-busy');
    if (!data.length) {
      list.innerHTML = '';
      if (msg) msg.innerHTML = messageHTML('empty');
      if (btn) btn.hidden = true;
      return true;
    }
    if (msg) msg.innerHTML = '';
    list.innerHTML = data.map(rowHTML).join('');
    if (btn) {
      btn.hidden = data.length <= FIRST;
      btn.textContent = expanded ? 'Show less' : 'See more';
      btn.setAttribute('aria-expanded', String(expanded));
    }
    return true;
  }

  async function load(list, seq) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch('/api/flex/top?limit=' + LIMIT, { headers: { Accept: 'application/json' }, signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const body = await res.json();
      const items = Array.isArray(body && body.items) ? body.items.filter((c) => c && c.handle) : [];
      rows = items;
      rowsAt = Date.now();
      paint(list, items, seq);
    } catch (e) {
      if (seq !== loadSeq || !list.isConnected) return;
      if (rows && rows.length) { paint(list, rows, seq); return; } // keep showing the last good ranking
      list.removeAttribute('aria-busy');
      list.innerHTML = '';
      const msg = document.getElementById('colMsg');
      if (msg) msg.innerHTML = messageHTML('error');
      const btn = document.getElementById('colMore');
      if (btn) btn.hidden = true;
    } finally {
      clearTimeout(timer);
    }
  }

  const peekCache = new Map();
  const offerItems = new Map();

  async function fetchCollectorCollection(handle) {
    if (peekCache.has(handle)) return peekCache.get(handle);
    const data = await (window.BNL && BNL.get ? BNL.get('/flex/' + encodeURIComponent(handle)) : fetch('/api/flex/' + encodeURIComponent(handle)).then((r) => r.json()));
    const items = (data && data.items ? data.items : []).map((it) => ({ ...it, kind: 'flex', price: Number(it.est_value) || 0, ownerName: (data.profile && data.profile.name) || handle }));
    // Also include matching store products if this profile corresponds to an approved seller
    try {
      const sellersRes = await fetch('/api/sellers', { headers: { Accept: 'application/json' } }).then((r) => (r.ok ? r.json() : { items: [] }));
      const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const prof = data && data.profile;
      const match = (sellersRes.items || []).find((s) => norm(s.slug) === norm(handle) || norm(s.store_name) === norm(handle) || (prof && norm(s.store_name) === norm(prof.name)));
      if (match) {
        const sr = await fetch('/api/sellers/' + encodeURIComponent(match.slug), { headers: { Accept: 'application/json' } }).then((r) => (r.ok ? r.json() : { products: [] }));
        for (const sp of sr.products || []) {
          items.push({
            id: sp.id,
            kind: 'product',
            title: sp.name,
            brand: sp.brand,
            image: sp.image || (sp.images && sp.images[0]) || '',
            price: Number(sp.price) || 0,
            note: sp.description || '',
            ownerName: match.store_name,
          });
        }
      }
    } catch (_) { /* store lookup is optional */ }
    items.forEach((it) => offerItems.set(`${it.kind}:${it.id}`, it));
    const res = { profile: data.profile, items };
    peekCache.set(handle, res);
    return res;
  }

  function renderDrawer(li, handle, res) {
    let box = li.querySelector('.col-drawer');
    if (!box) { box = document.createElement('div'); box.className = 'col-drawer'; li.appendChild(box); }
    const p = res.profile || { name: handle, handle };
    const cards = res.items.map((it) => `
      <article class="col-pcard">
        <div class="col-pimg">${it.image ? `<img src="${esc(imgSrc(it.image, 420))}" alt="${esc(it.title)}" loading="lazy">` : ''}</div>
        <div class="col-pbody">
          <small>${esc(it.brand || (it.kind === 'product' ? 'Store listing' : 'Collection piece'))}</small>
          <h4>${esc(it.title)}</h4>
          ${it.note ? `<p>${esc(it.note)}</p>` : ''}
          <div class="col-pprice">${it.price > 0 ? esc(fullInr(it.price)) : 'Open to offers'}</div>
          <button type="button" class="btn btn-dark btn-sm" data-col-offer="${esc(it.kind)}:${esc(it.id)}">I need this at this price</button>
        </div>
      </article>`).join('');
    box.innerHTML = `
      <div class="col-drawer-head">
        <div>
          <h3>${esc(p.name)}'s collection (${res.items.length})</h3>
          <p>${esc(p.headline || '@' + p.handle)}${p.bio ? ' · ' + esc(p.bio) : ''}</p>
        </div>
        <a class="btn btn-line btn-sm" href="${esc(profileHref(handle))}">Full profile ${arrow}</a>
      </div>
      ${res.items.length ? `<div class="col-grid">${cards}</div>` : '<p>No public pieces listed on this wall yet.</p>'}`;
  }

  function openOfferModal(key) {
    const it = offerItems.get(key);
    if (!it) return;
    const B = window.BNL;
    if (!B || typeof B.openModal !== 'function') { location.href = profileHref(it.owner && it.owner.handle || ''); return; }
    const suggested = it.price > 0 ? Math.round(it.price * 0.9) : '';
    B.openModal(`
      <h3>I need this at this price</h3>
      <p>${esc(it.brand ? it.brand + ' · ' : '')}<strong>${esc(it.title)}</strong>${it.price > 0 ? ` · Listed at ${esc(fullInr(it.price))}` : ''}</p>
      <form id="colOfferForm" data-key="${esc(key)}" novalidate>
        <div class="field">
          <label for="colOfferAmt">Your offer price (INR)</label>
          <input id="colOfferAmt" name="amount" type="text" inputmode="decimal" value="${esc(suggested)}" required>
          <span class="field-err" id="colOfferErr" role="alert"></span>
        </div>
        <div class="field">
          <label for="colOfferMsg">Message to ${esc(it.ownerName || 'collector')}</label>
          <textarea id="colOfferMsg" name="message" rows="3" placeholder="I need this at this price!">${esc(suggested ? 'I need this at ₹' + Number(suggested).toLocaleString('en-IN') + '.' : 'I need this at my offer price.')}</textarea>
        </div>
        <p class="err" id="colOfferAlert" role="alert"></p>
        <button class="btn btn-dark" type="submit" id="colOfferBtn" style="width:100%">Send offer ${arrow}</button>
      </form>`);
    const form = document.getElementById('colOfferForm');
    if (!form) return;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const raw = String(form.amount.value || '').replace(/[₹,\s]/g, '');
      const err = document.getElementById('colOfferErr');
      const alertEl = document.getElementById('colOfferAlert');
      err.textContent = ''; alertEl.textContent = '';
      if (!/^\d+(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) { err.textContent = 'Enter a valid offer price in rupees.'; form.amount.focus(); return; }
      const amount = Number(raw);
      const message = form.message.value.trim();
      const btn = document.getElementById('colOfferBtn');
      if (!B.auth || !B.auth.me) {
        if (typeof B.requireLogin === 'function') {
          const u = await B.requireLogin({ note: 'Sign in to send your offer to ' + (it.ownerName || 'this collector') + '.' });
          if (!u) return;
        } else { location.hash = '#/login'; return; }
      }
      btn.disabled = true; btn.textContent = 'Sending offer…';
      try {
        const path = it.kind === 'product'
          ? `/products/${encodeURIComponent(it.id)}/offers`
          : `/flex/items/${encodeURIComponent(it.id)}/quote`;
        const res = await B.post(path, { amount, message });
        const tid = res && res.thread && res.thread.id;
        B.openModal(`
          <h3>Offer sent!</h3>
          <p>Your offer of <strong>${esc(fullInr(amount))}</strong> for <strong>${esc(it.title)}</strong> was sent to ${esc(it.ownerName || 'the owner')}.</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
            ${tid ? `<a class="btn btn-dark" href="#/offers/${encodeURIComponent(tid)}" data-action="close-modal">Open conversation ${arrow}</a>` : ''}
            <button class="btn btn-line" type="button" data-action="close-modal">Keep browsing</button>
          </div>`);
        if (typeof B.toast === 'function') B.toast('Offer sent!');
      } catch (e) {
        btn.disabled = false; btn.innerHTML = `Send offer ${arrow}`;
        if (e && e.code === 'OFFER_EXISTS' && e.details && e.details.thread_id) {
          alertEl.innerHTML = `You already have an open offer on this piece. <a href="#/offers/${encodeURIComponent(e.details.thread_id)}" data-action="close-modal" style="text-decoration:underline">Open conversation</a>`;
        } else {
          alertEl.textContent = (e && e.message) || 'Could not send your offer. Please try again.';
        }
      }
    });
  }

  function init() {
    expanded = false;
    const list = document.getElementById('colList');
    if (!list) return;
    ensureStyle();
    const seq = ++loadSeq;
    const btn = document.getElementById('colMore');
    const section = document.getElementById('collections');

    if (btn) {
      btn.addEventListener('click', () => {
        expanded = !expanded;
        list.querySelectorAll('.col-row.extra').forEach((r) => { r.hidden = !expanded; });
        btn.textContent = expanded ? 'Show less' : 'See more';
        btn.setAttribute('aria-expanded', String(expanded));
      });
    }
    // list-level handlers: broken thumbnails disappear instead of showing a broken-image icon
    list.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
    // "Try again", "View collection", and "I need this at this price"
    if (section) {
      section.addEventListener('click', async (e) => {
        const offerBtn = e.target.closest('[data-col-offer]');
        if (offerBtn) { openOfferModal(offerBtn.dataset.colOffer); return; }
        const peekBtn = e.target.closest('[data-col-peek]');
        if (peekBtn) {
          const handle = peekBtn.dataset.colPeek;
          const li = peekBtn.closest('.col-row');
          if (!li) return;
          const existing = li.querySelector('.col-drawer');
          if (existing && !existing.hidden) {
            existing.hidden = true;
            peekBtn.textContent = 'View collection';
            peekBtn.setAttribute('aria-expanded', 'false');
            return;
          }
          if (existing) {
            existing.hidden = false;
            peekBtn.textContent = 'Hide collection';
            peekBtn.setAttribute('aria-expanded', 'true');
            return;
          }
          peekBtn.disabled = true; peekBtn.textContent = 'Loading…';
          try {
            const res = await fetchCollectorCollection(handle);
            renderDrawer(li, handle, res);
            peekBtn.textContent = 'Hide collection';
            peekBtn.setAttribute('aria-expanded', 'true');
          } catch (_) {
            if (window.BNL && BNL.toast) BNL.toast('Could not load this collection right now.');
            peekBtn.textContent = 'View collection';
          } finally {
            peekBtn.disabled = false;
          }
          return;
        }
        if (!e.target.closest('[data-col-retry]')) return;
        const msg = document.getElementById('colMsg');
        if (msg) msg.innerHTML = '';
        list.setAttribute('aria-busy', 'true');
        list.innerHTML = skeletonHTML();
        load(list, ++loadSeq);
      });
    }
    // the markup may already show the cached ranking: this refreshes it quietly
    load(list, seq);
  }

  window.BNL_flex = { html, init };
})();
