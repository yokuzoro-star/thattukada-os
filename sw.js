// Service worker: makes the app open with no internet (offline app shell).
// Business data is in IndexedDB, not here. Cloud (Supabase) requests are never cached.
// IMPORTANT: bump VERSION on every deployment so devices download the new files.
const VERSION = 'v2.1.0';
const CACHE = `thattukada-os-${VERSION}`;
const SHELL = [
  './', './index.html', './manifest.webmanifest',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
  './src/ui/styles.css', './src/ui/app.js', './src/ui/dom.js', './src/ui/charts.js', './src/ui/ui-common.js',
  './src/ui/views/setup.js', './src/ui/views/dashboard.js', './src/ui/views/billing.js', './src/ui/views/products.js',
  './src/ui/views/inventory.js', './src/ui/views/purchases.js', './src/ui/views/expenses.js', './src/ui/views/customers.js',
  './src/ui/views/cash.js', './src/ui/views/reports.js', './src/ui/views/settings.js',
  './src/core/ids.js', './src/core/time.js', './src/core/money.js', './src/core/units.js',
  './src/data/schema.js', './src/data/idb-adapter.js', './src/data/repo.js', './src/data/stock-cache.js',
  './src/domain/common.js', './src/domain/auth.js', './src/domain/setup.js', './src/domain/products.js', './src/domain/inventory.js',
  './src/domain/customers.js', './src/domain/billing.js', './src/domain/purchases.js', './src/domain/expenses.js',
  './src/domain/cash.js', './src/domain/reports.js', './src/domain/backup.js',
  './src/sync/sync-engine.js', './src/sync/supabase-adapter.js',
  // v2.1: Lottery, Other Sales and the All businesses page
  './src/ui/biz-common.js', './src/ui/views/home.js', './src/ui/views/lottery.js', './src/ui/views/other.js',
  './src/domain/module-expenses.js', './src/domain/upgrade.js', './src/domain/docno.js',
  './src/domain/lottery.js', './src/domain/other-sales.js', './src/domain/overview.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('thattukada-os-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // cloud API etc: straight to network
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch {
      if (req.mode === 'navigate') return (await cache.match('./index.html')) || Response.error();
      return Response.error();
    }
  })());
});
