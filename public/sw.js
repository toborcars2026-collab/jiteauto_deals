// Service Worker for Jite Auto Deals PWA (Network-First HTML, Cache-Busting across deployments, Bounded CDN Image Cache)
const CACHE_NAME = 'jite-auto-v7';
const IMAGE_CACHE_NAME = 'jite-auto-images-v1';
const MAX_CACHED_VEHICLE_IMAGES = 90;

const STATIC_ASSETS = [
  '/manifest.json',
  '/favicon.ico',
  '/favicon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
];

const VEHICLE_IMAGE_HOSTS = [
  'res.cloudinary.com',
  'i.ibb.co',
  'firebasestorage.googleapis.com',
];

function isCacheableVehicleImageUrl(url) {
  if (!url || url.protocol !== 'https:') return false;
  if (VEHICLE_IMAGE_HOSTS.includes(url.hostname)) return true;
  if (url.hostname.endsWith('.supabase.co') && url.pathname.includes('/storage/v1/object/')) {
    return true;
  }
  return false;
}

async function trimImageCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length > MAX_CACHED_VEHICLE_IMAGES) {
      const excess = keys.length - MAX_CACHED_VEHICLE_IMAGES;
      await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
    }
  } catch {}
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME && key !== IMAGE_CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Bounded Cache-First runtime caching for approved external vehicle image CDNs
  if (url.origin !== self.location.origin) {
    if (isCacheableVehicleImageUrl(url) && (req.destination === 'image' || !req.destination)) {
      event.respondWith(
        caches.open(IMAGE_CACHE_NAME).then((cache) =>
          cache.match(req).then((cachedResponse) => {
            if (cachedResponse) {
              return cachedResponse;
            }
            return fetch(req).then((networkResponse) => {
              if (
                networkResponse &&
                (networkResponse.status === 200 || networkResponse.type === 'opaque')
              ) {
                const copy = networkResponse.clone();
                cache
                  .put(req, copy)
                  .then(() => trimImageCache(cache))
                  .catch(() => {});
              }
              return networkResponse;
            });
          })
        )
      );
    }
    return;
  }

  // Never intercept API, service worker script, robots.txt, or sitemap.xml requests
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/sw.js' ||
    url.pathname === '/sitemap.xml' ||
    url.pathname === '/robots.txt'
  ) {
    return;
  }

  // Always Network-First for HTML / navigation so newly deployed Vercel builds appear immediately
  const acceptHeader = req.headers.get('accept') || '';
  const isHtmlOrNavigation =
    req.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname.endsWith('.html') ||
    acceptHeader.includes('text/html');

  if (isHtmlOrNavigation) {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok && url.pathname === '/') {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return networkResponse;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match('/')))
    );
    return;
  }

  // Content-hashed Vite assets (/assets/*) are safe to cache-first for fast loads
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((cachedResponse) => {
        if (cachedResponse) return cachedResponse;
        return fetch(req).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // Unhashed static resources (manifest, icons): Network-First with cache fallback
  event.respondWith(
    fetch(req)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return networkResponse;
      })
      .catch(() => caches.match(req))
  );
});
