// Supabase clients.
//   admin()  -> service-role client (SUPABASE_SECRET_KEY). Bypasses RLS. SERVER ONLY.
//               This is what every route uses; role checks happen in Express middleware.
// Created lazily so /api/health and /api/config work even before the key is configured.
import { createClient } from '@supabase/supabase-js';
import { config, requireServerEnv } from './config.js';
import { HttpError } from './errors.js';

// Transient network failures between this server and Supabase (connection resets on reused sockets, local port
// exhaustion under heavy parallel load, DNS blips) used to surface as 500s. Retry them a couple of times:
//  - GET/HEAD (reads) on any transient error: always safe;
//  - writes ONLY when the request provably never left this machine (so a payment/checkout can never run twice).
const TRANSIENT = new Set(['ECONNRESET', 'EADDRNOTAVAIL', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);
const NEVER_SENT = new Set(['EADDRNOTAVAIL', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT']);

async function retryingFetch(input, init) {
  const method = String(init?.method || input?.method || 'GET').toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(input, init);
    } catch (err) {
      const code = err?.cause?.code || err?.code;
      if (attempt >= 2 || !TRANSIENT.has(code) || !(isRead || NEVER_SENT.has(code))) throw err;
      await new Promise((r) => setTimeout(r, 120 * (attempt + 1) + Math.random() * 120));
    }
  }
}

let _admin = null;

export function admin() {
  if (_admin) return _admin;
  const missing = requireServerEnv();
  if (missing.length) {
    throw new HttpError(500, 'SERVER_MISCONFIGURED', `Server is missing environment variable(s): ${missing.join(', ')}`);
  }
  _admin = createClient(config.supabaseUrl, config.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { 'x-client-info': 'bootnloot-api' }, fetch: retryingFetch },
  });
  return _admin;
}
