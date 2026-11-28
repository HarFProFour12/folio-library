const CACHE = 'folio-shell-v4';
const shell = ['./','./index.html','./styles.css','./app.js','./config.js','./capture.js','./locale.js','./manifest.webmanifest',
  './assets/icon-180.png','./assets/icon-192.png','./assets/icon-512.png'];
const urls = new Set(shell.map(path => new URL(path,self.registration.scope).href));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(shell)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('folio-shell-') && key !== CACHE).map(key => caches.delete(key)))));
});
self.addEventListener('fetch', event => {
  const requestUrl = new URL(event.request.url);
  // The language switch uses a query on the shell, including when a device is offline.
  if (event.request.mode === 'navigate' && requestUrl.searchParams.has('lang')) requestUrl.searchParams.delete('lang');
  if (event.request.method !== 'GET' || !urls.has(requestUrl.href)) return;
  event.respondWith(fetch(event.request).then(async response => {
    if (response.ok) await (await caches.open(CACHE)).put(event.request,response.clone());
    return response;
  }).catch(async () => (await caches.match(requestUrl.href)) || Response.error()));
});
