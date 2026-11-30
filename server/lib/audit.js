// Append to audit_log (service role only table). Best effort: a logging failure never fails the request.
//   await audit(req, 'product.approve', 'product', productId, { reason });
import { admin } from './supabase.js';

export async function audit(req, action, entity, entityId, meta = {}) {
  try {
    await admin().from('audit_log').insert({
      actor_id: req.user?.id ?? null,
      action,
      entity,
      entity_id: entityId == null ? null : String(entityId),
      meta,
    });
  } catch (e) {
    console.error('[audit] failed to write', action, e?.message);
  }
}
