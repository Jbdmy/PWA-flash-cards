// Service worker : met l'app shell en cache pour un usage 100 % hors-ligne.
// Stratégie : cache d'abord, puis mise à jour du cache en arrière-plan (stale-while-revalidate).

const CACHE = 'flashcards-v5';
const APP_SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/sm2.js',
  'js/store.js',
  'js/content.js',
  'js/sync.js',
  'js/home.js',
  'data/demo-cards.json',
  'vendor/highlight.min.js',
  'fonts/space-grotesk-latin-600-normal.woff2',
  'fonts/space-grotesk-latin-700-normal.woff2',
  'fonts/inter-latin-400-normal.woff2',
  'fonts/inter-latin-500-normal.woff2',
  'fonts/jetbrains-mono-latin-400-normal.woff2',
  'fonts/jetbrains-mono-latin-500-normal.woff2',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

// L'offre gratuite de ngrok peut intercaler une page d'avertissement ; cet en-tête la contourne.
const NGROK = { 'ngrok-skip-browser-warning': '1' };
const fetchFresh = (url) => fetch(new Request(url, { headers: NGROK, cache: 'no-cache' }));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      for (const path of APP_SHELL) {
        const res = await fetchFresh(path);
        if (!res.ok) throw new Error(`Précache impossible : ${path}`);
        await cache.put(path === './' ? 'index.html' : path, res);
      }
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // L'API ne passe jamais par le cache : le navigateur va directement au réseau.
  if (url.pathname.startsWith('/api/')) return;
  // Toute navigation sert l'app shell.
  const key = request.mode === 'navigate' ? 'index.html' : request;

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(key, { ignoreSearch: true });
      const network = fetchFresh(request.mode === 'navigate' ? 'index.html' : request.url)
        .then((res) => {
          if (res.ok) cache.put(key, res.clone());
          return res;
        })
        .catch(() => cached || Response.error());
      if (cached) {
        event.waitUntil(network);
        return cached;
      }
      return network;
    }),
  );
});
