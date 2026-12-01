/* ==========================================================
   CHUNKY DUNKY — static data kept on the client
   The catalogue and the sellers now come from the API (see app.js).
   What stays here: the category list used by the shop UI, the condition
   scale, and the STUDENT MARKET demo (a static demo that is not backed
   by the API).
   ========================================================== */

const CATEGORIES = [
  { key: 'sneakers',    label: 'Sneakers',              img: 'assets/products/new-07.jpg', tag: 'Grails & running heat' },
  { key: 'watches',     label: 'Watches',               img: 'assets/products/new-01.jpg', tag: 'Swiss & streetwear timepieces' },
  { key: 'jackets',     label: 'Jackets',               img: '1551028719-00167b16eac5',    tag: 'Leather & tailoring' },
  { key: 'hoodies',     label: 'Sweatshirts & Hoodies', img: '1556821840-3a63f95609a7',    tag: 'Street staples' },
  { key: 'tshirts',     label: 'T-Shirts',              img: '1576566588028-4147f3842f27', tag: 'Graphic & logo' },
  { key: 'accessories', label: 'Bags & Accessories',    img: 'assets/products/new-08.jpg', tag: 'Bags, audio, shades & scent' },
];

const CAT_LABEL = { sneakers: 'Sneakers', watches: 'Watches', jackets: 'Jackets', hoodies: 'Sweatshirts & Hoodies', tshirts: 'T-Shirts', accessories: 'Bags & Accessories' };

