import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { Search, Star, Check, SquarePen, Plus, Paperclip, ArrowUpDown, FileText } from "lucide-react";
import { DEPARTMENT_COLORS, pickDepartmentColorForString, getDepartmentLabel } from "@/lib/departmentColors";
import { getInternalCounterpartName } from "@/lib/internalChat";
import { resolveThreadContactName } from "@/lib/contactResolution";
import DraftsList from "@/components/communications/workspace/DraftsList";
import { useThreadReadState } from "@/hooks/useThreadReadState";

function formatTime(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr.endsWith("Z") || dateStr.includes("+") ? dateStr : dateStr + "Z");
  if (isNaN(d)) return "";
  const tz = "America/Los_Angeles";
  const today = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const msgDay = d.toLocaleDateString("en-US", { timeZone: tz });
  const yest = new Date(Date.now() - 86400000).toLocaleDateString("en-US", { timeZone: tz });
  if (msgDay === today) return d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true });
  if (msgDay === yest) return "Yesterday";
  return d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric" });
}

const INBOX_LABELS = {
  my: "My Inbox",
  team: "Team Inbox",
  internal: "Internal Chat",
};

// Drafts is wired through the SAME controlledFilterTab handshake as the
// other chips. The parent (Communications.jsx) swaps the entire message
// list for <DraftsList /> when filterTab === "Drafts", so this component's
// own `filtered` memo never has to handle that case — it just sets the
// state and unmounts when the parent re-renders.
const FILTER_TABS = ["Unread", "All", "Sent", "Drafts", "Starred"];

function getRowAvatarColor(thread) {
  if (thread.department_key && DEPARTMENT_COLORS[thread.department_key]) {
    return DEPARTMENT_COLORS[thread.department_key];
  }
  return pickDepartmentColorForString(thread.id || thread.contact_id || "");
}

