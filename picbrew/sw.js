// Keeps PicBrew working offline. It only ever stores PicBrew's own files, never a picture.
const CACHE = 'picbrew-1';
const SHELL = ['./', 'style.css', 'app.js', 'draw.js', 'sample.js', 'icon.svg',
  'fonts/inter-tight-latin-wght-normal.woff2', 'fonts/inter-tight-latin-ext-wght-normal.woff2', 'fonts/instrument-serif-latin-400-italic.woff2'];

self.addEventListener('install', (e) => e.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll(SHELL);
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('picbrew-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const fresh = await fetch(e.request);
      if (fresh.ok) e.waitUntil(cache.put(e.request, fresh.clone()).catch(() => {}));
      return fresh;
    } catch (error) {
      const kept = await cache.match(e.request, { ignoreSearch: true });
      if (kept) return kept;
      throw error;
    }
  })());
});
