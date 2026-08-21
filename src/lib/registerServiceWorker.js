// Registers the app-shell kill-switch service worker at /sw.js.
//
// /sw.js is NOT a caching worker — it clears the stale `ssc-mobile-*` app
// caches, reclaims open windows, and then unregisters itself. Returning
// browsers still holding the old offline worker only receive that replacement
// if something registers the same-path worker, which is what this does. Do not
// add caching behavior here.

// Mirrors the isPreview check in index.html (which gates the manifest link),
// plus local dev hosts. Preview/dev origins are short-lived and must never get
// a worker scoped to them.
export function shouldRegisterServiceWorker(hostname) {
  if (!hostname) return false;

  const isLocal =
    hostname === "localhost"
    || hostname.endsWith(".localhost")
    || hostname === "127.0.0.1"
    || hostname === "[::1]"
    || hostname === "::1";

  const isPreview =
    hostname.endsWith(".lovableproject.com")
    || hostname.endsWith(".lovableproject-dev.com")
    || hostname === "beta.lovable.dev"
    || hostname.endsWith(".beta.lovable.dev")
    || hostname.startsWith("id-preview--")
    || hostname.startsWith("preview--")
    || (hostname.indexOf("-preview--") !== -1 && hostname.endsWith(".lovable.app"));

  return !isLocal && !isPreview;
}

export function registerServiceWorker() {
  try {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    if (!shouldRegisterServiceWorker(window.location.hostname)) return;

    window.addEventListener("load", () => {
      try {
        navigator.serviceWorker.register("/sw.js").catch(() => {
          // Kill switch is best-effort; a failed registration must never
          // surface to the user or block app boot.
        });
      } catch {
        // Ignore — same rationale as above.
      }
    });
  } catch {
    // Ignore — app boot must proceed regardless.
  }
}
