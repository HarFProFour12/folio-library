const CACHE = 'folio-shell-v12';
const shell = ['./','./index.html','./styles.css?v=12','./app.js?v=12','./config.js?v=12','./capture.js?v=12','./locale.js?v=12','./batch-store.js?v=12','./vendor/qrcode-generator.js?v=12','./manifest.webmanifest',
  './assets/icon-180.png','./assets/icon-192.png','./assets/icon-512.png'];
const urls = new Set(shell.map(path => new URL(path,self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([...urls].map(url => new Request(url,{cache:'reload'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('folio-shell-') && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const requestUrl = new URL(event.request.url);
  // Language preferences change the rendered page, not the cached HTML.
  if (event.request.mode === 'navigate') requestUrl.searchParams.delete('lang');
  if (event.request.method !== 'GET' || !urls.has(requestUrl.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(event.request,{cache:'reload'});
      if (response.ok) await cache.put(requestUrl.href,response.clone());
      return response;
    } catch {
      return (await cache.match(requestUrl.href)) || Response.error();
    }
  })());
});
