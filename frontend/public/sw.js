const nameOfCache = 'echo-shell-v1'
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(nameOfCache)
  const page = await fetch('/', {cache: 'reload'})
  const html = await page.clone().text()
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1])
  await cache.addAll([...assets, '/capture.js?v=2', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon-512.png'])
  await cache.put('/', page)
})()))
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== location.origin) return
  event.respondWith(fetch(event.request).catch(async () =>
    (await caches.match(event.request)) || Response.error()))
})
