import React, { useMemo } from "react";
import {
  Inbox, Users, MessageSquare, User as UserIcon,
  Send, Star, FileText, Mail, ChevronLeft, ChevronRight,
} from "lucide-react";
import { DEPARTMENT_COLORS, getDepartmentLabel } from "@/lib/departmentColors";
import SupervisorNavPanel from "../SupervisorNavPanel";
import MultiDepartmentNavPanel from "../MultiDepartmentNavPanel";
import { useThreadReadState } from "@/hooks/useThreadReadState";

const ACTIVE_BG = "#E0EBFF";
const ACTIVE_TEXT = "#1D4ED8";
const GOLD = "#d4a23b";

function UnreadBadge({ count, active }) {
  if (!count) return null;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", justifyContent: "center",
      minWidth: "1.25rem", height: "1.125rem", borderRadius: "9999px",
      background: active ? ACTIVE_TEXT : "hsl(var(--muted-foreground)/0.18)",
      color: active ? "#fff" : "hsl(var(--foreground))",
      fontSize: "0.625rem", fontWeight: "700", padding: "0 0.35rem", flexShrink: 0,
    }}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

function Dot({ color }) {
  return (
    <span style={{
      width: "0.5rem", height: "0.5rem", borderRadius: "9999px",
      background: color, flexShrink: 0,
    }} />
  );
}

function SectionHeader({ label }) {
  return (
    <div style={{ padding: "0.75rem 0.875rem 0.25rem" }}>
      <span style={{
        fontSize: "0.6875rem", fontWeight: "700", letterSpacing: "0.07em",
        textTransform: "uppercase", color: "hsl(var(--muted-foreground))",
      }}>
        {label}
      </span>
    </div>
  );
}

function NavRow({ label, icon: Icon, dotColor, active, onClick, unread, disabled, hint }) {
  return (
    <button
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      title={hint || label}
      style={{
        width: "100%", display: "flex", alignItems: "center", gap: "0.625rem",
        padding: "0.45rem 0.875rem",
        borderRadius: "0.4rem", border: "none",
        cursor: disabled ? "not-allowed" : "pointer", textAlign: "left",
        background: active ? ACTIVE_BG : "transparent",
        color: active ? ACTIVE_TEXT : "hsl(var(--foreground))",
        fontWeight: active ? "600" : "500", fontSize: "0.8125rem",
        opacity: disabled ? 0.55 : 1,
        borderLeft: active ? `3px solid ${GOLD}` : "3px solid transparent",
        transition: "background 0.1s, border-color 0.1s",
      }}
      onMouseEnter={e => { if (!active && !disabled) e.currentTarget.style.background = "hsl(var(--muted)/0.55)"; }}
      onMouseLeave={e => { if (!active && !disabled) e.currentTarget.style.background = "transparent"; }}
    >
      {Icon && <Icon style={{ width: "0.9375rem", height: "0.9375rem", flexShrink: 0, color: active ? ACTIVE_TEXT : "hsl(var(--muted-foreground))" }} />}
      {dotColor && <Dot color={dotColor} />}
      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {label}
      </span>
      <UnreadBadge count={unread} active={active} />
    </button>
  );
}

/**
 * Bottom strip of every variant: visual filter shortcuts.
 *
 * Unread / Sent / All are wired through the existing filter mechanism on
 * GHLInboxPanel (via the filterTab tab strip there) — these are advisory
 * shortcuts that surface the tabs without duplicating their state.
 * Drafts is its own primary view (driven by CommunicationDraft); selecting
 * it swaps the message list for the DraftsList component (the swap is
 * handled in Communications.jsx — we just toggle currentFilter here).
 * Flagged is still a Phase-2 stub.
 */
function FiltersSection({ onJumpToTab, currentFilter, draftsCount = 0 }) {
  return (
    <>
      <SectionHeader label="Filters" />
      <NavRow
        label="Unread"
        icon={Mail}
        active={currentFilter === "Unread"}
        onClick={() => onJumpToTab?.("Unread")}
      />
      <NavRow
        label="All"
        icon={Inbox}
        active={currentFilter === "All"}
        onClick={() => onJumpToTab?.("All")}
      />
      <NavRow
        label="Sent"
        icon={Send}
        active={currentFilter === "Sent"}
        onClick={() => onJumpToTab?.("Sent")}
      />
      <NavRow
        label="Flagged"
        icon={Star}
        active={currentFilter === "Starred"}
        onClick={() => onJumpToTab?.("Starred")}
        hint="Coming in next update"
      />
      <NavRow
        label="Drafts"
        icon={FileText}
        active={currentFilter === "Drafts"}
        onClick={() => onJumpToTab?.("Drafts")}
        unread={draftsCount}
      />
    </>
  );
}

