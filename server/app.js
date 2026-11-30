// The Express application. Used by BOTH:
//   - api/index.js      -> exported as the Vercel serverless function
//   - server/dev.js     -> `npm run dev` (adds static file serving and app.listen)
// FROZEN (manager-owned): workers add routes in server/routes/<their file>.js, never here.
import express from 'express';
import { attachUser } from './lib/auth.js';
import { errorHandler } from './lib/errors.js';

import meta from './routes/meta.js';
import auth from './routes/auth.js';
import uploads from './routes/uploads.js';
import products from './routes/products.js';
import cart from './routes/cart.js';
import orders from './routes/orders.js';
import offers from './routes/offers.js';
import seller from './routes/seller.js';
import admin from './routes/admin.js';
import auctions from './routes/auctions.js';
import adminAuctions from './routes/admin-auctions.js';
import flex from './routes/flex.js';
import adminFlex from './routes/admin-flex.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind Vercel's proxy: correct client IP for rate limiting

app.use('/api', (_req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  next();
});
app.use('/api', express.json({ limit: '200kb' }));
app.use('/api', attachUser); // sets req.user (or null); routes enforce access with requireAuth / requireRole / requireSeller / requireAdmin

for (const router of [meta, auth, uploads, products, cart, orders, offers, seller, admin, auctions, adminAuctions, flex, adminFlex]) {
  app.use('/api', router);
}

app.use('/api', (req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `No such endpoint: ${req.method} ${req.originalUrl.split('?')[0]}` } });
});
app.use(errorHandler);

export default app;
