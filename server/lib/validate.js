// Input validation with zod (v4). Use parse() inside handlers:
//
//   const body = parse(z.object({ amount: money, message: text(500).optional() }), req.body);
//   const q    = parse(pageQuery.extend({ category: z.string().optional() }), req.query);
//
// Failures throw 422 { error: { code: 'VALIDATION', details: [{ path, message }] } }.
//
// IDs: use `id` (z.guid()), NOT z.uuid(). Seeded demo ids are deterministic md5 UUIDs without RFC version
// bits, which zod v4's strict z.uuid() would reject.
import { z } from 'zod';
import { config } from './config.js';
import { invalid } from './errors.js';

export { z };

export const id = z.guid();

/** INR amount: positive, at most 2 decimals, below 10 crore-crore guard. Accepts "2500" or 2500. */
export const money = z.coerce.number().positive().max(9_999_999_999)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'At most 2 decimal places');

export const text = (max = 1000) => z.string().trim().max(max);
export const nonEmptyText = (max = 1000) => z.string().trim().min(1).max(max);

/** Query-string helper: '' (empty) behaves like "not provided". */
export const optional = (schema) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(24),
});

/**
 * One image reference. Allowed: a URL in OUR Supabase Storage public bucket (what BNL.upload returns), an Unsplash
 * URL (the storefront already uses Unsplash photos), a site-relative path like "assets/wear/p1.png" (no ".."),
 * or a bare Unsplash photo id. Anything else (other hosts, javascript:, data:) is rejected so sellers cannot
 * hotlink third-party tracking pixels or inject odd URLs.
 */
export const imageRef = z.string().trim().min(1).max(600).refine((s) => {
  if (/^https:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { return false; }
    // The URL must already be in its normalised form: this rejects dot segments (/../), whitespace, CR/LF, backslashes,
    // odd casing and every other spelling the browser would "fix" into a different address.
    if (u.href !== s) return false;
    if (u.username || u.password || u.hash) return false;
    if (/%(?:[01][0-9a-f]|7f|2e|2f|5c)/i.test(u.pathname + u.search)) return false; // encoded control chars, dots, slashes
    const own = config.supabaseUrl ? new URL(config.supabaseUrl).origin : null;
    if (own && u.origin === own) return u.pathname.startsWith('/storage/v1/object/public/');
    return u.origin === 'https://images.unsplash.com';
  }
  return /^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(s) && !s.includes('..');
}, 'Use an image uploaded through the site, an Unsplash URL, or a site-relative path');
export const images = (max = 8) => z.array(imageRef).max(max).default([]);

// Postgres cannot store NUL (\u0000) and PostgREST rejects lone UTF-16 surrogates: both used to surface as 500s.
// Reject them in ANY string of the input (body, query, params) with a clean 422 before it reaches the database.
const BAD_TEXT = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function findBadText(v, path = '', depth = 0) {
  if (typeof v === 'string') return BAD_TEXT.test(v) ? path : null;
  if (depth > 6 || v === null || typeof v !== 'object') return null;
  for (const [k, x] of Object.entries(v)) {
    const hit = findBadText(x, path ? `${path}.${k}` : k, depth + 1);
    if (hit !== null) return hit;
  }
  return null;
}

export function parse(schema, data) {
  const bad = findBadText(data);
  if (bad !== null) throw invalid('Invalid input', [{ path: bad, message: 'Contains characters that are not allowed' }]);
  const r = schema.safeParse(data);
  if (!r.success) {
    throw invalid('Invalid input', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}