/* New arrivals catalog additions (merged on client if not yet present in Supabase) */
const NEW_CATALOG_PRODUCTS = [
  { id: 'c1000001-0001-4000-8000-000000000001', brand: 'Tissot',       name: 'Tissot PRX 40mm (T137.407.11.041.00), Swiss watch', category: 'watches',     price: 83500, retail: 92500, size: '40 mm',    condition: 'Like New',  vendor: 'horology-vault',    img: 'assets/products/new-01.jpg', verified: true,  days_ago: 0, tryon_type: 'watch',   description: 'Tissot PRX Powermatic 80 40mm blue textured dial in brushed stainless steel. Pre-owned with box & papers.' },
  { id: 'c1000001-0001-4000-8000-000000000002', brand: 'Puma',         name: 'PUMA Velocity NITRO 3, running shoes',               category: 'sneakers',    price: 9749,  retail: 12999, size: 'UK 9',     condition: 'Brand New', vendor: 'sneaker-syndicate', img: 'assets/products/new-02.jpg', verified: true,  days_ago: 0, tryon_type: 'shoes',   description: 'PUMA Velocity NITRO 3 performance running sneakers in neon coral & sky trim. Brand new in box.' },
  { id: 'c1000001-0001-4000-8000-000000000003', brand: 'Puma',         name: 'PUMA Suede XL, sneakers',                            category: 'sneakers',    price: 8999,  retail: 10999, size: 'UK 8',     condition: 'Brand New', vendor: 'sneaker-syndicate', img: 'assets/products/new-03.jpg', verified: true,  days_ago: 0, tryon_type: 'shoes',   description: 'PUMA Suede XL in electric blue suede with oversized white formstrip and fat laces.' },
  { id: 'c1000001-0001-4000-8000-000000000004', brand: 'Apple',        name: 'Apple AirPods Pro 3, earbuds',                       category: 'accessories', price: 27900, retail: 29900, size: 'One Size', condition: 'Brand New', vendor: 'vault-finds',       img: 'assets/products/new-04.jpg', verified: true,  days_ago: 1, tryon_type: null,      description: 'Apple AirPods Pro 3 wireless active noise-cancelling earbuds with USB-C charging case.' },
  { id: 'c1000001-0001-4000-8000-000000000005', brand: 'Sony',         name: 'Sony WH-1000XM5, noise-cancelling headphones',       category: 'accessories', price: 28990, retail: 34990, size: 'One Size', condition: 'Like New',  vendor: 'vault-finds',       img: 'assets/products/new-05.jpg', verified: true,  days_ago: 1, tryon_type: null,      description: 'Sony WH-1000XM5 flagship wireless ANC over-ear headphones in matte black with carry case.' },
  { id: 'c1000001-0001-4000-8000-000000000006', brand: 'Nike',         name: 'Nike Air Jordan 1 Low (black), sneakers',            category: 'sneakers',    price: 8995,  retail: 10795, size: 'UK 9',     condition: 'Like New',  vendor: 'drip-district',     img: 'assets/products/new-06.jpg', verified: true,  days_ago: 1, tryon_type: 'shoes',   description: 'Triple-black leather Nike Air Jordan 1 Low. Crisp toebox, worn once indoors.' },
  { id: 'c1000001-0001-4000-8000-000000000007', brand: 'On',           name: 'On Cloud 5 (all white), running shoes',              category: 'sneakers',    price: 17499, retail: 19999, size: 'UK 8',     condition: 'Brand New', vendor: 'sneaker-syndicate', img: 'assets/products/new-07.jpg', verified: true,  days_ago: 0, tryon_type: 'shoes',   description: 'On Cloud 5 all-white CloudTec everyday running sneakers with speed-lacing system.' },
  { id: 'c1000001-0001-4000-8000-000000000008', brand: 'Marc Jacobs',  name: 'Marc Jacobs The Tag 21 Medium Tote, handbag',        category: 'accessories', price: 23100, retail: 34000, size: 'One Size', condition: 'Like New',  vendor: 'luxury-rack',       img: 'assets/products/new-08.jpg', verified: true,  days_ago: 1, tryon_type: 'bag',     description: 'Pebbled black leather Marc Jacobs The Tag 21 Medium Tote with crossbody strap and hangtag.' },
  { id: 'c1000001-0001-4000-8000-000000000009', brand: 'Calvin Klein', name: 'Calvin Klein Black Sling Bag',                       category: 'accessories', price: 4499,  retail: 7999,  size: 'One Size', condition: 'Brand New', vendor: 'archive-supply',    img: 'assets/products/new-09.jpg', verified: true,  days_ago: 2, tryon_type: 'bag',     description: 'Compact pebbled black crossbody sling bag with polished CK monogram hardware.' },
  { id: 'c1000001-0001-4000-8000-000000000010', brand: 'Oakley',       name: 'Oakley Radar EV Path, sports sunglasses',            category: 'accessories', price: 15021, retail: 18500, size: 'One Size', condition: 'Brand New', vendor: 'drip-district',     img: 'assets/products/new-10.jpg', verified: true,  days_ago: 2, tryon_type: 'glasses', description: 'Oakley Radar EV Path performance shield sunglasses with Prizm Sapphire lens.' },
  { id: 'c1000001-0001-4000-8000-000000000011', brand: 'Ray-Ban',      name: 'Ray-Ban pilot sunglasses 0RB3138M, unisex',          category: 'accessories', price: 34551, retail: 42000, size: 'One Size', condition: 'Like New',  vendor: 'luxury-rack',       img: 'assets/products/new-11.jpg', verified: true,  days_ago: 1, tryon_type: 'glasses', description: 'Special-edition gold-frame Ray-Ban 0RB3138M Shooter pilot sunglasses with leather brow bar.' },
  { id: 'c1000001-0001-4000-8000-000000000012', brand: 'Hugo Boss',    name: 'Hugo Boss Bottled Bold Citrus EDP 50 ml, fragrance', category: 'accessories', price: 7050,  retail: 8900,  size: '50 ml',    condition: 'Brand New', vendor: 'vault-finds',       img: 'assets/products/new-12.jpg', verified: true,  days_ago: 0, tryon_type: null,      description: 'Hugo Boss Bottled Bold Citrus Eau de Parfum 50 ml, sealed bottle.' },
  { id: 'c1000001-0001-4000-8000-000000000013', brand: 'Casio',        name: 'Casio G-Shock camo digital-analog watch',            category: 'watches',     price: 10995, retail: 13495, size: '45 mm',    condition: 'Brand New', vendor: 'horology-vault',    img: 'assets/products/new-13.jpg', verified: true,  days_ago: 0, tryon_type: 'watch',   description: 'Casio G-Shock GA-2100 desert camouflage octagonal digital-analog watch, 200m water resistance.' },
  { id: 'c1000001-0001-4000-8000-000000000014', brand: 'New Balance',  name: 'New Balance 550 (black), sneakers',                  category: 'sneakers',    price: 5849,  retail: 10999, size: 'UK 9',     condition: 'Like New',  vendor: 'archive-supply',    img: 'assets/products/new-14.jpg', verified: true,  days_ago: 1, tryon_type: 'shoes',   description: 'Triple-black leather New Balance 550 low-top basketball retro sneakers.' },
];

