/* eslint-env serviceworker */

// Sacramento Senior Care — mobile service worker.
//
// Caches the app shell so the PWA loads instantly on subsequent visits and
// works in flaky-network conditions. Base44 API calls and media are never
// cached so live data stays live.
//
// ---------------------------------------------------------------------------
// VERSION CONSTANT  — bump whenever the cached set changes shape.
//
// What "changes shape" means in practice:
//   * Adding / removing entries from APP_SHELL below.
//   * Renaming /index.html, changing the public asset layout, or moving
//     where Vite emits hashed bundles.
//   * Changing this fetch handler's strategy (cache-first vs network-first).
//
// What does NOT require a version bump:
//   * Routine code changes inside the React bundle. Vite emits hashed
//     filenames (e.g. /assets/index-AbC123.js); the cache key for those
//     is the filename itself, so a new build = new cache entry. Old
//     entries are pruned when the active version's cache name changes.
//
// Bump procedure: change VERSION below + commit. On next deploy, the new
// SW installs, the activate handler deletes any cache name that doesn't
// match the new one, and clients are claimed. End users see a toast
// asking them to reload (registerServiceWorker.js handles that flow).
// ---------------------------------------------------------------------------
const VERSION = "v1-2026-05-12";
const CACHE_NAME = `ssc-mobile-${VERSION}`;

function isLovablePreviewHost(hostname) {
  return hostname.endsWith(".lovableproject.com")
    || hostname.endsWith(".lovableproject-dev.com")
    || hostname === "beta.lovable.dev"
    || hostname.endsWith(".beta.lovable.dev")
    || hostname.startsWith("id-preview--")
    || hostname.startsWith("preview--")
    || (hostname.includes("-preview--") && hostname.endsWith(".lovable.app"));
}

const IS_PREVIEW_HOST = isLovablePreviewHost(self.location.hostname);

async function removeThisWorkerAndCaches() {
  const keys = await caches.keys();
  await Promise.all(keys.filter((key) => key.startsWith("ssc-mobile-")).map((key) => caches.delete(key)));
  await self.clients.claim();
  const clients = await self.clients.matchAll({ type: "window" });
  await Promise.allSettled(clients.map((client) => client.navigate(client.url)));
  await self.registration.unregister();
}

// Minimal precache: just the entry HTML. The SPA's JS / CSS chunks (under
// /assets/) are populated on demand via cache-first fetch and live forever
// in the cache because Vite hashes their filenames — when content changes,
// the filename changes, and the old entry stays unused until the cache is
// dropped on the next VERSION bump.
const APP_SHELL = ["/", "/index.html"];

self.addEventListener("install", (event) => {
  if (IS_PREVIEW_HOST) {
    event.waitUntil(self.skipWaiting());
    return;
  }

  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  if (IS_PREVIEW_HOST) {
    event.waitUntil(removeThisWorkerAndCaches());
    return;
  }

  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Client → SW messages.
//   SKIP_WAITING        — triggered by the update toast's "Reload" action.
//   UNREGISTER_AND_NUKE — kill switch. Wipes caches, unregisters this SW,
//                         and force-reloads every controlled client.
self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (event.data.type === "UNREGISTER_AND_NUKE") {
    event.waitUntil((async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
        await self.registration.unregister();
        const clients = await self.clients.matchAll();
        clients.forEach((client) => client.navigate(client.url));
      } catch (err) {
        // Best-effort: the client-side fallback also reloads.
        console.warn("[sw] kill-switch failed:", err);
      }
    })());
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  if (IS_PREVIEW_HOST) return;

  const url = new URL(req.url);

  // Cross-origin → never touch. Base44 API (api.base44.com), media
  // (media.base44.com), Supabase, and any third-party request all live
  // off-origin from our app and must always hit the network so data
  // stays live.
  if (url.origin !== self.location.origin) return;

  // Same-origin but proxied / sensitive paths → never cache.
  // /api/ is how Base44 functions are reached; live data only.
  // /manifest.webmanifest, /icon-*.png, and /sw.js itself must always be
  // fresh so install / icon / SW updates land cleanly.
  if (
    url.pathname.startsWith("/api/")
    || url.pathname === "/sw.js"
    || url.pathname === "/manifest.webmanifest"
    || /^\/icon[-.]/.test(url.pathname)
  ) {
    return;
  }

  // Navigation requests (the entry HTML for any route) → network-first
  // with a cached fallback so a fresh deploy is visible immediately when
  // online, but the app still boots when offline.
  if (req.mode === "navigate" || req.destination === "document") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match("/index.html"))),
    );
    return;
  }

  // Hashed JS / CSS / images under /assets/ → cache-first. Once cached
  // they live forever (until VERSION bump) because the filename hash
  // uniquely identifies content.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        // Only cache 200-range successful responses.
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })),
    );
    return;
  }

  // Everything else same-origin → network-first with cache fallback.
  event.respondWith(
    fetch(req).catch(() => caches.match(req)),
  );
});
