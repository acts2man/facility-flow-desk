import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

// Shared PWA install state.
//
// Captures the `beforeinstallprompt` event once at the app root and exposes:
//   - canInstall   — true when we have a deferred prompt we can fire
//   - isStandalone — true when the app is already running as an installed PWA
//   - isIOS        — true on iPad / iPhone / iPod (no beforeinstallprompt on iOS)
//   - install()    — fires the stored prompt; returns the userChoice outcome
//                    ("accepted" | "dismissed") or null if no prompt is available.
//                    Consumers that triggered this manually (drawer "Install App"
//                    item) should NOT apply a snooze on dismissal — manual
//                    intent overrides auto-prompt suppression.
//
// Used by:
//   - MobilePWAInstallPrompt (auto-prompt with 30-day snooze on dismiss)
//   - MobileDrawer (manual "Install App" item, always bypasses snooze)

/**
 * @type {React.Context<{
 *   canInstall: boolean,
 *   isStandalone: boolean,
 *   isIOS: boolean,
 *   install: () => Promise<string | null>
 * }>}
 */
const PWAInstallContext = createContext({
  canInstall: false,
  isStandalone: false,
  isIOS: false,
  install: async () => null,
});

function detectStandalone() {
  if (typeof window === "undefined") return false;
  if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return true;
  if (typeof window.navigator !== "undefined" && window.navigator["standalone"]) return true;
  return false;
}

function detectIOS() {
  if (typeof window === "undefined") return false;
  const ua = window.navigator?.userAgent || "";
  return /iPad|iPhone|iPod/.test(ua);
}

export function PWAInstallProvider({ children }) {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [isStandalone, setIsStandalone] = useState(detectStandalone);
  const isIOS = useMemo(() => detectIOS(), []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const onBeforeInstallPrompt = (event) => {
      event.preventDefault();
      setDeferredPrompt(event);
    };

    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

    // The display-mode media query can flip after install on some platforms
    // without a fresh load. Re-check when it changes.
    let mql;
    if (window.matchMedia) {
      mql = window.matchMedia("(display-mode: standalone)");
      const onChange = () => setIsStandalone(detectStandalone());
      if (mql.addEventListener) mql.addEventListener("change", onChange);
      else if (mql.addListener) mql.addListener(onChange);
      return () => {
        window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
        window.removeEventListener("appinstalled", onAppInstalled);
        if (mql.removeEventListener) mql.removeEventListener("change", onChange);
        else if (mql.removeListener) mql.removeListener(onChange);
      };
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!deferredPrompt) return null;
    try {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      return choice?.outcome || null;
    } catch (err) {
      console.warn("[PWAInstallContext] install failed:", err?.message || err);
      return null;
    } finally {
      // A deferredPrompt is single-use; clear it so we know the next event
      // (if any) is fresh.
      setDeferredPrompt(null);
    }
  }, [deferredPrompt]);

  const value = useMemo(
    () => ({ canInstall: !!deferredPrompt, isStandalone, isIOS, install }),
    [deferredPrompt, isStandalone, isIOS, install],
  );

  return (
    <PWAInstallContext.Provider value={value}>
      {children}
    </PWAInstallContext.Provider>
  );
}

export function usePWAInstall() {
  return useContext(PWAInstallContext);
}
