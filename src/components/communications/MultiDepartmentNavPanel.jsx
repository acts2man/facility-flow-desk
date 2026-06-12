import React, { useMemo } from "react";
import { Inbox, MessageSquare, User, Users } from "lucide-react";
import { DEPARTMENT_COLORS } from "@/lib/departmentColors";
import { getInternalDepartmentLabel } from "@/lib/departmentEmailConfig";
import { useThreadReadState } from "@/hooks/useThreadReadState";

const ACTIVE_BG = "#E0EBFF";
const ACTIVE_TEXT = "#1D4ED8";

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

function NavRow({ label, icon: Icon, dotColor, active, onClick, unread }) {
  return (
    <button
      onClick={onClick}
      style={{
        width: "100%", display: "flex", alignItems: "center", gap: "0.625rem",
        padding: "0.45rem 0.875rem",
        borderRadius: "0.4rem", border: "none", cursor: "pointer", textAlign: "left",
        background: active ? ACTIVE_BG : "transparent",
        color: active ? ACTIVE_TEXT : "hsl(var(--foreground))",
        fontWeight: active ? "600" : "500", fontSize: "0.8125rem",
        transition: "background 0.1s",
      }}
      onMouseEnter={e => { if (!active) e.currentTarget.style.background = "hsl(var(--muted)/0.55)"; }}
      onMouseLeave={e => { if (!active) e.currentTarget.style.background = "transparent"; }}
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

/**
 * Sidebar for users who belong to MORE THAN ONE department but are not
 * supervisors. Looks like the supervisor sidebar but limited to the user's
 * assigned departments — never shows other departments and never shows
 * the "Individual Inboxes" section (that is supervisor-only).
 *
 * View shape (matches supervisor where possible so downstream filtering
 * code can be reused):
 *   { type: "my" } | { type: "dept", key, label }
 *   | { type: "internal" } | { type: "contacts" }
 */
export default function MultiDepartmentNavPanel({
  allThreads,
  selectedView,
  onSelectView,
  currentUser,
  departments,
}) {
  const { isThreadUnread } = useThreadReadState();
  const deptUnread = useMemo(() => {
    const counts = {};
    for (const key of departments) {
      counts[key] = allThreads.filter(
        t => t.department_key === key && isThreadUnread(t)
      ).length;
    }
    return counts;
  }, [allThreads, departments, isThreadUnread]);

  const myUnread = allThreads.filter(
    t => t.inbox_type === "personal" && isThreadUnread(t) &&
      (t.assigned_to === currentUser?.id || t.assigned_to === currentUser?.email)
  ).length;

  const internalUnread = allThreads.filter(
    t => (t.source_channel === "internal" || t.department_key === "internal") && isThreadUnread(t)
  ).length;

  return (
    <div style={{
      display: "flex", flexDirection: "column", height: "100%", overflowY: "auto",
      padding: "0.5rem 0.5rem 1rem",
    }}>
      <SectionHeader label="My View" />
      <NavRow
        label="My Inbox"
        icon={Inbox}
        active={selectedView.type === "my"}
        onClick={() => onSelectView({ type: "my" })}
        unread={myUnread}
      />

      <SectionHeader label="My Teams" />
      {departments.map(key => {
        const c = DEPARTMENT_COLORS[key];
        const label = getInternalDepartmentLabel(key);
        return (
          <NavRow
            key={key}
            label={label}
            dotColor={c?.bg}
            active={selectedView.type === "dept" && selectedView.key === key}
            onClick={() => onSelectView({ type: "dept", key, label })}
            unread={deptUnread[key]}
          />
        );
      })}

      <SectionHeader label="Workspace" />
      <NavRow
        label="Internal Chat"
        icon={MessageSquare}
        active={selectedView.type === "internal"}
        onClick={() => onSelectView({ type: "internal" })}
        unread={internalUnread}
      />
      <NavRow
        label="Contacts"
        icon={Users}
        active={selectedView.type === "contacts"}
        onClick={() => onSelectView({ type: "contacts" })}
      />
    </div>
  );
}
