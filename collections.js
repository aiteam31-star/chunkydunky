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
#collections .col-row{position:relative}
#collections .col-link{color:inherit;text-decoration:none}
#collections .col-link::after{content:'';position:absolute;inset:0;z-index:1}
#collections .col-link:focus-visible{outline:none}
#collections .col-row:focus-within{outline:2px solid var(--ink);outline-offset:-2px}
#collections .col-who,#collections .col-title{min-width:0}
#collections .col-who strong,#collections .col-title em,#collections .col-who small,#collections .col-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#collections .col-av{overflow:hidden;flex:none}
#collections .col-av img{width:100%;height:100%;object-fit:cover}
#collections .col-thumbs{width:112px;justify-content:flex-start}
#collections .col-thumbs img{min-width:44px}
#collections .col-val{white-space:nowrap}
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
    <li class="col-row${extra ? ' extra' : ''}" ${extra && !expanded ? 'hidden' : ''}>
      <span class="col-rank">${String(Number(c.rank) || i + 1).padStart(2, '0')}</span>
      <span class="col-av" aria-hidden="true">${av}</span>
      <div class="col-who"><strong><a class="col-link" href="${esc(profileHref(c.handle))}">${esc(c.name)}</a></strong><small>${esc(c.city || '')}</small></div>
      <div class="col-title"><em>${esc(title)}</em><small>${pieces} piece${pieces === 1 ? '' : 's'}</small></div>
      <div class="col-thumbs" aria-hidden="true">${thumbs.map((t) => `<img src="${esc(imgSrc(t, 160))}" alt="" width="44" height="44" loading="lazy" decoding="async">`).join('')}</div>
      <span class="col-val" title="${esc(fullInr(c.value))}">${esc(inr(c.value))}</span>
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
    // "Try again" in the error state
    if (section) {
      section.addEventListener('click', (e) => {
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
