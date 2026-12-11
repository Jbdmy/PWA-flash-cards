// Service worker : l'app est servie uniquement depuis le cache, sans jamais attendre le réseau.
// Une nouvelle version se télécharge en entier (tout ou rien) et s'active quand l'app a été fermée :
// deux versions ne se mélangent jamais. VERSION est calculée par `npm run release`.

const VERSION = '60c3f76e3b7e';
const PREFIX = 'flashcards-';
const CACHE = PREFIX + VERSION;
const APP_SHELL = [
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/sm2.js',
  'js/store.js',
  'js/content.js',
  'js/data.js',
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

self.addEventListener('install', (event) => {
  // addAll échoue en bloc si un seul fichier manque : l'ancienne version reste alors en place.
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(APP_SHELL.map((p) => new Request(p, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  // Seuls les caches de cette app : d'autres sites peuvent partager le même domaine github.io.
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const key = request.mode === 'navigate' ? 'index.html' : request;
  event.respondWith(
    caches.open(CACHE)
      .then((cache) => cache.match(key, { ignoreSearch: true, ignoreVary: true }))
      .then((cached) => cached || fetch(request)),
  );
});
