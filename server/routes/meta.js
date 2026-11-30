// OWNER: manager. GET /api/health, GET /api/config
import { Router } from 'express';
import { config, requireServerEnv } from '../lib/config.js';

const router = Router();

router.get('/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString(), configured: requireServerEnv().length === 0 });
});

// PUBLIC values only. The secret key is never exposed. The publishable key is designed for browsers
// (it can only do what Row Level Security allows: read the public catalogue / live auction rows).
router.get('/config', (_req, res) => {
  res.json({
    supabase_url: config.supabaseUrl,
    supabase_publishable_key: config.publishableKey,
    currency: 'INR',
    platform_fee_pct: config.platformFeePct,
    deal_hours: config.dealHours,
    min_offer_pct: config.minOfferPct,
    flex_customers_enabled: config.flexCustomersEnabled,
  });
});

export default router;
