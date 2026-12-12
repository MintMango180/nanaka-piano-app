const CACHE_NAME = 'nanaka-piano-v5';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css?v=5',
  './manifest.json',
  './js/app.js?v=5',
  './js/theory.js?v=5',
  './js/scoreEngine.js?v=5',
  './js/renderer.js?v=5',
  './js/library.js?v=5',
  './js/synth.js?v=5',
  './js/dsp.js?v=5',
  './js/micEngine.js?v=5',
  './js/rhythmJudge.js?v=5',
  './songs/index.json',
  './songs/morning-prelude.json',
  './songs/hanon-finger-warmup.json',
  './songs/minuet-in-g.json',
  './songs/moonlight-waltz.json',
  './songs/autumn-sketches.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// Bypass GitHub Pages' 10-minute browser HTTP cache on install so new deploys take effect immediately
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        CORE_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'no-cache' })).then((res) => {
            if (res.ok) return cache.put(url, res);
          })
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network-first with ETag revalidation (`cache: 'no-cache'`) so online tablets never serve stale JS
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          return res;
        }
        return caches.match(event.request, { ignoreSearch: true }).then((cached) => cached || res);
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
