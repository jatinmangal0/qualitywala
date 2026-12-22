// Quality Wala — static build.
// Reads the product Google Sheet and writes the full website into dist/:
//   • the shop app (site/index.html, unchanged except a footer of crawlable links)
//   • one page per product      /p/<product>/
//   • one page per aisle        /c/<aisle>/
//   • one page per brand        /b/<brand>/
//   • an all-products page      /products/
//   • sitemap.xml, robots.txt, 404.html
//   • merchant-feed.xml         (product feed for Google Merchant Center)
// Run: node scripts/build.mjs     (Node 18+; no packages needed)

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// ── SETTINGS ───────────────────────────────────────────
const SITE = 'https://qualitywala.co.in';
const SHEET_CSV = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQqJcZ0lU0OA7qbeG6HmiUTN0-0TpQwY6pW6OnuE5sqKbpt_MF4jBfPVaehPdRAL77OFYtWTO-Y5Ozk/pub?output=csv';
const SHOP = {
  name: 'Quality Wala',
  nameHi: 'क्वालिटी वाला',
  tagline: 'Where Variety Meets Quality',
  street: 'Shop No. 6, Agrawal Dharamshala, Ridhi Sidhi Nagar',
  town: 'Aklera',
  district: 'Jhalawar',
  state: 'Rajasthan',
  phone: '+919261134567',
  phoneShow: '+91 92611-34567',
  wa: '919261134567',
  maps: 'https://maps.app.goo.gl/Gr9o5ivbYhJ6XiDk7',
  insta: 'https://instagram.com/qualitywala.aklera',
  minOrder: 500,
  pin: '326033',
};
// ── AISLE RULES (worked out from the sheet, no sheet changes needed) ──
const RENAMED = { 'Churan & Mukhwas': 'Mukhwas & Digestives' };
const MUKHWAS = 'Mukhwas & Digestives', ZERO = 'Zero Sugar', TEN = '10 ka Dum';
const MUKHWAS_SUBS = ['Supari', 'Saunf & Mixture', 'Gata Gat', 'Digestives'];
function mukhwasSub(name, filter) {
  if (MUKHWAS_SUBS.includes(filter)) return filter;   // typed in the sheet's Filters column: that wins
  if (/supari/i.test(name)) return 'Supari';
  if (/gata?[\s-]*gat|\bgat\b/i.test(name)) return 'Gata Gat';
  if (/so?nff|saunf|sauf|mukhwas|mixture|\bmix\b|dhana ?dal|gulab special|elaichi|pass pass|paan/i.test(name)) return 'Saunf & Mixture';
  if (/hajmola|hazma|hazam|pachak|harad|churan|digest|h(ee)?ing\b/i.test(name)) return 'Digestives';
  return 'Gata Gat';   // goli, wati, tikiya, imli and other tangy bites
}
const isZeroSugar = name => /zero[\s-]*sugar|sugar[\s-]*free|sugarless|\b(coke|pepsi|sprite)[\s-]*zero\b|\bdiet (coke|pepsi)\b/i.test(name);
function addSpecialAisles(p) {
  const main = p.places[0][0];
  const add = a => { if (!p.places.some(x => x[0] === a)) p.places.push([a, main]); };
  if (isZeroSugar(p.name)) add(ZERO);
  if (p.variants.some(v => v.price === 10)) add(TEN);
}

// Same aisle list as the shop app (English name, Hindi name).
const AISLES = [
  ['10 ka Dum','10 का दम'], ['Zero Sugar','ज़ीरो शुगर'],
  ['Namkeen & Chips','नमकीन'], ['Chocolates & Toffees','चॉकलेट-टॉफी'], ['Ice-cream','आइसक्रीम'],
  ['Cold Drinks & Juice','ठंडा'], ['Biscuits & Cakes','बिस्किट'], ['Dairy','दूध-दही-पनीर'],
  ['Mithai & Gajak','मिठाई'], ['Mukhwas & Digestives','मुखवास-पाचक'], ['Noodles & Pasta','मैगी-पास्ता'],
  ['Frozen','फ्रोज़न'], ['Sauce & Pickle','सॉस-अचार'], ['Masale','मसाले'],
  ['Tea & Coffee','चाय-कॉफी'], ['Kirana & Baking','राशन'], ['Gifting','गिफ्ट']
];
const HI = Object.fromEntries(AISLES);

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = path.join(ROOT, 'site');
const OUT = path.join(ROOT, 'dist');
const SNAPSHOT = path.join(ROOT, 'data', 'products.csv');
const TODAY = new Date().toISOString().slice(0, 10);

// ── HELPERS ────────────────────────────────────────────
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const xml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const ld = o => JSON.stringify(o).replace(/</g, '\\u003c');
const rupees = n => '₹' + (Math.round(n * 100) / 100).toLocaleString('en-IN');
const slugify = s => String(s).toLowerCase().replace(/&/g, ' and ').replace(/\+/g, ' plus ')
  .normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'item';
const thumb = (url, w) => url.includes('/image/upload/') ? url.replace('/image/upload/', `/image/upload/c_limit,w_${w},q_auto,f_auto/`) : url;
const trunc = (s, n) => s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';
const write = (rel, content) => { const f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };

function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const split = s => (s || '').split(',').map(x => x.trim()).filter(Boolean);
const pick = (list, i) => list.length === 1 ? list[0] : (list[i] || '');

