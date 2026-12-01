/* ==========================================================
   CHUNKY DUNKY: shared browser client  (plain JS, no build step)
   OWNER: manager. Frontend workers USE this file, they do not edit it.

   Include on every page, in this order:
     <script src="/vendor/supabase.js"></script>
     <script src="/bnl-client.js"></script>
   then:   await BNL.ready;

   BNL.api(method, path, bodyOrParams)   JSON call to /api (adds the bearer token). Throws BNL.ApiError.
   BNL.get / post / patch / put / del    shortcuts. get(path, params) builds the query string.
   BNL.auth                              signIn, register, signOut, me, refreshMe, onChange, hasRole
   BNL.upload(file, kind)                direct-to-Storage image upload -> public URL
   BNL.live.subscribe(opts)              live auction rows (Supabase Realtime) with 2s polling fallback
   BNL.clock.now()                       server-synchronised Date.now() for countdowns
   BNL.fmt / BNL.img                     inr(), esc(), date helpers, image URL resolver
   Every page lives on the same origin, so one sign-in works across the storefront and all dashboards.
   ========================================================== */
(function () {
  'use strict';
  const BNL = (window.BNL = window.BNL || {});

  /* ---------- errors ---------- */
  class ApiError extends Error {
    constructor(status, code, message, details) {
      super(message || code);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }
  BNL.ApiError = ApiError;

  /* ---------- formatting helpers ---------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = (n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
  const date = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const dateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
  const ago = (iso) => {
    const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  };
  /** ms -> { d, h, m, s, done } */
  const countdown = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    return { d: Math.floor(t / 86400), h: Math.floor((t % 86400) / 3600), m: Math.floor((t % 3600) / 60), s: t % 60, done: t <= 0 };
  };
  BNL.fmt = { esc, inr, date, dateTime, ago, countdown };

  /** Resolve an image reference: https URL, site path ("assets/wear/p1.png"), or a bare Unsplash photo id. */
  BNL.img = (ref, w = 800) => {
    if (!ref) return '';
    if (/^https?:\/\//i.test(ref)) return ref;
    if (ref.includes('/')) return '/' + ref.replace(/^\/+/, '');
    return `https://images.unsplash.com/photo-${ref}?auto=format&fit=crop&w=${w}&q=75`;
  };

  /* ---------- server clock (countdowns must not trust the visitor's clock) ---------- */
  // Each API response carries server_time. A slow response makes that timestamp stale by about half its round trip, so we
  // keep the estimate from the LOWEST-latency response seen recently (and refresh it at least once a minute).
  let clockOffset = 0, clockRtt = Infinity, clockAt = 0;
  BNL.clock = {
    /** serverTimeIso: the server's "now"; rttMs: how long the request took (0 if unknown, treated as the best possible sample) */
    sync(serverTimeIso, rttMs = 0) {
      const t = new Date(serverTimeIso).getTime();
      if (!Number.isFinite(t)) return;
      const rtt = Math.max(0, Number(rttMs) || 0);
      const now = Date.now();
      if (rtt <= clockRtt || now - clockAt > 60000) {
        clockOffset = t + rtt / 2 - now; // the server stamped the time about half a round trip before we received it
        clockRtt = rtt;
        clockAt = now;
      }
    },
    now: () => Date.now() + clockOffset,
  };

  /* ---------- config + Supabase client ---------- */
  let sb = null;
  BNL.config = null;
  BNL.sb = () => sb;

  BNL.ready = (async () => {
    if (!window.supabase || !window.supabase.createClient) throw new Error('Load the supabase-js script before bnl-client.js');
    const res = await fetch('/api/config', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('Could not load /api/config');
    BNL.config = await res.json();
    sb = window.supabase.createClient(BNL.config.supabase_url, BNL.config.supabase_publishable_key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 10 } },
    });
    // keep the cached profile in step with sign-in / sign-out in this or another tab.
    // IMPORTANT: never call (or await) any supabase auth method inside this callback: supabase-js runs it while
    // holding its auth lock, so getSession() here DEADLOCKS (every page of a signed-in user would hang on load).
    // Defer the work with setTimeout instead.
    sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session) setTimeout(() => setMe(null), 0);
      else if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') setTimeout(() => refreshMe().catch(() => {}), 0);
    });
    try { await refreshMe(); } catch (_) { /* anonymous */ }
    return BNL;
  })();

  /* ---------- API ---------- */
  async function token() {
    if (!sb) await BNL.ready;
    const { data } = await sb.auth.getSession();
    return data?.session?.access_token || null;
  }

  // Public entry point: waits until the client is initialised. (Internal code that runs DURING initialisation,
  // such as refreshMe() inside BNL.ready, must call request() directly: awaiting BNL.ready from there would wait on itself.)
  async function api(method, path, payload) {
    await BNL.ready;
    return request(method, path, payload);
  }

  async function request(method, path, payload) {
    let url = '/api' + (path.startsWith('/') ? path : '/' + path);
    const init = { method, headers: { Accept: 'application/json' } };
    if (method === 'GET' || method === 'DELETE') {
      if (payload && typeof payload === 'object') {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(payload)) if (v !== undefined && v !== null && v !== '') qs.append(k, v);
        const s = qs.toString();
        if (s) url += (url.includes('?') ? '&' : '?') + s;
      }
    } else if (payload !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload);
    }
    const t = await token();
    if (t) init.headers.Authorization = 'Bearer ' + t;
    let res;
    const sentAt = Date.now();
    try { res = await fetch(url, init); }
    catch (e) { throw new ApiError(0, 'NETWORK', 'Network error: check your connection and try again'); }
    let body = null;
    try { body = await res.json(); } catch (_) { /* empty body */ }
    if (!res.ok) {
      const err = body && body.error ? body.error : {};
      throw new ApiError(res.status, err.code || 'HTTP_' + res.status, err.message || res.statusText, err.details);
    }
    if (body && body.server_time) BNL.clock.sync(body.server_time, Date.now() - sentAt);
    return body;
  }
  BNL.api = api;
  BNL.get = (path, params) => api('GET', path, params);
  BNL.post = (path, body) => api('POST', path, body ?? {});
  BNL.patch = (path, body) => api('PATCH', path, body ?? {});
  BNL.put = (path, body) => api('PUT', path, body ?? {});
  BNL.del = (path, params) => api('DELETE', path, params);

  /* ---------- auth ---------- */
  let me = null;
  const listeners = new Set();
  function setMe(profile) {
    const changed = JSON.stringify(me) !== JSON.stringify(profile);
    me = profile;
    if (changed) listeners.forEach((fn) => { try { fn(me); } catch (e) { console.error(e); } });
  }
  let meInflight = null; // concurrent callers (boot, auth events, signIn) share one /auth/me request
  function refreshMe() {
    if (meInflight) return meInflight;
    meInflight = (async () => {
      if (!(await token())) { setMe(null); return null; }
      try {
        const { profile } = await request('GET', '/auth/me');
        setMe(profile);
        return profile;
      } catch (e) {
        if (e.status === 401 || e.status === 403) { setMe(null); return null; }
        throw e;
      }
    })().finally(() => { meInflight = null; });
    return meInflight;
  }
  BNL.auth = {
    /** cached profile ({ id, name, email, role, seller, flex_handle, bidder_label }) or null */
    get me() { return me; },
    refreshMe,
    /** callback(profile|null) on sign-in, sign-out and profile refresh. Returns an unsubscribe function. */
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    hasRole: (...roles) => !!me && roles.includes(me.role),
    async signIn(email, password) {
      await BNL.ready;
      const { error } = await sb.auth.signInWithPassword({ email: String(email).trim(), password });
      if (error) throw new ApiError(400, 'INVALID_LOGIN', error.message === 'Invalid login credentials' ? 'Wrong email or password' : error.message);
      const profile = await refreshMe();
      if (!profile) throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account cannot sign in');
      return profile;
    },
    /** Creates a customer account (POST /api/auth/register) and signs in. */
    async register({ name, email, password }) {
      await api('POST', '/auth/register', { name, email, password });
      return BNL.auth.signIn(email, password);
    },
    async signOut() {
      await BNL.ready;
      await sb.auth.signOut();
      setMe(null);
    },
  };

  /* ---------- uploads ---------- */
  /** kind: 'product' | 'auction' | 'flex' | 'avatar'. Resolves to the public https URL to store in `images`. */
  BNL.upload = async function upload(file, kind) {
    if (!file) throw new ApiError(0, 'NO_FILE', 'Choose an image first');
    if (file.size > 5 * 1024 * 1024) throw new ApiError(422, 'VALIDATION', 'Images must be 5 MB or smaller');
    const slot = await api('POST', '/uploads/sign', { kind, content_type: file.type });
    const { error } = await sb.storage.from(slot.bucket).uploadToSignedUrl(slot.path, slot.token, file, { contentType: file.type });
    if (error) throw new ApiError(0, 'UPLOAD_FAILED', 'Upload failed: ' + error.message);
    return slot.public_url;
  };

  /* ---------- live auction updates ---------- */
  BNL.live = {
    /** Turn a raw Realtime `auction_lots` row into the fields the UI needs (numbers, min_next_bid, i_am_leading). */
    normalizeLot(row) {
      const n = (v) => (v === null || v === undefined ? null : Number(v));
      const current = n(row.current_bid);
      return {
        id: row.id,
        auction_id: row.auction_id,
        status: row.status,
        starting_bid: n(row.starting_bid),
        min_increment: n(row.min_increment),
        current_bid: current,
        bid_count: row.bid_count,
        min_next_bid: current === null ? n(row.starting_bid) : current + n(row.min_increment),
        reserve_met: !!row.reserve_met,
        ends_at: row.ends_at,
        current_bidder_label: row.current_bidder_label,
        // bidder ids are NOT in the browser-visible row (privacy); compare my stored pseudonym (profile.bidder_label)
        i_am_leading: !!(me && me.bidder_label && row.current_bidder_label && row.current_bidder_label === me.bidder_label),
      };
    },

    /**
     * Subscribe to live lot/bid changes for one auction.
     *   const sub = BNL.live.subscribe({
     *     auctionId, lotIds: [...],          // lotIds optional; enables onBid
     *     onLot: (lot) => ...,               // normalised lot (see normalizeLot), fires on every change
     *     onBid: (bid) => ...,               // { id, lot_id, amount, bidder_label, created_at }
     *     pollFn: () => BNL.get('/auctions/' + auctionId),   // used when Realtime is not connected, and as a slow safety net
     *     onPoll: (data) => ...,             // receives pollFn's result
     *     pollMs: 2000,                      // fallback interval while Realtime is down
     *   });  sub.close();  sub.mode // 'realtime' | 'polling'
     */
    subscribe(opts) {
      const { auctionId, lotIds, onLot, onBid, pollFn, onPoll, pollMs = 2000 } = opts;
      let closed = false, connected = false, fast = null, slow = null, channel = null;
      const out = { mode: 'polling', close() { closed = true; clearInterval(fast); clearInterval(slow); if (channel && sb) sb.removeChannel(channel); } };

      const poll = async () => {
        if (closed || !pollFn) return;
        try { const d = await pollFn(); if (!closed && onPoll) onPoll(d); } catch (_) { /* keep trying */ }
      };
      const startFast = () => { if (!fast && pollFn) { fast = setInterval(poll, pollMs); poll(); } };
      const stopFast = () => { clearInterval(fast); fast = null; };

      BNL.ready.then(() => {
        if (closed) return;
        try {
          channel = sb.channel('bnl-auction-' + auctionId + '-' + Math.random().toString(36).slice(2, 7))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'auction_lots', filter: 'auction_id=eq.' + auctionId },
              (p) => { if (p.new && p.new.id && onLot) onLot(BNL.live.normalizeLot(p.new)); });
          if (onBid && lotIds && lotIds.length) {
            channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'bids', filter: 'lot_id=in.(' + lotIds.join(',') + ')' },
              (p) => { if (p.new && onBid) onBid({ id: p.new.id, lot_id: p.new.lot_id, amount: Number(p.new.amount), bidder_label: p.new.bidder_label, created_at: p.new.created_at }); });
          }
          channel.subscribe((status) => {
            if (closed) return;
            if (status === 'SUBSCRIBED') { connected = true; out.mode = 'realtime'; stopFast(); }
            else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') { connected = false; out.mode = 'polling'; startFast(); }
          });
        } catch (e) { startFast(); }
      });
      // if Realtime has not connected within 4s, fall back to fast polling
      setTimeout(() => { if (!closed && !connected) startFast(); }, 4000);
      // slow safety net: even when Realtime is up, re-sync every 15s (covers missed events and clock drift)
      if (pollFn) slow = setInterval(poll, 15000);
      return out;
    },
  };
})();
