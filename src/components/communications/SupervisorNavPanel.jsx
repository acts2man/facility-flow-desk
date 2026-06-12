import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import {
  Inbox, MessageSquare, ChevronRight, ChevronDown, User, Users
} from "lucide-react";
import { DEPARTMENT_COLORS } from "@/lib/departmentColors";
import { useThreadReadState } from "@/hooks/useThreadReadState";

const DEPARTMENTS = [
  { key: "placement",         label: "Placement" },
  { key: "accounting",        label: "Accounting" },
  { key: "resident_services", label: "Resident Services" },
  { key: "billing",           label: "Billing" },
  { key: "admin",             label: "Admin" },
];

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

function NavRow({ label, icon: Icon, dotColor, active, onClick, unread, indent = false }) {
  return (
    <button
      onClick={onClick}
      style={{
        width: "100%", display: "flex", alignItems: "center", gap: "0.625rem",
        padding: indent ? "0.4rem 0.875rem 0.4rem 1.75rem" : "0.45rem 0.875rem",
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

function SectionHeader({ label, expanded, onToggle, collapsible = false }) {
  return (
    <div style={{ padding: "0.75rem 0.875rem 0.25rem", display: "flex", alignItems: "center", gap: "0.25rem" }}>
      {collapsible && (
        <button
          onClick={onToggle}
          style={{
            background: "transparent", border: "none", cursor: "pointer", padding: 0,
            display: "flex", alignItems: "center", color: "hsl(var(--muted-foreground))",
          }}
        >
          {expanded
            ? <ChevronDown style={{ width: "0.7rem", height: "0.7rem" }} />
            : <ChevronRight style={{ width: "0.7rem", height: "0.7rem" }} />}
        </button>
      )}
      <span style={{
        fontSize: "0.6875rem", fontWeight: "700", letterSpacing: "0.07em",
        textTransform: "uppercase", color: "hsl(var(--muted-foreground))",
      }}>
        {label}
      </span>
    </div>
  );
}

export default function SupervisorNavPanel({ allThreads, selectedView, onSelectView, currentUser }) {
  const { isThreadUnread } = useThreadReadState();
  const [usersExpanded, setUsersExpanded] = useState(false);

  const { data: allUsers = [] } = useQuery({
    queryKey: ["all-users-inbox"],
    queryFn: async () => {
      const res = await base44.functions.invoke("listAllUsers", {});
      return (res?.data?.users || []).filter(u => u.inbox_email);
    },
    staleTime: 60000,
  });

  const deptUnread = useMemo(() => {
    const counts = {};
    DEPARTMENTS.forEach(d => {
      counts[d.key] = allThreads.filter(
        t => t.department_key === d.key && isThreadUnread(t)
      ).length;
    });
    return counts;
  }, [allThreads, isThreadUnread]);

  const userUnread = useMemo(() => {
    const counts = {};
    allUsers.forEach(u => {
      counts[u.id] = allThreads.filter(
        t => (t.assigned_to === u.id || t.assigned_to === u.email) && isThreadUnread(t)
      ).length;
    });
    return counts;
  }, [allThreads, allUsers, isThreadUnread]);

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
      <SectionHeader label="Supervisor" />
      <NavRow
        label="My Inbox"
        icon={Inbox}
        active={selectedView.type === "my"}
        onClick={() => onSelectView({ type: "my" })}
        unread={myUnread}
      />

      <SectionHeader label="Team" />
      {DEPARTMENTS.map(dept => {
        const c = DEPARTMENT_COLORS[dept.key];
        return (
          <NavRow
            key={dept.key}
            label={dept.label}
            dotColor={c?.bg}
            active={selectedView.type === "dept" && selectedView.key === dept.key}
            onClick={() => onSelectView({ type: "dept", key: dept.key, label: dept.label })}
            unread={deptUnread[dept.key]}
          />
        );
      })}

      <SectionHeader
        label="Individual Inboxes"
        expanded={usersExpanded}
        onToggle={() => setUsersExpanded(v => !v)}
        collapsible
      />
      {usersExpanded && allUsers.map(u => {
        const name = `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email;
        const initials = ((u.first_name?.[0] || "") + (u.last_name?.[0] || "")).toUpperCase() || u.email?.[0]?.toUpperCase() || "?";
        const isActive = selectedView.type === "user" && selectedView.userId === u.id;
        return (
          <button
            key={u.id}
            onClick={() => onSelectView({ type: "user", userId: u.id, userEmail: u.email, label: name })}
            style={{
              width: "100%", display: "flex", alignItems: "center", gap: "0.625rem",
              padding: "0.4rem 0.875rem 0.4rem 1.75rem",
              borderRadius: "0.4rem", border: "none", cursor: "pointer", textAlign: "left",
              background: isActive ? ACTIVE_BG : "transparent",
              color: isActive ? ACTIVE_TEXT : "hsl(var(--foreground))",
              fontWeight: isActive ? "600" : "500", fontSize: "0.8125rem",
              transition: "background 0.1s",
            }}
            onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = "hsl(var(--muted)/0.55)"; }}
            onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = "transparent"; }}
          >
            {(u.profile_picture_url || u.profile_image_url) ? (
              <img
                src={u.profile_picture_url || u.profile_image_url}
                alt={name}
                style={{ width: "1.25rem", height: "1.25rem", borderRadius: "9999px", objectFit: "cover", flexShrink: 0 }}
              />
            ) : (
              <div style={{
                width: "1.25rem", height: "1.25rem", borderRadius: "9999px",
                background: "hsl(var(--muted-foreground)/0.2)",
                color: isActive ? ACTIVE_TEXT : "hsl(var(--muted-foreground))",
                display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: "0.5rem", fontWeight: "700", flexShrink: 0,
              }}>
                {initials}
              </div>
            )}
            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {name}
            </span>
            <UnreadBadge count={userUnread[u.id]} active={isActive} />
          </button>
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