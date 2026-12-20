// Service worker mínimo: permite instalar la app y abrirla sin conexión.
// Red primero para los archivos de la app (así las actualizaciones llegan al momento);
// lo de Google (Drive, login, fuentes) nunca pasa por aquí.
const CACHE = 'nadir-app-v8';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/auth.js', 'js/config.js', 'js/drive.js', 'js/editor.js', 'js/store.js', 'js/render.js', 'js/map.js', 'manifest.webmanifest', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});
