import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePWAInstall } from "@/contexts/PWAInstallContext";

// Auto-surfaced PWA install card for mobile.
//
// State flow:
//   - The single global `beforeinstallprompt` listener lives in
//     PWAInstallContext (so the drawer's "Install App" item and this auto-
//     prompt share one deferred event).
//   - This component reads `canInstall` from the context and decides
//     whether to render based on its own suppression rules:
//       * suppressed if the app is already installed (isStandalone)
//       * suppressed if user dismissed within the last 30 days
//       * desktop self-suppresses via useIsMobile
//       * iOS Safari self-suppresses (no beforeinstallprompt, so canInstall
//         is always false there — iOS users install via the drawer's
//         "Install App" item instead, which shows iOS-specific instructions)
//   - On dismissal (X, "Not now", or the browser's "dismissed" outcome
//     after the prompt fires), snoozes for 30 days. The drawer's manual
//     install path does NOT apply a snooze; that's the user's escape hatch.
//
// localStorage key:
//   - mobile-pwa-prompt-dismissed-until  (ms epoch; suppress this auto-card)

const DISMISSED_UNTIL_KEY = "mobile-pwa-prompt-dismissed-until";
const DISMISS_DAYS = 30;

function isDismissed() {
  try {
    const until = localStorage.getItem(DISMISSED_UNTIL_KEY);
    if (!until) return false;
    return Date.now() < Number(until);
  } catch {
    return false;
  }
}

function snoozeForDays(days) {
  try {
    const until = Date.now() + days * 24 * 60 * 60 * 1000;
    localStorage.setItem(DISMISSED_UNTIL_KEY, String(until));
  } catch {
    // ignore
  }
}

export default function MobilePWAInstallPrompt() {
  const isMobile = useIsMobile();
  const { canInstall, isStandalone, install } = usePWAInstall();
  const [snoozed, setSnoozed] = useState(() => isDismissed());

  // Refresh the snooze flag once on mount (in case localStorage was set by
  // an earlier session). After that, it only changes via local interactions.
  useEffect(() => {
    setSnoozed(isDismissed());
  }, []);

  const handleInstall = async () => {
    const outcome = await install();
    if (outcome === "dismissed") {
      snoozeForDays(DISMISS_DAYS);
      setSnoozed(true);
    }
    // Accepted / null → component will unmount naturally once canInstall
    // flips to false (the context clears the deferred prompt).
  };

  const handleDismiss = () => {
    snoozeForDays(DISMISS_DAYS);
    setSnoozed(true);
  };

  if (!isMobile || isStandalone || snoozed || !canInstall) return null;

  return (
    <div
      data-print-hide=""
      role="dialog"
      aria-label="Install Sacramento Senior Care"
      className="fixed inset-x-3 z-50 bg-card border border-border rounded-2xl shadow-2xl"
      style={{
        // Sit above the mobile bottom tab bar (64px + its own safe-area inset).
        bottom: "calc(64px + env(safe-area-inset-bottom) + 12px)",
      }}
    >
      <div className="p-4 flex items-start gap-3">
        <div className="w-10 h-10 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <Download className="w-5 h-5" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground">Install the app</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Add Sacramento Senior Care to your home screen for faster access and a full-screen experience.
          </p>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={handleInstall}
              className="min-h-[44px] px-4 rounded-md bg-primary text-primary-foreground text-sm font-medium"
            >
              Install
            </button>
            <button
              type="button"
              onClick={handleDismiss}
              className="min-h-[44px] px-4 rounded-md border border-border bg-card text-sm font-medium text-foreground"
            >
              Not now
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss install prompt"
          className="h-9 w-9 -mr-1 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
