import React, { useEffect, useState } from "react";
import { onUpdateReady, reloadNow } from "@/lib/appUpdate";

// Small bar shown once a newer deploy is found while the app is open.
// Nothing reloads on its own here; the next in-app navigation loads the new
// build (see appUpdate.js), or the person taps "Refresh".
export default function AppUpdateBar() {
  const [ready, setReady] = useState(false);
  useEffect(() => onUpdateReady(() => setReady(true)), []);
  if (!ready) return null;
  return (
    <div
      data-print-hide=""
      role="status"
      className="fixed inset-x-0 bottom-0 z-[1000] flex justify-center px-3 pointer-events-none"
      style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
    >
      <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-slate-900 text-white shadow-lg px-4 py-2 text-sm">
        <span>A new version of the CRM is ready.</span>
        <button
          type="button"
          onClick={reloadNow}
          className="rounded-full bg-white text-slate-900 font-semibold px-3 py-1 min-h-[36px]"
        >
          Refresh
        </button>
      </div>
    </div>
  );
}
