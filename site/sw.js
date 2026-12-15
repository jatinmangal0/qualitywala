/* Quality Wala service worker — keeps the shop and product photos on the phone,
   so repeat visits open fast and work even on a weak or no connection. */
const VERSION = 'qw-v1';
const SHELL = VERSION + '-shell', IMGS = 'qw-img-v1', MAX_IMGS = 600;
const SHELL_FILES = ['/', '/manifest.webmanifest', '/favicon-48.png', '/favicon-192.png', '/icon-192.png', '/logo-96.jpg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== IMGS).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
async function trim(name, max) {
  const c = await caches.open(name), keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);   // oldest first
}

self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;            // orders (POST) go straight to the network
  const url = new URL(req.url);

  // 1) The page itself: always try the internet first (so updates show at once), fall back to the saved copy.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await Promise.race([fetch(req), timeout(6000)]);
        if (res && res.ok) { const c = await caches.open(SHELL); c.put('/', res.clone()); }
        return res;
      } catch (err) {
        return (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }

  // 2) Product photos from Cloudinary: use the saved copy if we have it, otherwise download once and save.
  if (url.hostname === 'res.cloudinary.com') {
    e.respondWith((async () => {
      const c = await caches.open(IMGS);
      const hit = await c.match(req.url);
      if (hit) return hit;
      try {
        const res = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
        if (res.ok) { c.put(req.url, res.clone()); trim(IMGS, MAX_IMGS); }
        return res;
      } catch (err) {
        try { return await fetch(req); } catch (e2) { return Response.error(); }
      }
    })());
    return;
  }

  // 3) Our own icons/logo: saved copy first.
  if (url.origin === self.location.origin && /\.(png|jpe?g|webp|svg|webmanifest)$/.test(url.pathname)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) caches.open(SHELL).then(c => c.put(req, res.clone()));
      return res;
    })));
  }
  // Everything else (price sheet, fonts, WhatsApp) goes to the network as usual; the price list
  // is already kept on the phone by the page itself.
});
