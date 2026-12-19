// creallcut: минимальный оффлайн-кэш оболочки. Запросы к нейросетям и медиа не кэшируются.
const CACHE = 'creallcut-shell-v2';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css',
  'js/app.js', 'js/schema.js', 'js/store.js', 'js/api.js', 'js/ui.js', 'js/edit.js',
  'js/preview.js', 'js/timeline.js', 'js/chat.js', 'js/inspector.js', 'js/library.js',
  'js/settings.js', 'js/export.js',
  'js/local/media.js', 'js/local/synth.js', 'js/local/ai-providers.js', 'js/local/ai-tools.js', 'js/local/ai-agent.js', 'js/local/exporter.js',
  'js/vendor/mp4-muxer.mjs', 'assets/icon-192.png', 'assets/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(SHELL.map((u) => c.add(u).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/\/(api|files|renders)\//.test(url.pathname) || url.searchParams.has('token')) return;
  if (req.headers.has('range')) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') c.put(req, res.clone()).catch(() => {});
      return res;
    } catch (err) {
      const hit = (await c.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await c.match('index.html') : null);
      if (hit) return hit;
      throw err;
    }
  })());
});