// ── 1. GET THE SHEET ───────────────────────────────────
async function getCSV() {
  try {
    const r = await fetch(SHEET_CSV, { redirect: 'follow' });
    const t = r.ok ? await r.text() : '';
    if (t.startsWith('Product Name') || (t.split('\n').length > 5 && t.includes(','))) {
      fs.mkdirSync(path.dirname(SNAPSHOT), { recursive: true });
      fs.writeFileSync(SNAPSHOT, t);
      console.log('Sheet downloaded.');
      return t;
    }
    console.warn('Sheet download looked wrong (status ' + r.status + ').');
  } catch (e) { console.warn('Sheet download failed: ' + e.message); }
  console.warn('Using the saved copy in data/products.csv instead.');
  return fs.readFileSync(SNAPSHOT, 'utf8');
}

// ── 2. TURN ROWS INTO PRODUCTS (same rules as the shop app) ──
// Finds each column by its header name (same rules as the shop app), so columns can be added or moved.
// Rows come out as: name, category, filters, brands, stock, price, size, image, brand name, offer price.
function sheetRows(text) {
  const all = parseCSV(text).map(r => r.map(x => (x || '').trim()));
  const head = (all[0] || []).map(x => x.toLowerCase());
  const col = (tests, fallback) => { for (const t of tests) { const i = head.findIndex(t); if (i >= 0) return i; } return fallback; };
  const at = [
    col([x => x.includes('product')], 0), col([x => x.includes('categor')], 1), col([x => x.includes('filter')], 2),
    col([x => x === 'brands' || x === 'brand'], 3), col([x => x.includes('stock')], 4),
    col([x => x === 'price' || x === 'mrp' || x === 'price (₹)'], 5), col([x => x.includes('weight') || x.includes('size')], 6),
    col([x => x.includes('image') || x.includes('photo')], 7), col([x => x.includes('brand name')], -1), col([x => x.includes('offer')], -1),
  ];
  return all.slice(1).map(r => at.map(i => i >= 0 ? (r[i] || '') : ''));
}
const money = s => { const m = (s || '').replace(/[₹\s,]/g, '').match(/\d+(\.\d+)?/); return m ? parseFloat(m[0]) : 0; };

function build(text) {
  const rows = sheetRows(text);
  const byName = new Map();
  for (const c of rows) {
    const name = c[0]; const cats = split(c[1]).map(a => RENAMED[a] || a);
    if (!name || !cats.length) continue;
    if (/^basket\b/i.test(name) || cats.includes('Baskets')) continue;   // gift-basket packing rows
    const filters = split(c[2]);
    const okB = x => x && x.length <= 40 && !/https?:|\/\/|\.(jpe?g|png|webp|gif)\b|cloudinary/i.test(x);   // never treat a link as a brand
    const brand = okB(c[3]) ? c[3] : okB(c[8]) ? c[8] : '';
    const inStock = /^(yes|y|true)$/i.test(c[4] || '');
    const mrp = money(c[5]), offer = money(c[9]);
    const price = offer > 0 && (!mrp || offer < mrp) ? offer : mrp;   // offer price wins when it is lower
    const size = c[6] || '';
    const img = /^https?:\/\//i.test(c[7] || '') ? c[7] : '';
    const key = name.toLowerCase();
    let p = byName.get(key);
    if (!p) { p = { name, brand, img, variants: [], places: [] }; byName.set(key, p); }
    if (!p.img && img) p.img = img;
    if (!p.brand && brand) p.brand = brand;
    cats.forEach((a, i) => { const f = a === MUKHWAS ? mukhwasSub(name, pick(filters, i)) : pick(filters, i); if (!p.places.some(x => x[0] === a && x[1] === f)) p.places.push([a, f]); });
    const same = p.variants.find(v => v.size === size && v.price === price);
    if (!same) p.variants.push({ size, price, mrp: price < mrp ? mrp : 0, inStock });
    else if (inStock) same.inStock = true;
  }
  const products = [...byName.values()];
  // unique, stable URLs
  const used = new Set();
  for (const p of products.sort((a, b) => a.name.localeCompare(b.name))) {
    let s = slugify(p.name), n = 2; while (used.has(s)) s = slugify(p.name) + '-' + n++;
    used.add(s); p.slug = s; p.url = `${SITE}/p/${s}/`;
    p.variants.sort((a, b) => (a.price || 1e9) - (b.price || 1e9));
    // A pack without a size in the sheet is named by its price ("₹45 pack") when the product has several packs.
    for (const v of p.variants) {
      v.label = v.size || (p.variants.length > 1 && v.price > 0 ? `${rupees(v.price)} pack` : '');
      v.query = v.size ? `?size=${encodeURIComponent(v.size)}` : (p.variants.length > 1 && v.price > 0 ? `?price=${v.price}` : '');
    }
    p.available = p.variants.some(v => v.inStock);
    p.priced = p.variants.filter(v => v.price > 0);
    p.aisle = p.places[0][0]; p.filter = p.places[0][1];
    addSpecialAisles(p);
  }
  const aisles = new Map(), brands = new Map();
  for (const p of products) {
    for (const [a] of p.places) { if (!aisles.has(a)) aisles.set(a, []); if (!aisles.get(a).includes(p)) aisles.get(a).push(p); }
    if (p.brand) { if (!brands.has(p.brand)) brands.set(p.brand, []); brands.get(p.brand).push(p); }
  }
  const order = AISLES.map(a => a[0]).filter(a => aisles.has(a)).concat([...aisles.keys()].filter(a => !HI[a]).sort());
  const aisleList = order.map(a => ({ name: a, hi: HI[a] || '', slug: slugify(a), items: aisles.get(a) }));
  const brandList = [...brands.entries()].map(([name, items]) => ({ name, slug: slugify(name), items }))
    .sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
  const aisleSlug = Object.fromEntries(aisleList.map(a => [a.name, a.slug]));
  const brandSlug = Object.fromEntries(brandList.map(b => [b.name, b.slug]));
  return { products, aisleList, brandList, aisleSlug, brandSlug };
}

