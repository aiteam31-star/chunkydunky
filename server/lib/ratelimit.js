// Best-effort in-memory rate limiter (per server instance). On serverless every instance has its own
// counters, so this slows casual abuse but is NOT a hard guarantee; add Vercel Firewall rules for that.
import { HttpError } from './errors.js';

const buckets = new Map();

export function rateLimit({ name = 'default', windowMs = 60_000, max = 30, key } = {}) {
  return (req, res, next) => {
    const who = key ? key(req) : (req.user?.id || req.ip || 'anon');
    const k = `${name}:${who}`;
    const now = Date.now();
    let b = buckets.get(k);
    if (!b || b.reset <= now) {
      b = { n: 0, reset: now + windowMs };
      buckets.set(k, b);
      if (buckets.size > 5000) for (const [kk, v] of buckets) if (v.reset <= now) buckets.delete(kk);
    }
    b.n += 1;
    if (b.n > max) {
      res.set('Retry-After', String(Math.ceil((b.reset - now) / 1000)));
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests, please slow down');
    }
    next();
  };
}
