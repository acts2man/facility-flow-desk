import React from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { filterThreadsByAccess } from "@/lib/threadAccess";
import { useThreadReadState } from "@/hooks/useThreadReadState";
import { DEPARTMENT_COLORS, getDepartmentLabel } from "@/lib/departmentColors";
import { Mail, MessageSquare, ExternalLink, MessageCircle } from "lucide-react";

function formatRelativeTime(dateStr) {
  if (!dateStr) return "";
  const normalized = dateStr.endsWith("Z") || dateStr.includes("+") ? dateStr : `${dateStr}Z`;
  const d = new Date(normalized);
  if (isNaN(d)) return "";
  const diffMs = Date.now() - d.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

function StatusBadge({ status }) {
  const isOpen = status === "open";
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: "0.25rem",
      fontSize: "0.625rem", fontWeight: "600",
      padding: "0.1rem 0.4rem", borderRadius: "9999px",
      background: isOpen ? "#FEF3C7" : "hsl(var(--muted))",
      color: isOpen ? "#92400E" : "hsl(var(--muted-foreground))",
      textTransform: "capitalize",
    }}>
      {status || "—"}
    </span>
  );
}

// Lists the email threads linked to a resident (residentId), a lead (leadId) or a care home (facilityId). Each row opens that exact thread
// in Communications (?thread=<id>).
export default function ResidentCommunicationsTab({ residentId, facilityId, leadId }) {
  const noun = facilityId ? "home" : leadId ? "lead" : "resident";
  const linkKey = facilityId ? { facility_id: facilityId } : leadId ? { lead_id: leadId } : { resident_id: residentId };
  const { user, functionalRole } = useAuth();
  const { isThreadUnread } = useThreadReadState();
  const navigate = useNavigate();

  const { data: threadsRaw = [], isLoading } = useQuery({
    queryKey: [facilityId ? "facility-threads" : leadId ? "lead-threads" : "resident-threads", facilityId || leadId || residentId],
    queryFn: () => base44.entities.CommunicationThread.filter(
      linkKey,
      "-last_message_at",
      100,
    ),
    enabled: !!(facilityId || leadId || residentId),
  });

  // Apply the same access-control filter the communications page uses, so
  // a placement agent never sees threads from other departments here.
  const threads = filterThreadsByAccess(threadsRaw, user, functionalRole);

  function openInCommunications(threadId) {
    navigate(`/communications?thread=${encodeURIComponent(threadId)}`);
  }

  if (isLoading) {
    return (
      <div style={{ padding: "1.5rem", textAlign: "center", color: "hsl(var(--muted-foreground))", fontSize: "0.875rem" }}>
        Loading communications…
      </div>
    );
  }

  if (threads.length === 0) {
    return (
      <div style={{
        padding: "2rem 1.5rem", textAlign: "center",
        color: "hsl(var(--muted-foreground))",
        border: "1px dashed hsl(var(--border))", borderRadius: "0.5rem",
      }}>
        <MessageCircle style={{ width: "1.5rem", height: "1.5rem", margin: "0 auto 0.5rem", opacity: 0.4 }} />
        <p style={{ fontSize: "0.875rem", margin: 0 }}>No communications linked to this {noun} yet</p>
        <Link
          to="/communications"
          style={{
            display: "inline-block", marginTop: "0.75rem", fontSize: "0.75rem",
            color: "#1D4ED8", textDecoration: "none", fontWeight: "600",
          }}
        >
          Open Communications →
        </Link>
      </div>
    );
  }

  return (
    <div>
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        marginBottom: "0.75rem",
      }}>
        <p style={{ margin: 0, fontSize: "0.8125rem", color: "hsl(var(--muted-foreground))" }}>
          {threads.length} thread{threads.length === 1 ? "" : "s"} linked to this {noun}
        </p>
        <Link
          to="/communications"
          style={{
            display: "inline-flex", alignItems: "center", gap: "0.25rem",
            padding: "0.35rem 0.7rem", borderRadius: "0.4rem",
            border: "1px solid hsl(var(--border))",
            background: "transparent", fontSize: "0.75rem", fontWeight: "600",
            color: "hsl(var(--foreground))", textDecoration: "none",
          }}
        >
          View All in Communications
          <ExternalLink style={{ width: "0.75rem", height: "0.75rem" }} />
        </Link>
      </div>

      <div style={{ border: "1px solid hsl(var(--border))", borderRadius: "0.5rem", overflow: "hidden" }}>
        {threads.map((t, idx) => {
          const isEmail = t.source_channel === "email";
          const Icon = isEmail ? Mail : MessageSquare;
          const deptColor = t.department_key ? DEPARTMENT_COLORS[t.department_key] : null;
          const isUnread = isThreadUnread(t);
          const preview = t.last_message_preview || "";
          return (
            <button
              key={t.id}
              onClick={() => openInCommunications(t.id)}
              style={{
                display: "flex", alignItems: "flex-start", gap: "0.625rem",
                width: "100%", padding: "0.75rem 0.875rem", textAlign: "left",
                background: "transparent", border: "none", cursor: "pointer",
                borderBottom: idx === threads.length - 1 ? "none" : "1px solid hsl(var(--border)/0.5)",
              }}
              onMouseEnter={e => e.currentTarget.style.background = "hsl(var(--muted)/0.4)"}
              onMouseLeave={e => e.currentTarget.style.background = "transparent"}
            >
              <div style={{
                width: "2rem", height: "2rem", borderRadius: "9999px",
                background: deptColor?.bg || "hsl(var(--muted))",
                color: deptColor?.text || "hsl(var(--muted-foreground))",
                display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
                marginTop: "0.125rem",
              }}>
                <Icon style={{ width: "0.875rem", height: "0.875rem" }} />
              </div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "0.5rem" }}>
                  <p style={{
                    margin: 0, fontSize: "0.8125rem",
                    fontWeight: isUnread ? "700" : "600",
                    color: "hsl(var(--foreground))",
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                    flex: 1,
                  }}>
                    {t.subject || "(No subject)"}
                  </p>
                  <span style={{ fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))", flexShrink: 0 }}>
                    {formatRelativeTime(t.last_message_at)}
                  </span>
                </div>

                {preview && (
                  <p style={{
                    margin: "0.15rem 0 0", fontSize: "0.6875rem",
                    color: "hsl(var(--muted-foreground))",
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                  }}>
                    {preview}
                  </p>
                )}

                <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", marginTop: "0.4rem", flexWrap: "wrap" }}>
                  {deptColor && (
                    <span style={{
                      fontSize: "0.5625rem", fontWeight: "700",
                      padding: "0.1rem 0.4rem", borderRadius: "9999px",
                      background: deptColor.bg, color: deptColor.text,
                      textTransform: "uppercase", letterSpacing: "0.04em",
                    }}>
                      {getDepartmentLabel(t.department_key)}
                    </span>
                  )}
                  <StatusBadge status={t.status} />
                  {t.message_count > 0 && (
                    <span style={{ fontSize: "0.625rem", color: "hsl(var(--muted-foreground))" }}>
                      {t.message_count} message{t.message_count === 1 ? "" : "s"}
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