// ── 3. PAGE PARTS ──────────────────────────────────────
const ICON = {
  wa: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.1.6a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3z"/></svg>',
  cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>',
  bag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>',
};

const CSS = `:root{--brand:#14402c;--brand-2:#1e4d35;--brand-3:#2f7a55;--mint:#e3f1e8;--mint-2:#c7e3d1;--ink:#14211a;--muted:#5d6f64;--line:#e2ebe5;--card:#fff;--bg:#f6faf7;--gold:#b7791f;--r:16px}
*{box-sizing:border-box;margin:0}
body{font-family:Manrope,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5;-webkit-font-smoothing:antialiased}
.hi{font-family:Mukta,Manrope,sans-serif}
a{color:inherit}
img{max-width:100%;display:block}
.wrap{max-width:1040px;margin:0 auto;padding:0 16px}
.top{background:var(--brand);color:#fff;position:sticky;top:0;z-index:5}
.top .wrap{display:flex;align-items:center;gap:10px;height:60px}
.mark{display:flex;align-items:center;gap:10px;text-decoration:none}
.mark img{width:38px;height:38px;border-radius:50%;background:#fff;box-shadow:0 0 0 2px rgba(255,255,255,.18)}
.mark b{display:block;font-size:16px;line-height:1.1}.mark small{display:block;font-size:11.5px;color:#b9d6c5}
.top .shop{margin-left:auto;background:#fff;color:var(--brand);text-decoration:none;font-weight:800;font-size:13px;padding:8px 14px;border-radius:999px;white-space:nowrap}
.crumbs{font-size:12.5px;color:var(--muted);padding:14px 0 6px;display:flex;flex-wrap:wrap;gap:6px}
.crumbs a{color:var(--brand-3);text-decoration:none;font-weight:700}
h1{font-size:clamp(22px,4.6vw,30px);line-height:1.2;letter-spacing:-.3px;margin:4px 0 6px}
.sub{color:var(--muted);font-size:14.5px;margin-bottom:16px}
.prod{display:grid;gap:18px;grid-template-columns:1fr;padding-bottom:8px}
@media(min-width:760px){.prod{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);align-items:start;gap:28px}}
.pic{background:#fff;border:1px solid var(--line);border-radius:var(--r);aspect-ratio:1;display:flex;align-items:center;justify-content:center;overflow:hidden}
.pic img{width:100%;height:100%;object-fit:contain;padding:22px}
.pic svg{width:30%;color:#b3c0b8}
.brand{display:inline-block;background:var(--mint);color:var(--brand);font-weight:800;font-size:12px;padding:3px 10px;border-radius:999px;text-decoration:none;margin-bottom:6px}
.big{font-size:28px;font-weight:800;letter-spacing:-.3px;margin:10px 0 2px;font-variant-numeric:tabular-nums}
.big small{font-size:14px;color:var(--muted);font-weight:600;margin-left:6px}
.stock{font-size:13px;font-weight:800}.stock.in{color:var(--brand-3)}.stock.out{color:#b42318}
.vlabel{font-size:12.5px;font-weight:800;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin:16px 0 8px}
.vars{display:flex;flex-wrap:wrap;gap:8px}
.var{border:1.5px solid var(--line);background:#fff;border-radius:12px;padding:8px 12px;font:inherit;cursor:pointer;text-align:left;min-width:84px}
.var b{display:block;font-size:14px}.var span{font-size:13px;color:var(--muted);font-weight:700}
.var.sel{border-color:var(--brand-3);background:var(--mint);box-shadow:0 0 0 2px var(--mint-2)}
.var.oos{opacity:.6}.var.oos span::after{content:" · out of stock";font-weight:600}
.btns{display:flex;flex-direction:column;gap:10px;margin:20px 0 14px}
@media(min-width:480px){.btns{flex-direction:row}}
.btn{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;border-radius:14px;padding:14px 16px;font-weight:800;font-size:15px;text-decoration:none;border:0}
.btn svg{width:20px;height:20px}
.btn.main{background:var(--brand);color:#fff}.btn.wa{background:#1fa855;color:#fff}
.info{background:#fff;border:1px solid var(--line);border-radius:var(--r);padding:14px 16px;font-size:13.5px;color:var(--muted);display:grid;gap:4px}
.info b{color:var(--ink)}
.info a{color:var(--brand-3);font-weight:700;text-decoration:none}
.about{font-size:14.5px;color:#334139;margin:18px 0 0}
h2{font-size:18px;margin:30px 0 12px;letter-spacing:-.2px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
@media(min-width:620px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(min-width:900px){.grid{grid-template-columns:repeat(5,minmax(0,1fr))}}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;overflow:hidden;text-decoration:none;display:flex;flex-direction:column}
.card .im{aspect-ratio:1;background:#f4f7f5;display:flex;align-items:center;justify-content:center}
.card .im img{width:100%;height:100%;object-fit:contain;padding:10px;mix-blend-mode:multiply}
.card .im svg{width:34%;color:#b3c0b8}
.card .tx{padding:9px 10px 11px;display:flex;flex-direction:column;gap:3px;flex:1}
.card .nm{font-weight:700;font-size:13.5px;line-height:1.3}
.card .pr{font-weight:800;font-size:14.5px;margin-top:auto}
.card .pr small{color:var(--muted);font-weight:600;font-size:11.5px}
.card .oos{font-size:11.5px;color:#b42318;font-weight:700}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chips a{background:#fff;border:1px solid var(--line);border-radius:999px;padding:7px 13px;font-size:13.5px;font-weight:700;text-decoration:none}
.chips a small{color:var(--muted);font-weight:600}
.alist{columns:2 220px;column-gap:24px;font-size:14px}
.alist li{list-style:none;padding:3px 0;break-inside:avoid}
.alist a{text-decoration:none}.alist a:hover{text-decoration:underline}
.sec{margin-top:26px}
footer{background:var(--brand);color:#b9d6c5;margin-top:40px;padding:26px 0 30px;font-size:13px;line-height:1.8}
footer .wrap{display:flex;flex-direction:column;gap:4px}
footer strong{color:#fff;font-size:15px}
footer a{color:#fff;text-decoration:none;font-weight:700}
`;

