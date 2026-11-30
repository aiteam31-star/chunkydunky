// OWNER: manager. POST /api/uploads/sign
//
// Images go browser -> Supabase Storage DIRECTLY using a one-time signed upload URL minted here (Vercel
// functions have a 4.5 MB body limit, and this keeps the secret key on the server).
//
//   1. POST /api/uploads/sign { kind, content_type }  -> { bucket, path, token, upload_url, public_url }
//   2. browser: supabase.storage.from(bucket).uploadToSignedUrl(path, token, file)   (BNL.upload() does both steps)
//   3. save `public_url` in the product / lot / flex item `images` array
//
// Bucket `images` is public-read, 5 MB limit, jpeg/png/webp/gif/avif only (enforced by Storage itself).
import crypto from 'node:crypto';
import { Router } from 'express';
import { admin } from '../lib/supabase.js';
import { config } from '../lib/config.js';
import { requireAuth } from '../lib/auth.js';
import { HttpError, forbidden } from '../lib/errors.js';
import { parse, z } from '../lib/validate.js';
import { rateLimit } from '../lib/ratelimit.js';

const router = Router();
const BUCKET = 'images';
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

router.post('/uploads/sign', requireAuth, rateLimit({ name: 'upload', windowMs: 3_600_000, max: 120 }), async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['product', 'auction', 'flex', 'avatar']), content_type: z.string().trim().toLowerCase() }), req.body);
  const ext = EXT[b.content_type];
  if (!ext) throw new HttpError(422, 'VALIDATION', 'Only JPEG, PNG, WebP, GIF or AVIF images are allowed', [{ path: 'content_type', message: 'unsupported type' }]);

  const u = req.user;
  const isApprovedSeller = u.role === 'seller' && u.seller?.status === 'approved';
  if (b.kind === 'product' && !(isApprovedSeller || u.role === 'admin')) throw forbidden('Only sellers can upload product images');
  if (b.kind === 'auction' && u.role !== 'admin') throw forbidden('Only admins can upload auction images');

  const path = `${b.kind}/${u.id}/${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  const { data, error } = await admin().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error) {
    console.error('[uploads] signed url failed', error.message);
    throw new HttpError(500, 'UPLOAD_UNAVAILABLE', 'Could not start the upload');
  }
  res.json({
    bucket: BUCKET,
    path: data.path ?? path,
    token: data.token,
    upload_url: data.signedUrl,
    public_url: `${config.supabaseUrl}/storage/v1/object/public/${BUCKET}/${data.path ?? path}`,
  });
});

export default router;
