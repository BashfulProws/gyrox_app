// Network-first service worker: always fetch the latest app, fall back to cache if offline.
const CACHE = 'gyrox-v11';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (req.headers.has('range') || req.destination === 'video' || req.destination === 'audio') return; // let the browser stream media
  // no-cache: always check with the server, so a new release shows up on the next refresh
  // (GitHub Pages otherwise lets browsers reuse files for 10 minutes).
  e.respondWith(
    fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => { const copy = res.clone(); if (res.ok) caches.open(CACHE).then((c) => c.put(req, copy)); return res; })
      .catch(() => caches.match(req)),
  );
});