function head({ title, desc, url, image, jsonld = [] }) {
  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image || SITE + '/icon-512.png')}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SHOP.name}">
<meta name="theme-color" content="#14402c">
<link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;700;800&family=Mukta:wght@500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/seo.css">
${jsonld.map(o => `<script type="application/ld+json">${ld(o)}</script>`).join('\n')}
</head>
<body>
<header class="top"><div class="wrap">
  <a class="mark" href="/"><img src="/logo-96.jpg" alt="Quality Wala logo" width="38" height="38"><span><b>${SHOP.name}</b><small>${SHOP.town} · ${SHOP.district}</small></span></a>
  <a class="shop" href="/">Open shop</a>
</div></header>
<main class="wrap">`;
}

function foot() {
  return `</main>
<footer><div class="wrap">
  <strong>${SHOP.name}</strong>
  <span>${SHOP.tagline}</span>
  <span><a href="${SHOP.maps}" target="_blank" rel="noopener">${SHOP.street}, ${SHOP.town}</a></span>
  <span><a href="tel:${SHOP.phone}">${SHOP.phoneShow}</a> · <a href="https://wa.me/${SHOP.wa}" target="_blank" rel="noopener">WhatsApp</a> · <a href="${SHOP.insta}" target="_blank" rel="noopener">Instagram</a></span>
  <span><a href="/products/">All products</a> · <a href="/delivery-and-returns/">Delivery &amp; returns</a></span>
</div></footer>
</body>
</html>
`;
}

const crumbsLD = items => ({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, url], i) => ({ '@type': 'ListItem', position: i + 1, name, item: url })),
});
const crumbsHTML = items => `<nav class="crumbs" aria-label="Breadcrumb">${items.map(([n, u], i) =>
  i < items.length - 1 ? `<a href="${u.replace(SITE, '') || '/'}">${esc(n)}</a><span>›</span>` : `<span>${esc(n)}</span>`).join('')}</nav>`;

function card(p) {
  const v = p.priced[0];
  const price = v ? `${rupees(v.price)}${p.priced.length > 1 ? ' <small>onwards</small>' : (v.size ? ` <small>· ${esc(v.size)}</small>` : '')}` : '<small>Ask for price</small>';
  return `<a class="card" href="/p/${p.slug}/"><div class="im">${p.img ? `<img src="${esc(thumb(p.img, 300))}" alt="${esc(p.name)}" loading="lazy" width="300" height="300">` : ICON.bag}</div>
