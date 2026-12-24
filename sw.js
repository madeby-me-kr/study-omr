/* StudyOMR Service Worker (Offline-First PWA Shell) */
const CACHE_NAME = 'studyomr-shell-v4';
const APP_SHELL_URLS = [
  './',
  './index.html',
  './privacy.html',
  './terms.html',
  './styles.css',
  './manifest.json',
  './icons/icon.svg',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js',
  './js/storage.js',
  './js/omr_engine.js',
  './js/formatter.js',
  './js/ai_adapter.js',
  './js/sync_adapter.js',
  './js/cloudConfig.js',
  './js/cloudClient.js',
  './js/admobClient.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_URLS)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never cache cross-origin APIs (Supabase Auth/REST/Functions or AI providers)
  if (url.origin !== self.location.origin) return;

  // Network-first for HTML navigation so updates arrive promptly
  if (req.mode === 'navigate' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => undefined);
          return res;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  // Cache-first for static app shell assets
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => undefined);
        }
        return res;
      });
    })
  );
});
