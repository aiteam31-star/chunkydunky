// Database access helpers shared by every route.
//
//   const row = must(await admin().from('products').select('*').eq('id', id).single());
//   const out = await rpc('place_bid', { p_user: req.user.id, p_lot: id, p_amount: amount });
//
// Both turn Postgres / PostgREST errors into HttpError so the Express error handler answers
// with the right HTTP status and { error: { code, message, details } }.
import { admin } from './supabase.js';
import { HttpError, CODE_STATUS, CODE_MESSAGE } from './errors.js';

export function fromPgError(error) {
  if (error instanceof HttpError) return error;
  const code = error?.code;
  const msg = error?.message ?? '';

  // Business-rule failures raised by the SQL functions: RAISE EXCEPTION '<CODE>' USING ERRCODE='P0001', DETAIL='<json>'
  if (code === 'P0001') {
    let details;
    try { details = error.details ? JSON.parse(error.details) : undefined; } catch { details = undefined; }
    return new HttpError(CODE_STATUS[msg] ?? 409, msg, CODE_MESSAGE[msg] ?? msg, details);
  }
  if (code === '23505') return new HttpError(409, 'CONFLICT', 'That already exists');
  if (code === '23503') return new HttpError(409, 'CONFLICT', 'A related record is missing or still in use');
  if (code === '23514' || code === '23502') return new HttpError(422, 'VALIDATION', 'Invalid value', { reason: msg });
  if (code === '22P02' || code === '22007' || code === '22003') return new HttpError(400, 'BAD_REQUEST', 'Malformed value');
  if (code === '22021' || code === '22P05' || code === '54000') return new HttpError(422, 'VALIDATION', 'Text contains characters that are not allowed');
  if (code === 'PGRST116') return new HttpError(404, 'NOT_FOUND', 'Not found'); // .single() matched no row
  // Supabase's edge firewall (Cloudflare) answers some SQL-looking text in a filter value with an HTML 403 page.
  // That is the user's input being blocked, not a database failure.
  if (typeof msg === 'string' && /<!doctype html|<html|cloudflare|attention required/i.test(msg)) {
    return new HttpError(422, 'VALIDATION', 'That text contains characters that are not allowed', [{ path: 'q', message: 'blocked characters' }]);
  }
  console.error('[db] error', code, String(msg).slice(0, 300), error?.details || '', error?.hint || '');
  return new HttpError(500, 'DB_ERROR', 'Database error');
}

/** Unwrap a supabase-js result: returns `data` or throws an HttpError. For `count: 'exact'` queries use mustWithCount. */
export function must(res) {
  if (res.error) throw fromPgError(res.error);
  return res.data;
}

/** Like must(), but returns { data, count } for queries made with { count: 'exact' }. */
export function mustWithCount(res) {
  if (res.error) throw fromPgError(res.error);
  return { data: res.data, count: res.count ?? 0 };
}

/** Call a SQL function (service role). Business-rule errors become HttpError with the code from the function. */
export async function rpc(name, args = {}) {
  return must(await admin().rpc(name, args));
}