export default function GHLInboxPanel({
  inboxMode, setInboxMode, threads, isLoading, selectedThreadId, onSelectThread,
  isSupervisor = false, inboxLabel, getThreadInboxLabel, onNewDirectMessage, onCompose,
  // Optional controlled-tab handshake — lets the workspace's FolderRail
  // Filters section drive the active tab. When unspecified the component
  // owns its own state (back-compat for any caller not in the workspace).
  controlledFilterTab,
  onFilterTabChange,
  // Drafts count for the chip badge. Mirrors the count shown by the
  // sidebar Drafts row so both surfaces agree.
  draftsCount = 0,
  // Drafts pane props — passed through when the parent wires up the Drafts tab
  actualUserId,
  onOpenDraft,
}) {
  const { user } = useAuth();
  const { isThreadUnread } = useThreadReadState();
  const [search, setSearch] = useState("");
  const [internalFilterTab, setInternalFilterTab] = useState("All");
  const filterTab = controlledFilterTab ?? internalFilterTab;
  const setFilterTab = (next) => {
    if (onFilterTabChange) onFilterTabChange(next);
    else setInternalFilterTab(next);
  };
  // Sort order is currently a UI-only preference. We sort the already-filtered
  // list client-side — fetching/access logic upstream is unchanged. "Newest"
  // matches the existing default (threads arrive ordered by -last_message_at).
  const [sortOrder, setSortOrder] = useState("newest");
  const [starred, setStarred] = useState(new Set());

  const { data: contacts = [] } = useQuery({
    queryKey: ["ghl-contacts"],
    queryFn: () => base44.entities.CommunicationContact.list("-last_activity_at", 500),
  });

  // Pull every directory we resolve names through. Each is best-effort —
  // failure leaves an empty list and we continue down the chain.
  const { data: directoryUsers = [] } = useQuery({
    queryKey: ["resolution-users"],
    queryFn: async () => {
      const r = await base44.functions.invoke("listInternalChatUsers", {});
      return r?.data?.users || [];
    },
    staleTime: 5 * 60 * 1000,
  });
  const { data: residentContacts = [] } = useQuery({
    queryKey: ["resolution-resident-contacts"],
    queryFn: () => base44.entities.ResidentContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: billingContacts = [] } = useQuery({
    queryKey: ["resolution-billing-contacts"],
    queryFn: () => base44.entities.BillingContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });

  const contactMap = useMemo(() => {
    const m = {};
    contacts.forEach(c => { m[c.id] = c; });
    return m;
  }, [contacts]);

  // Build the per-thread "candidate emails" map by walking the messages
  // attached to each thread. We only need the most recent message addresses
  // — fetched lazily by the message bubbles themselves. For the inbox
  // list we pre-pull a single "to_email / from_email" hint off the thread
  // record (set by the send/receive paths).
  const resolutionSources = { users: directoryUsers, communicationContacts: contacts, residentContacts, billingContacts };

  function getContactName(thread) {
    // Internal threads have no contact_id and `thread.subject` is set to the
    // OTHER user's name from the CREATOR's perspective — using it here would
    // show the viewer their own name on every DM they didn't initiate.
    // Always derive the counterpart from participant_ids in `thread.notes`.
    const isInternal =
      thread.source_channel === "internal" ||
      thread.inbox_type === "internal" ||
      thread.department_key === "internal";
    if (isInternal) {
      return getInternalCounterpartName(thread, user);
    }
    // Walk the resolution chain: contact_id → CommunicationContact → User
    // → ResidentContact → BillingContact → email → "Unknown".
    // CRITICAL: never fall back to thread.subject — that's the email
    // subject line, not the contact name.
    const candidates = [
      thread.contact_email,
      thread.to_email,
      thread.from_email,
      thread.last_inbound_email,
    ].filter(Boolean);
    return resolveThreadContactName(thread, resolutionSources, {
      contactById: contactMap,
      candidateEmails: candidates,
    });
  }

  function getInitials(name) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase() || "?";
  }

  const filtered = useMemo(() => {
    let list = [...threads];
    if (filterTab === "Unread") list = list.filter(t => isThreadUnread(t));
    if (filterTab === "Sent") {
      const myId = user?.id, myEmail = user?.email;
      list = list.filter(t => t.assigned_to === myId || t.assigned_to === myEmail);
    }
    if (filterTab === "Starred") list = list.filter(t => starred.has(t.id));
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(t =>
        getContactName(t).toLowerCase().includes(q) ||
        t.subject?.toLowerCase().includes(q)
      );
    }
    // Client-side sort. Threads already arrive newest-first from the
    // upstream query, so "newest" is effectively a no-op — kept explicit
    // for clarity. "oldest" / "unreadFirst" reorder without re-fetching.
    const tsOf = (t) => {
      const s = t?.last_message_at;
      if (!s) return 0;
      const d = new Date(s.endsWith?.("Z") || s.includes?.("+") ? s : `${s}Z`);
      return isNaN(d) ? 0 : d.getTime();
    };
    if (sortOrder === "oldest") {
      list.sort((a, b) => tsOf(a) - tsOf(b));
    } else if (sortOrder === "unreadFirst") {
      list.sort((a, b) => {
        const au = isThreadUnread(a) ? 0 : 1;
        const bu = isThreadUnread(b) ? 0 : 1;
        if (au !== bu) return au - bu;
        return tsOf(b) - tsOf(a);
      });
    } else {
      list.sort((a, b) => tsOf(b) - tsOf(a));
    }
    return list;
  }, [threads, filterTab, search, starred, contactMap, user, sortOrder, isThreadUnread]);

  const unreadCount = threads.filter(t => isThreadUnread(t)).length;

  function toggleStar(e, id) {
    e.stopPropagation();
    setStarred(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  const isInternalView = inboxMode === "internal" || inboxLabel === "Internal Chat";
  const showInboxEmail = (inboxMode === "my" || inboxLabel === "My Inbox") && user?.inbox_email;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Header */}
      <div style={{ padding: "0.875rem 1rem 0.5rem", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "0.5rem" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ fontSize: "0.9375rem", fontWeight: "600", color: "hsl(var(--foreground))", margin: 0 }}>
              {inboxLabel || INBOX_LABELS[inboxMode] || "Inbox"}
            </h2>
            {showInboxEmail && (
              <p style={{
                margin: "0.125rem 0 0", fontSize: "0.6875rem",
                color: "hsl(var(--muted-foreground))",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              }}>
                {user.inbox_email}
              </p>
            )}
          </div>
          {isInternalView && onNewDirectMessage ? (
            <button
              onClick={onNewDirectMessage}
              title="New Direct Message"
              style={{
                display: "flex", alignItems: "center", gap: "0.25rem",
                padding: "0.4rem 0.7rem", borderRadius: "0.4rem",
                border: "none", background: "#111",
                color: "#fff", fontSize: "0.75rem", fontWeight: "600", cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <Plus style={{ width: "0.8125rem", height: "0.8125rem" }} /> New
            </button>
          ) : onCompose && (
            <button
              onClick={onCompose}
              title="Compose new email"
              style={{
                display: "flex", alignItems: "center", gap: "0.25rem",
                padding: "0.4rem 0.7rem", borderRadius: "0.4rem",
                border: "none", background: "#111",
                color: "#fff", fontSize: "0.75rem", fontWeight: "600", cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SquarePen style={{ width: "0.8125rem", height: "0.8125rem" }} /> Compose
            </button>
          )}
        </div>
      </div>

      {/* Search */}
      <div style={{ padding: "0 1rem 0.625rem", flexShrink: 0 }}>
        <div style={{ position: "relative" }}>
          <Search style={{
            position: "absolute", left: "0.625rem", top: "50%", transform: "translateY(-50%)",
            width: "0.875rem", height: "0.875rem", color: "hsl(var(--muted-foreground))", pointerEvents: "none"
          }} />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search conversations..."
            style={{
              width: "100%",
              paddingLeft: "2rem", paddingRight: "0.75rem",
              paddingTop: "0.45rem", paddingBottom: "0.45rem",
              fontSize: "0.8125rem",
              background: "hsl(var(--muted)/0.5)",
              border: "1px solid hsl(var(--border))",
              borderRadius: "0.5rem",
              outline: "none",
              color: "hsl(var(--foreground))",
              boxSizing: "border-box",
            }}
          />
        </div>
      </div>

      {/* Sort row — sits between Search and Tabs. Keeps the list dense by
          using a native <select> rather than a custom dropdown. */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "0 1rem 0.4rem", flexShrink: 0,
      }}>
        <span style={{ fontSize: "0.625rem", color: "hsl(var(--muted-foreground))", textTransform: "uppercase", letterSpacing: "0.06em", fontWeight: "700" }}>
          {filtered.length} {filtered.length === 1 ? "thread" : "threads"}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
          <ArrowUpDown style={{ width: "0.75rem", height: "0.75rem", color: "hsl(var(--muted-foreground))" }} />
          <select
            value={sortOrder}
            onChange={e => setSortOrder(e.target.value)}
            aria-label="Sort threads"
            style={{
              fontSize: "0.6875rem", fontWeight: "600",
              color: "hsl(var(--foreground))",
              background: "transparent",
              border: "none", outline: "none", cursor: "pointer",
              padding: "0",
            }}
          >
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="unreadFirst">Unread first</option>
          </select>
        </div>
      </div>

      {/* Tabs */}
      <div style={{
        display: "flex",
        borderBottom: "1px solid hsl(var(--border))",
        flexShrink: 0,
        background: "hsl(var(--card))",
      }}>
        {FILTER_TABS.map(tab => {
          const active = filterTab === tab;
          return (
            <button
              key={tab}
              onClick={() => setFilterTab(tab)}
              title={tab}
              style={{
                flex: 1,
                padding: "0.5rem 0.25rem",
                fontSize: "0.7rem",
                fontWeight: active ? "700" : "500",
                color: active ? "#111" : "hsl(var(--muted-foreground))",
                background: "transparent",
                border: "none",
                borderBottom: active ? "2px solid #111" : "2px solid transparent",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.25rem",
              }}
            >
              {tab === "Starred"
                ? <Star style={{ width: "0.8rem", height: "0.8rem" }} />
                : tab === "Drafts"
                  ? <FileText style={{ width: "0.8rem", height: "0.8rem" }} />
                  : null}
              {tab !== "Starred" && tab}
              {tab === "Unread" && unreadCount > 0 && (
                <span style={{
                  display: "inline-flex", alignItems: "center", justifyContent: "center",
                  minWidth: "1rem", height: "1rem", borderRadius: "9999px",
                  background: active ? "#111" : "hsl(var(--muted-foreground)/0.3)",
                  color: active ? "#fff" : "hsl(var(--muted-foreground))",
                  fontSize: "0.6rem", fontWeight: "700", padding: "0 0.3rem",
                }}>
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
              {tab === "Drafts" && draftsCount > 0 && (
                <span style={{
                  display: "inline-flex", alignItems: "center", justifyContent: "center",
                  minWidth: "1rem", height: "1rem", borderRadius: "9999px",
                  background: active ? "#111" : "hsl(var(--muted-foreground)/0.3)",
                  color: active ? "#fff" : "hsl(var(--muted-foreground))",
                  fontSize: "0.6rem", fontWeight: "700", padding: "0 0.3rem",
                }}>
                  {draftsCount > 99 ? "99+" : draftsCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Thread list — or Drafts list when Drafts tab is active */}
      {filterTab === "Drafts" ? (
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
          <DraftsList actualUserId={actualUserId} onOpenDraft={onOpenDraft || (() => {})} />
        </div>
      ) : (
      <div style={{ flex: 1, overflowY: "auto" }}>
        {isLoading ? (
          <div style={{ display: "flex", justifyContent: "center", padding: "2rem" }}>
            <div style={{ width: "1.25rem", height: "1.25rem", border: "2px solid hsl(var(--primary))", borderTopColor: "transparent", borderRadius: "9999px", animation: "spin 0.8s linear infinite" }} />
          </div>
        ) : filtered.length === 0 ? (
          <p style={{ textAlign: "center", color: "hsl(var(--muted-foreground))", fontSize: "0.8125rem", padding: "2rem 1rem" }}>
            No conversations found
          </p>
        ) : (
          filtered.map(thread => {
            const isSelected = thread.id === selectedThreadId;
            const isUnread = isThreadUnread(thread);
            const isStarred = starred.has(thread.id);
            const contactName = getContactName(thread);
            const initials = getInitials(contactName);
            const preview = thread.last_message_preview || "";
            const subject = thread.subject || "";
            const inboxTag = isSupervisor && getThreadInboxLabel ? getThreadInboxLabel(thread) : null;
            const avatarColor = getRowAvatarColor(thread);
            // Personal inbox threads must NEVER show a department badge —
            // the badge is reserved for team threads (Bug 2). Even if a
            // legacy thread record carries a department_key, hide it when
            // inbox_type is personal so Desiree's personal-inbox replies
            // don't render an "Accounting" pill.
            const deptColor = (thread.department_key && thread.inbox_type !== "personal")
              ? DEPARTMENT_COLORS[thread.department_key]
              : null;
            // Department color owns the always-on left stripe (per spec).
            // Selected rows swap to the gold accent so the selected state
            // is unmistakable even on team threads where the dept color
            // is already visible.
            const stripeColor = isSelected
              ? "#d4a23b"
              : (deptColor?.bg || "transparent");
            const isReplied = thread.message_count && thread.message_count > 1 && !isUnread;
            // Schema doesn't currently expose a thread-level attachment flag;
            // we render the paperclip when one is present (truthy) and stay
            // silent otherwise. Wired up now so a future field flips the UI.
            const hasAttachment = !!(thread.has_attachment || thread.attachment_count);

            return (
              <div
                key={thread.id}
                onClick={() => onSelectThread(thread.id)}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "0.625rem",
                  padding: "0.75rem 0.875rem",
                  cursor: "pointer",
                  borderBottom: "1px solid hsl(var(--border)/0.5)",
                  borderLeft: `3px solid ${stripeColor}`,
                  background: isSelected ? "rgba(212,162,59,0.10)" : "transparent",
                  minHeight: "44px",
                  transition: "background 0.1s",
                }}
                onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = "hsl(var(--muted)/0.4)"; }}
                onMouseLeave={e => { if (!isSelected) e.currentTarget.style.background = "transparent"; }}
                aria-selected={isSelected}
              >
                {/* Avatar */}
                <div style={{
                  width: "2rem", height: "2rem", borderRadius: "9999px",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  fontSize: "0.6875rem", fontWeight: "700",
                  background: avatarColor.bg, color: avatarColor.text,
                  flexShrink: 0, marginTop: "0.125rem",
                }}>
                  {initials}
                </div>

                {/* Content */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "0.25rem" }}>
                    <span style={{
                      fontSize: "0.8125rem",
                      fontWeight: isUnread ? "700" : "500",
                      color: isUnread ? "hsl(var(--foreground))" : "hsl(var(--muted-foreground))",
                      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                      flex: 1,
                    }}>
                      {contactName}
                    </span>
                    <span style={{
                      display: "inline-flex", alignItems: "center", gap: "0.25rem",
                      fontSize: "0.625rem", color: "hsl(var(--muted-foreground))", flexShrink: 0,
                    }}>
                      {hasAttachment && (
                        <Paperclip
                          aria-label="Has attachments"
                          style={{ width: "0.75rem", height: "0.75rem", opacity: 0.75 }}
                        />
                      )}
                      {formatTime(thread.last_message_at)}
                    </span>
                  </div>

                  {subject && (
                    <p style={{
                      margin: "0.15rem 0 0",
                      fontSize: "0.75rem",
                      fontWeight: isUnread ? "700" : "500",
                      color: "hsl(var(--foreground))",
                      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                    }}>
                      {subject}
                    </p>
                  )}

                  {preview && (
                    <p style={{
                      margin: "0.1rem 0 0",
                      fontSize: "0.6875rem",
                      color: "hsl(var(--muted-foreground))",
                      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                      lineHeight: "1.3",
                    }}>
                      {preview}
                    </p>
                  )}

                  {/* Meta line: Replied indicator + dept badge + inbox tag */}
                  {(isReplied || deptColor || inboxTag) && (
                    <div style={{
                      display: "flex", alignItems: "center", gap: "0.4rem",
                      marginTop: "0.3rem", flexWrap: "wrap",
                    }}>
                      {isReplied && (
                        <span style={{
                          display: "inline-flex", alignItems: "center", gap: "0.15rem",
                          fontSize: "0.625rem", color: "#1D4ED8", fontWeight: "600",
                        }}>
                          <Check style={{ width: "0.625rem", height: "0.625rem" }} />
                          Replied
                        </span>
                      )}
                      {deptColor && (
                        <span style={{
                          fontSize: "0.5625rem", fontWeight: "700",
                          padding: "0.1rem 0.4rem",
                          borderRadius: "9999px",
                          background: deptColor.bg, color: deptColor.text,
                          textTransform: "uppercase", letterSpacing: "0.04em",
                        }}>
                          {getDepartmentLabel(thread.department_key)}
                        </span>
                      )}
                      {inboxTag && !deptColor && (
                        <span style={{
                          fontSize: "0.5625rem", fontWeight: "600",
                          padding: "0.1rem 0.4rem", borderRadius: "9999px",
                          background: "hsl(var(--muted)/0.7)", color: "hsl(var(--muted-foreground))",
                          textTransform: "capitalize",
                        }}>
                          {inboxTag}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Star */}
                <button
                  onClick={e => toggleStar(e, thread.id)}
                  style={{
                    padding: "0.125rem",
                    color: isStarred ? "#f59e0b" : "hsl(var(--muted-foreground)/0.3)",
                    background: "transparent",
                    border: "none",
                    cursor: "pointer",
                    flexShrink: 0,
                    marginTop: "0.125rem",
                    transition: "color 0.15s",
                  }}
                >
                  <Star style={{ width: "0.875rem", height: "0.875rem", fill: isStarred ? "#f59e0b" : "none" }} />
                </button>
              </div>
            );
          })
        )}
      </div>
      )}
    </div>
  );
}