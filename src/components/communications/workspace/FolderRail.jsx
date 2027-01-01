import React, { useMemo } from "react";
import {
  Inbox, Users, MessageSquare, User as UserIcon,
  Send, Star, FileText, Mail, ChevronLeft, ChevronRight, Trash2, Ban, Folder,
} from "lucide-react";
import { DEPARTMENT_COLORS, getDepartmentLabel } from "@/lib/departmentColors";
import SupervisorNavPanel from "../SupervisorNavPanel";
import MultiDepartmentNavPanel from "../MultiDepartmentNavPanel";
import FoldersSection from "./FoldersSection";
import { InboxFolders, SharedFolderNavContext } from "./SharedFoldersSection";
import LlcInboxSection from "./LlcInboxSection";
import { useThreadDropTarget } from "./useThreadDropTarget";
import { useThreadReadState } from "@/hooks/useThreadReadState";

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

function SectionHeader({ label }) {
  return (
    <div className="px-3 pt-4 pb-1 first:pt-2">
      <span className="comms-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/90">
        {label}
      </span>
    </div>
  );
}

function NavRow({ label, icon: Icon, dotColor, active, onClick, unread, disabled, hint, onDropThreads }) {
  const { dragOver, dropProps } = useThreadDropTarget(onDropThreads);
  return (
    <button
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      title={hint || label}
      aria-current={active ? "true" : undefined}
      {...dropProps}
      className={`relative w-full h-8 flex items-center gap-2.5 pl-3.5 pr-2 rounded-md text-left text-[13px]
        transition-[background-color,box-shadow,transform] duration-150 motion-reduce:transition-none
        ${disabled ? "opacity-55 cursor-not-allowed" : "cursor-pointer"}
        ${dragOver ? "scale-[0.99] ring-2 ring-inset ring-[#d4a23b] bg-primary/10" : ""}
        ${active
          ? "bg-primary/10 text-primary font-semibold"
          : "text-foreground font-medium hover:bg-muted/60"}`}
      style={dragOver ? { boxShadow: "var(--comms-glow-gold)" } : undefined}
    >
      {/* Signature notch: a centered 3px bookmark bar instead of a full-height border. */}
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
    <div className="flex flex-col h-full overflow-y-auto px-1.5 pt-2 pb-4">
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
          <InboxFolders dept={user.department} label={getDepartmentLabel(user.department)} />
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
      <NavRow
        label="Junk"
        icon={Ban}
        active={inboxMode === "junk"}
        onClick={() => setInboxMode("junk")}
        onDropThreads={onDropThreads ? (ids) => onDropThreads({ type: "junk" }, ids) : undefined}
      />
      <NavRow
        label="Trash"
        icon={Trash2}
        active={inboxMode === "trash"}
        onClick={() => setInboxMode("trash")}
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
  // custom folders
  folders = [],
  activeFolderId,
  activeViewType,
  onSelectFolder,
  onCreateFolder,
  onDeleteFolder,
  onDropThreads,
  // LLC "timesheet" inboxes (Communications LLCs section).
  llcSenders = [],
  activeLlcId,
  onSelectLlc,
}) {
  if (collapsed) {
    return (
      <div className="h-full flex flex-col items-center py-2 gap-1 bg-card">
        <button
          onClick={onToggleCollapse}
          title="Expand folders"
          className="w-8 h-8 rounded-md flex items-center justify-center text-muted-foreground
            hover:bg-muted/60 hover:text-foreground transition-colors duration-150 motion-reduce:transition-none"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <SharedFolderNavContext.Provider value={{ activeFolderId, activeViewType, onSelectFolder, onDropThreads }}>
    <div className="h-full flex flex-col bg-card overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto">
        {variant === "supervisor" && (
          <>
            <SupervisorNavPanel
              allThreads={allThreads}
              selectedView={selectedView}
              onSelectView={onSelectView}
              currentUser={currentUser}
              folders={folders}
              activeFolderId={activeFolderId}
              activeViewType={activeViewType}
              onSelectFolder={onSelectFolder}
              onCreateFolder={onCreateFolder}
              onDeleteFolder={onDeleteFolder}
              onDropThreads={onDropThreads}
              llcSenders={llcSenders}
              activeLlcId={activeLlcId}
              onSelectLlc={onSelectLlc}
            />
            <div className="border-t border-border/50 mx-2 mt-2 pt-1">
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
              folders={folders}
              activeFolderId={activeFolderId}
              activeViewType={activeViewType}
              onSelectFolder={onSelectFolder}
              onCreateFolder={onCreateFolder}
              onDeleteFolder={onDeleteFolder}
              onDropThreads={onDropThreads}
              llcSenders={llcSenders}
              activeLlcId={activeLlcId}
              onSelectLlc={onSelectLlc}
            />
            <div className="border-t border-border/50 mx-2 mt-2 pt-1">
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
            folders={folders}
            activeFolderId={activeFolderId}
            activeViewType={activeViewType}
            onSelectFolder={onSelectFolder}
            onCreateFolder={onCreateFolder}
            onDeleteFolder={onDeleteFolder}
            onDropThreads={onDropThreads}
            llcSenders={llcSenders}
            activeLlcId={activeLlcId}
            onSelectLlc={onSelectLlc}
          />
        )}
      </div>

      {/* Collapse toggle at the bottom */}
      <div className="border-t border-border px-2 py-1.5 flex justify-end shrink-0 bg-card">
        <button
          onClick={onToggleCollapse}
          title="Collapse folders"
          className="w-7 h-7 rounded-md flex items-center justify-center text-muted-foreground
            hover:bg-muted/60 hover:text-foreground transition-colors duration-150 motion-reduce:transition-none"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
    </SharedFolderNavContext.Provider>
  );
}
