'use strict';
/* Çevrimdışı öncelik: önce önbellekten aç, arka planda güncelle.
   Yeni sürüm bir sonraki açılışta görünür. */
const CACHE = 'reperto-shell-v80';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'tools.js', 'export.js', 'web.js', 'qr.js', 'sync.js', 'manifest.webmanifest', 'icon.png'];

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

// Android "Paylaş → Repertone": içeriği geçici saklayıp uygulamayı açar
const receiveShare = async (request) => {
  try {
    const form = await request.formData();
    const files = form.getAll('images').filter((f) => f && f.size).slice(0, 6);
    await caches.delete('repertone-share');
    const cache = await caches.open('repertone-share');
    await Promise.all(files.map((file, i) => cache.put(`share/file-${i}`, new Response(file))));
    await cache.put('share/meta', new Response(JSON.stringify({
      title: form.get('title') || '', text: form.get('text') || '', files: files.length,
    })));
  } catch { /* okunamazsa uygulama boş açılır */ }
  return Response.redirect('./?shared=1', 303);
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/share-target')) {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;

  if (new URL(request.url).searchParams.has('vcheck')) return; // sürüm kontrolü: önbelleği atla, doğrudan sunucuya git

  const key = request.url.split(/[?#]/)[0];
  const cached = caches.open(CACHE).then((c) => c.match(key));
  const fresh = fetch(request.url, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) {
      const cache = await caches.open(CACHE);
      await cache.put(key, response.clone());
    }
    return response;
  });

  event.respondWith(cached.then((hit) => hit || fresh));
  event.waitUntil(fresh.catch(() => {}));
});
