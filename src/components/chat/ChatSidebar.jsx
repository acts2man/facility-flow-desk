import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, ChevronDown, ChevronRight, MessageSquare, Search, SquarePen, X } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useChatPeople } from "@/components/communications/chat/ChatExtras";
import { chatSearch, parseChatNotes } from "@/lib/chatV1";
import { CHAT_UNREAD_QUERY_KEY, chatUnreadLabel } from "@/lib/chatUnread";
import { activityTitle, chatActivity, chatActivityMarkSeen, personName, previewLine, reactionOf, shortStamp } from "@/lib/chatTeams";
import { getInternalCounterpartName } from "@/lib/internalChat";
import { makeUserVisibility } from "@/lib/userVisibility";
import ChatAvatar from "@/components/chat/ChatAvatar";

const row = "w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-muted";
const Dot = () => <span className="w-2.5 h-2.5 rounded-full bg-[#5b5fc7] shrink-0" aria-label="Unread" />;
const Note = ({ children }) => <p className="px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;

function Mark({ text, q }) {
  const i = q ? String(text || "").toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark className="bg-amber-200 text-black rounded-sm">{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

function ChatRow({ thread, user, extra, unread, active, onOpen, q }) {
  const notes = parseChatNotes(thread);
  const name = getInternalCounterpartName(thread, user);
  return (
    <button type="button" onClick={() => onOpen(thread.id)} className={`${row} ${active ? "bg-muted" : ""}`}>
      <ChatAvatar name={name} group={notes.isGroup} size={44} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={`truncate flex-1 text-base ${unread ? "font-bold" : "font-medium"}`}><Mark text={name} q={q} /></span>
          <span className={`text-xs shrink-0 ${unread ? "font-bold" : "text-muted-foreground"}`}>{shortStamp(extra?.last_at || thread.last_message_at)}</span>
        </span>
        <span className={`block truncate text-sm ${unread ? "font-semibold" : "text-muted-foreground"}`}>{extra ? previewLine(extra, notes.isGroup) : ""}</span>
      </span>
      {unread > 0 && <Dot />}
    </button>
  );
}

/** Left side of Chat: the chat list with favorites, search by people / chats / messages, and Activity. */
export default function ChatSidebar({ user, threads, extras, unreadBy, loading, error, activeId, tab, onTab, onOpen, onOpenPerson, onNew, readOnly, activity, activityError }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [chip, setChip] = useState("All");
  const [favOpen, setFavOpen] = useState(true);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const searching = q.trim().length > 0;
  const onChat = tab === "chat";

  const { data: people = [] } = useChatPeople(onChat && searching);
  const { data: roles = [] } = useQuery({
    queryKey: ["functional-assignments"], queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []), staleTime: 300000, enabled: onChat && searching,
  });
  const { data: found = [], isFetching: finding } = useQuery({ queryKey: ["chat-search", dq], queryFn: () => chatSearch(dq), enabled: onChat && dq.length >= 2, staleTime: 10000, retry: false });
  const { data: foundActivity, isFetching: findingActivity } = useQuery({
    queryKey: [CHAT_UNREAD_QUERY_KEY, user?.id, "activity-search", dq], queryFn: () => chatActivity(dq), enabled: !onChat && dq.length > 0, retry: false,
  });
  const unreadActivity = (activity || []).filter((a) => a.unread).length;
  // What was new when the tab was opened stays bold until it is left; the badge clears right away.
  const [fresh, setFresh] = useState(() => new Set());
  useEffect(() => {
    if (onChat) { setFresh(new Set()); return; }
    const isNew = (activity || []).filter((a) => a.unread);
    if (!isNew.length || readOnly) return;
    setFresh((s) => new Set([...s, ...isNew.map((a) => a.kind + a.message_id + a.at)]));
    chatActivityMarkSeen().then(() => qc.invalidateQueries({ queryKey: [CHAT_UNREAD_QUERY_KEY, user?.id, "activity"] })).catch(() => {});
  }, [onChat, activity, readOnly, qc, user?.id]);

  const byId = useMemo(() => Object.fromEntries(threads.map((t) => [t.id, t])), [threads]);
  const nameOf = (tid) => (byId[tid] ? getInternalCounterpartName(byId[tid], user) : "Chat");
  const lower = q.trim().toLowerCase();
  const foundPeople = makeUserVisibility(roles).visibleUsers(people).filter((u) => u.id !== user?.id && personName(u).toLowerCase().includes(lower)).slice(0, 20);
  const foundChats = threads.filter((t) => `${getInternalCounterpartName(t, user)} ${parseChatNotes(t).names.join(" ")}`.toLowerCase().includes(lower));
  const favorites = threads.filter((t) => extras[t.id]?.favorite);
  const others = threads.filter((t) => !extras[t.id]?.favorite);
  const chatRow = (t, mark) => <ChatRow key={t.id} thread={t} user={user} extra={extras[t.id]} unread={unreadBy[t.id] || 0} active={t.id === activeId} onOpen={onOpen} q={mark} />;
  const unreadChats = Object.values(unreadBy).reduce((a, b) => a + b, 0);
  const show = (c) => chip === "All" || chip === c;
  const head = "px-4 pt-3 pb-1 text-sm font-semibold text-muted-foreground";
  const list = dq && !onChat ? foundActivity : activity;

  return (
    <div className="flex flex-col h-full min-h-0 w-full bg-card">
      <div className="flex items-center justify-between px-4 pt-3 shrink-0">
        <h1 className="text-xl font-bold">{onChat ? "Chat" : "Activity"}</h1>
        {!readOnly && <button type="button" aria-label="New chat" onClick={onNew} className="h-11 w-11 inline-flex items-center justify-center rounded-full bg-[#5b5fc7] text-white"><SquarePen className="w-5 h-5" /></button>}
      </div>
      <div className="px-4 py-2 shrink-0 relative">
        <Search className="w-4 h-4 absolute left-7 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label={onChat ? "Search chats" : "Search activity"}
          placeholder={onChat ? "Search people, chats, messages" : "Search activity"} style={{ fontSize: 16 }}
          className="w-full h-11 rounded-full bg-muted pl-10 pr-10 outline-none focus:ring-2 focus:ring-[#5b5fc7] [&::-webkit-search-cancel-button]:hidden" />
        {searching && <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="absolute right-6 top-1/2 -translate-y-1/2 p-2"><X className="w-4 h-4" /></button>}
      </div>
      {onChat && searching && (
        <div className="flex gap-2 px-4 pb-2 shrink-0" role="group" aria-label="Search in">
          {["All", "People", "Chats", "Messages"].map((c) => (
            <button key={c} type="button" aria-pressed={chip === c} onClick={() => setChip(c)} className={`rounded-full border px-3 py-1.5 text-sm ${chip === c ? "bg-[#5b5fc7] text-white border-[#5b5fc7]" : "border-border"}`}>{c}</button>
          ))}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        {onChat && !searching && (
          <>
            {favorites.length > 0 && (
              <>
                <button type="button" onClick={() => setFavOpen(!favOpen)} aria-expanded={favOpen} className={`${head} flex items-center gap-1`}>
                  {favOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />} Favorites
                </button>
                {favOpen && favorites.map((t) => chatRow(t))}
                <div className={head}>Chats</div>
              </>
            )}
            {others.map((t) => chatRow(t))}
            {error && <Note>Could not load your chats. It will try again by itself.</Note>}
            {!error && !threads.length && <Note>{loading ? "Loading..." : "No chats yet. Tap the pencil to start one."}</Note>}
          </>
        )}
        {onChat && searching && (
          <>
            {show("People") && foundPeople.length > 0 && <div className={head}>People</div>}
            {show("People") && foundPeople.map((u) => (
              <button key={u.id} type="button" disabled={readOnly} onClick={() => onOpenPerson(u)} className={row}><ChatAvatar name={personName(u)} size={40} /><span className="truncate"><Mark text={personName(u)} q={q.trim()} /></span></button>
            ))}
            {show("Chats") && foundChats.length > 0 && <div className={head}>Chats</div>}
            {show("Chats") && foundChats.map((t) => chatRow(t, q.trim()))}
            {show("Messages") && found.length > 0 && <div className={head}>Messages</div>}
            {show("Messages") && found.map((r) => (
              <button key={r.message_id} type="button" onClick={() => onOpen(r.thread_id, r.message_id)} className={row}>
                <ChatAvatar name={r.from_name} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="flex gap-2"><span className="font-medium truncate flex-1">{r.from_name}</span><span className="text-xs text-muted-foreground">{shortStamp(r.created_at)}</span></span>
                  <span className="block text-sm line-clamp-2 break-words"><Mark text={r.snippet} q={dq} /></span>
                  <span className="block text-xs text-muted-foreground truncate">Chat: {nameOf(r.thread_id)}</span>
                </span>
              </button>
            ))}
            {!finding && !(show("People") && foundPeople.length) && !(show("Chats") && foundChats.length) && !(show("Messages") && found.length) && <Note>Nothing found.</Note>}
          </>
        )}
        {!onChat && (
          <>
            {(list || []).map((a) => {
              const bold = a.unread || fresh.has(a.kind + a.message_id + a.at);
              return (
                <button key={a.kind + a.message_id} type="button" onClick={() => onOpen(a.thread_id, a.message_id)} className={row}>
                  <span className="relative"><ChatAvatar name={a.actor_name} size={44} />
                    <span className="absolute -bottom-1 -right-1 text-sm bg-card rounded-full px-0.5" aria-hidden="true">{a.kind === "reaction" ? reactionOf(a.reaction).emoji : a.kind === "mention" ? "@" : "↩"}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2"><span className={`truncate flex-1 ${bold ? "font-bold" : "font-medium"}`}>{activityTitle(a)}</span><span className="text-xs text-muted-foreground shrink-0">{shortStamp(a.at)}</span></span>
                    <span className="block truncate text-sm">{a.snippet}</span>
                    <span className="block truncate text-xs text-muted-foreground">{nameOf(a.thread_id)}</span>
                  </span>
                  {bold && <Dot />}
                </button>
              );
            })}
            {activityError && <Note>Activity is not available right now.</Note>}
            {!activityError && list && !list.length && !findingActivity && <Note>{dq ? "Nothing found." : "When someone @mentions you, replies to you or reacts to your message, it shows here."}</Note>}
          </>
        )}
      </div>

      <nav aria-label="Chat sections" className="grid grid-cols-2 border-t border-border shrink-0">
        {[["chat", "Chat", MessageSquare, unreadChats], ["activity", "Activity", Bell, unreadActivity]].map(([k, label, Icon, n]) => (
          <button key={k} type="button" aria-current={tab === k ? "page" : undefined} onClick={() => { setQ(""); setChip("All"); onTab(k); }}
            className={`flex flex-col items-center gap-0.5 py-2 text-xs font-medium ${tab === k ? "text-[#5b5fc7] dark:text-[#a6a9f5]" : "text-muted-foreground"}`}>
            <span className="relative"><Icon className="w-5 h-5" />{n > 0 && <span className="absolute -top-1.5 left-3 min-w-4 rounded-full bg-red-600 text-white text-[10px] leading-4 px-1">{chatUnreadLabel(n)}</span>}</span>
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
