// Central configuration. All secrets come from environment variables
// (.env locally via `node --env-file=.env`, Vercel project settings when deployed).
// NEVER log or return the secret key; NEVER import this file from browser code.

const env = process.env;

export const config = {
  supabaseUrl: (env.SUPABASE_URL || '').replace(/\/+$/, ''),
  publishableKey: env.SUPABASE_PUBLISHABLE_KEY || '',
  secretKey: env.SUPABASE_SECRET_KEY || '',

  // Business rules (see docs/API_CONTRACT.md "Business rules")
  platformFeePct: Number(env.PLATFORM_FEE_PCT ?? 10), // commission taken from seller earnings
  dealHours: 48,                                       // accepted-offer price lock (enforced in SQL)
  minOfferPct: 20,                                     // lowest allowed offer as % of list price (enforced in SQL)
  flexCustomersEnabled: (env.FLEX_CUSTOMERS_ENABLED ?? 'true') !== 'false', // customers may have Flex Wall profiles

  isProd: env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production',
};

export function requireServerEnv() {
  const missing = [];
  if (!config.supabaseUrl) missing.push('SUPABASE_URL');
  if (!config.secretKey) missing.push('SUPABASE_SECRET_KEY');
  return missing;
}
