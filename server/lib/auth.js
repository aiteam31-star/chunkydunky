// Authentication + role checks.
//
// The browser signs in with Supabase Auth (email + password) and sends the access token as
//     Authorization: Bearer <jwt>
// attachUser (mounted once for all /api routes) verifies the JWT locally against the project's
// public JWKS (ES256, no secret needed), then loads the role from `profiles`. The role is ALWAYS
// read from the database, never from the token, so suspending/demoting a user takes effect at once.
//
// Use in routes:
//   router.get('/x', requireAuth, handler)        any signed-in, active user
//   router.get('/x', requireShopper, handler)     signed in and not admin (customers AND sellers may shop)
//   router.get('/x', requireSeller, handler)      role 'seller' AND seller record approved
//   router.get('/x', requireAdmin, handler)       role 'admin'
//   req.user -> { id, email, name, role, status, created_at, seller|null }   (null when anonymous)
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from './config.js';
import { admin } from './supabase.js';
import { fromPgError } from './rpc.js';
import { HttpError, forbidden, unauthorized } from './errors.js';

let jwks;
const getJwks = () => (jwks ??= createRemoteJWKSet(new URL(`${config.supabaseUrl}/auth/v1/.well-known/jwks.json`), { cooldownDuration: 30_000 }));

/** Returns { id, email } for a valid Supabase access token, else null. */
async function verifyToken(token) {
  try {
    const { payload } = await jwtVerify(token, getJwks(), { issuer: `${config.supabaseUrl}/auth/v1`, audience: 'authenticated' });
    if (payload.sub) return { id: String(payload.sub), email: payload.email ? String(payload.email) : '' };
  } catch (e) {
    if (e?.code === 'ERR_JWT_EXPIRED') return null;
    // unknown key id, JWKS unreachable, or a legacy HS256 project: let the Auth server decide below
  }
  const { data, error } = await admin().auth.getUser(token);
  if (error || !data?.user) return null;
  return { id: data.user.id, email: data.user.email ?? '' };
}

const PROFILE_SELECT =
  'id, name, email, role, status, created_at, bidder_label, seller:sellers(user_id, slug, store_name, city, bio, initials, since, rating, reviews_count, verified, status)';

async function loadUser(id, email) {
  const db = admin();
  let res = await db.from('profiles').select(PROFILE_SELECT).eq('id', id).maybeSingle();
  if (res.error) throw fromPgError(res.error);
  if (!res.data) {
    // Auth user without a profile (should not happen: a DB trigger creates it). Create a customer profile.
    await db.from('profiles').upsert({ id, email, name: (email || 'user').split('@')[0], role: 'customer' }, { onConflict: 'id', ignoreDuplicates: true });
    res = await db.from('profiles').select(PROFILE_SELECT).eq('id', id).maybeSingle();
    if (res.error || !res.data) throw unauthorized();
  }
  const p = res.data;
  const seller = Array.isArray(p.seller) ? (p.seller[0] ?? null) : (p.seller ?? null);
  return { id: p.id, email: p.email, name: p.name, role: p.role, status: p.status, created_at: p.created_at, bidder_label: p.bidder_label, seller };
}

/** Global middleware: sets req.user (or null). Never rejects; use requireAuth / requireRole to enforce. */
export async function attachUser(req, _res, next) {
  req.user = null;
  const header = req.headers.authorization;
  if (!header || !/^Bearer\s+\S+/i.test(header)) return next();
  const who = await verifyToken(header.replace(/^Bearer\s+/i, '').trim());
  if (!who) { req.authFailed = true; return next(); }
  const user = await loadUser(who.id, who.email);
  if (user.status === 'suspended') {
    // A suspended account is ANONYMOUS for the whole request: public routes personalise nothing (no liked_by_me, has_pass,
    // private items, ...). Anything that needs a signed-in user still answers 403 ACCOUNT_SUSPENDED (see requireAuth).
    req.suspendedUser = true;
    return next();
  }
  req.user = user;
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user && req.suspendedUser) throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended');
  if (!req.user) throw unauthorized(req.authFailed ? 'Your session expired, please sign in again' : 'Sign in required');
  if (req.user.status === 'suspended') throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended');
  next();
}

export const requireRole = (...roles) => (req, res, next) => {
  requireAuth(req, res, () => {});
  if (!roles.includes(req.user.role)) throw forbidden();
  next();
};

export const requireAdmin = requireRole('admin');

/** Seller dashboard access: role 'seller' AND the seller record is approved. */
export function requireSeller(req, res, next) {
  requireAuth(req, res, () => {});
  if (req.user.role !== 'seller' || req.user.seller?.status !== 'approved') throw forbidden('An approved seller account is required');
  next();
}

/** Buying / negotiating / bidding: any signed-in non-admin (customers and sellers can both shop). */
export function requireShopper(req, res, next) {
  requireAuth(req, res, () => {});
  if (req.user.role === 'admin') throw forbidden('Admin accounts cannot buy, negotiate or bid');
  next();
}
