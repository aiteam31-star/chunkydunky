/* ==========================================================
   CHUNKY DUNKY — static data kept on the client
   The catalogue and the sellers now come from the API (see app.js).
   What stays here: the category list used by the shop UI, the condition
   scale, and the STUDENT MARKET demo (a static demo that is not backed
   by the API).
   ========================================================== */

const CATEGORIES = [
  { key: 'sneakers',    label: 'Sneakers',            img: '1556906781-9a412961c28c', tag: 'Grails & everyday heat' },
  { key: 'jackets',     label: 'Jackets',             img: '1551028719-00167b16eac5', tag: 'Leather & tailoring' },
  { key: 'hoodies',     label: 'Sweatshirts & Hoodies', img: '1556821840-3a63f95609a7', tag: 'Street staples' },
  { key: 'tshirts',     label: 'T-Shirts',            img: '1576566588028-4147f3842f27', tag: 'Graphic & logo' },
  { key: 'watches',     label: 'Luxury Watches',      img: '1609587312208-cea54be969e7', tag: 'Fine timepieces' },
  { key: 'accessories', label: 'Bags & Accessories',  img: '1548036328-c9fa89d128fa', tag: 'Bags, shades, small goods' },
];

const CAT_LABEL = { sneakers: 'Sneakers', jackets: 'Jackets', hoodies: 'Sweatshirts & Hoodies', tshirts: 'T-Shirts', watches: 'Watches', accessories: 'Bags & Accessories' };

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
const STUDENT_CAT_LABEL = { sneakers: 'Sneakers', watches: 'Watches', furniture: 'Furniture', books: 'Books' };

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
  ['s2',  'Fossil',    'Grant Chronograph',             'watches',  '44 mm',    'Gently Used', 4800,  11995, 'st-m2', 3, '1622434641406-a158123450f9'],
  ['s3',  'Study Set', 'Desk + Ergonomic Chair',        'furniture','Desk 120cm','Gently Used', 5500, null,  'st-m3', 2, '1518455027359-f3f8164ba6bd'],
  ['s4',  'Books',     'Startup & Business Reads (6)',  'books',    'Set of 6', 'Like New',    900,   2400,  'st-m4', 0, '1512820790803-83ca734da794'],
  // Delhi
  ['s5',  'Nike',      'Revolution 6 Running Shoes',    'sneakers', 'UK 9',     'Like New',    2900,  6495,  'st-d1', 0, '1460353581641-37baddab0fa2'],
  ['s6',  'Apple',     'Watch Series 6 (40 mm)',        'watches',  '40 mm',    'Gently Used', 14500, 40900, 'st-d2', 4, '1579586337278-3befd40fd17a'],
  ['s7',  'Eames-style','Moulded Study Chair',          'furniture','Standard', 'Used',        1800,  null,  'st-d3', 6, '1581539250439-c96689b516dd'],
  ['s8',  'Books',     'Milk and Honey (Paperback)',    'books',    '1 book',   'Like New',    250,   399,   'st-d4', 1, '1544947950-fa07a98d237f'],
  // Bengaluru
  ['s9',  'Nike',      'SuperRep Go Training Shoes',    'sneakers', 'UK 8',     'Like New',    3800,  8995,  'st-b1', 2, '1606107557195-0e29a4b5b4aa'],
  ['s10', 'Daniel Wellington','Petite Rose Gold Watch', 'watches',  '28 mm',    'Gently Used', 3200,  7500,  'st-b2', 5, '1590736969955-71cc94801759'],
  ['s11', 'Study Light','Adjustable Floor Lamp',        'furniture','Height 150cm','Like New', 1200,  2999,  'st-b3', 1, '1507473885765-e6ed057f782c'],
  ['s12', 'Books',     'Engineering Textbook Stack (8)','books',    'Set of 8', 'Gently Used', 1500,  5200,  'st-b4', 3, '1497633762265-9d179a990aa6'],
  // Hyderabad
  ['s13', 'Puma',      'Court Classic Sneakers',        'sneakers', 'UK 7',     'Gently Used', 1900,  4999,  'st-h1', 2, '1608231387042-66d1773070a5'],
  ['s14', 'Smartwatch','Fitness Band Watch (White)',    'watches',  '42 mm',    'Gently Used', 2500,  5999,  'st-h2', 7, '1523275335684-37898b6baf30'],
  ['s15', 'Stool',     'Solid Wood Bar Stool',          'furniture','Height 65cm','Used',      700,   null,  'st-h3', 4, '1503602642458-232111445657'],
  ['s16', 'Books',     'Classic Hardcovers Bundle (7)', 'books',    'Set of 7', 'Used',        600,   null,  'st-h4', 6, '1495446815901-a7297e633e8d'],
  // Pune
  ['s17', 'Nike',      'Court Vision Low Black',        'sneakers', 'UK 9',     'Like New',    3100,  7995,  'st-p1', 0, '1491553895911-0055eca6402d'],
  ['s18', 'Skagen',    'Minimalist Leather-Strap Watch','watches',  '37 mm',    'Gently Used', 4200,  9500,  'st-p2', 5, '1524592094714-0f0654e20314'],
  ['s19', 'Armchair',  'Mustard Lounge Armchair',       'furniture','Standard', 'Gently Used', 4500,  null,  'st-p3', 3, '1550226891-ef816aed4a98'],
  ['s20', 'Books',     'Law & Reference Books (5)',     'books',    'Set of 5', 'Like New',    1100,  3800,  'st-p4', 1, '1589998059171-988d887df646'],
].map(([id, brand, name, cat, size, cond, price, retail, vendor, days, img]) => ({
  id, brand, name, cat, size, cond, price, retail, vendor, verified: false, days, img, student: true,
  city: STUDENT_SELLERS.find((s) => s.id === vendor).city,
}));

