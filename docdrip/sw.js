// Keeps DocDrip working offline. It only ever stores DocDrip's own files, never a document.
const CACHE = 'docdrip-1'; // the same name as in engine.js
const SHELL = ['./', 'style.css', 'app.js', 'zip.js', 'worker.js', 'engine.js', 'old-office.js', 'clean.js', 'pictures.js', 'formats.js', 'tables.js', 'slides.js', 'scans.js', 'icon.svg', 'picbrew.svg', 'licences.txt',
  'fonts/inter-tight-latin-wght-normal.woff2', 'fonts/inter-tight-latin-ext-wght-normal.woff2', 'fonts/instrument-serif-latin-400-italic.woff2'];

self.addEventListener('install', (e) => e.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll(SHELL);
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('docdrip-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // The engine never changes under the same address, so the kept copy is always right.
    const engine = url.pathname.includes('/engine/');
    if (engine) { const kept = await cache.match(e.request); if (kept) return kept; }
    try {
      const fresh = await fetch(e.request);
      if (fresh.ok && !engine) e.waitUntil(cache.put(e.request, fresh.clone()).catch(() => {}));
      return fresh;
    } catch (error) {
      const kept = await cache.match(e.request, { ignoreSearch: true });
      if (kept) return kept;
      throw error;
    }
  })());
});