<div class="tx"><span class="nm">${esc(p.name)}</span>${p.available ? '' : '<span class="oos">Out of stock</span>'}<span class="pr">${price}</span></div></a>`;
}
const sortCards = list => list.slice().sort((a, b) => b.available - a.available || (!!b.img - !!a.img) || a.name.localeCompare(b.name));

// ── PRODUCT DESCRIPTIONS (used on product pages, in Google's structured data and in the Merchant feed) ──
// What kind of product it is, by sub-category ("Filters" column), so the text reads naturally.
const KIND = {
  'Chocolates': 'chocolate', 'Toffee & Candy': 'toffee / candy', 'Butter & Dahi': 'dairy product', 'Paneer & Cheese': 'paneer / cheese',
  'Milk & Ghee': 'dairy product', 'Biscuits & Cookies': 'biscuit / cookie', 'Cake & Rolls': 'cake', 'Cream Biscuits': 'cream biscuit',
  'Rusk & Toast': 'rusk / toast', 'Family Pack': 'family-pack ice cream', 'Cup': 'ice cream cup', 'Stick': 'ice cream stick',
  'Cone': 'ice cream cone', 'Ice-cream Cake': 'ice cream cake', 'Cold Drinks': 'cold drink', 'Lassi & Shakes': 'milk drink',
  'Fruit Pulp': 'fruit pulp', 'Juice': 'fruit juice', 'Sharbat & Syrup': 'sharbat / syrup', 'Namkeen & Bhujia': 'namkeen',
  'Chips': 'chips', 'Mathri & Khakhra': 'khakhra / mathri', 'Frozen Snacks': 'frozen snack', 'Frozen Veg': 'frozen vegetable',
  'Sauce & Ketchup': 'sauce', 'Achar': 'pickle (achar)', 'Jam & Spreads': 'spread', 'Tea': 'tea', 'Coffee': 'coffee',
  'Gajak & Chikki': 'gajak / chikki', 'Mithai': 'mithai (Indian sweet)', 'Shrikhand': 'shrikhand', 'Pasta & Seviyan': 'pasta / seviyan',
  'Noodles': 'instant noodles', 'Mukhwas & Supari': 'mukhwas', 'Churan': 'churan', 'Supari': 'supari', 'Saunf & Mixture': 'saunf mukhwas', 'Gata Gat': 'tangy digestive goli', 'Digestives': 'digestive churan', 'Baking Items': 'baking ingredient',
  'Dal & Rice': 'dal / rice', 'Dry Fruits & Seeds': 'dry fruit / seeds',
};
function describe(p, v) {
  const kind = KIND[p.filter] || (p.filter && p.filter !== 'Others' ? p.filter.toLowerCase() : p.aisle.toLowerCase());
  const hi = HI[p.aisle] ? ` (${HI[p.aisle]})` : '';
  const packs = p.priced.length > 1 ? ` Available in ${p.priced.length} packs: ${p.priced.map(x => x.size ? `${x.size} at ${rupees(x.price)}` : rupees(x.price)).join(', ')}.` : '';
  const one = v ? ` This pack: ${[v.size, v.price ? rupees(v.price) + (v.mrp ? ` (MRP ${rupees(v.mrp)})` : '') : ''].filter(Boolean).join(', ')}.` : '';
  return `${p.name}${p.brand && !p.name.toLowerCase().startsWith(p.brand.toLowerCase()) ? ` by ${p.brand}` : ''} – ${kind}${p.brand ? ` from ${p.brand}` : ''}, in the ${p.aisle}${hi} section at Quality Wala, a grocery and snacks shop in ${SHOP.town}, ${SHOP.district} (${SHOP.state}).${one}${packs} `
    + `Home delivery only in ${SHOP.town} (PIN ${SHOP.pin}), not available outside ${SHOP.town}. Order on qualitywala.co.in or WhatsApp for delivery within 0–2 days (free home delivery), or pick up from the shop. Pay by UPI once the shop confirms your order.`;
}

// ── 4. PRODUCT PAGE ────────────────────────────────────
function productPage(p, D) {
  const aisleUrl = `${SITE}/c/${D.aisleSlug[p.aisle]}/`;
  const crumbs = [['Home', SITE + '/'], [p.aisle, aisleUrl], [p.name, p.url]];
  const sizes = p.priced.map(v => v.size ? `${v.size} ${rupees(v.price)}` : rupees(v.price)).join(', ');
  const hi = HI[p.aisle] ? ` (${HI[p.aisle]})` : '';
  const title = `${p.name}${p.priced.length === 1 && p.priced[0].size ? ' ' + p.priced[0].size : ''} – Price in Aklera | Quality Wala`;
  const desc = trunc(`Buy ${p.name}${p.brand ? ' (' + p.brand + ')' : ''} at Quality Wala, Aklera, Jhalawar.${sizes ? ' ' + sizes + '.' : ''} Home delivery in Aklera or shop pickup. Order on WhatsApp.`, 160);
  const avail = v => v.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock';
  const productLD = {
    '@context': 'https://schema.org', '@type': 'Product', name: p.name, sku: p.slug, url: p.url,
    ...(p.img ? { image: [thumb(p.img, 800)] } : {}),
    ...(p.brand ? { brand: { '@type': 'Brand', name: p.brand } } : {}),
    category: [p.aisle, p.filter].filter(Boolean).join(' > '),
    description: describe(p),
    ...(p.priced.length ? {
      offers: p.priced.map(v => ({
        '@type': 'Offer', name: [p.name, v.label].filter(Boolean).join(' '),
        url: p.url + v.query,
        price: v.price.toFixed(2), priceCurrency: 'INR', availability: avail(v),
        itemCondition: 'https://schema.org/NewCondition',
        seller: { '@type': 'Organization', name: SHOP.name },
      })),
    } : {}),
  };
  const first = p.variants.find(v => v.inStock && v.price > 0) || p.priced[0] || p.variants[0];
  const varBtns = p.variants.map((v, i) => `<button type="button" class="var${v === first ? ' sel' : ''}${v.inStock ? '' : ' oos'}" data-size="${esc(v.size)}" data-label="${esc(v.label)}" data-price="${v.price}" data-mrp="${v.mrp || 0}" data-stock="${v.inStock ? 1 : 0}"><b>${esc(v.label || 'Standard')}</b><span>${v.price > 0 ? rupees(v.price) : 'Ask price'}</span></button>`).join('');
  const related = sortCards(D.aisleList.find(a => a.name === p.aisle).items.filter(x => x !== p && x.places.some(pl => pl[1] === p.filter))).slice(0, 10);
  const relatedMore = related.length < 10 ? sortCards(D.aisleList.find(a => a.name === p.aisle).items.filter(x => x !== p && !related.includes(x))).slice(0, 10 - related.length) : [];
  const waText = v => `Hi Quality Wala, I want to order: ${p.name}${v && v.size ? ' ' + v.size : ''}${v && v.price ? ' (' + rupees(v.price) + ')' : ''}\n\nMy name: \nMy address in Aklera (with PIN): `;
  const others = p.places.slice(1).map(([a]) => `<a href="/c/${D.aisleSlug[a]}/">${esc(a)}</a>`);

  return head({ title, desc, url: p.url, image: p.img ? thumb(p.img, 800) : '', jsonld: [productLD, crumbsLD(crumbs)] }) + `
