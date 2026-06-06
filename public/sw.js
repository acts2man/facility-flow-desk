// Sacramento Senior Care — app-shell service worker kill switch.
//
// This file intentionally replaces the previous offline cache worker at the
// same `/sw.js` path. Returning browsers that already installed the old worker
// need a same-path replacement so the browser can activate it, clear the stale
// app caches, unregister, and return control to the network.

const APP_CACHE_PREFIXES = ["ssc-mobile-"];

function isAppCache(name) {
  return APP_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      const cacheNames = await caches.keys();
      const appCacheNames = cacheNames.filter(isAppCache);
      await Promise.allSettled(appCacheNames.map((name) => caches.delete(name)));
      await self.clients.claim();

      const windowClients = await self.clients.matchAll({ type: "window" });
      await Promise.allSettled(windowClients.map((client) => client.navigate(client.url)));
    } finally {
      await self.registration.unregister();
    }
  })());
});