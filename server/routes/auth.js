// OWNER: manager.
//   POST  /api/auth/register   create a customer account (email auto-confirmed; no email service in this version)
//   GET   /api/auth/me         current profile (+ seller record, flex handle, bidder label)
//   PATCH /api/auth/me         update display name
//   POST  /api/seller/apply    a customer applies to become a seller (admin approves later)
//
// Sign-in itself (email + password) happens in the browser against Supabase Auth; this API only verifies
// the resulting JWT. Passwords are never seen or stored by this API except in register(), where they are
// passed straight to Supabase Auth.
import crypto from 'node:crypto';
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { requireAuth } from '../lib/auth.js';
import { HttpError, conflict } from '../lib/errors.js';
import { must } from '../lib/rpc.js';
import { parse, z, nonEmptyText, text } from '../lib/validate.js';
import { rateLimit } from '../lib/ratelimit.js';
import { toSeller } from '../lib/shape.js';
import { audit } from '../lib/audit.js';

const router = Router();

const registerSchema = z.object({
  name: nonEmptyText(80),
  email: z.string().trim().toLowerCase().max(200).pipe(z.email()),
  password: z.string().min(8, 'Use at least 8 characters').max(72, 'Use at most 72 characters'),
});

router.post('/auth/register', rateLimit({ name: 'register', windowMs: 3_600_000, max: 20, key: (r) => r.ip }), async (req, res) => {
  const b = parse(registerSchema, req.body);
  const { data, error } = await admin().auth.admin.createUser({
    email: b.email,
    password: b.password,
    email_confirm: true,
    user_metadata: { name: b.name },
  });
  if (error) {
    if (error.code === 'email_exists' || error.status === 422 || /already/i.test(error.message)) {
      throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    console.error('[auth] createUser failed', error.code, error.message);
    throw new HttpError(500, 'REGISTER_FAILED', 'Could not create the account');
  }
  res.status(201).json({ user: { id: data.user.id, email: data.user.email, name: b.name, role: 'customer' } });
});


async function profileResponse(user) {
  const { data: flex } = await admin().from('flex_profiles').select('handle').eq('user_id', user.id).maybeSingle();
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    created_at: user.created_at,
    seller: user.seller ? toSeller(user.seller, { priv: true }) : null,
    flex_handle: flex?.handle ?? null,
    bidder_label: user.bidder_label,
  };
}

router.get('/auth/me', requireAuth, async (req, res) => {
  res.json({ profile: await profileResponse(req.user) });
});

router.patch('/auth/me', requireAuth, async (req, res) => {
  const b = parse(z.object({ name: nonEmptyText(80) }), req.body);
  must(await admin().from('profiles').update({ name: b.name }).eq('id', req.user.id));
  res.json({ profile: await profileResponse({ ...req.user, name: b.name }) });
});

const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'store';

router.post('/seller/apply', requireAuth, async (req, res) => {
  if (req.user.role !== 'customer') throw new HttpError(403, 'FORBIDDEN', 'Only customer accounts can apply to sell');
  if (req.user.seller) throw conflict('SELLER_EXISTS', 'You have already applied to sell on Chunky Dunky');
  const b = parse(z.object({ store_name: nonEmptyText(60).min(2), city: text(60).default(''), bio: text(500).default('') }), req.body);
  const initials = b.store_name.split(/\s+/).map((w) => [...w][0] ?? '').join('').slice(0, 2).toUpperCase();

  let row = null;
  const base = slugify(b.store_name);
  for (let attempt = 0; attempt < 4 && !row; attempt++) {
    const slug = attempt === 0 ? base : `${base.slice(0, 31)}-${crypto.randomBytes(2).toString('hex')}`;
    const { data, error } = await admin().from('sellers').insert({
      user_id: req.user.id, slug, store_name: b.store_name, city: b.city, bio: b.bio, initials, since: new Date().getFullYear(), status: 'pending',
    }).select('user_id, slug, store_name, city, bio, initials, since, rating, reviews_count, verified, status').single();
    if (!error) row = data;
    else if (error.code !== '23505') must({ error });
    else if (/user_id|pkey/i.test(error.message)) throw conflict('SELLER_EXISTS', 'You have already applied to sell on Chunky Dunky');
  }
  if (!row) throw conflict('CONFLICT', 'Could not reserve a store address, please try another store name');
  await audit(req, 'seller.apply', 'seller', req.user.id, { store_name: b.store_name });
  res.status(201).json({ seller: toSeller(row, { priv: true }) });
});

export default router;
