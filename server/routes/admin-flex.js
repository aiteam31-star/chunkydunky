// OWNER: Worker D (flex wall). Spec: docs/API_CONTRACT.md section 4.11. Every route is admin-only; every change is audited.
//
//   GET   /api/admin/flex/items               moderation list (all items incl. private + removed)  ?status ?q ?page
//   PATCH /api/admin/flex/items/:id           { status: 'active' | 'removed' }
//   GET   /api/admin/flex/profiles            ?q ?page
//   PATCH /api/admin/flex/profiles/:userId    { is_public }   (hide / show a whole wall)
//   GET   /api/admin/flex/quotes              recent quotes ?page
//
// Shapers (FlexItem / FlexProfile) and the safe search helpers are shared with flex.js.
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must } from '../lib/rpc.js';
import { requireAdmin } from '../lib/auth.js';
import { notFound } from '../lib/errors.js';
import { parse, z, id, optional } from '../lib/validate.js';
import { listResponse } from '../lib/shape.js';
import { audit } from '../lib/audit.js';
import {
  ADMIN_ITEM_SELECT, ADMIN_PROFILE_SELECT, shapeItems, shapeProfiles, loadItems,
  pageParams, pageOf, cleanSearch, likePattern, dq, searchQuery, mustSearch,
} from './flex.js';

const router = Router();

/** Ids of users whose account name or email, or whose wall handle, contains `needle` (for the moderation search boxes). */
async function userIdsMatching(needle) {
  const db = admin();
  const pat = likePattern(needle);
  const [byAccount, byHandle] = await Promise.all([
    db.from('profiles').select('id').or(`name.ilike.${dq(pat)},email.ilike.${dq(pat)}`).limit(100).then(mustSearch),
    db.from('flex_profiles').select('user_id').ilike('handle', pat).limit(100).then(mustSearch),
  ]);
  return [...new Set([...byAccount.map((r) => r.id), ...byHandle.map((r) => r.user_id)])];
}

// ====================================================================== items
router.get('/admin/flex/items', requireAdmin, async (req, res) => {
  const q = parse(z.object({ status: optional(z.enum(['active', 'removed'])), q: searchQuery }), req.query);
  const pg = pageParams(req.query);
  const needle = cleanSearch(q.q);

  let query = admin().from('flex_items').select(ADMIN_ITEM_SELECT, { count: 'exact' })
    .order('created_at', { ascending: false }).order('id');
  if (q.status) query = query.eq('status', q.status);
  if (needle) {
    const pat = likePattern(needle);
    const owners = await userIdsMatching(needle);
    const parts = [`title.ilike.${dq(pat)}`, `brand.ilike.${dq(pat)}`];
    if (owners.length) parts.push(`owner_id.in.(${owners.join(',')})`); // ids come from the DB (uuids), not from the request
    query = query.or(parts.join(','));
  }
  const { rows, total } = await pageOf(query, pg);
  res.json(listResponse(await shapeItems(rows, req.user, { asAdmin: true }), total, pg));
});

router.patch('/admin/flex/items/:id', requireAdmin, async (req, res) => {
  const itemId = parse(id, req.params.id);
  const b = parse(z.object({ status: z.enum(['active', 'removed']) }), req.body);
  const db = admin();
  const cur = must(await db.from('flex_items').select('id, owner_id, title, status').eq('id', itemId).maybeSingle());
  if (!cur) throw notFound('Item not found');
  if (cur.status !== b.status) {
    must(await db.from('flex_items').update({ status: b.status }).eq('id', itemId));
    await audit(req, b.status === 'removed' ? 'flex.item.remove' : 'flex.item.restore', 'flex_item', itemId, {
      title: cur.title, owner_id: cur.owner_id, from: cur.status, to: b.status,
    });
  }
  const [item] = await loadItems([itemId], req.user, { asAdmin: true });
  res.json({ item });
});

// ====================================================================== profiles
router.get('/admin/flex/profiles', requireAdmin, async (req, res) => {
  const q = parse(z.object({ q: searchQuery }), req.query);
  const pg = pageParams(req.query);
  const needle = cleanSearch(q.q);

  let query = admin().from('flex_profiles').select(ADMIN_PROFILE_SELECT, { count: 'exact' })
    .order('created_at', { ascending: false }).order('user_id');
  if (needle) {
    const pat = likePattern(needle);
    const owners = await userIdsMatching(needle);
    const parts = [`handle.ilike.${dq(pat)}`, `headline.ilike.${dq(pat)}`, `city.ilike.${dq(pat)}`];
    if (owners.length) parts.push(`user_id.in.(${owners.join(',')})`);
    query = query.or(parts.join(','));
  }
  const { rows, total } = await pageOf(query, pg);
  res.json(listResponse(await shapeProfiles(rows, req.user, { asAdmin: true }), total, pg));
});

router.patch('/admin/flex/profiles/:userId', requireAdmin, async (req, res) => {
  const userId = parse(id, req.params.userId);
  const b = parse(z.object({ is_public: z.boolean() }), req.body);
  const db = admin();
  const cur = must(await db.from('flex_profiles').select('user_id, handle, is_public, hidden_by_admin').eq('user_id', userId).maybeSingle());
  if (!cur) throw notFound('Profile not found');
  // Hiding sets the moderators' sticky flag (a DB trigger then keeps is_public false whatever the owner sends);
  // showing clears the flag and makes the wall public again.
  const hide = !b.is_public;
  if (cur.hidden_by_admin !== hide || (b.is_public && !cur.is_public)) {
    must(await db.from('flex_profiles').update({ hidden_by_admin: hide, is_public: b.is_public }).eq('user_id', userId));
    await audit(req, b.is_public ? 'flex.profile.show' : 'flex.profile.hide', 'flex_profile', userId, { handle: cur.handle, from: cur.is_public, to: b.is_public });
  }
  const row = must(await db.from('flex_profiles').select(ADMIN_PROFILE_SELECT).eq('user_id', userId).single());
  const [profile] = await shapeProfiles([row], req.user, { asAdmin: true });
  res.json({ profile });
});

// ====================================================================== quotes
router.get('/admin/flex/quotes', requireAdmin, async (req, res) => {
  const pg = pageParams(req.query);
  const { rows, total } = await pageOf(admin().from('flex_quotes').select(
    'id, amount, message, status, thread_id, created_at, ' +
    'item:flex_items!item_id(title, owner_id, owner:profiles!owner_id(id, name)), buyer:profiles!buyer_id(id, name)',
    { count: 'exact' },
  ).order('created_at', { ascending: false }).order('id'), pg);

  const items = rows.map((r) => {
    const item = Array.isArray(r.item) ? r.item[0] : r.item;
    const owner = Array.isArray(item?.owner) ? item.owner[0] : item?.owner;
    const buyer = Array.isArray(r.buyer) ? r.buyer[0] : r.buyer;
    return {
      id: r.id,
      item_title: item?.title ?? '',
      amount: Number(r.amount),
      message: r.message,
      status: r.status,
      buyer: { id: buyer?.id ?? null, name: buyer?.name ?? '' },
      owner: { id: owner?.id ?? item?.owner_id ?? null, name: owner?.name ?? '' },
      thread_id: r.thread_id,
      created_at: r.created_at,
    };
  });
  res.json(listResponse(items, total, pg));
});

export default router;
