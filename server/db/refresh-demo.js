// Re-creates the 5 upcoming consecutive demo auctions (Coming Sunday first, then 4 upcoming drops,
// each open 11:00 AM - 1:00 PM IST). Safe to run any time: skips auctions that are still upcoming (>1h away).
//   npm run refresh-demo
import crypto from 'node:crypto';
import { admin } from '../lib/supabase.js';

const uid = (key) => {
  const h = crypto.createHash('md5').update('bootnloot:' + key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};
const pad2 = (n) => String(n).padStart(2, '0');

function upcomingWindows(nowMs) {
  const fixedDates = ['2026-12-06', '2026-12-13', '2026-12-15', '2026-12-20', '2026-12-30']
    .map((ds) => ({ ds, start: Date.parse(`${ds}T11:00:00+05:30`), end: Date.parse(`${ds}T13:00:00+05:30`) }))
    .filter((d) => d.start > nowMs + 3_600_000);
  const dates = [...fixedDates];
  let cursor = new Date(nowMs);
  const addDays = cursor.getDay() === 0 ? 7 : 7 - cursor.getDay();
  cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + addDays);
  while (dates.length < 5) {
    const ds = `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}-${pad2(cursor.getDate())}`;
    const start = Date.parse(`${ds}T11:00:00+05:30`);
    const end = Date.parse(`${ds}T13:00:00+05:30`);
    if (start > nowMs + 3_600_000 && !dates.some((x) => x.ds === ds)) dates.push({ ds, start, end });
    cursor.setDate(cursor.getDate() + 7);
  }
  return dates.slice(0, 5);
}

const AUCTION_SPECS = [
  {
    id: '87ccb2cc-e792-98e2-6a6a-b13d11b710ea',
    title: 'Sunday Grail Drop',
    description: 'Opens at 11:00 am and closes at 1:00 pm. Coming Sunday headline lot — reserve your pass to bid.',
    pass_token_amount: 2500,
    lot: { id: '31b73a5a-dead-97ff-713e-83f3bf63c299', title: 'Nautilus 5711 Stainless Steel', brand: 'Patek Philippe', description: 'Blue dial, steel bracelet. Pre-owned, sold with the Horology Vault condition report.', image: 'assets/wear/p23.png', starting_bid: 2500000, min_increment: 50000, base_bid: 5500000 },
  },
  {
    id: uid('auction:slot2'),
    title: 'Next Sunday Drop',
    description: 'Opens at 11:00 am and closes at 1:00 pm. Reserve your pass before bidding opens.',
    pass_token_amount: 1500,
    lot: { id: uid('lot:slot2'), title: 'Datejust 36 Gold, Blue Diamond Dial', brand: 'Rolex', description: 'Two-tone gold Datejust 36mm with factory blue diamond dial.', image: 'assets/wear/p21.png', starting_bid: 900000, min_increment: 25000, base_bid: 1200000 },
  },
  {
    id: uid('auction:slot3'),
    title: 'December 15 Drop',
    description: 'Opens at 11:00 am and closes at 1:00 pm. Reserve your pass before bidding opens.',
    pass_token_amount: 500,
    lot: { id: uid('lot:slot3'), title: 'Air Jordan 1 Retro High OG "Chicago"', brand: 'Jordan', description: 'The Chicago colourway, UK 9. Like new.', image: 'assets/wear/p5.png', starting_bid: 25000, min_increment: 1000, base_bid: 35000 },
  },
  {
    id: uid('auction:slot4'),
    title: 'Sunday Archive Drop',
    description: 'Opens at 11:00 am and closes at 1:00 pm. Reserve your pass before bidding opens.',
    pass_token_amount: 750,
    lot: { id: uid('lot:slot4'), title: 'GG Canvas Zip Bomber', brand: 'Gucci', description: 'Archive monogram canvas bomber jacket, size L, like-new condition.', image: 'assets/intro/cut/2.png', starting_bid: 48000, min_increment: 2000, base_bid: 65000 },
  },
  {
    id: uid('auction:slot5'),
    title: 'December 30 Finale',
    description: 'Opens at 11:00 am and closes at 1:00 pm. Year-end finale lot — reserve your pass to bid.',
    pass_token_amount: 500,
    lot: { id: uid('lot:slot5'), title: 'Boxyz Woven Top-Handle Bag, Orange', brand: 'Salvatore Ferragamo', description: 'Structured woven leather Boxyz top-handle bag with key lock.', image: 'assets/wear/p30.png', starting_bid: 38000, min_increment: 1500, base_bid: 52000 },
  },
];

const db = admin();
const must = (r, what) => { if (r.error) { console.error(`failed: ${what}:`, r.error.message); process.exit(1); } return r.data; };

const admins = must(await db.from('profiles').select('id').eq('role', 'admin').order('created_at').limit(1), 'find admin');
if (!admins.length) { console.error('No admin profile found; run seed.sql first.'); process.exit(1); }
const adminId = admins[0].id;

const windows = upcomingWindows(Date.now());
const existingRows = must(await db.from('auctions').select('id, status, starts_at').in('id', AUCTION_SPECS.map((s) => s.id)), 'read auctions');
const byId = new Map(existingRows.map((r) => [r.id, r]));

for (let i = 0; i < AUCTION_SPECS.length; i++) {
  const spec = AUCTION_SPECS[i];
  const win = windows[i];
  const existing = byId.get(spec.id);
  if (existing && existing.status === 'scheduled' && new Date(existing.starts_at).getTime() > Date.now() + 3_600_000) {
    console.log(`${spec.title} is already upcoming (starts ${existing.starts_at}). Skipping.`);
    continue;
  }
  if (existing) {
    must(await db.from('auctions').delete().eq('id', spec.id), `remove old ${spec.title}`);
  }
  const startsAt = new Date(win.start).toISOString();
  const endsAt = new Date(win.end).toISOString();
  must(await db.from('auctions').insert({
    id: spec.id, title: spec.title, cover_image: spec.lot.image, status: 'draft', pass_token_amount: spec.pass_token_amount, created_by: adminId,
    description: spec.description, starts_at: startsAt, ends_at: endsAt,
  }), `create ${spec.title}`);
  must(await db.from('auction_lots').insert({
    id: spec.lot.id, auction_id: spec.id, position: 1, title: spec.lot.title, brand: spec.lot.brand,
    description: spec.lot.description, images_json: [spec.lot.image], starting_bid: spec.lot.starting_bid, min_increment: spec.lot.min_increment,
  }), `create lot for ${spec.title}`);
  must(await db.from('auction_lot_reserves').insert({ lot_id: spec.lot.id, base_bid: spec.lot.base_bid }), `create reserve for ${spec.title}`);
  must(await db.rpc('auction_admin_action', { p_admin: adminId, p_auction: spec.id, p_action: 'publish' }), `publish ${spec.title}`);
  console.log(`Scheduled ${spec.title}: ${startsAt} -> ${endsAt} (11:00 AM - 1:00 PM IST, start ₹${spec.lot.starting_bid}).`);
}
