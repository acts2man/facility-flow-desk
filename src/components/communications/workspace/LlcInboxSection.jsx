import React, { useMemo } from "react";
import { Building2, ChevronDown, ChevronRight } from "lucide-react";
import { usePersistedBoolean } from "@/hooks/usePersistedBoolean";
import { useThreadReadState } from "@/hooks/useThreadReadState";
import { WORKFORCE_DEPARTMENT_KEY, llcInboxLabel } from "@/lib/llcSenders";
import { InboxFolders } from "./SharedFoldersSection";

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

function NavRow({ label, active, onClick, unread }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-current={active ? "true" : undefined}
      className={`relative w-full h-8 flex items-center gap-2.5 pl-3.5 pr-2 rounded-md text-left text-[13px]
        cursor-pointer transition-[background-color,box-shadow,transform] duration-150 motion-reduce:transition-none
        ${active
          ? "bg-primary/10 text-primary font-semibold"
          : "text-foreground font-medium hover:bg-muted/60"}`}
    >
      <span
        aria-hidden
        className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full transition-[background,box-shadow] duration-150 motion-reduce:transition-none"
        style={{ background: active ? GOLD : "transparent", boxShadow: active ? "var(--comms-glow-gold)" : undefined }}
      />
      <Building2 className={`w-[15px] h-[15px] shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />
      <span className="flex-1 truncate">{label}</span>
      <UnreadBadge count={unread} active={active} />
    </button>
  );
}

/**
 * "LLCs" sidebar section — one row per active LLC timesheet inbox.
 *
 * Rows render ONLY `sender.display_name` (never the llc_id, never the legal
 * entity name). Unread counts mirror how the Team sections count: a thread is
 * counted for an LLC when it is a workforce thread whose department_inbox_id
 * matches that LLC's llc_id and it reads as unread for the current user.
 *
 * Threads themselves flow in via the access-filtered `allThreads`, so this
 * section never surfaces workforce threads to a user who can't see them.
 */
export default function LlcInboxSection({ senders = [], allThreads = [], activeLlcId, onSelectLlc }) {
  const { isThreadUnread } = useThreadReadState();

  const unreadByLlc = useMemo(() => {
    const counts = {};
    for (const s of senders) counts[s.llc_id] = 0;
    for (const t of allThreads) {
      if (t.department_key !== WORKFORCE_DEPARTMENT_KEY) continue;
      const id = t.department_inbox_id;
      if (id == null || !(id in counts)) continue;
      if (isThreadUnread(t)) counts[id] += 1;
    }
    return counts;
  }, [senders, allThreads, isThreadUnread]);

  const [open, setOpen] = usePersistedBoolean("comms.llcInboxes.open", true);
  if (!senders.length) return null;
  const totalUnread = Object.values(unreadByLlc).reduce((a, b) => a + b, 0);
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={open ? "Click to hide the LLC inboxes" : "Click to show the LLC inboxes"}
        className="w-full px-3 pt-4 pb-1 flex items-center gap-1 text-left hover:text-foreground"
      >
        <Chevron className="w-3.5 h-3.5 text-muted-foreground" />
        <span className="comms-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/90 flex-1">LLCs</span>
        {!open && totalUnread > 0 && <UnreadBadge count={totalUnread} />}
      </button>
      {open && senders.map((s) => (
        <React.Fragment key={s.llc_id}>
          <NavRow
            label={llcInboxLabel(s)}
            active={activeLlcId === s.llc_id}
            onClick={() => onSelectLlc?.(s.llc_id, llcInboxLabel(s))}
            unread={unreadByLlc[s.llc_id]}
          />
          <InboxFolders dept={`${WORKFORCE_DEPARTMENT_KEY}:${s.llc_id}`} label={llcInboxLabel(s)} onlyWhenOpen open={activeLlcId === s.llc_id} />
        </React.Fragment>
      ))}
    </>
  );
}
