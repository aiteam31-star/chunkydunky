// OWNER: Worker A (catalogue, cart, orders)
// My orders (docs/API_CONTRACT.md section 4.4), all `shop` (signed in, not admin):
//   GET /api/orders?page      newest first
//   GET /api/orders/:id       404 unless the order is mine
//
// Also exports shapeOrders() / loadOrders() so checkout (cart.js) and any route that returns an Order
// (e.g. POST /api/offers/:id/pay) shape it identically.
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { must } from '../lib/rpc.js';
import { requireShopper } from '../lib/auth.js';
import { notFound } from '../lib/errors.js';
import { parse, z, id } from '../lib/validate.js';
import { paging, listResponse, shapeOrders, loadOrder, ORDER_SELECT } from '../lib/shape.js';
import { pagedRows } from './products.js';

const router = Router();

// The Order shaper lives in lib/shape.js and is shared with checkout, /offers/:id/pay and /admin/orders.
export { shapeOrders, loadOrder, ORDER_SELECT } from '../lib/shape.js';

const listQuery = z.object({
  page: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(10_000).default(1)),
  page_size: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(100).default(24)),
});

router.get('/orders', requireShopper, async (req, res) => {
  const pg = paging(parse(listQuery, req.query));
  const build = (columns, opts) => admin().from('orders').select(columns, opts)
    .eq('user_id', req.user.id) // ownership always comes from the token
    .order('created_at', { ascending: false }).order('id', { ascending: false });
  const { rows, total } = await pagedRows(build, ORDER_SELECT, pg);
  res.json(listResponse(await shapeOrders(rows), total, pg));
});

router.get('/orders/:id', requireShopper, async (req, res) => {
  const order = await loadOrder(parse(id, req.params.id), req.user.id);
  if (!order) throw notFound('Order not found');
  res.json({ order });
});

export default router;