const CONDITIONS = ['Brand New', 'Like New', 'Gently Used', 'Used'];
const CONDITION_INFO = {
  'Brand New':   'Unworn. Original tags and packaging where available.',
  'Like New':    'Worn once or twice. No visible flaws in the seller\'s photos.',
  'Gently Used': 'Light signs of wear such as minor creasing or small marks.',
  'Used':        'Clear signs of wear. Priced to reflect the condition.',
};



/* ==========================================================
   STUDENT MARKET (demo): peer-to-peer resale between students,
   shown per city after a demo "student ID" login.
   Names, courses, prices are fictional.
   ========================================================== */
const STUDENT_CITIES = ['Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Pune'];
const STUDENT_CAT_LABEL = { sneakers: 'Sneakers', furniture: 'Furniture', books: 'Books' };

/* seller: [id, name, course, city, initials] */
const STUDENT_SELLERS = [
  ['st-m1', 'Rohan M.',  'B.Com, Year 2',        'Mumbai',    'RM'],
  ['st-m2', 'Isha P.',   'B.Des, Year 3',        'Mumbai',    'IP'],
  ['st-m3', 'Kabir S.',  'MBA, Year 1',          'Mumbai',    'KS'],
  ['st-m4', 'Tanvi R.',  'B.A. Economics, Yr 2', 'Mumbai',    'TR'],
  ['st-d1', 'Aarav K.',  'B.Tech, Year 3',       'Delhi',     'AK'],
  ['st-d2', 'Meera J.',  'B.A. English, Year 2', 'Delhi',     'MJ'],
  ['st-d3', 'Dev T.',    'BBA, Year 2',          'Delhi',     'DT'],
  ['st-d4', 'Sana Q.',   'M.Sc, Year 1',         'Delhi',     'SQ'],
  ['st-b1', 'Nikhil R.', 'B.Tech, Year 4',       'Bengaluru', 'NR'],
  ['st-b2', 'Ananya V.', 'B.Sc, Year 2',         'Bengaluru', 'AV'],
  ['st-b3', 'Harsh B.',  'M.Tech, Year 1',       'Bengaluru', 'HB'],
  ['st-b4', 'Pooja N.',  'BBA, Year 3',          'Bengaluru', 'PN'],
  ['st-h1', 'Sai T.',    'B.Tech, Year 2',       'Hyderabad', 'ST'],
  ['st-h2', 'Fatima Z.', 'B.Pharm, Year 3',      'Hyderabad', 'FZ'],
  ['st-h3', 'Varun C.',  'MBA, Year 2',          'Hyderabad', 'VC'],
  ['st-h4', 'Lakshmi D.','B.A. Psychology, Yr 1','Hyderabad', 'LD'],
  ['st-p1', 'Arjun D.',  'B.E., Year 3',         'Pune',      'AD'],
  ['st-p2', 'Riya G.',   'LL.B, Year 2',         'Pune',      'RG'],
  ['st-p3', 'Omkar W.',  'B.Arch, Year 4',       'Pune',      'OW'],
  ['st-p4', 'Neha L.',   'B.Sc, Year 3',         'Pune',      'NL'],
].map(([id, name, course, city, initials]) => ({ id, name, course, city, initials, tone: '#2a2a2d', student: true }));