function RegularUserFolderRail({
  user,
  inboxMode,
  setInboxMode,
  allThreads,
  userDepartments,
  filterTab,
  onJumpToFilter,
  draftsCount = 0,
}) {
  const { isThreadUnread } = useThreadReadState();
  const myUnread = useMemo(() => allThreads.filter(
    t => t.inbox_type === "personal" && isThreadUnread(t) &&
      (t.assigned_to === user?.id || t.assigned_to === user?.email)
  ).length, [allThreads, user, isThreadUnread]);

  const internalUnread = useMemo(() => allThreads.filter(
    t => (t.source_channel === "internal" || t.department_key === "internal") && isThreadUnread(t)
  ).length, [allThreads, isThreadUnread]);

  const teamUnread = useMemo(() => {
    if (!user?.department) return 0;
    return allThreads.filter(
      t => t.inbox_type === "team" && t.department_key === user.department && isThreadUnread(t)
    ).length;
  }, [allThreads, user, isThreadUnread]);

  return (
    <div style={{
      display: "flex", flexDirection: "column", height: "100%", overflowY: "auto",
      padding: "0.5rem 0.5rem 1rem",
    }}>
      <SectionHeader label="My View" />
      <NavRow
        label="My Inbox"
        icon={Inbox}
        active={inboxMode === "my"}
        onClick={() => setInboxMode("my")}
        unread={myUnread}
      />

      {user?.department && (
        <>
          <SectionHeader label="Team Inboxes" />
          <NavRow
            label={getDepartmentLabel(user.department)}
            dotColor={DEPARTMENT_COLORS[user.department]?.bg}
            active={inboxMode === "team"}
            onClick={() => setInboxMode("team")}
            unread={teamUnread}
          />
        </>
      )}

      <SectionHeader label="Workspace" />
      <NavRow
        label="Internal Chat"
        icon={MessageSquare}
        active={inboxMode === "internal"}
        onClick={() => setInboxMode("internal")}
        unread={internalUnread}
      />
      <NavRow
        label="Contacts"
        icon={UserIcon}
        active={inboxMode === "contacts"}
        onClick={() => setInboxMode("contacts")}
      />

      <FiltersSection currentFilter={filterTab} onJumpToTab={onJumpToFilter} draftsCount={draftsCount} />
    </div>
  );
}

/**
 * Three-mode folder rail for the Communications workspace.
 *
 * variant: "supervisor" | "multiDept" | "regular"
 *
 * Supervisor/multi-dept variants delegate the inbox-list portion to the
 * existing nav panels — these already render the access-controlled inbox
 * tree with unread counts — and add a Filters section + collapse toggle
 * around them. This preserves the access filtering logic unchanged.
 */
export default function FolderRail({
  variant,
  // supervisor / multi-dept props
  allThreads,
  selectedView,
  onSelectView,
  currentUser,
  departments,
  // regular-user props
  user,
  inboxMode,
  setInboxMode,
  userDepartments,
  // shared
  filterTab,
  onJumpToFilter,
  collapsed,
  onToggleCollapse,
  draftsCount = 0,
}) {
  if (collapsed) {
    return (
      <div style={{
        height: "100%",
        display: "flex", flexDirection: "column", alignItems: "center",
        padding: "0.5rem 0", gap: "0.25rem",
        background: "hsl(var(--card))",
      }}>
        <button
          onClick={onToggleCollapse}
          title="Expand folders"
          style={{
            width: "32px", height: "32px", borderRadius: "0.4rem",
            border: "none", background: "transparent", cursor: "pointer",
            display: "flex", alignItems: "center", justifyContent: "center",
            color: "hsl(var(--muted-foreground))",
          }}
        >
          <ChevronRight style={{ width: "1rem", height: "1rem" }} />
        </button>
      </div>
    );
  }

  return (
    <div style={{
      height: "100%", display: "flex", flexDirection: "column",
      background: "hsl(var(--card))",
      overflow: "hidden",
    }}>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        {variant === "supervisor" && (
          <>
            <SupervisorNavPanel
              allThreads={allThreads}
              selectedView={selectedView}
              onSelectView={onSelectView}
              currentUser={currentUser}
            />
            <div style={{ borderTop: "1px solid hsl(var(--border)/0.5)", margin: "0.5rem 0.5rem 0", paddingTop: "0.25rem" }}>
              <FiltersSection currentFilter={filterTab} onJumpToTab={onJumpToFilter} draftsCount={draftsCount} />
            </div>
          </>
        )}

        {variant === "multiDept" && (
          <>
            <MultiDepartmentNavPanel
              allThreads={allThreads}
              selectedView={selectedView}
              onSelectView={onSelectView}
              currentUser={currentUser}
              departments={departments}
            />
            <div style={{ borderTop: "1px solid hsl(var(--border)/0.5)", margin: "0.5rem 0.5rem 0", paddingTop: "0.25rem" }}>
              <FiltersSection currentFilter={filterTab} onJumpToTab={onJumpToFilter} draftsCount={draftsCount} />
            </div>
          </>
        )}

        {variant === "regular" && (
          <RegularUserFolderRail
            user={user}
            inboxMode={inboxMode}
            setInboxMode={setInboxMode}
            allThreads={allThreads}
            userDepartments={userDepartments}
            filterTab={filterTab}
            onJumpToFilter={onJumpToFilter}
            draftsCount={draftsCount}
          />
        )}
      </div>

      {/* Collapse toggle at the bottom */}
      <div style={{
        borderTop: "1px solid hsl(var(--border))",
        padding: "0.4rem 0.5rem",
        display: "flex", justifyContent: "flex-end",
        flexShrink: 0,
        background: "hsl(var(--card))",
      }}>
        <button
          onClick={onToggleCollapse}
          title="Collapse folders"
          style={{
            width: "28px", height: "28px", borderRadius: "0.4rem",
            border: "none", background: "transparent", cursor: "pointer",
            display: "flex", alignItems: "center", justifyContent: "center",
            color: "hsl(var(--muted-foreground))",
          }}
          onMouseEnter={e => e.currentTarget.style.background = "hsl(var(--muted)/0.6)"}
          onMouseLeave={e => e.currentTarget.style.background = "transparent"}
        >
          <ChevronLeft style={{ width: "0.875rem", height: "0.875rem" }} />
        </button>
      </div>
    </div>
  );
}
