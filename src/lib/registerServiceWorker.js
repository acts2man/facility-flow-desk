// Service worker registration helper for the mobile PWA.
//
// Rules (per the Phase 8 brief):
//   1. Only register on production HTTPS builds. Localhost is allowed in
//      production builds too (dev convenience).
//   2. Skip in Vite dev mode (`import.meta.env.DEV`) — the SW is not
//      emitted there, so registration would just 404.
//   3. Never silently force-reload in production. When an update is found,
//      surface a toast via the ServiceWorkerUpdateNotifier component;
//      user-driven "Reload" posts SKIP_WAITING and the new SW takes over.
//      Preview/dev cleanup may reload once after unregistering a stale worker.
//
// Kill switch (window.__unregisterSW): wipes every Cache Storage entry,
// unregisters all SW registrations, and reloads the page. Use this if a
// broken SW gets cached on your phone. Documented in MOBILE_CHANGELOG.md.

const REGISTRATION_PATH = "/sw.js";
const PREVIEW_HOST_SUFFIX = ".lovableproject.com";
const PREVIEW_DEV_HOST_SUFFIX = ".lovableproject-dev.com";
const BETA_HOST_SUFFIX = ".beta.lovable.dev";
const PREVIEW_APP_MARKER = "-preview--";
const PREVIEW_RELOAD_FLAG = "ssc-sw-preview-cleanup-reloaded";

function isLovablePreviewHost(hostname) {
  return hostname.endsWith(PREVIEW_HOST_SUFFIX)
    || hostname.endsWith(PREVIEW_DEV_HOST_SUFFIX)
    || hostname === "beta.lovable.dev"
    || hostname.endsWith(BETA_HOST_SUFFIX)
    || hostname.startsWith("id-preview--")
    || hostname.startsWith("preview--")
    || (hostname.includes(PREVIEW_APP_MARKER) && hostname.endsWith(".lovable.app"));
}

function removePreviewManifestLink() {
  if (typeof document === "undefined") return;
  document.querySelector('link[rel="manifest"]')?.remove();
}

function isAppServiceWorkerRegistration(registration) {
  return registration.active?.scriptURL.endsWith(REGISTRATION_PATH)
    || registration.installing?.scriptURL.endsWith(REGISTRATION_PATH)
    || registration.waiting?.scriptURL.endsWith(REGISTRATION_PATH);
}

async function cleanupStalePreviewWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.filter(isAppServiceWorkerRegistration).map((registration) => registration.unregister()));

    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith("ssc-mobile-")).map((key) => caches.delete(key)));
    }

    if (navigator.serviceWorker.controller && window.sessionStorage?.getItem(PREVIEW_RELOAD_FLAG) !== "1") {
      window.sessionStorage?.setItem(PREVIEW_RELOAD_FLAG, "1");
      window.location.reload();
    }
  } catch (err) {
    console.warn("[sw] preview cleanup failed:", err?.message || err);
  }
}

function shouldRegister() {
  if (typeof window === "undefined") return false;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;

  const { protocol, hostname } = window.location;

  // Lovable preview/editor hosts should always be network-driven. A production
  // PWA worker installed on the same HTTPS origin can otherwise survive into the
  // Vite preview and serve stale cached HTML after reloads.
  if (isLovablePreviewHost(hostname)) return false;

  // Vite dev: SW is not emitted; skip.
  if (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.DEV) return false;

  // Only HTTPS or localhost.
  if (protocol === "https:") return true;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") return true;
  return false;
}

/**
 * @param {object} [opts]
 * @param {(registration: ServiceWorkerRegistration) => void} [opts.onUpdateAvailable]
 *   Called when a new SW is installed but waiting to activate. The caller
 *   should show a "Reload to update" toast whose action posts
 *   `{ type: "SKIP_WAITING" }` to `registration.waiting`.
 */
export function registerServiceWorker(opts = {}) {
  if (!shouldRegister()) {
    if (typeof window !== "undefined" && isLovablePreviewHost(window.location.hostname)) {
      removePreviewManifestLink();
    }
    cleanupStalePreviewWorker();
    return;
  }

  window.sessionStorage?.removeItem(PREVIEW_RELOAD_FLAG);

  // controllerchange fires exactly once after the new SW skips waiting and
  // claims clients. Reload then so the new bundle is in control.
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  navigator.serviceWorker.register(REGISTRATION_PATH).then((reg) => {
    // If a waiting worker is already present (page loaded after a new SW
    // installed in the background), surface the update prompt immediately.
    if (reg.waiting && navigator.serviceWorker.controller) {
      opts.onUpdateAvailable?.(reg);
    }

    reg.addEventListener("updatefound", () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          // A new version is sitting in `reg.waiting`. Tell the caller.
          opts.onUpdateAvailable?.(reg);
        }
      });
    });
  }).catch((err) => {
    // Don't crash the app if the SW can't register — desktop / unsupported
    // browsers / private mode should still work.
    console.warn("[sw] registration failed:", err?.message || err);
  });
}

// ---------------------------------------------------------------------------
// Kill switch
//
// Documented usage (also in MOBILE_CHANGELOG.md):
//   1. Open the app in any browser tab.
//   2. Open DevTools console.
//   3. Run: window.__unregisterSW()
//
// This will:
//   * Tell the active SW to delete all caches + unregister itself
//     (UNREGISTER_AND_NUKE message; the SW handler closes every client tab
//     by navigating them to their current URL, picking up the now-SW-less
//     network responses).
//   * As a belt-and-suspenders fallback, also delete every Cache Storage
//     entry from the page-side and unregister every registration directly,
//     then reload.
// ---------------------------------------------------------------------------
export async function unregisterServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    console.warn("[sw] this browser has no service worker support — nothing to do.");
    return;
  }

  try {
    // Ask the active SW to nuke first.
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.active) {
      reg.active.postMessage({ type: "UNREGISTER_AND_NUKE" });
    }
  } catch (err) {
    console.warn("[sw] failed to post UNREGISTER_AND_NUKE:", err?.message || err);
  }

  try {
    // Belt-and-suspenders: do the same from the page side.
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
    console.info("[sw] caches cleared + unregistered. Reloading…");
  } catch (err) {
    console.warn("[sw] page-side cleanup failed:", err?.message || err);
  } finally {
    window.location.reload();
  }
}

if (typeof window !== "undefined") {
  // Attach unconditionally so the kill switch works even when the SW didn't
  // register (e.g., a broken prior SW is still active from before this
  // version's `shouldRegister` gate existed).
  window["__unregisterSW"] = unregisterServiceWorker;
}
