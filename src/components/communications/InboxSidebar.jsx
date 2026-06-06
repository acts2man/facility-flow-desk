import React, { useState, useMemo } from "react";
import { Search, Star, Trash2 } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
function formatTime(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  if (isNaN(d)) return "";
  const tz = "America/Los_Angeles";
  const pstDate = d.toLocaleDateString("en-US", { timeZone: tz });
  const nowPst = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const yesterdayPst = new Date(Date.now() - 86400000).toLocaleDateString("en-US", { timeZone: tz });
  if (pstDate === nowPst) return d.toLocaleString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true });
  if (pstDate === yesterdayPst) return "Yesterday";
  return d.toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric" });
}

const AVATAR_COLORS = [
  "bg-blue-500","bg-emerald-500","bg-purple-500","bg-amber-500",
  "bg-rose-500","bg-cyan-500","bg-indigo-500","bg-teal-500","bg-orange-500"
];
function avatarColor(id = "") {
  let n = 0; for (const c of id) n += c.charCodeAt(0);
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}
function initials(subject = "") {
  const parts = subject.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return subject.slice(0, 2).toUpperCase() || "??";
}

const FILTER_TABS = [
  { key: "unread", label: "Unread" },
  { key: "all", label: "All" },
  { key: "recents", label: "Recents" },
  { key: "starred", label: "Starred" },
];

export default function InboxSidebar({ threads, isLoading, selectedThreadId, onSelectThread }) {
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("all");
  const [selected, setSelected] = useState(new Set());
  const qc = useQueryClient();

  const deleteMutation = useMutation({
    mutationFn: (ids) => Promise.all(ids.map(id => base44.entities.CommunicationThread.delete(id))),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["communication-threads-all"] });
      setSelected(new Set());
    },
  });

  // Fetch all contacts
  const { data: allContacts = [] } = useQuery({
    queryKey: ["inbox-contacts"],
    queryFn: () => base44.entities.CommunicationContact.list("-last_activity_at", 500),
  });

  const filtered = useMemo(() => {
    let list = [...threads];
    if (tab === "unread") list = list.filter(t => t.status === "open");
    if (tab === "recents") list = list.slice(0, 20);
    // starred: no field yet, show all
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(t =>
        t.subject?.toLowerCase().includes(q) ||
        t.department_key?.toLowerCase().includes(q)
      );
    }
    return list;
  }, [threads, tab, search]);

  const unreadCount = threads.filter(t => t.status === "open").length;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-3 pt-3 pb-2 border-b border-border shrink-0">
        <div className="flex items-center justify-between mb-2 px-1">
          <h2 className="text-sm font-bold text-foreground">Team Inbox</h2>
        </div>

        {/* Search */}
        <div className="relative mb-2">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search…"
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-muted/50 border border-border rounded-md outline-none focus:ring-1 focus:ring-ring"
          />
        </div>

        {/* Filter tabs */}
        <div className="flex gap-0">
          {FILTER_TABS.map(t => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium border-b-2 transition-colors
                ${tab === t.key
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
            >
              {t.key === "unread" && unreadCount > 0 && (
                <span className={`inline-flex items-center justify-center w-4 h-4 rounded-full text-[10px] font-bold
                  ${tab === t.key ? "bg-primary text-primary-foreground" : "bg-muted-foreground/20 text-muted-foreground"}`}>
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
              {t.key === "starred" && <Star className="w-3 h-3" />}
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Select all / bulk actions row */}
      <div className="px-3 py-1.5 border-b border-border/50 shrink-0 flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <input
            type="checkbox"
            className="rounded border-border w-3 h-3"
            checked={filtered.length > 0 && selected.size === filtered.length}
            onChange={e => {
              if (e.target.checked) setSelected(new Set(filtered.map(t => t.id)));
              else setSelected(new Set());
            }}
          />
          {selected.size > 0 ? `${selected.size} selected` : "Select all"}
        </label>
        {selected.size > 0 && (
          <button
            onClick={() => {
              if (window.confirm(`Delete ${selected.size} conversation(s)? This cannot be undone.`)) {
                deleteMutation.mutate([...selected]);
              }
            }}
            disabled={deleteMutation.isPending}
            className="flex items-center gap-1 text-xs text-destructive hover:text-destructive/80 transition-colors"
          >
            <Trash2 className="w-3 h-3" />
            {deleteMutation.isPending ? "Deleting…" : "Delete"}
          </button>
        )}
      </div>

      {/* Thread list */}
      <div className="flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="flex justify-center py-8">
            <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-8 px-4">No conversations found</p>
        ) : (
          filtered.map(thread => {
            const isSelected = thread.id === selectedThreadId;
            const isUnread = thread.status === "open";
            const msgCount = thread.message_count || 0;

            return (
              <div
                key={thread.id}
                onClick={() => onSelectThread(thread.id)}
                className={`group flex items-start gap-2.5 px-3 py-2.5 cursor-pointer border-b border-border/40 transition-colors
                  ${isSelected ? "bg-primary/8 border-l-2 border-l-primary" : "border-l-2 border-l-transparent hover:bg-muted/50"}`}
              >
                {/* Checkbox */}
                <input
                  type="checkbox"
                  checked={selected.has(thread.id)}
                  onClick={e => e.stopPropagation()}
                  onChange={e => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(thread.id);
                    else next.delete(thread.id);
                    setSelected(next);
                  }}
                  className="mt-1 rounded border-border w-3 h-3 shrink-0"
                />

                {/* Avatar */}
                <div className={`w-8 h-8 rounded-full ${avatarColor(thread.id)} text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5`}>
                  {(() => {
                    const contact = allContacts.find(c => c.id === thread.contact_id);
                    const displayName = contact
                      ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim()
                      : "UC";
                    const parts = displayName.trim().split(/\s+/);
                    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
                    return displayName.slice(0, 2).toUpperCase() || "??";
                  })()}
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    {(() => {
                      const contact = allContacts.find(c => c.id === thread.contact_id);
                      const displayName = contact
                        ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || "Unknown Contact"
                        : "Unknown Contact";
                      return (
                        <span className={`text-sm truncate ${isUnread ? "font-semibold text-foreground" : "font-medium text-foreground/80"}`}>
                          {displayName}
                        </span>
                      );
                    })()}
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="text-[11px] text-muted-foreground">{formatTime(thread.last_message_at)}</span>
                      {msgCount > 0 && (
                        <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-primary text-primary-foreground text-[10px] font-bold">
                          {msgCount > 9 ? "9+" : msgCount}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground truncate mt-0.5 capitalize">
                    {thread.department_key || "unassigned"}
                  </p>
                </div>

                {/* Star */}
                <button
                  onClick={e => e.stopPropagation()}
                  className="mt-1 text-muted-foreground/30 hover:text-amber-400 transition-colors shrink-0 opacity-0 group-hover:opacity-100"
                >
                  <Star className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}