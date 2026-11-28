const CACHE_NAME = 'arqamiq-static-v1';
const OFFLINE_URL = '/offline.html';
const PRECACHE_URLS = [OFFLINE_URL, '/offline.css', '/icons/icon-192.png', '/icons/icon-512.png'];

function isSensitivePath(pathname) {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/t/') ||
    pathname.startsWith('/d/') ||
    pathname === '/me' ||
    pathname.startsWith('/me/') ||
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    /^\/(?:bn|en)\/(?:t|d|me|admin)(?:\/|$)/.test(pathname) ||
    pathname.includes('/receipt')
  );
}

function isStaticAsset(url) {
  return (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === OFFLINE_URL ||
    url.pathname === '/offline.css'
  );
}

function isNoStoreResponse(response) {
  const cacheControl = (response.headers.get('cache-control') || '').toLowerCase();
  return cacheControl.includes('no-store') || cacheControl.includes('private');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never cache mutations or Server Actions.
  if (request.method !== 'GET' || request.headers.has('next-action')) {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Never intercept or cache API calls.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return;
  }

  // Always network-first for page navigations; never write HTML responses into CacheStorage.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match(OFFLINE_URL);
        return cached || Response.error();
      }),
    );
    return;
  }

  // Only cache immutable static shell assets, never sensitive/authenticated paths.
  if (!isStaticAsset(url) || isSensitivePath(url.pathname)) {
    return;
  }

  event.respondWith(
    caches.match(request).then(async (cached) => {
      if (cached) {
        return cached;
      }
      const response = await fetch(request);
      if (response && response.ok && response.type === 'basic' && !isNoStoreResponse(response)) {
        const copy = response.clone();
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, copy);
      }
      return response;
    }),
  );
});
