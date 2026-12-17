const CACHE_NAME = 'nanaka-piano-v16';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css?v=15',
  './manifest.json',
  './js/app.js?v=15',
  './js/theory.js?v=15',
  './js/scoreEngine.js?v=15',
  './js/renderer.js?v=15',
  './js/library.js?v=15',
  './js/synth.js?v=15',
  './js/dsp.js?v=15',
  './js/micEngine.js?v=15',
  './js/rhythmJudge.js?v=15',
  './songs/index.json',
  './songs/morning-prelude.json',
  './songs/hanon-finger-warmup.json',
  './songs/twinkle-prep1-steady-bass.json',
  './songs/twinkle-prep2-intervals-touch.json',
  './songs/twinkle-prep3-broken-chords.json',
  './songs/twinkle-prep4-triads-eighths.json',
  './songs/twinkle-prep5-alberti-harmony.json',
  './songs/twinkle-lv1-steady-bass.json',
  './songs/twinkle-lv2-intervals-touch.json',
  './songs/twinkle-lv3-broken-chords.json',
  './songs/twinkle-lv4-triads-eighths.json',
  './songs/twinkle-lv5-alberti-harmony.json',
  './songs/cuckoo-prep1-waltz-sway.json',
  './songs/cuckoo-prep2-oom-pah-pah.json',
  './songs/cuckoo-prep3-arpeggios-ties.json',
  './songs/cuckoo-prep4-lilt-triads.json',
  './songs/cuckoo-prep5-flowing-waltz.json',
  './songs/cuckoo-lv1-waltz-sway.json',
  './songs/cuckoo-lv2-oom-pah-pah.json',
  './songs/cuckoo-lv3-arpeggios-ties.json',
  './songs/cuckoo-lv4-lilt-triads.json',
  './songs/cuckoo-lv5-flowing-waltz.json',
  './songs/minuet-in-g.json',
  './songs/moonlight-waltz.json',
  './songs/autumn-sketches.json',
  './songs/pathetique-mvt1-lv1-skeleton.json',
  './songs/pathetique-mvt1-lv2-rh-focus.json',
  './songs/pathetique-mvt1-lv3-lh-focus.json',
  './songs/beethoven-pathetique-mvt1.json',
  './songs/tchaikovsky-barcarolle-lv1-skeleton.json',
  './songs/tchaikovsky-barcarolle-lv2-rh-focus.json',
  './songs/tchaikovsky-barcarolle-lv3-lh-focus.json',
  './songs/tchaikovsky-barcarolle-complete.json',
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

// Network-first with ETag revalidation (`cache: 'no-cache'`) so installed PWAs always stay in sync
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const isNav = event.request.mode === 'navigate';
  const matchFallback = () =>
    caches.match(event.request).then((exact) => {
      if (exact) return exact;
      if (isNav) return caches.match('./index.html') || caches.match('./');
      return caches.match(event.request, { ignoreSearch: true });
    });

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          return res;
        }
        return matchFallback().then((cached) => cached || res);
      })
      .catch(() => matchFallback())
  );
});