${crumbsHTML(crumbs)}
<article class="prod">
  <div class="pic">${p.img ? `<img src="${esc(thumb(p.img, 700))}" alt="${esc(p.name)}" width="700" height="700">` : ICON.bag}</div>
  <div>
    ${p.brand ? `<a class="brand" href="/b/${D.brandSlug[p.brand]}/">${esc(p.brand)}</a>` : ''}
    <h1>${esc(p.name)}</h1>
    <div class="big" id="price">${first && first.price > 0 ? rupees(first.price) : 'Ask for price'}<s id="pmrp" style="font-size:16px;color:var(--muted);font-weight:600;margin-left:8px">${first && first.mrp ? rupees(first.mrp) : ''}</s><small id="psize">${esc(first && first.label || '')}</small></div>
    <div class="stock ${first && first.inStock ? 'in' : 'out'}" id="stock">${first && first.inStock ? 'In stock at the shop' : 'Out of stock right now'}</div>
    ${p.variants.length > 1 ? `<div class="vlabel">Choose size</div><div class="vars" id="vars">${varBtns}</div>` : ''}
    <div class="btns">
      <a class="btn main" href="/?q=${encodeURIComponent(p.name)}">${ICON.cart} Add to cart in shop</a>
      <a class="btn wa" id="wa" href="https://wa.me/${SHOP.wa}?text=${encodeURIComponent(waText(first))}" target="_blank" rel="noopener">${ICON.wa} Order on WhatsApp</a>
    </div>
    <div class="info">
      <span><b>Free delivery, only in Aklera (PIN ${SHOP.pin})</b> · We cannot deliver outside Aklera · Shop pickup · Pay by UPI</span>
      <span>Minimum order ${rupees(SHOP.minOrder)}. Pay by UPI after the shop confirms your order. <a href="/delivery-and-returns/">Delivery &amp; returns</a></span>
      <span><a href="${SHOP.maps}" target="_blank" rel="noopener">${SHOP.street}, ${SHOP.town}</a> · <a href="tel:${SHOP.phone}">${SHOP.phoneShow}</a></span>
    </div>
    <p class="about">${esc(describe(p))} <a href="${aisleUrl.replace(SITE, '')}">More ${esc(p.aisle)} →</a></p>
  </div>
</article>
${related.length + relatedMore.length ? `<h2>More in ${esc(p.filter && p.filter !== 'Others' ? p.filter : p.aisle)}</h2><div class="grid">${related.concat(relatedMore).map(card).join('')}</div>` : ''}
<script>
(function(){
  var vars=document.getElementById('vars'); if(!vars) return;
  var name=${ld(p.name)}, fmt=function(n){return '\\u20b9'+(Math.round(n*100)/100).toLocaleString('en-IN')};
  function choose(b){
    [].forEach.call(vars.children,function(x){x.classList.toggle('sel',x===b)});
    var price=+b.dataset.price, size=b.dataset.size, ok=b.dataset.stock==='1';
    document.getElementById('price').firstChild.nodeValue=price>0?fmt(price):'Ask for price';
    document.getElementById('psize').textContent=b.dataset.label;
    document.getElementById('pmrp').textContent=+b.dataset.mrp?fmt(+b.dataset.mrp):'';
    var s=document.getElementById('stock'); s.className='stock '+(ok?'in':'out'); s.textContent=ok?'In stock at the shop':'Out of stock right now';
    document.getElementById('wa').href='https://wa.me/${SHOP.wa}?text='+encodeURIComponent('Hi Quality Wala, I want to order: '+name+(size?' '+size:'')+(price>0?' ('+fmt(price)+')':''));
  }
  vars.addEventListener('click',function(e){var b=e.target.closest('.var'); if(b) choose(b);});
  var qs=new URLSearchParams(location.search), want=qs.get('size'), wantPrice=qs.get('price');
  if(want){[].some.call(vars.children,function(b){if(b.dataset.size.toLowerCase()===want.toLowerCase()){choose(b);return true}});}
  else if(wantPrice){[].some.call(vars.children,function(b){if(!b.dataset.size&&+b.dataset.price===+wantPrice){choose(b);return true}});}
})();
</script>
` + foot();
}

// ── 5. AISLE / BRAND / ALL-PRODUCTS PAGES ──────────────
function listPage({ kind, name, hi, slug, items }, D) {
  const url = `${SITE}/${kind}/${slug}/`;
  const crumbs = [['Home', SITE + '/'], [name, url]];
  const inStock = items.filter(p => p.available).length;
  const lower = name.toLowerCase();
  const title = kind === 'c' ? `${name} in Aklera${hi ? ' (' + hi + ')' : ''} – Prices | Quality Wala` : `${name} Products in Aklera – Prices | Quality Wala`;
  const desc = trunc(kind === 'c'
    ? `Buy ${lower} in Aklera at Quality Wala. ${items.length} products with prices${hi ? ' — ' + hi : ''}. Home delivery in Aklera, order on WhatsApp.`
    : `${name} products at Quality Wala, Aklera: ${items.slice(0, 4).map(p => p.name).join(', ')} and more. See prices and order on WhatsApp.`, 160);
  const subs = kind === 'c'
    ? [...new Set(items.flatMap(p => p.places.filter(pl => pl[0] === name).map(pl => pl[1] || 'Others')))]
    : [];
  const groups = subs.length > 1
    ? subs.map(f => [f, sortCards(items.filter(p => p.places.some(pl => pl[0] === name && (pl[1] || 'Others') === f)))]).sort((a, b) => (a[0] === 'Others') - (b[0] === 'Others') || b[1].length - a[1].length)
    : [[null, sortCards(items)]];
  const listLD = {
    '@context': 'https://schema.org', '@type': 'ItemList', name: kind === 'c' ? `${name} at Quality Wala, Aklera` : `${name} at Quality Wala, Aklera`,
    itemListElement: sortCards(items).slice(0, 100).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: p.url, name: p.name })),
  };
  const brandsHere = kind === 'c' ? [...new Set(items.map(p => p.brand).filter(Boolean))].slice(0, 30) : [];
  return head({ title, desc, url, jsonld: [listLD, crumbsLD(crumbs)] }) + `
