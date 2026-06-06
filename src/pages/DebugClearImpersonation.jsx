import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";

// Fail-safe escape hatch for users trapped in a stuck View As session.
// Clears the impersonation sessionStorage key, calls stopViewAs to fire the
// audit-log close, and bounces back to the dashboard. Reachable at
// /debug/clear-impersonation. Gated to canViewAs so only users who could
// have started a session in the first place can clear one.
const VIEW_AS_STORAGE_KEY = "sscrm.viewAs";

export default function DebugClearImpersonation() {
  const { actualUser, canViewAs, isImpersonating, stopViewAs } = useAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState("clearing");

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!actualUser) return;
      if (!canViewAs) {
        setStatus("forbidden");
        return;
      }
      try {
        try { sessionStorage.removeItem(VIEW_AS_STORAGE_KEY); } catch { /* noop */ }
        if (isImpersonating) await stopViewAs();
      } finally {
        if (!cancelled) setStatus("cleared");
      }
    };
    run();
    return () => { cancelled = true; };
  }, [actualUser, canViewAs, isImpersonating, stopViewAs]);

  useEffect(() => {
    if (status !== "cleared") return;
    const t = setTimeout(() => navigate("/"), 1500);
    return () => clearTimeout(t);
  }, [status, navigate]);

  return (
    <div style={{ padding: "3rem", maxWidth: 640, margin: "0 auto", fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "0.75rem" }}>View As fail-safe</h1>
      {status === "clearing" && <p>Clearing any active impersonation session...</p>}
      {status === "cleared" && <p>Done — redirecting to the dashboard.</p>}
      {status === "forbidden" && (
        <p style={{ color: "#b91c1c" }}>
          You do not have permission to use this fail-safe. Contact an App Manager.
        </p>
      )}
    </div>
  );
}
