const CACHE_NAME = 'voute-shell-v3';
const MEDIA_CACHE_NAME = 'voute-media-v1';
const MAX_MEDIA_ENTRIES = 60;
const SHELL_ASSETS = ['/manifest.json', '/icon.svg', '/pwa-192x192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== MEDIA_CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function pruneMediaCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_MEDIA_ENTRIES) return;
    const toRemove = keys.slice(0, keys.length - MAX_MEDIA_ENTRIES);
    await Promise.all(toRemove.map((k) => cache.delete(k)));
  } catch {
    // Non-fatal cache maintenance
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Bounded offline cache for unlocked, non-18+ shared media (images, PDFs, CBZ/ZIP, HTML/text)
  // to avoid re-downloading already read chapters from Backblaze B2.
  const isShareMedia =
    /^\/api\/share\/[^/]+\/media\/[^/]+$/.test(url.pathname) &&
    !url.searchParams.has('download') &&
    !url.searchParams.has('raw') &&
    !req.headers.has('range');

  if (isShareMedia) {
    // Normalize key by stripping ephemeral media token (?mt=...) only after verifying server approval?
    // Keep exact URL key so revoked/expired tokens cannot serve stale unauthorized copies across sessions.
    event.respondWith(
      caches.open(MEDIA_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res.status === 200 && res.headers.get('x-voute-cacheable') === '1') {
          const clone = res.clone();
          cache.put(req, clone).then(() => pruneMediaCache(cache)).catch(() => {});
        }
        return res;
      }),
    );
    return;
  }

  // Never cache other API calls, owner auth routes, or range video streams
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (
          res.ok &&
          (url.pathname === '/manifest.json' ||
            url.pathname === '/icon.svg' ||
            url.pathname.startsWith('/pwa-') ||
            url.pathname === '/apple-touch-icon.png')
        ) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || Response.error())),
  );
});
