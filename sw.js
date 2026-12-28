/* VOITH TURBO — Precision Metrology OS • Service Worker (Offline-First Real) */
const CACHE_VERSION = 'voith-metrology-os-v16-32';
const FONT_CACHE = 'voith-fonts-v1';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './solicitar.html',
  './modules/voith-upgrade-suite.js',
  './modules/voith-visual-pro.js',
  './modules/voith-inventory-pro.js',
  './modules/voith-requests.js',
  './modules/voith-realtime.js',
  './modules/voith-full-backup.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) =>
        Promise.allSettled(
          APP_SHELL.map((u) => cache.add(new Request(u, { cache: 'reload' })))
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k !== CACHE_VERSION && k !== FONT_CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SW_TIMEOUT')), ms);
    fetch(request)
      .then((res) => { clearTimeout(timer); resolve(res); })
      .catch((err) => { clearTimeout(timer); reject(err); });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Nunca intercepta APIs de dados em tempo real (Supabase, IA, GitHub, QR)
  if (
    url.hostname.includes('supabase.co') ||
    (url.hostname.includes('googleapis.com') && !url.hostname.includes('fonts.googleapis.com')) ||
    url.hostname.includes('api.github.com') ||
    url.hostname.includes('raw.githubusercontent.com') ||
    url.hostname.includes('qrserver.com') ||
    url.hostname.includes('quickchart.io')
  ) {
    return;
  }

  // Fontes Google: Cache-First (carregamento instantâneo)
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // Apenas recursos do mesmo domínio (HTML, JS, CSS, manifest)
  if (url.origin !== self.location.origin) return;

  // Network-First com timeout curto (2.2s): sempre pega deploy novo online, abre <0.3s offline/Wi-Fi ruim
  event.respondWith(
    fetchWithTimeout(req, 2200)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') return caches.match('./index.html', { ignoreSearch: true });
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
      )
  );
});
