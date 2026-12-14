// Keeps the app working with weak or no signal.
// App files: network first so updates arrive, cached copy when offline.
// Map pieces (imagery, elevation, state land): served from saved offline areas when present.
const CACHE = 'ridgeline-app-v70';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'vendor/maplibre-contour.min.js', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'data/publand.json', 'data/stateparcels.json', 'data/stateland.geojson'];
const normKey = u => u.replace(/([?&]bbox=)([^&]+)/, (m, k, v) => k + decodeURIComponent(v).split(',').map(n => Math.round(+n)).join(','));
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('ridgeline-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.hostname === 'ntfy.sh') return;   // hunting party relay: live stream, straight to the network
  if (url.origin !== location.origin) {
    // saved offline map piece? serve it instantly; otherwise go to the network as normal
    e.respondWith(caches.match(normKey(e.request.url)).then(hit => hit || fetch(e.request)));
    return;
  }
  // no-cache: always ask GitHub for the newest copy instead of a copy the phone saved up to 10 minutes ago.
  // If GitHub answers with an error page, or takes over 6 seconds on a weak signal, use the saved copy instead,
  // so the app never opens without its look (style.css) or code.
  const net = fetch(e.request, {cache: 'no-cache'}).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  });
  e.respondWith((async () => {
    const c = await caches.open(CACHE);   // only the app's own files, never the big offline-map caches
    const hit = await c.match(e.request);
    if (!hit) {   // nothing saved for this exact version: wait for the network, then fall back to any saved copy
      const older = () => c.match(e.request, {ignoreSearch: true});
      try { const res = await net; return res.ok ? res : (await older()) || res; }
      catch (err) { const o = await older(); if (o) return o; throw err; }
    }
    try { const res = await Promise.race([net, new Promise(r => setTimeout(() => r(null), 6000))]); if (res && res.ok) return res; } catch {}
    return hit;
  })());
});
