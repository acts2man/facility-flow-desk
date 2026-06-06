import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";

/**
 * Mounted inside Layout. While impersonating, fires a best-effort backend
 * call on each route change to append the path to the active ImpersonationLog.
 * Also marks the log as ended when the tab closes.
 */
export default function ImpersonationRouteLogger() {
  const location = useLocation();
  const { isImpersonating, impersonationLogId } = useAuth();
  const lastLogged = useRef(null);

  useEffect(() => {
    if (!isImpersonating || !impersonationLogId) return;
    const path = location.pathname + (location.search || "");
    if (lastLogged.current === path) return;
    lastLogged.current = path;
    base44.functions.invoke("logImpersonationPageView", {
      log_id: impersonationLogId,
      path,
    }).catch(() => { /* best-effort */ });
  }, [location.pathname, location.search, isImpersonating, impersonationLogId]);

  // Tab close → close out the audit log via sendBeacon-style fallback.
  useEffect(() => {
    if (!isImpersonating || !impersonationLogId) return;
    const handler = () => {
      try {
        base44.functions.invoke("stopImpersonation", { log_id: impersonationLogId });
      } catch { /* noop */ }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isImpersonating, impersonationLogId]);

  return null;
}
