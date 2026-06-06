import React from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { FileText, Trash2 } from "lucide-react";
import { listUserDrafts, deleteDraft } from "@/lib/communicationDrafts";

function formatRelative(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (isNaN(d)) return "";
  const tz = "America/Los_Angeles";
  const today = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const yest = new Date(Date.now() - 86400000).toLocaleDateString("en-US", { timeZone: tz });
  const msgDay = d.toLocaleDateString("en-US", { timeZone: tz });
  if (msgDay === today) return d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true });
  if (msgDay === yest) return "Yesterday";
  return d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric" });
}

function snippetFromDraft(draft) {
  const html = draft.body_html || "";
  const text = draft.body_text || html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
  const collapsed = (text || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "(empty)";
  return collapsed.length > 120 ? collapsed.slice(0, 119) + "…" : collapsed;
}

/**
 * Drafts pane — replaces the message-list column when the Drafts filter
 * is active. Pulls only the current user's drafts and renders each as a
 * row with recipient, subject, snippet, timestamp, and a trash button.
 * Clicking the row hands off to the parent via onOpenDraft, which knows
 * how to route between the reply pop-out (when thread_id is set) and the
 * standalone Compose modal (when thread_id is empty).
 *
 * Identity uses actualUserId (per the View As rule — ownership reads
 * actualUser, not effectiveUser).
 */
export default function DraftsList({ actualUserId, onOpenDraft }) {
  const qc = useQueryClient();
  const { data: drafts = [], isLoading } = useQuery({
    queryKey: ["communication-drafts", actualUserId],
    queryFn: () => listUserDrafts(actualUserId),
    enabled: !!actualUserId,
    refetchInterval: 30000,
  });

  const deleteMut = useMutation({
    mutationFn: (id) => deleteDraft(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["communication-drafts", actualUserId] }),
  });

  function handleDelete(e, id) {
    e.stopPropagation();
    if (!window.confirm("Delete this draft?")) return;
    deleteMut.mutate(id);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ padding: "0.875rem 1rem 0.5rem", flexShrink: 0, borderBottom: "1px solid hsl(var(--border))" }}>
        <h2 style={{ fontSize: "0.9375rem", fontWeight: "600", color: "hsl(var(--foreground))", margin: 0, display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <FileText style={{ width: "0.875rem", height: "0.875rem", color: "hsl(var(--muted-foreground))" }} />
          Drafts
        </h2>
        <p style={{ margin: "0.15rem 0 0", fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>
          {drafts.length} {drafts.length === 1 ? "draft" : "drafts"}
        </p>
      </div>

      <div style={{ flex: 1, overflowY: "auto" }}>
        {isLoading ? (
          <div style={{ display: "flex", justifyContent: "center", padding: "2rem" }}>
            <div style={{ width: "1.25rem", height: "1.25rem", border: "2px solid hsl(var(--primary))", borderTopColor: "transparent", borderRadius: "9999px", animation: "spin 0.8s linear infinite" }} />
          </div>
        ) : drafts.length === 0 ? (
          <p style={{ textAlign: "center", color: "hsl(var(--muted-foreground))", fontSize: "0.8125rem", padding: "2rem 1rem" }}>
            No drafts yet. Anything you start typing in Reply or Compose will save here automatically.
          </p>
        ) : (
          drafts.map(draft => {
            const recipient = (draft.to_email || "").trim() || "(no recipient)";
            const subject = (draft.subject || "").trim() || "(no subject)";
            const snippet = snippetFromDraft(draft);
            const isThreadDraft = !!draft.thread_id;
            return (
              <div
                key={draft.id}
                onClick={() => onOpenDraft(draft)}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenDraft(draft); } }}
                role="button"
                tabIndex={0}
                className="group"
                style={{
                  display: "flex", alignItems: "flex-start", gap: "0.625rem",
                  padding: "0.75rem 0.875rem",
                  cursor: "pointer",
                  borderBottom: "1px solid hsl(var(--border)/0.5)",
                  borderLeft: "3px solid transparent",
                  transition: "background 0.1s, border-color 0.1s",
                  minHeight: "44px",
                  outline: "none",
                }}
                onMouseEnter={e => { e.currentTarget.style.background = "hsl(var(--muted)/0.4)"; e.currentTarget.style.borderLeftColor = "#d4a23b"; }}
                onMouseLeave={e => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.borderLeftColor = "transparent"; }}
                onFocus={e => { e.currentTarget.style.background = "hsl(var(--muted)/0.4)"; e.currentTarget.style.borderLeftColor = "#d4a23b"; }}
                onBlur={e => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.borderLeftColor = "transparent"; }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "0.25rem" }}>
                    <span style={{
                      fontSize: "0.8125rem", fontWeight: "600",
                      color: "hsl(var(--foreground))",
                      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                      flex: 1,
                    }}>
                      {recipient}
                    </span>
                    <span style={{ fontSize: "0.625rem", color: "hsl(var(--muted-foreground))", flexShrink: 0 }}>
                      {formatRelative(draft.updated_at || draft.updated_date || draft.created_date)}
                    </span>
                  </div>
                  <p style={{
                    margin: "0.15rem 0 0", fontSize: "0.75rem", fontWeight: "500",
                    color: "hsl(var(--foreground))",
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                  }}>
                    {subject}
                  </p>
                  <p style={{
                    margin: "0.1rem 0 0", fontSize: "0.6875rem",
                    color: "hsl(var(--muted-foreground))",
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                    lineHeight: "1.3",
                  }}>
                    {snippet}
                  </p>
                  {isThreadDraft && (
                    <span style={{
                      display: "inline-block", marginTop: "0.3rem",
                      fontSize: "0.5625rem", fontWeight: "700", letterSpacing: "0.04em",
                      color: "#a37f25",
                      background: "rgba(212,162,59,0.15)",
                      padding: "0.05rem 0.35rem", borderRadius: "9999px",
                      textTransform: "uppercase",
                    }}>
                      Reply
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={(e) => handleDelete(e, draft.id)}
                  title="Delete draft"
                  aria-label="Delete draft"
                  className="opacity-0 group-hover:opacity-100"
                  style={{
                    background: "transparent", border: "none", cursor: "pointer",
                    padding: "0.2rem", marginTop: "0.125rem",
                    color: "hsl(var(--muted-foreground))",
                    borderRadius: "0.25rem",
                    transition: "opacity 120ms ease, color 120ms ease",
                    flexShrink: 0,
                  }}
                  onMouseEnter={e => { e.currentTarget.style.color = "hsl(var(--destructive))"; }}
                  onMouseLeave={e => { e.currentTarget.style.color = "hsl(var(--muted-foreground))"; }}
                >
                  <Trash2 style={{ width: "0.875rem", height: "0.875rem" }} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
