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

const NETWORK_TIMEOUT_MS = 2200;

async function fetchAndCache(request) {
  const res = await fetch(request);
  if (res && res.ok) {
    const copy = res.clone();
    try {
      const cache = await caches.open(CACHE_VERSION);
      await cache.put(request, copy);
    } catch (_) {}
  }
  return res;
}

function raceWithTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('SW_TIMEOUT'));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function matchCached(request) {
  const cached = await caches.match(request, { ignoreSearch: true });
  if (cached) return cached;
  if (request.mode === 'navigate') return caches.match('./index.html', { ignoreSearch: true });
  return null;
}

function offlineResponse() {
  return new Response('Offline', { status: 503, statusText: 'Offline' });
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

  // Network-First: o timeout de 2.2s só antecipa o cache quando já existe cache salvo.
  // Sem cache, aguarda a rede real para evitar 503 "Offline" falso em conexões lentas.
  event.respondWith((async () => {
    const networkPromise = fetchAndCache(req);
    event.waitUntil(networkPromise.then(() => {}, () => {}));

    const cached = await matchCached(req).catch(() => null);

    if (!cached) {
      try {
        return await networkPromise;
      } catch (_) {
        return offlineResponse();
      }
    }

    try {
      return await raceWithTimeout(networkPromise, NETWORK_TIMEOUT_MS);
    } catch (_) {
      return cached;
    }
  })());
});
