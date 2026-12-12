const CACHE_NAME = 'nanaka-piano-v4';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './js/app.js',
  './js/theory.js',
  './js/scoreEngine.js',
  './js/renderer.js',
  './js/library.js',
  './js/synth.js',
  './js/dsp.js',
  './js/micEngine.js',
  './js/rhythmJudge.js',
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

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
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

// Network-first for same-origin GETs, falling back to cache on network failure OR non-OK responses
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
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
