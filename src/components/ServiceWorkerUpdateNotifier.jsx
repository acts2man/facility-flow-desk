import { useEffect } from "react";
import { useToast } from "@/components/ui/use-toast";
import { registerServiceWorker } from "@/lib/registerServiceWorker";

// Mounts at app root. Registers the service worker (no-op in dev / non-HTTPS
// / unsupported browsers) and surfaces a non-intrusive update toast when a
// new SW version is waiting to activate.
//
// The toast's "Reload" action posts SKIP_WAITING to the waiting worker.
// registerServiceWorker.js handles the controllerchange-driven reload that
// follows, so this component never force-reloads the page itself.
//
// Renders nothing visually — the toast comes through the existing
// <Toaster /> already mounted in App.jsx.
export default function ServiceWorkerUpdateNotifier() {
  const { toast } = useToast();

  useEffect(() => {
    let dismissed = false;
    registerServiceWorker({
      onUpdateAvailable: (registration) => {
        if (dismissed) return;
        toast({
          title: "A new version is available",
          description: "Reload to switch.",
          duration: 30000,
          action: (
            <button
              type="button"
              onClick={() => {
                dismissed = true;
                registration.waiting?.postMessage({ type: "SKIP_WAITING" });
              }}
              className="min-h-[36px] px-3 rounded-md bg-primary text-primary-foreground text-xs font-medium"
            >
              Reload
            </button>
          ),
        });
      },
    });
    // Registration is one-shot; no cleanup needed. Marking the closure
    // variable as dismissed when toast action fires is enough.
  }, [toast]);

  return null;
}
