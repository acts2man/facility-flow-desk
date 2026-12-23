// Keeps an open or home-screen copy of the CRM on the newest deploy.
//
// Why: an app added to an iPhone home screen is not reloaded when it comes back
// from the background; iOS resumes the old page from memory, so a person can
// keep running last week's build for days. Every Netlify deploy writes a new
// index.html that points at a new hashed entry script (/assets/index-<hash>.js),
// so the running build can tell it is old by fetching "/" with no cache and
// comparing that script path with its own.
//
// What happens when a newer build is found:
// - Right after launch (the first check), the page reloads at once: nothing has
//   been typed yet, and it means this launch came from a stale cache.
// - Later (after a return to the app, or the periodic check), nothing is thrown
//   away: the next in-app navigation becomes a full page load of the same
//   address, and a small "Update ready" bar offers to refresh now.
// A sessionStorage guard stops a reload loop if the server and cache disagree.

const ENTRY_RE = /<script[^>]+type=["']module["'][^>]+src=["']([^"']*\/assets\/[^"']+\.js)["']/i;
const RELOAD_GUARD_KEY = "ssc-app-update-reloaded";
const CHECK_EVERY_MS = 15 * 60 * 1000;

export function entryScriptFromHtml(html) {
  if (typeof html !== "string") return null;
  const m = html.match(ENTRY_RE);
  return m ? normalizeEntry(m[1]) : null;
}

export function normalizeEntry(src) {
  if (!src) return null;
  try {
    return new URL(src, "https://x.invalid/").pathname;
  } catch {
    return null;
  }
}

export function currentEntryScript(doc = typeof document !== "undefined" ? document : null) {
  if (!doc) return null;
  const scripts = Array.from(doc.querySelectorAll('script[type="module"][src]'));
  const entry = scripts.find((s) => /\/assets\/[^/]+\.js$/.test(new URL(s.src, "https://x.invalid/").pathname));
  return entry ? normalizeEntry(entry.getAttribute("src")) : null;
}

// True only when both builds are known and differ. Unknown = not newer.
export function isNewerBuild(running, served) {
  return Boolean(running && served && running !== served);
}

export async function fetchServedEntry(fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`/?app-version-check=${Date.now()}`, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "text/html" },
    });
    if (!res.ok) return null;
    return entryScriptFromHtml(await res.text());
  } catch {
    return null;
  }
}

let updateReady = false;
const listeners = new Set();

export function onUpdateReady(fn) {
  listeners.add(fn);
  if (updateReady) fn();
  return () => listeners.delete(fn);
}

function markUpdateReady() {
  if (updateReady) return;
  updateReady = true;
  // The next in-app navigation loads the new build at the same address.
  try {
    const push = window.history.pushState.bind(window.history);
    window.history.pushState = function (state, title, url) {
      if (url != null) {
        try {
          const next = new URL(url, window.location.href);
          if (next.origin === window.location.origin) {
            window.location.assign(next.href);
            return;
          }
        } catch {
          // fall through to a normal push
        }
      }
      return push(state, title, url);
    };
  } catch {
    // Leave navigation alone if history cannot be wrapped.
  }
  listeners.forEach((fn) => {
    try { fn(); } catch { /* ignore */ }
  });
}

export function reloadNow() {
  try { window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now())); } catch { /* ignore */ }
  window.location.reload();
}

function recentlyReloaded() {
  try {
    const t = Number(window.sessionStorage.getItem(RELOAD_GUARD_KEY));
    return Number.isFinite(t) && Date.now() - t < 60 * 1000;
  } catch {
    return false;
  }
}

export function startAppUpdateWatcher({ isEnabledHost } = {}) {
  try {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (isEnabledHost && !isEnabledHost(window.location.hostname)) return;
    const running = currentEntryScript();
    if (!running) return; // dev server: no hashed entry, nothing to compare

    let checking = false;
    const check = async (atLaunch) => {
      if (checking || updateReady) return;
      checking = true;
      try {
        const served = await fetchServedEntry();
        if (!isNewerBuild(running, served)) return;
        if (atLaunch && !recentlyReloaded()) {
          reloadNow();
          return;
        }
        markUpdateReady();
      } finally {
        checking = false;
      }
    };

    check(true);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check(false);
    });
    window.addEventListener("pageshow", (e) => { if (e.persisted) check(false); });
    window.setInterval(() => {
      if (document.visibilityState === "visible") check(false);
    }, CHECK_EVERY_MS);
  } catch {
    // Never block app boot.
  }
}
