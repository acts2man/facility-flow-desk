import React, { useState, useMemo, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { supabase } from "@/lib/supabaseClient";
import { CHAT_UNREAD_QUERY_KEY, chatUnreadByThread } from "@/lib/chatUnread";
import {
  Search, Star, Check, SquarePen, Plus, Paperclip, ArrowUpDown, FileText,
  Mail, MessageSquare, MessageCircle, Sun, Moon, PenLine, Trash2, RotateCcw, X, Ban,
  FolderInput, ChevronDown, SlidersHorizontal, MailOpen, Maximize2,
} from "lucide-react";
import { DEPARTMENT_COLORS, getDepartmentLabel } from "@/lib/departmentColors";
import { getInternalCounterpartName } from "@/lib/internalChat";
import { resolveThreadContactName } from "@/lib/contactResolution";
import DraftsList from "@/components/communications/workspace/DraftsList";
import { useThreadReadState } from "@/hooks/useThreadReadState";
import { filterSentThreads } from "@/lib/sentThreads";
import NewEmailAlertControls from "@/components/communications/NewEmailAlertControls";
import { formatEmailDateTime, formatEmailDateTimeLong, threadMatchesSearch } from "@/lib/emailTimes";

const INBOX_LABELS = {
  my: "My Inbox",
  team: "Team Inbox",
  internal: "Internal Chat",
};

// Signature accent shared across the comms workspace (selected states).
const GOLD = "#d4a23b";

// Display-only per-row channel glyph keyed off source_channel.
const CHANNEL_ICONS = {
  email: Mail,
  sms: MessageCircle,
  internal: MessageSquare,
};

// Drafts is wired through the SAME controlledFilterTab handshake as the
// other chips. The parent (Communications.jsx) swaps the entire message
// list for <DraftsList /> when filterTab === "Drafts", so this component's
// own `filtered` memo never has to handle that case — it just sets the
// state and unmounts when the parent re-renders.
const FILTER_TABS = ["Unread", "All", "Sent", "Drafts", "Starred"];
// Chat-only page (/team-chat): no sent mail, drafts or starred email.
const CHAT_FILTER_TABS = ["Unread", "All"];

export default function GHLInboxPanel({
  inboxMode, setInboxMode, threads, isLoading, selectedThreadId, onSelectThread,
  chatOnly = false,
  onOpenThreadExpanded, isSupervisor = false, inboxLabel, getThreadInboxLabel, onNewDirectMessage, onCompose,
  // Optional controlled-tab handshake — lets the workspace's FolderRail
  // Filters section drive the active tab. When unspecified the component
  // owns its own state (back-compat for any caller not in the workspace).
  controlledFilterTab,
  onFilterTabChange,
  // Whole-mailbox search (the page asks the server; see communication_search_threads).
  onSearchQueryChange,
  serverSearchHitIds,
  serverSearchLoading = false,
  serverSearchHasMore = false,
  onLoadMoreSearch,
  // Sent tab: ids of the sent threads in this user's scopes, fetched by the
  // page while Sent is open (src/lib/sentThreads.js). The page also merges
  // older sent threads into `threads`, so this covers every sent thread in
  // the view, not only the newest ones loaded.
  sentThreadIds,
  sentLoading = false,
  // Drafts count for the chip badge. Mirrors the count shown by the
  // sidebar Drafts row so both surfaces agree.
  draftsCount = 0,
  // Drafts pane props — passed through when the parent wires up the Drafts tab
  actualUserId,
  onOpenDraft,
  // Scoped comms theme toggle (display-only here; state lives on the page).
  commsTheme,
  onToggleTheme,
  // Opens the email-signature editor modal (state lives on the page).
  onOpenSignature,
  // Trash folder is active (list is soft-deleted threads); canPurge gates
  // permanent deletion (supervisors/admins only). isJunkView = Junk folder.
  isTrashView = false,
  isJunkView = false,
  canPurge = false,
  // Existing custom-folder names, for the bulk "Move to" menu.
  folders = [],
}) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const { isThreadUnread: isEmailThreadUnread, setThreadsReadState } = useThreadReadState();
  // Right-click menu on a row: { x, y, thread }.
  const [rowMenu, setRowMenu] = useState(null);
  useEffect(() => {
    if (!rowMenu) return undefined;
    const close = () => setRowMenu(null);
    const onKey = (e) => { if (e.key === "Escape") close(); };
    window.addEventListener("click", close); window.addEventListener("scroll", close, true); window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("click", close); window.removeEventListener("scroll", close, true); window.removeEventListener("keydown", onKey); };
  }, [rowMenu]);
  // Chats are unread by what the database says (chat_unread_counts), not by the email read flag.
  const { data: chatUnreadRows = [] } = useQuery({
    queryKey: [CHAT_UNREAD_QUERY_KEY, user?.id],
    queryFn: async () => { const { data, error } = await supabase.rpc("chat_unread_counts"); if (error) throw error; return Array.isArray(data) ? data : []; },
    enabled: !!user?.id, staleTime: 15000, retry: false,
  });
  const chatUnreadMap = useMemo(() => chatUnreadByThread(chatUnreadRows), [chatUnreadRows]);
  const isThreadUnread = (t) => (t?.source_channel === "internal" || t?.inbox_type === "internal" || t?.department_key === "internal")
    ? !!chatUnreadMap[String(t.id)]
    : isEmailThreadUnread(t);
  const [search, setSearch] = useState("");
  // Threads the server found with every typed word somewhere in the messages.
  const bodyHitIds = serverSearchHitIds;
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

  // ── Combinable filters (session-local; applied on top of folder/tab/search) ─
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [fAttachment, setFAttachment] = useState(false);
  const [fChannels, setFChannels] = useState([]);   // subset of source_channel values
  const [fDate, setFDate] = useState("any");          // any | today | 7d | 30d
  const [fDepts, setFDepts] = useState([]);           // supervisor only
  const activeFilterCount =
    (fAttachment ? 1 : 0) + (fChannels.length ? 1 : 0) + (fDate !== "any" ? 1 : 0) + (fDepts.length ? 1 : 0);
  const clearAllFilters = () => { setFAttachment(false); setFChannels([]); setFDate("any"); setFDepts([]); };
  const toggleInArray = (setter, val) =>
    setter(prev => prev.includes(val) ? prev.filter(x => x !== val) : [...prev, val]);

  // Tell the page what is typed (after a short pause); it searches the whole mailbox on the server.
  useEffect(() => {
    if (!onSearchQueryChange) return undefined;
    const q = search.trim();
    const timer = setTimeout(() => onSearchQueryChange(q.length >= 2 ? q : ""), 350);
    return () => clearTimeout(timer);
  }, [search, onSearchQueryChange]);

  const filtersRef = useRef(null);
  useEffect(() => {
    if (!filtersOpen) return;
    const onDocDown = (e) => { if (filtersRef.current && !filtersRef.current.contains(e.target)) setFiltersOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setFiltersOpen(false); };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDocDown); document.removeEventListener("keydown", onKey); };
  }, [filtersOpen]);

  // Distinct department_key values present in the current thread set (for the
  // supervisor department filter chips).
  const deptsPresent = useMemo(() => {
    const s = new Set();
    for (const t of threads) if (t.department_key && t.inbox_type === "team") s.add(t.department_key);
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [threads]);

  // Multi-select for bulk delete/restore. Cleared on folder/view switch.
  const [selected, setSelected] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  useEffect(() => { setSelected(new Set()); }, [inboxMode, isTrashView, isJunkView]);

  // Inline "Move to" menu (not a Radix portal, so it inherits the scoped theme).
  const [moveOpen, setMoveOpen] = useState(false);
  // Native HTML5 drag-and-drop: id of the thread currently being dragged (for
  // the subtle dragging visual). Desktop only — touch keeps the Move-to menu.
  const [draggingId, setDraggingId] = useState(null);
  const moveRef = useRef(null);
  useEffect(() => {
    if (!moveOpen) return;
    const onDocDown = (e) => { if (moveRef.current && !moveRef.current.contains(e.target)) setMoveOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setMoveOpen(false); };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDocDown); document.removeEventListener("keydown", onKey); };
  }, [moveOpen]);

  function toggleSelected(e, id) {
    e.stopPropagation();
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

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

  // Sent = non-system threads in this view holding at least one outbound
  // message. sentThreadIds comes from the page (communication_sent_threads,
  // src/lib/sentThreads.js); filterSentThreads() drops the four system types.
  const filtered = useMemo(() => {
    let list = [...threads];
    if (filterTab === "Unread") list = list.filter(t => isThreadUnread(t));
    if (filterTab === "Sent") list = filterSentThreads(list, sentThreadIds);
    if (filterTab === "Starred") list = list.filter(t => starred.has(t.id));
    if (search.trim()) {
      // Name, subject, preview, sender address and date/time (see emailTimes.js).
      list = list.filter(t => threadMatchesSearch(t, getContactName(t), search, bodyHitIds));
    }
    // Combinable filters (compose on top of tab + search).
    if (fAttachment) list = list.filter(t => t.has_attachment || (t.attachment_count > 0));
    if (fChannels.length) list = list.filter(t => fChannels.includes(t.source_channel));
    if (fDepts.length) list = list.filter(t => fDepts.includes(t.department_key));
    if (fDate !== "any") {
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const cutoff = fDate === "today" ? startOfToday
        : fDate === "7d" ? now.getTime() - 7 * 86400000
        : fDate === "30d" ? now.getTime() - 30 * 86400000
        : null;
      list = list.filter(t => {
        const s = t?.last_message_at;
        if (!s) return false; // null timestamps excluded from dated filters
        const d = new Date(s.endsWith?.("Z") || s.includes?.("+") ? s : `${s}Z`);
        const ms = d.getTime();
        return !isNaN(ms) && ms >= cutoff;
      });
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
  }, [threads, filterTab, search, bodyHitIds, starred, contactMap, user, sortOrder, isThreadUnread, fAttachment, fChannels, fDate, fDepts, sentThreadIds]);

  const unreadCount = threads.filter(t => isThreadUnread(t)).length;

  // ── Bulk selection helpers ────────────────────────────────────────────────
  const allVisibleIds = filtered.map(t => t.id);
  const allSelected = allVisibleIds.length > 0 && allVisibleIds.every(id => selected.has(id));
  const someSelected = selected.size > 0 && !allSelected;

  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(allVisibleIds));
  }

  function invalidateThreads() {
    qc.invalidateQueries({
      predicate: q => typeof q.queryKey?.[0] === "string" && q.queryKey[0].startsWith("comm-threads"),
    });
  }

  async function runBulk(fn) {
    const ids = [...selected];
    if (!ids.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      await fn(ids);
      setSelected(new Set());
      invalidateThreads();
    } catch (err) {
      console.error("[GHLInboxPanel] bulk action failed:", err);
    } finally {
      setBulkBusy(false);
    }
  }

  // Chats keep their own unread count, so read/unread here covers emails only.
  const isChatThread = (t) => t?.source_channel === "internal" || t?.inbox_type === "internal" || t?.department_key === "internal";
  const markThreads = async (ids, read) => {
    const emailIds = ids.filter((id) => !isChatThread(threads.find((t) => t.id === id)));
    const err = await setThreadsReadState(emailIds, read);
    if (err) window.alert(`Could not mark as ${read ? "read" : "unread"}: ${err}`);
  };
  const bulkMarkRead = () => runBulk((ids) => markThreads(ids, true));
  const bulkMarkUnread = () => runBulk((ids) => markThreads(ids, false));
  const bulkTrash = () => runBulk(ids => base44.functions.invoke("bulkSetThreadDeleted", { ids, deleted: true }));
  const bulkRestore = () => runBulk(ids => base44.functions.invoke("bulkSetThreadDeleted", { ids, deleted: false }));
  const bulkJunk = () => runBulk(ids => base44.functions.invoke("bulkSetThreadJunk", { ids, junk: true }));
  const bulkNotJunk = () => runBulk(ids => base44.functions.invoke("bulkSetThreadJunk", { ids, junk: false }));
  // Per-user folder invalidation (folder list + this user's thread→folder map).
  function invalidateFolders() {
    if (actualUserId) {
      qc.invalidateQueries({ queryKey: ["communication-folders", actualUserId] });
      qc.invalidateQueries({ queryKey: ["communication-thread-folders", actualUserId] });
    } else {
      qc.invalidateQueries({
        predicate: q =>
          typeof q.queryKey?.[0] === "string" &&
          (q.queryKey[0] === "communication-folders" || q.queryKey[0] === "communication-thread-folders"),
      });
    }
  }

  // Filing is per-user and keyed by folder id (null = remove from folder).
  const bulkMove = async (folderId) => {
    setMoveOpen(false);
    await runBulk(ids => base44.functions.invoke("bulkSetThreadFolder", { ids, folder_id: folderId }));
    invalidateFolders();
  };
  const bulkNewFolder = async () => {
    setMoveOpen(false);
    const name = window.prompt("New folder name");
    const n = (name || "").trim();
    if (!n) return;
    // createFolder returns the new folder id (resp.data); file the current
    // selection into it, then refresh lists.
    const ids = [...selected];
    try {
      const fid = (await base44.functions.invoke("createFolder", { name: n }))?.data;
      if (fid && ids.length) {
        await base44.functions.invoke("bulkSetThreadFolder", { ids, folder_id: fid });
      }
    } catch (err) {
      console.error("[GHLInboxPanel] createFolder/move failed:", err);
    }
    setSelected(new Set());
    invalidateThreads();
    invalidateFolders();
  };
  const bulkPurge = () => {
    if (!window.confirm(`Permanently delete ${selected.size} conversation(s)? This cannot be undone.`)) return;
    runBulk(ids => base44.functions.invoke("bulkDeleteThreadsPermanent", { ids }));
  };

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

  // Small count chip used inside the segmented filter tabs.
  function TabCount({ value, active }) {
    if (!value) return null;
    return (
      <span
        className={`inline-flex items-center justify-center min-w-4 h-4 px-1 rounded-full
          text-[10px] font-semibold leading-none tabular-nums
          transition-colors duration-150 motion-reduce:transition-none
          ${active ? "bg-primary text-primary-foreground" : "bg-foreground/10 text-muted-foreground"}`}
      >
        {value > 99 ? "99+" : value}
      </span>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-4 pt-3.5 pb-2 shrink-0">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            <h2 className="comms-display m-0 text-[15px] font-semibold tracking-tight text-foreground">
              {inboxLabel || INBOX_LABELS[inboxMode] || "Inbox"}
            </h2>
            {showInboxEmail && (
              <p className="mt-0.5 mb-0 text-[11px] text-muted-foreground truncate">
                {user.inbox_email}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Mute the new-email chime / turn on desktop popups. Per person,
                remembered in localStorage — see NewEmailAlertControls. */}
            <NewEmailAlertControls />
            {onOpenSignature && (
              <button
                onClick={onOpenSignature}
                title="Email signature"
                aria-label="Email signature"
                className="w-8 h-8 rounded-md flex items-center justify-center
                  text-muted-foreground hover:text-foreground hover:bg-muted/60
                  transition-colors duration-150 motion-reduce:transition-none"
              >
                <PenLine className="w-4 h-4" />
              </button>
            )}
            {onToggleTheme && (
              <button
                onClick={onToggleTheme}
                title={commsTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                aria-label={commsTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                className="w-8 h-8 rounded-md flex items-center justify-center
                  text-muted-foreground hover:text-foreground hover:bg-muted/60
                  transition-colors duration-150 motion-reduce:transition-none"
              >
                {commsTheme === "dark"
                  ? <Sun className="w-4 h-4" />
                  : <Moon className="w-4 h-4" />}
              </button>
            )}
            {isInternalView && onNewDirectMessage ? (
              <button
                onClick={onNewDirectMessage}
                title="New Direct Message"
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md shrink-0
                  bg-foreground text-background text-xs font-semibold
                  hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
              >
                <Plus className="w-[0.8125rem] h-[0.8125rem]" /> New
              </button>
            ) : onCompose && (
              <button
                onClick={onCompose}
                title="Compose new email"
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md shrink-0
                  bg-foreground text-background text-xs font-semibold
                  hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
              >
                <SquarePen className="w-[0.8125rem] h-[0.8125rem]" /> Compose
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Search */}
      <div className="px-4 pb-2.5 shrink-0">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search conversations..."
            className="w-full h-9 box-border rounded-lg border border-border bg-muted/40
              pl-8 pr-3 text-[13px] text-foreground placeholder:text-muted-foreground/70
              outline-none focus:border-ring/60 focus:bg-card
              transition-colors duration-150 motion-reduce:transition-none"
          />
        </div>
      </div>

      {/* Sort row — sits between Search and Tabs. Keeps the list dense by
          using a native <select> rather than a custom dropdown. */}
      <div className="flex items-center justify-between px-4 pb-1.5 shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
            {filtered.length} {filtered.length === 1 ? "thread" : "threads"}
          </span>
          {/* Filters — inline themed panel (not a Radix portal) */}
          <span ref={filtersRef} className="relative inline-flex">
            <button
              onClick={() => setFiltersOpen(o => !o)}
              title="Filters"
              aria-haspopup="true"
              aria-expanded={filtersOpen}
              className={`inline-flex items-center gap-1 h-6 px-1.5 rounded-md text-[11px] font-semibold
                transition-colors duration-150 motion-reduce:transition-none
                ${activeFilterCount > 0 ? "text-primary bg-primary/10" : "text-muted-foreground hover:text-foreground hover:bg-muted/60"}`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" /> Filters
              {activeFilterCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-4 h-4 px-1 rounded-full
                  text-[10px] font-bold leading-none tabular-nums bg-primary text-primary-foreground">
                  {activeFilterCount}
                </span>
              )}
            </button>
            {filtersOpen && (
              <div
                role="menu"
                className="absolute -left-16 md:left-0 top-[calc(100%+6px)] z-50 w-64 rounded-lg border bg-popover text-popover-foreground p-3 space-y-3"
                style={{
                  borderColor: "var(--comms-hairline, hsl(var(--border)))",
                  boxShadow: "var(--comms-elev, 0 8px 24px rgba(0,0,0,0.18))",
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="comms-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Filters</span>
                  {activeFilterCount > 0 && (
                    <button onClick={clearAllFilters} className="text-[11px] font-semibold text-primary hover:underline">Clear all</button>
                  )}
                </div>

                {/* Attachments */}
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input type="checkbox" checked={fAttachment} onChange={() => setFAttachment(v => !v)}
                    className="w-3.5 h-3.5 accent-[var(--comms-gold)] cursor-pointer" />
                  <span className="text-[12px] text-foreground">Has attachment</span>
                </label>

                {/* Channel */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Channel</div>
                  <div className="flex flex-wrap gap-1.5">
                    {[["email", "Email"], ["sms", "SMS"], ["internal", "Internal"]].map(([val, label]) => {
                      const on = fChannels.includes(val);
                      return (
                        <button key={val} onClick={() => toggleInArray(setFChannels, val)}
                          className={`h-6 px-2 rounded-full text-[11px] font-semibold border transition-colors duration-150 motion-reduce:transition-none
                            ${on ? "bg-primary text-primary-foreground border-transparent" : "border-border text-muted-foreground hover:text-foreground hover:bg-muted/60"}`}>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Date */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Date</div>
                  <div className="flex items-center gap-0.5 rounded-lg bg-muted/60 p-0.5">
                    {[["any", "Any"], ["today", "Today"], ["7d", "7 days"], ["30d", "30 days"]].map(([val, label]) => {
                      const on = fDate === val;
                      return (
                        <button key={val} onClick={() => setFDate(val)}
                          className={`flex-1 h-6 rounded-[0.4rem] text-[10px] font-semibold transition-colors duration-150 motion-reduce:transition-none
                            ${on ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Department — supervisors only, when ≥2 depts present */}
                {isSupervisor && deptsPresent.length >= 2 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Department</div>
                    <div className="flex flex-wrap gap-1.5">
                      {deptsPresent.map(key => {
                        const on = fDepts.includes(key);
                        return (
                          <button key={key} onClick={() => toggleInArray(setFDepts, key)}
                            className={`h-6 px-2 rounded-full text-[11px] font-semibold border transition-colors duration-150 motion-reduce:transition-none
                              ${on ? "bg-primary text-primary-foreground border-transparent" : "border-border text-muted-foreground hover:text-foreground hover:bg-muted/60"}`}>
                            {getDepartmentLabel(key)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <ArrowUpDown className="w-3 h-3 text-muted-foreground" />
          <select
            value={sortOrder}
            onChange={e => setSortOrder(e.target.value)}
            aria-label="Sort threads"
            className="text-[11px] font-semibold text-foreground bg-transparent border-none outline-none cursor-pointer p-0"
          >
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="unreadFirst">Unread first</option>
          </select>
        </div>
      </div>

      {/* Filter tabs — segmented control */}
      <div className="px-3 pb-2.5 border-b border-border/70 shrink-0">
        <div className="flex items-center gap-0.5 rounded-lg bg-muted/60 p-0.5">
          {(chatOnly ? CHAT_FILTER_TABS : FILTER_TABS).map(tab => {
            const active = filterTab === tab;
            return (
              <button
                key={tab}
                onClick={() => setFilterTab(tab)}
                title={tab}
                aria-pressed={active}
                className={`flex-1 h-7 inline-flex items-center justify-center gap-1 rounded-[0.4rem]
                  text-[11px] transition-colors duration-150 motion-reduce:transition-none
                  ${active
                    ? "bg-card text-foreground font-semibold shadow-sm"
                    : "text-muted-foreground font-medium hover:text-foreground"}`}
              >
                {tab === "Starred"
                  ? <Star className="w-3 h-3" />
                  : tab === "Drafts"
                    ? <FileText className="w-3 h-3" />
                    : null}
                {tab !== "Starred" && tab}
                {tab === "Unread" && <TabCount value={unreadCount} active={active} />}
                {tab === "Drafts" && <TabCount value={draftsCount} active={active} />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Select / bulk-action strip — hidden on the Drafts tab (no thread rows) */}
      {filterTab !== "Drafts" && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border/60 shrink-0 min-h-[36px]">
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              aria-label="Select all conversations"
              checked={allSelected}
              ref={el => { if (el) el.indeterminate = someSelected; }}
              onChange={toggleSelectAll}
              className="w-3.5 h-3.5 accent-[var(--comms-gold)] cursor-pointer"
            />
            <span className="text-[11px] font-medium text-muted-foreground">
              {selected.size > 0 ? `${selected.size} selected` : "Select"}
            </span>
          </label>

          {selected.size > 0 && (
            <div className="flex items-center gap-1.5 ml-auto">
              <button
                onClick={bulkMarkRead}
                disabled={bulkBusy}
                title="Mark the selected emails as read"
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold border border-border text-foreground hover:bg-muted/60 disabled:opacity-50"
              >
                <MailOpen className="w-3.5 h-3.5" /> Mark read
              </button>
              <button
                onClick={bulkMarkUnread}
                disabled={bulkBusy}
                title="Mark the selected emails as unread"
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold border border-border text-foreground hover:bg-muted/60 disabled:opacity-50"
              >
                <Mail className="w-3.5 h-3.5" /> Mark unread
              </button>
              {isTrashView ? (
                <>
                  <button
                    onClick={bulkRestore}
                    disabled={bulkBusy}
                    title="Restore to inbox"
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold
                      bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50
                      transition-opacity duration-150 motion-reduce:transition-none"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Restore
                  </button>
                  {canPurge && (
                    <button
                      onClick={bulkPurge}
                      disabled={bulkBusy}
                      title="Delete forever"
                      className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold
                        border border-destructive/40 text-destructive hover:bg-destructive/10 disabled:opacity-50
                        transition-colors duration-150 motion-reduce:transition-none"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete forever
                    </button>
                  )}
                </>
              ) : isJunkView ? (
                <>
                  <button
                    onClick={bulkNotJunk}
                    disabled={bulkBusy}
                    title="Not junk — move back to inbox"
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold
                      bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50
                      transition-opacity duration-150 motion-reduce:transition-none"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Not junk
                  </button>
                  <button
                    onClick={bulkTrash}
                    disabled={bulkBusy}
                    title="Move to Trash"
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold
                      border border-border text-foreground hover:bg-muted/60 disabled:opacity-50
                      transition-colors duration-150 motion-reduce:transition-none"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={bulkTrash}
                    disabled={bulkBusy}
                    title="Move to Trash"
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold
                      bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50
                      transition-opacity duration-150 motion-reduce:transition-none"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                  <button
                    onClick={bulkJunk}
                    disabled={bulkBusy}
                    title="Mark as junk"
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold
                      border border-border text-foreground hover:bg-muted/60 disabled:opacity-50
                      transition-colors duration-150 motion-reduce:transition-none"
                  >
                    <Ban className="w-3.5 h-3.5" /> Mark as junk
                  </button>

                  {/* Move to — inline themed menu (not a Radix portal) */}
                  <span ref={moveRef} className="relative inline-flex">
                    <button
                      onClick={() => setMoveOpen(o => !o)}
                      disabled={bulkBusy}
                      title="Move to folder"
                      aria-haspopup="true"
                      aria-expanded={moveOpen}
                      className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-semibold
                        border border-border text-foreground hover:bg-muted/60 disabled:opacity-50
                        transition-colors duration-150 motion-reduce:transition-none"
                    >
                      <FolderInput className="w-3.5 h-3.5" /> Move to
                      <ChevronDown className="w-3 h-3" />
                    </button>
                    {moveOpen && (
                      <div
                        role="menu"
                        className="absolute right-0 top-[calc(100%+4px)] z-50 min-w-[180px] max-h-64 overflow-y-auto
                          rounded-lg border bg-popover text-popover-foreground p-1"
                        style={{
                          borderColor: "var(--comms-hairline, hsl(var(--border)))",
                          boxShadow: "var(--comms-elev, 0 8px 24px rgba(0,0,0,0.18))",
                        }}
                      >
                        {folders.map(f => (
                          <button
                            key={f.id}
                            onClick={() => bulkMove(f.id)}
                            className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded-md text-left text-[12px]
                              text-popover-foreground hover:bg-muted/60 transition-colors duration-150 motion-reduce:transition-none"
                          >
                            <FolderInput className="w-3.5 h-3.5 shrink-0 opacity-70" />
                            <span className="truncate">{f.name}</span>
                          </button>
                        ))}
                        {folders.length > 0 && <div className="my-1 h-px bg-border/70" />}
                        <button
                          onClick={bulkNewFolder}
                          className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded-md text-left text-[12px]
                            text-popover-foreground hover:bg-muted/60 transition-colors duration-150 motion-reduce:transition-none"
                        >
                          <FolderInput className="w-3.5 h-3.5 shrink-0 opacity-70" /> New folder…
                        </button>
                        <button
                          onClick={() => bulkMove(null)}
                          className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded-md text-left text-[12px]
                            text-muted-foreground hover:bg-muted/60 transition-colors duration-150 motion-reduce:transition-none"
                        >
                          <X className="w-3.5 h-3.5 shrink-0 opacity-70" /> Remove from folder
                        </button>
                      </div>
                    )}
                  </span>
                </>
              )}
              <button
                onClick={() => setSelected(new Set())}
                disabled={bulkBusy}
                title="Clear selection"
                aria-label="Clear selection"
                className="w-7 h-7 rounded-md flex items-center justify-center text-muted-foreground
                  hover:text-foreground hover:bg-muted/60 disabled:opacity-50
                  transition-colors duration-150 motion-reduce:transition-none"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Thread list — or Drafts list when Drafts tab is active */}
      {filterTab === "Drafts" ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <DraftsList actualUserId={actualUserId} onOpenDraft={onOpenDraft || (() => {})} />
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto">
        {(isLoading || (filterTab === "Sent" && sentLoading)) ? (
          <div className="flex justify-center py-8">
            <div className="w-5 h-5 rounded-full border-2 border-primary border-t-transparent animate-spin motion-reduce:animate-none" />
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-center text-muted-foreground text-[13px] px-4 py-10">
            No conversations found
          </p>
        ) : (
          filtered.map(thread => {
            const isSelected = thread.id === selectedThreadId;
            const isUnread = isThreadUnread(thread);
            const isStarred = starred.has(thread.id);
            const contactName = getContactName(thread);
            const preview = thread.last_message_preview || "";
            const subject = thread.subject || "";
            const inboxTag = isSupervisor && getThreadInboxLabel ? getThreadInboxLabel(thread) : null;
            // Personal inbox threads must NEVER show a department badge —
            // the badge is reserved for team threads (Bug 2). Even if a
            // legacy thread record carries a department_key, hide it when
            // inbox_type is personal so Desiree's personal-inbox replies
            // don't render an "Accounting" pill.
            const deptColor = (thread.department_key && thread.inbox_type !== "personal")
              ? DEPARTMENT_COLORS[thread.department_key]
              : null;
            const isReplied = thread.message_count && thread.message_count > 1 && !isUnread;
            // Schema doesn't currently expose a thread-level attachment flag;
            // we render the paperclip when one is present (truthy) and stay
            // silent otherwise. Wired up now so a future field flips the UI.
            const hasAttachment = !!(thread.has_attachment || thread.attachment_count);
            const ChannelIcon = CHANNEL_ICONS[thread.source_channel] || null;
            const isInternalRow =
              thread.source_channel === "internal" ||
              thread.inbox_type === "internal" ||
              thread.department_key === "internal";
            // The notch (signature accent): gold glow for selected OR unread so
            // unread is unmistakable; calm department color on read team threads.
            // Department identity is still carried by the notch + dept pill.
            const notchGold = isSelected || isUnread;
            const notchColor = notchGold ? GOLD : (deptColor?.bg || "transparent");

            return (
              <div
                key={thread.id}
                draggable
                onDragStart={(e) => {
                  const ids = JSON.stringify([thread.id]);
                  e.dataTransfer.setData("application/x-thread-ids", ids);
                  e.dataTransfer.setData("text/plain", ids);
                  e.dataTransfer.effectAllowed = "move";
                  setDraggingId(thread.id);
                }}
                onDragEnd={() => setDraggingId(null)}
                onClick={() => onSelectThread(thread.id)}
                onDoubleClick={() => onOpenThreadExpanded?.(thread.id)}
                onContextMenu={(e) => { e.preventDefault(); setRowMenu({ x: e.clientX, y: e.clientY, thread }); }}
                title="Double-click to open full width. Right-click for more."
                aria-selected={isSelected}
                className={`relative flex items-start gap-2.5 pl-4 pr-3 py-2.5 min-h-[68px]
                  border-b border-border/40
                  transition-[background-color,opacity] duration-150 motion-reduce:transition-none
                  ${draggingId === thread.id ? "opacity-50 cursor-grabbing" : "cursor-grab active:cursor-grabbing"}
                  ${isSelected
                    ? "bg-[#d4a23b]/10"
                    : isUnread
                      ? "bg-primary/[0.04] hover:bg-muted/50"
                      : "hover:bg-muted/40"}`}
              >
                {/* Notch — gold accent glows on unread/selected */}
                <span
                  aria-hidden
                  className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-full
                    transition-[background,box-shadow] duration-150 motion-reduce:transition-none"
                  style={{ background: notchColor, boxShadow: notchGold ? "var(--comms-glow-gold)" : undefined }}
                />

                {/* Per-row select checkbox — stops propagation so it doesn't open the thread */}
                <input
                  type="checkbox"
                  aria-label="Select conversation"
                  checked={selected.has(thread.id)}
                  onChange={(e) => toggleSelected(e, thread.id)}
                  onClick={(e) => e.stopPropagation()}
                  className="mt-1 w-3.5 h-3.5 shrink-0 accent-[var(--comms-gold)] cursor-pointer"
                />

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 flex-1 min-w-0">
                      {isUnread && (
                        <span aria-hidden className="w-[7px] h-[7px] rounded-full bg-primary shrink-0" />
                      )}
                      <span
                        className={`text-[13px] truncate
                          ${isUnread ? "font-bold text-foreground" : "font-medium text-muted-foreground"}`}
                      >
                        {contactName}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0 text-[11px] text-muted-foreground">
                      {ChannelIcon && (
                        <ChannelIcon
                          aria-hidden
                          className={`w-3 h-3 ${isInternalRow ? "" : "opacity-60"}`}
                          style={isInternalRow ? { color: "var(--comms-presence)" } : undefined}
                        />
                      )}
                      {hasAttachment && (
                        <Paperclip aria-label="Has attachments" className="w-3 h-3 opacity-75" />
                      )}
                      <span
                        title={formatEmailDateTimeLong(thread.last_message_at)}
                        className={`tabular-nums ${isUnread ? "text-primary font-semibold" : ""}`}
                      >
                        {formatEmailDateTime(thread.last_message_at)}
                      </span>
                    </span>
                  </div>

                  {subject && (
                    <p className={`comms-display mt-0.5 mb-0 text-xs truncate
                      ${isUnread ? "font-bold text-foreground" : "font-medium text-foreground/80"}`}
                    >
                      {subject}
                    </p>
                  )}

                  {preview && (
                    <p className="mt-0.5 mb-0 text-[11px] leading-snug text-muted-foreground truncate">
                      {preview}
                    </p>
                  )}

                  {/* Meta line: Replied indicator + dept badge + inbox tag */}
                  {(isReplied || deptColor || inboxTag) && (
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      {isReplied && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-primary">
                          <Check className="w-2.5 h-2.5" />
                          Replied
                        </span>
                      )}
                      {deptColor && (
                        <span
                          className="text-[9px] font-bold px-1.5 py-px rounded-full uppercase tracking-[0.04em]"
                          style={{ background: deptColor.bg, color: deptColor.text }}
                        >
                          {getDepartmentLabel(thread.department_key)}
                        </span>
                      )}
                      {inboxTag && !deptColor && (
                        <span className="text-[9px] font-semibold px-1.5 py-px rounded-full capitalize bg-muted/70 text-muted-foreground">
                          {inboxTag}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Star */}
                <button
                  onClick={e => toggleStar(e, thread.id)}
                  aria-label={isStarred ? "Unstar conversation" : "Star conversation"}
                  className={`p-0.5 mt-0.5 shrink-0 transition-colors duration-150 motion-reduce:transition-none
                    ${isStarred ? "text-amber-500" : "text-muted-foreground/30 hover:text-muted-foreground/60"}`}
                >
                  <Star className="w-3.5 h-3.5" fill={isStarred ? "currentColor" : "none"} />
                </button>
              </div>
            );
          })
        )}
        {search.trim().length >= 2 && (serverSearchLoading || serverSearchHasMore) && (
          <div className="flex justify-center py-3">
            {serverSearchLoading ? (
              <span className="text-[12px] text-muted-foreground">Searching the whole mailbox…</span>
            ) : (
              <button
                type="button"
                onClick={onLoadMoreSearch}
                className="text-[12px] font-medium text-primary hover:underline"
              >
                Show more matches
              </button>
            )}
          </div>
        )}
      </div>
      )}
      {rowMenu && (() => {
        const t = rowMenu.thread;
        const ids = selected.has(t.id) && selected.size > 1 ? [...selected] : [t.id];
        const many = ids.length > 1;
        const chat = isChatThread(t);
        const item = "w-full text-left px-3 py-1.5 text-[13px] flex items-center gap-2 hover:bg-muted/60 cursor-pointer";
        return (
          <div
            role="menu"
            className="fixed z-50 min-w-[210px] rounded-md border border-border bg-card text-foreground shadow-lg py-1"
            style={{ left: Math.min(rowMenu.x, window.innerWidth - 230), top: Math.min(rowMenu.y, window.innerHeight - 140) }}
            onClick={(e) => e.stopPropagation()}
          >
            <button role="menuitem" className={item} onClick={() => { setRowMenu(null); onSelectThread(t.id); }}><Mail className="w-3.5 h-3.5" /> Open</button>
            {onOpenThreadExpanded && (
              <button role="menuitem" className={item} onClick={() => { setRowMenu(null); onOpenThreadExpanded(t.id); }}><Maximize2 className="w-3.5 h-3.5" /> Open full width</button>
            )}
            {!chat && (
              <>
                <button role="menuitem" className={item} onClick={() => { setRowMenu(null); markThreads(ids, true); }}><MailOpen className="w-3.5 h-3.5" /> Mark {many ? `${ids.length} as read` : "as read"}</button>
                <button role="menuitem" className={item} onClick={() => { setRowMenu(null); markThreads(ids, false); }}><Mail className="w-3.5 h-3.5" /> Mark {many ? `${ids.length} as unread` : "as unread"}</button>
              </>
            )}
          </div>
        );
      })()}
    </div>
  );
}
