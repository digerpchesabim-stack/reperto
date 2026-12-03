'use strict';
/* Çevrimdışı öncelik: önce önbellekten aç, arka planda güncelle.
   Yeni sürüm bir sonraki açılışta görünür. */
const CACHE = 'reperto-shell-v11';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'tools.js', 'manifest.webmanifest', 'icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Aynı github.io alan adındaki diğer uygulamaların önbelleğine dokunma
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('reperto-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;

  const cached = caches.open(CACHE).then((c) => c.match(request, { ignoreSearch: true }));
  const fresh = fetch(request.url, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  });

  event.respondWith(cached.then((hit) => hit || fresh));
  event.waitUntil(fresh.catch(() => {}));
});
