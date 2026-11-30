// Re-creates the demo auction "The Vault Auction" ~3 days in the future when the seeded one has already
// started or ended (the seed uses dates relative to the day it was applied). Safe to run any time:
// if the demo auction is still upcoming (more than 1 hour away) it does nothing.
//   npm run refresh-demo
import { admin } from '../lib/supabase.js';

const AUCTION_ID = '87ccb2cc-e792-98e2-6a6a-b13d11b710ea'; // md5('bootnloot:auction:vault') as in seed.sql
const LOTS = [
  { id: '31b73a5a-dead-97ff-713e-83f3bf63c299', position: 1, title: 'Nautilus 5711 Stainless Steel', brand: 'Patek Philippe', description: 'Blue dial, steel bracelet. Pre-owned, sold with the Horology Vault condition report.', image: 'assets/wear/p23.png', starting_bid: 2500000, min_increment: 50000, base_bid: 5500000 },
  { id: '6802a924-80da-76b2-551c-7a9d570fb58f', position: 2, title: 'Datejust 36 Gold, Blue Diamond Dial', brand: 'Rolex', description: 'Two-tone gold Datejust with a blue diamond dial.', image: 'assets/wear/p21.png', starting_bid: 900000, min_increment: 25000, base_bid: 1200000 },
  { id: 'fef74916-d7ed-8af9-8c52-61ac9785e413', position: 3, title: 'Air Jordan 1 Retro High OG "Chicago"', brand: 'Jordan', description: 'The Chicago colourway, UK 9. Like new.', image: 'assets/wear/p5.png', starting_bid: 25000, min_increment: 1000, base_bid: 35000 },
];

const db = admin();
const must = (r, what) => { if (r.error) { console.error(`failed: ${what}:`, r.error.message); process.exit(1); } return r.data; };

const existing = must(await db.from('auctions').select('id, status, starts_at').eq('id', AUCTION_ID).maybeSingle(), 'read auction');
if (existing && existing.status === 'scheduled' && new Date(existing.starts_at).getTime() > Date.now() + 3_600_000) {
  console.log(`Demo auction is already upcoming (starts ${existing.starts_at}). Nothing to do.`);
  process.exit(0);
}

const admins = must(await db.from('profiles').select('id').eq('role', 'admin').order('created_at').limit(1), 'find admin');
if (!admins.length) { console.error('No admin profile found; run seed.sql first.'); process.exit(1); }
const adminId = admins[0].id;

if (existing) {
  must(await db.from('auctions').delete().eq('id', AUCTION_ID), 'remove old demo auction');
  console.log(`Removed the old demo auction (was ${existing.status}).`);
}

const start = new Date(); start.setUTCDate(start.getUTCDate() + 3); start.setUTCHours(14, 30, 0, 0); // 20:00 IST
const end = new Date(start.getTime() + 3 * 3_600_000);
must(await db.from('auctions').insert({
  id: AUCTION_ID, title: 'The Vault Auction', cover_image: 'assets/wear/p23.png', status: 'draft', pass_token_amount: 2500, created_by: adminId,
  description: 'Some pieces are too rare to have a fixed price. Three lots, one evening. A pass is required to bid.',
  starts_at: start.toISOString(), ends_at: end.toISOString(),
}), 'create auction');
must(await db.from('auction_lots').insert(LOTS.map((l) => ({
  id: l.id, auction_id: AUCTION_ID, position: l.position, title: l.title, brand: l.brand, description: l.description,
  images_json: [l.image], starting_bid: l.starting_bid, min_increment: l.min_increment,
}))), 'create lots');
must(await db.from('auction_lot_reserves').insert(LOTS.map((l) => ({ lot_id: l.id, base_bid: l.base_bid }))), 'create reserves');
must(await db.rpc('auction_admin_action', { p_admin: adminId, p_auction: AUCTION_ID, p_action: 'publish' }), 'publish');
console.log(`Demo auction recreated: ${start.toISOString()} -> ${end.toISOString()} (scheduled, 3 lots, pass ₹2,500).`);