/* listing: id, brand, name, cat, size, cond, price, retail, seller, days, img */
const STUDENT_PRODUCTS = [
  // Mumbai
  ['s1',  'Vans',      'Old Skool "Burgundy"',          'sneakers', 'UK 8',     'Gently Used', 2400,  5499,  'st-m1', 1, '1525966222134-fcfa99b8ae77'],
  ['s3',  'Study Set', 'Desk + Ergonomic Chair',        'furniture','Desk 120cm','Gently Used', 5500, null,  'st-m3', 2, '1518455027359-f3f8164ba6bd'],
  ['s4',  'Books',     'Startup & Business Reads (6)',  'books',    'Set of 6', 'Like New',    900,   2400,  'st-m4', 0, '1512820790803-83ca734da794'],
  // Delhi
  ['s5',  'Nike',      'Revolution 6 Running Shoes',    'sneakers', 'UK 9',     'Like New',    2900,  6495,  'st-d1', 0, '1460353581641-37baddab0fa2'],
  ['s7',  'Eames-style','Moulded Study Chair',          'furniture','Standard', 'Used',        1800,  null,  'st-d3', 6, '1581539250439-c96689b516dd'],
  ['s8',  'Books',     'Milk and Honey (Paperback)',    'books',    '1 book',   'Like New',    250,   399,   'st-d4', 1, '1544947950-fa07a98d237f'],
  // Bengaluru
  ['s9',  'Nike',      'SuperRep Go Training Shoes',    'sneakers', 'UK 8',     'Like New',    3800,  8995,  'st-b1', 2, '1606107557195-0e29a4b5b4aa'],
  ['s11', 'Study Light','Adjustable Floor Lamp',        'furniture','Height 150cm','Like New', 1200,  2999,  'st-b3', 1, '1507473885765-e6ed057f782c'],
  ['s12', 'Books',     'Engineering Textbook Stack (8)','books',    'Set of 8', 'Gently Used', 1500,  5200,  'st-b4', 3, '1497633762265-9d179a990aa6'],
  // Hyderabad
  ['s13', 'Puma',      'Court Classic Sneakers',        'sneakers', 'UK 7',     'Gently Used', 1900,  4999,  'st-h1', 2, '1608231387042-66d1773070a5'],
  ['s15', 'Stool',     'Solid Wood Bar Stool',          'furniture','Height 65cm','Used',      700,   null,  'st-h3', 4, '1503602642458-232111445657'],
  ['s16', 'Books',     'Classic Hardcovers Bundle (7)', 'books',    'Set of 7', 'Used',        600,   null,  'st-h4', 6, '1495446815901-a7297e633e8d'],
  // Pune
  ['s17', 'Nike',      'Court Vision Low Black',        'sneakers', 'UK 9',     'Like New',    3100,  7995,  'st-p1', 0, '1491553895911-0055eca6402d'],
  ['s19', 'Armchair',  'Mustard Lounge Armchair',       'furniture','Standard', 'Gently Used', 4500,  null,  'st-p3', 3, '1550226891-ef816aed4a98'],
  ['s20', 'Books',     'Law & Reference Books (5)',     'books',    'Set of 5', 'Like New',    1100,  3800,  'st-p4', 1, '1589998059171-988d887df646'],
].map(([id, brand, name, cat, size, cond, price, retail, vendor, days, img]) => ({
  id, brand, name, cat, size, cond, price, retail, vendor, verified: false, days, img, student: true,
  city: STUDENT_SELLERS.find((s) => s.id === vendor).city,
}));

