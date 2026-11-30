// Vercel serverless entry. vercel.json rewrites every /api/* request to this function, and Express sees the
// original URL, so the routers in server/routes/*.js (mounted under /api) handle it.
import app from '../server/app.js';

export default app;
