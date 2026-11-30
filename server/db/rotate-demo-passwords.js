// Changes the password of the five demo logins. Run this BEFORE you make the site public:
// the default demo password is written in the README and in server/db/seed.sql.
//   npm run rotate-demo-passwords -- 'a-long-new-password'
// (or set DEMO_NEW_PASSWORD in the environment). The new password is never printed.
import { admin } from '../lib/supabase.js';

const EMAILS = ['admin', 'seller1', 'seller2', 'customer1', 'customer2'].map((n) => `${n}@bootnloot.demo`);
const password = process.argv[2] || process.env.DEMO_NEW_PASSWORD || '';
if (password.length < 12) {
  console.error('Pass a new password of at least 12 characters:\n  npm run rotate-demo-passwords -- "your-new-password"');
  process.exit(1);
}

const db = admin();
let failed = 0;
for (const email of EMAILS) {
  const { data, error } = await db.from('profiles').select('id').eq('email', email).maybeSingle();
  if (error || !data) { console.log(`- ${email}: not found, skipped`); continue; }
  const res = await db.auth.admin.updateUserById(data.id, { password });
  if (res.error) { failed++; console.log(`- ${email}: FAILED (${res.error.message})`); } else console.log(`- ${email}: password changed`);
}
process.exit(failed ? 1 : 0);
