import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Shield, ArrowUpDown, Clock } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";

function formatDuration(start, end) {
  if (!start) return "—";
  const startMs = new Date(start).getTime();
  const endMs = end ? new Date(end).getTime() : Date.now();
  const seconds = Math.max(0, Math.round((endMs - startMs) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function formatDate(s) {
  if (!s) return "—";
  return new Date(s).toLocaleString();
}

export default function ImpersonationAudit() {
  const { actualUser, actualFunctionalRole } = useAuth();
  const [sortDesc, setSortDesc] = useState(true);
  const [expanded, setExpanded] = useState(null);

  // Frontend access gate. The backend enforces auth on the entity itself; this
  // is here to short-circuit accidental navigation by non-admins.
  const isAppManager = actualFunctionalRole === "app_manager";

  const { data: logs = [], isLoading, error } = useQuery({
    queryKey: ["impersonation-logs"],
    queryFn: () => base44.entities.ImpersonationLog.list("-started_at", 500),
    enabled: isAppManager,
    retry: false,
  });

  // Heuristic: distinguish "entity not yet provisioned in Base44" from
  // other errors so we can show a setup runbook link instead of a scary
  // red error.
  const errMsg = String(error?.message || "");
  const isEntityMissing =
    !!error && (
      /entity\s*schema/i.test(errMsg) ||
      /not\s*found.*impersonation/i.test(errMsg) ||
      /impersonation.*not\s*found/i.test(errMsg) ||
      error?.response?.status === 404
    );

  const sorted = useMemo(() => {
    const arr = [...logs];
    arr.sort((a, b) => {
      const ad = new Date(a.started_at || 0).getTime();
      const bd = new Date(b.started_at || 0).getTime();
      return sortDesc ? bd - ad : ad - bd;
    });
    return arr;
  }, [logs, sortDesc]);

  if (!actualUser) return null;

  if (!isAppManager) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-center">
        <Shield className="w-12 h-12 text-muted-foreground" />
        <h2 className="text-lg font-semibold">App Manager only</h2>
        <p className="text-sm text-muted-foreground max-w-sm">
          The impersonation audit log is restricted to App Managers.
        </p>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: "1100px", margin: "0 auto" }}>
      <div style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginBottom: "0.25rem" }}>Impersonation Audit Log</h1>
        <p style={{ fontSize: "0.875rem", color: "hsl(var(--muted-foreground))" }}>
          Every "View As" session, who initiated it, who was viewed, and what pages were accessed.
        </p>
      </div>

      {error && !isEntityMissing && (
        <div style={{ padding: "0.75rem", background: "rgba(239,68,68,0.08)", color: "#DC2626", borderRadius: "0.375rem", marginBottom: "1rem", fontSize: "0.8125rem" }}>
          Failed to load audit log: {error.message}
        </div>
      )}
      {isEntityMissing && (
        <div style={{ padding: "0.75rem 1rem", background: "rgba(59,130,246,0.06)", color: "hsl(var(--foreground))", borderRadius: "0.375rem", marginBottom: "1rem", fontSize: "0.8125rem", border: "1px solid rgba(59,130,246,0.2)" }}>
          <div style={{ fontWeight: 600, marginBottom: "0.25rem" }}>ImpersonationLog entity not yet published in Base44</div>
          <div style={{ color: "hsl(var(--muted-foreground))" }}>
            View As sessions are still working but no audit history is being recorded.
            Follow the steps in <code>docs/IMPERSONATION_LOG_SETUP.md</code> to create the entity in the Base44 dashboard, then click <strong>Publish</strong>.
          </div>
        </div>
      )}

      <div style={{ border: "1px solid hsl(var(--border))", borderRadius: "0.5rem", overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8125rem" }}>
          <thead style={{ background: "hsl(var(--muted))" }}>
            <tr>
              <th style={thStyle}>Impersonator</th>
              <th style={thStyle}>Target</th>
              <th style={thStyle}>
                <button
                  onClick={() => setSortDesc(s => !s)}
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", background: "transparent", border: "none", cursor: "pointer", color: "inherit", font: "inherit" }}
                >
                  Started <ArrowUpDown style={{ width: "0.75rem", height: "0.75rem" }} />
                </button>
              </th>
              <th style={thStyle}>Ended</th>
              <th style={thStyle}>Duration</th>
              <th style={thStyle}>Pages</th>
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr><td colSpan={6} style={{ padding: "2rem", textAlign: "center", color: "hsl(var(--muted-foreground))" }}>Loading…</td></tr>
            )}
            {!isLoading && sorted.length === 0 && (
              <tr><td colSpan={6} style={{ padding: "2rem", textAlign: "center", color: "hsl(var(--muted-foreground))" }}>No impersonation sessions recorded.</td></tr>
            )}
            {sorted.map(log => {
              const isOpen = expanded === log.id;
              const pages = Array.isArray(log.pages_viewed) ? log.pages_viewed : [];
              return (
                <React.Fragment key={log.id}>
                  <tr style={{ borderTop: "1px solid hsl(var(--border))" }}>
                    <td style={tdStyle}>{log.impersonator_name || log.impersonator_id}</td>
                    <td style={tdStyle}>{log.target_name || log.target_id}</td>
                    <td style={tdStyle}>{formatDate(log.started_at)}</td>
                    <td style={tdStyle}>
                      {log.ended_at ? formatDate(log.ended_at) : (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", color: "#3B82F6" }}>
                          <Clock style={{ width: "0.75rem", height: "0.75rem" }} /> Active
                        </span>
                      )}
                    </td>
                    <td style={tdStyle}>{formatDuration(log.started_at, log.ended_at)}</td>
                    <td style={tdStyle}>
                      <button
                        onClick={() => setExpanded(isOpen ? null : log.id)}
                        style={{ background: "none", border: "none", color: "#2563EB", cursor: "pointer", fontSize: "0.8125rem" }}
                      >
                        {pages.length} {pages.length === 1 ? "page" : "pages"} {isOpen ? "▴" : "▾"}
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr style={{ background: "hsl(var(--muted)/0.4)" }}>
                      <td colSpan={6} style={{ padding: "0.75rem 1rem" }}>
                        {pages.length === 0 ? (
                          <span style={{ fontSize: "0.75rem", color: "hsl(var(--muted-foreground))" }}>No pages recorded.</span>
                        ) : (
                          <ol style={{ margin: 0, paddingLeft: "1.25rem", fontSize: "0.75rem", color: "hsl(var(--foreground))" }}>
                            {pages.map((p, i) => <li key={i} style={{ padding: "0.125rem 0" }}><code>{p}</code></li>)}
                          </ol>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const thStyle = { padding: "0.625rem 0.75rem", textAlign: "left", fontWeight: 600, fontSize: "0.75rem", textTransform: "uppercase", letterSpacing: "0.04em", color: "hsl(var(--muted-foreground))" };
const tdStyle = { padding: "0.625rem 0.75rem", verticalAlign: "top" };