${crumbsHTML(crumbs)}
<h1>${esc(kind === 'c' ? name : name + ' products')}${hi ? ` <span class="hi">· ${esc(hi)}</span>` : ''}</h1>
<p class="sub">${items.length} products at Quality Wala, ${SHOP.town}${inStock < items.length ? ` · ${inStock} in stock now` : ''}. Tap a product for sizes and prices.</p>
${brandsHere.length > 1 ? `<div class="chips">${brandsHere.map(b => `<a href="/b/${D.brandSlug[b]}/">${esc(b)}</a>`).join('')}</div>` : ''}
${groups.map(([f, list]) => `<section class="sec">${f ? `<h2>${esc(f)}</h2>` : ''}<div class="grid">${list.map(card).join('')}</div></section>`).join('\n')}
` + foot();
}

function allProductsPage(D) {
  const url = `${SITE}/products/`;
  const crumbs = [['Home', SITE + '/'], ['All products', url]];
  return head({
    title: `All Products & Prices – Quality Wala, Aklera`,
    desc: `Full list of ${D.products.length} products at Quality Wala, Aklera (Jhalawar): snacks, dairy, chocolates, ice-cream, cold drinks, masale and more.`,
    url, jsonld: [crumbsLD(crumbs)],
  }) + `
${crumbsHTML(crumbs)}
<h1>All products</h1>
<p class="sub">${D.products.length} products in ${D.aisleList.length} aisles at Quality Wala, ${SHOP.town}.</p>
<h2>Aisles</h2>
<div class="chips">${D.aisleList.map(a => `<a href="/c/${a.slug}/">${esc(a.name)} <small>${a.items.length}</small></a>`).join('')}</div>
<h2>Brands</h2>
<div class="chips">${D.brandList.map(b => `<a href="/b/${b.slug}/">${esc(b.name)} <small>${b.items.length}</small></a>`).join('')}</div>
${D.aisleList.map(a => `<section class="sec"><h2><a href="/c/${a.slug}/">${esc(a.name)}</a>${a.hi ? ` <span class="hi">· ${esc(a.hi)}</span>` : ''}</h2>
<ul class="alist">${a.items.slice().sort((x, y) => x.name.localeCompare(y.name)).map(p => `<li><a href="/p/${p.slug}/">${esc(p.name)}</a></li>`).join('')}</ul></section>`).join('\n')}
` + foot();
}

// ── 6. SHOP APP: add crawlable links to its footer ─────
function shopIndex(D) {
  let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
  const nav = `<nav class="seo-links" aria-label="Browse Quality Wala">
  <span class="sl-h">Shop by aisle</span>
  <span class="sl-row">${D.aisleList.map(a => `<a href="/c/${a.slug}/">${esc(a.name)}</a>`).join(' · ')}</span>
  <span class="sl-h">Top brands</span>
  <span class="sl-row">${D.brandList.slice(0, 24).map(b => `<a href="/b/${b.slug}/">${esc(b.name)}</a>`).join(' · ')}</span>
  <span class="sl-row"><a href="/products/">See all ${D.products.length} products →</a></span>
</nav>`;
  if (!html.includes('<!--SEO-LINKS-->')) throw new Error('site/index.html is missing the <!--SEO-LINKS--> marker');
  return html.replace('<!--SEO-LINKS-->', nav);
}

// ── 7. MERCHANT CENTER FEED ────────────────────────────
function feed(D) {
  const items = [];
  const skipped = { noPrice: 0, noImage: 0 };
  const usedIds = new Set();
  for (const p of D.products) {
    if (!p.img) { skipped.noImage += p.priced.length || 1; continue; }
    if (!p.priced.length) { skipped.noPrice++; continue; }
    for (const v of p.priced) {
      // IDs must be unique, or Merchant Center keeps only one of the clashing items.
      let id = v.label ? `${p.slug}-${slugify(v.label)}` : p.slug;
      if (usedIds.has(id)) id = `${id}-rs${String(v.price).replace('.', '-')}`;
      for (let n = 2; usedIds.has(id); n++) id = id.replace(/-\d+$/, '') + '-' + n;
      if (id.length > 50) id = id.slice(0, 41) + '-' + crypto.createHash('md5').update(id).digest('hex').slice(0, 8);
      usedIds.add(id);
      const title = trunc([p.name, v.label].filter(Boolean).join(' '), 150);
      items.push(`<item>
<g:id>${xml(id)}</g:id>
<title>${xml(title)}</title>
<description>${xml(describe(p, v))}</description>
<link>${xml(p.url + v.query)}</link>
<g:image_link>${xml(p.img)}</g:image_link>
<g:availability>${v.inStock ? 'in_stock' : 'out_of_stock'}</g:availability>
<g:price>${(v.mrp || v.price).toFixed(2)} INR</g:price>${v.mrp ? `\n<g:sale_price>${v.price.toFixed(2)} INR</g:sale_price>` : ''}
${p.brand ? `<g:brand>${xml(p.brand)}</g:brand>\n` : ''}<g:condition>new</g:condition>
<g:identifier_exists>no</g:identifier_exists>
<g:item_group_id>${xml(p.slug.slice(0, 50))}</g:item_group_id>
${v.size ? `<g:size>${xml(v.size)}</g:size>\n` : ''}<g:product_type>${xml([p.aisle, p.filter].filter(Boolean).join(' > '))}</g:product_type>
</item>`);
    }
  }
  const out = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
<title>Quality Wala, Aklera</title>
<link>${SITE}/</link>
<description>Products at Quality Wala, Aklera (Jhalawar, Rajasthan)</description>
${items.join('\n')}
</channel>
</rss>
`;
  return { out, count: items.length, skipped };
}

