import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import {
  Inbox, MessageSquare, ChevronRight, ChevronDown, User, Users, Trash2, Ban, Folder
} from "lucide-react";
import { DEPARTMENT_COLORS } from "@/lib/departmentColors";
import { useThreadReadState } from "@/hooks/useThreadReadState";
import { useInboxUnreadCounts } from "@/hooks/useInboxUnreadCounts";
import FoldersSection from "./workspace/FoldersSection";
import { InboxFolders } from "./workspace/SharedFoldersSection";
import LlcInboxSection from "./workspace/LlcInboxSection";
import { useThreadDropTarget } from "./workspace/useThreadDropTarget";
import { makeUserVisibility } from "@/lib/userVisibility";
import SignedImage from "@/components/ui/SignedImage";

const DEPARTMENTS = [
  { key: "placement",         label: "Placement" },
  { key: "accounting",        label: "Accounting" },
  { key: "resident_services", label: "Resident Services" },
  { key: "billing",           label: "Billing" },
  { key: "admin",             label: "Admin" },
];

// Signature accent shared across the comms workspace (selected/active states).
const GOLD = "#d4a23b";

function UnreadBadge({ count, active }) {
  if (!count) return null;
  return (
    <span
      className={`inline-flex items-center justify-center min-w-[1.125rem] h-[1.125rem] px-1.5 rounded-full
        text-[10px] font-semibold leading-none tabular-nums
        transition-colors duration-150 motion-reduce:transition-none
        ${active ? "bg-primary text-primary-foreground" : "bg-primary/15 text-primary"}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

function Dot({ color }) {
  return (
    <span
      className="w-2 h-2 rounded-full shrink-0 ring-1 ring-inset ring-black/5"
      style={{ background: color }}
    />
  );
}

function NavRow({ label, icon: Icon, dotColor, active, onClick, unread, indent = false, onDropThreads }) {
  const { dragOver, dropProps } = useThreadDropTarget(onDropThreads);
  return (
    <button
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      {...dropProps}
      className={`relative w-full h-8 flex items-center gap-2.5 ${indent ? "pl-7" : "pl-3.5"} pr-2 rounded-md text-left text-[13px]
        cursor-pointer transition-[background-color,box-shadow,transform] duration-150 motion-reduce:transition-none
        ${dragOver ? "scale-[0.99] ring-2 ring-inset ring-[#d4a23b] bg-primary/10" : ""}
        ${active
          ? "bg-primary/10 text-primary font-semibold"
          : "text-foreground font-medium hover:bg-muted/60"}`}
      style={dragOver ? { boxShadow: "var(--comms-glow-gold)" } : undefined}
    >
      <span
        aria-hidden
        className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full transition-[background,box-shadow] duration-150 motion-reduce:transition-none"
        style={{ background: active ? GOLD : "transparent", boxShadow: active ? "var(--comms-glow-gold)" : undefined }}
      />
      {Icon && <Icon className={`w-[15px] h-[15px] shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />}
      {dotColor && <Dot color={dotColor} />}
      <span className="flex-1 truncate">{label}</span>
      <UnreadBadge count={unread} active={active} />
    </button>
  );
}

function SectionHeader({ label, expanded, onToggle, collapsible = false }) {
  return (
    <div className="px-3 pt-4 pb-1 first:pt-2 flex items-center gap-1">
      {collapsible && (
        <button
          onClick={onToggle}
          aria-expanded={expanded}
          className="p-0 flex items-center text-muted-foreground hover:text-foreground
            transition-colors duration-150 motion-reduce:transition-none"
        >
          {expanded
            ? <ChevronDown className="w-[0.7rem] h-[0.7rem]" />
            : <ChevronRight className="w-[0.7rem] h-[0.7rem]" />}
        </button>
      )}
      <span className="comms-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/90">
        {label}
      </span>
    </div>
  );
}

