import React, { useMemo } from "react";
import { Inbox, MessageSquare, User, Users, Trash2, Ban, Folder } from "lucide-react";
import { DEPARTMENT_COLORS } from "@/lib/departmentColors";
import { getInternalDepartmentLabel } from "@/lib/departmentEmailConfig";
import { useThreadReadState } from "@/hooks/useThreadReadState";
import { useInboxUnreadCounts } from "@/hooks/useInboxUnreadCounts";
import FoldersSection from "./workspace/FoldersSection";
import { InboxFolders } from "./workspace/SharedFoldersSection";
import LlcInboxSection from "./workspace/LlcInboxSection";
import { useThreadDropTarget } from "./workspace/useThreadDropTarget";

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

function NavRow({ label, icon: Icon, dotColor, active, onClick, unread, onDropThreads }) {
  const { dragOver, dropProps } = useThreadDropTarget(onDropThreads);
  return (
    <button
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      {...dropProps}
      className={`relative w-full h-8 flex items-center gap-2.5 pl-3.5 pr-2 rounded-md text-left text-[13px]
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

function SectionHeader({ label }) {
  return (
    <div className="px-3 pt-4 pb-1 first:pt-2">
      <span className="comms-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/90">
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
  folders = [],
  activeFolderId,
  activeViewType,
  onSelectFolder,
  onCreateFolder,
  onDeleteFolder,
  onDropThreads,
  llcSenders = [],
  activeLlcId,
  onSelectLlc,
}) {
  const { isThreadUnread } = useThreadReadState();
  const serverUnread = useInboxUnreadCounts();
  const deptUnread = useMemo(() => {
    const counts = {};
    for (const key of departments) {
      counts[key] = serverUnread
        ? (serverUnread[key] || 0)
        : allThreads.filter(t => t.department_key === key && isThreadUnread(t)).length;
    }
    return counts;
  }, [allThreads, departments, isThreadUnread, serverUnread]);

  const myUnread = allThreads.filter(
    t => t.inbox_type === "personal" && isThreadUnread(t) &&
      (t.assigned_to === currentUser?.id || t.assigned_to === currentUser?.email)
  ).length;

  const internalUnread = allThreads.filter(
    t => (t.source_channel === "internal" || t.department_key === "internal") && isThreadUnread(t)
  ).length;

  return (
    <div className="flex flex-col h-full overflow-y-auto px-1.5 pt-2 pb-4">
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
        <React.Fragment key={key}>
          <NavRow
            label={label}
            dotColor={c?.bg}
            active={selectedView.type === "dept" && selectedView.key === key}
            onClick={() => onSelectView({ type: "dept", key, label })}
            unread={deptUnread[key]}
          />
          <InboxFolders dept={key} label={label} />
        </React.Fragment>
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
