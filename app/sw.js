// Saves the whole app (and the song database) on the phone so it runs with no internet.
const VERSION = 'v2';
const CACHE = 'live-lyrics-' + VERSION;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'fp.js', 'tracker.js', 'worker.js', 'capture-worklet.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-512.png', 'data/catalog.json', 'data/index.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(async c => {
    // cache: 'reload' skips the HTTP cache so a new version really gets the new files
    await Promise.all(FILES.map(f => fetch(f, { cache: 'reload' }).then(r => { if (r.ok) return c.put(f, r); }).catch(() => {})));
    // the song database (its file name changes with every build)
    try { const idx = await (await c.match('data/index.json')).json(); if (idx.fp) { const r = await fetch('data/' + idx.fp); if (r.ok) await c.put('data/' + idx.fp, r); } } catch {}
  }).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;   // lyrics downloads go straight to the network
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(e.request, { ignoreSearch: true });
    // Fresh copy if the network answers quickly; otherwise (offline / weak concert signal)
    // the saved copy, after at most 3 s. The big song database never waits on the network.
    const isDB = /\/fp-\d+\.bin$/.test(url.pathname);
    if (hit && isDB) return hit;   // never changes: its name is per build
    const refresh = fetch(e.request, { cache: 'no-cache' }).then(async r => {
      if (r.ok) {
        if (isDB) for (const k of await c.keys()) if (/\/fp-\d+\.bin$/.test(k.url) && k.url !== e.request.url) c.delete(k);   // drop old databases
        c.put(e.request, r.clone());
      }
      return r;
    }).catch(() => null);
    if (hit) {
      const fresh = await Promise.race([refresh, new Promise(res => setTimeout(() => res(null), 3000))]);
      if (!fresh) e.waitUntil(refresh);
      return fresh && fresh.ok ? fresh : hit;
    }
    return (await refresh) || (e.request.mode === 'navigate' ? (await c.match('index.html')) || Response.error() : Response.error());
  })());
});