export default function SupervisorNavPanel({ allThreads, selectedView, onSelectView, currentUser, folders = [], activeFolderId, activeViewType, onSelectFolder, onCreateFolder, onDeleteFolder, onDropThreads, llcSenders = [], activeLlcId, onSelectLlc }) {
  const { isThreadUnread } = useThreadReadState();
  const serverUnread = useInboxUnreadCounts();
  const [usersExpanded, setUsersExpanded] = useState(false);

  const { data: rawAllUsers = [] } = useQuery({
    queryKey: ["all-users-inbox"],
    queryFn: async () => {
      const res = await base44.functions.invoke("listAllUsers", {});
      return (res?.data?.users || []).filter(u => u.inbox_email);
    },
    staleTime: 60000,
  });
  // functional_assignment → case-insensitive role join, to hide system users
  // (app_manager / it_department) from the Individual Inboxes directory.
  const { data: functionalAssignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const vis = useMemo(() => makeUserVisibility(functionalAssignments), [functionalAssignments]);
  const allUsers = useMemo(() => vis.visibleUsers(rawAllUsers), [vis, rawAllUsers]);

  const deptUnread = useMemo(() => {
    const counts = {};
    DEPARTMENTS.forEach(d => {
      counts[d.key] = serverUnread
        ? (serverUnread[d.key] || 0)
        : allThreads.filter(t => t.department_key === d.key && isThreadUnread(t)).length;
    });
    return counts;
  }, [allThreads, isThreadUnread, serverUnread]);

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
    <div className="flex flex-col h-full overflow-y-auto px-1.5 pt-2 pb-4">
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
        <React.Fragment key={dept.key}>
          <NavRow
            label={dept.label}
            dotColor={c?.bg}
            active={selectedView.type === "dept" && selectedView.key === dept.key}
            onClick={() => onSelectView({ type: "dept", key: dept.key, label: dept.label })}
            unread={deptUnread[dept.key]}
          />
          <InboxFolders dept={dept.key} label={dept.label} />
        </React.Fragment>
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
            aria-current={isActive ? "true" : undefined}
            className={`relative w-full h-8 flex items-center gap-2.5 pl-7 pr-2 rounded-md text-left text-[13px]
              cursor-pointer transition-colors duration-150 motion-reduce:transition-none
              ${isActive
                ? "bg-primary/10 text-primary font-semibold"
                : "text-foreground font-medium hover:bg-muted/60"}`}
          >
            <span
              aria-hidden
              className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full transition-[background,box-shadow] duration-150 motion-reduce:transition-none"
              style={{ background: isActive ? GOLD : "transparent", boxShadow: isActive ? "var(--comms-glow-gold)" : undefined }}
            />
            {(u.profile_picture_url || u.profile_image_url) ? (
              <SignedImage
                src={u.profile_picture_url || u.profile_image_url}
                alt={name}
                className="w-5 h-5 rounded-full object-cover shrink-0"
              />
            ) : (
              <div
                className={`w-5 h-5 rounded-full bg-foreground/10 flex items-center justify-center
                  text-[0.5rem] font-bold shrink-0 ${isActive ? "text-primary" : "text-muted-foreground"}`}
              >
                {initials}
              </div>
            )}
            <span className="flex-1 truncate">{name}</span>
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
      <NavRow
        label="Junk"
        icon={Ban}
        active={selectedView.type === "junk"}
        onClick={() => onSelectView({ type: "junk" })}
        onDropThreads={onDropThreads ? (ids) => onDropThreads({ type: "junk" }, ids) : undefined}
      />
      <NavRow
        label="Trash"
        icon={Trash2}
        active={selectedView.type === "trash"}
        onClick={() => onSelectView({ type: "trash" })}
        onDropThreads={onDropThreads ? (ids) => onDropThreads({ type: "trash" }, ids) : undefined}
      />

      <LlcInboxSection
        senders={llcSenders}
        allThreads={allThreads}
        activeLlcId={activeLlcId}
        onSelectLlc={onSelectLlc}
      />

      <FoldersSection
        folders={folders}
        activeFolderId={activeFolderId}
        activeViewType={activeViewType}
        onSelectFolder={onSelectFolder}
        onCreateFolder={onCreateFolder}
        onDeleteFolder={onDeleteFolder}
        onDropThreads={onDropThreads}
      />
    </div>
  );
}