// ── DELIVERY & RETURNS PAGE (linked from Merchant Center) ──
function policyPage() {
  const url = `${SITE}/delivery-and-returns/`;
  return head({ title: 'Delivery & Returns | Quality Wala, Aklera', desc: `Free home delivery in Aklera in 0–2 days on orders of ${rupees(SHOP.minOrder)}+. Damaged, expired or wrong items are replaced or refunded.`, url, jsonld: [crumbsLD([['Home', SITE + '/'], ['Delivery & returns', url]])] }) + `
${crumbsHTML([['Home', SITE + '/'], ['Delivery & returns', url]])}
<h1>Delivery &amp; returns</h1>
<p class="sub">Quality Wala, ${SHOP.street}, ${SHOP.town} · Last updated ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
<div class="info" style="font-size:14.5px;color:#334139;gap:8px">
  <b style="font-size:16px">Delivery</b>
  <span>• We deliver <b>only</b> to homes in ${SHOP.town} (PIN ${SHOP.pin}). We cannot deliver to any other town, district or state.</span>
  <span>• Orders are delivered within 0–2 days, usually the same day.</span>
  <span>• Minimum order: ${rupees(SHOP.minOrder)}.</span>
  <span>• Home delivery is <b>free</b>.</span>
  <span>• Pickup from the shop is always free.</span>
  <span>• Place your order first — no payment needed yet. The shop confirms stock and the final bill on WhatsApp, then you pay by UPI and send the payment screenshot.</span>
</div>
<div class="info" style="font-size:14.5px;color:#334139;gap:8px;margin-top:14px">
  <b style="font-size:16px">Returns &amp; replacements</b>
  <span>• If an item reaches you <b>damaged, defective, expired or wrong</b> because of our mistake, we will <b>replace it or refund it</b>.</span>
  <span>• Please tell us at delivery, or on WhatsApp within 24 hours of delivery, with a photo of the item.</span>
  <span>• We can't take back items for other reasons, such as a change of mind, opened or used items, or damage after delivery.</span>
  <span>• Refunds are given in cash or by UPI.</span>
</div>
<div class="btns"><a class="btn wa" href="https://wa.me/${SHOP.wa}" target="_blank" rel="noopener">${ICON.wa} WhatsApp the shop</a><a class="btn main" href="tel:${SHOP.phone}">Call ${SHOP.phoneShow}</a></div>
` + foot();
}

// ── 8. SITEMAP / ROBOTS / 404 ──────────────────────────
function sitemap(D) {
  const u = (loc, extra = '') => `<url><loc>${xml(loc)}</loc><lastmod>${TODAY}</lastmod>${extra}</url>`;
  const urls = [u(SITE + '/'), u(SITE + '/products/'), u(SITE + '/delivery-and-returns/')]
    .concat(D.aisleList.map(a => u(`${SITE}/c/${a.slug}/`)))
    .concat(D.brandList.map(b => u(`${SITE}/b/${b.slug}/`)))
    .concat(D.products.map(p => u(p.url, p.img ? `<image:image><image:loc>${xml(thumb(p.img, 800))}</image:loc></image:image>` : '')));
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.join('\n')}
</urlset>
`;
}

// ── RUN ────────────────────────────────────────────────
const csv = await getCSV();
const D = build(csv);
if (D.products.length < 5) throw new Error(`Only ${D.products.length} products found — not publishing a broken site.`);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(SRC)) if (f !== 'index.html') fs.cpSync(path.join(SRC, f), path.join(OUT, f), { recursive: true });

write('index.html', shopIndex(D));
write('assets/seo.css', CSS);
for (const p of D.products) write(`p/${p.slug}/index.html`, productPage(p, D));
for (const a of D.aisleList) write(`c/${a.slug}/index.html`, listPage({ kind: 'c', ...a }, D));
for (const b of D.brandList) write(`b/${b.slug}/index.html`, listPage({ kind: 'b', ...b }, D));
write('products/index.html', allProductsPage(D));
// Old address of the renamed aisle keeps working.
write('c/churan-mukhwas/index.html', `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/c/mukhwas-digestives/"><link rel="canonical" href="${SITE}/c/mukhwas-digestives/"><a href="/c/mukhwas-digestives/">Mukhwas &amp; Digestives</a>`);
const F = feed(D);
write('merchant-feed.xml', F.out);
write('sitemap.xml', sitemap(D));
write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
write('404.html', head({ title: 'Page not found | Quality Wala', desc: 'This page is not available.', url: SITE + '/' }) +
  `<h1 style="margin-top:28px">This page isn't here</h1><p class="sub">The product may have been removed or renamed.</p><div class="btns"><a class="btn main" href="/">${ICON.cart} Open the shop</a><a class="btn wa" href="/products/">See all products</a></div>` + foot());
write('.nojekyll', '');
write('delivery-and-returns/index.html', policyPage());

console.log(`Built ${D.products.length} product pages, ${D.aisleList.length} aisle pages, ${D.brandList.length} brand pages.`);
console.log(`Merchant feed: ${F.count} items (skipped: ${F.skipped.noImage} without image, ${F.skipped.noPrice} without price).`);
