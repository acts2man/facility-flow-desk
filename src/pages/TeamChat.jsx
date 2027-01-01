import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useAuth, useReadOnlyMode } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { useNewEmailNotifications } from "@/components/communications/NewEmailNotificationsProvider";
import NewDirectMessageModal from "@/components/communications/NewDirectMessageModal";
import ChatSidebar from "@/components/chat/ChatSidebar";
import ConversationView from "@/components/chat/ConversationView";
import { isInternalParticipant } from "@/lib/threadAccess";
import { CHAT_UNREAD_QUERY_KEY, chatUnreadByThread } from "@/lib/chatUnread";
import { chatActivity, chatFavoriteSet, chatListExtras, openDirectChat, phoneZoom } from "@/lib/chatTeams";

// Phone layout: a narrow page, or a phone asked to show the "Desktop site" (wide page on a small touch screen).
function measure() {
  const zoom = phoneZoom({ innerWidth: window.innerWidth, screenWidth: window.screen?.width, touch: navigator.maxTouchPoints > 0 });
  const v = window.visualViewport;
  return { zoom, compact: window.innerWidth < 768 || zoom > 1, height: v?.height || window.innerHeight, top: v?.offsetTop || 0 };
}
function useScreen() {
  const [s, set] = useState(measure);
  useEffect(() => {
    const on = () => set((old) => { const n = measure(); return Object.keys(n).every((k) => n[k] === old[k]) ? old : n; });
    window.addEventListener("resize", on);
    window.visualViewport?.addEventListener("resize", on); // the phone keyboard opening
    window.visualViewport?.addEventListener("scroll", on);
    return () => {
      window.removeEventListener("resize", on);
      window.visualViewport?.removeEventListener("resize", on);
      window.visualViewport?.removeEventListener("scroll", on);
    };
  }, []);
  return s;
}

/**
 * /team-chat: Internal Chat and nothing else (no email inbox, folder, contact or draft is loaded here; the Administrator
 * Overseer uses this page and has no route to /communications). Phone: the list, then a full-screen conversation. Computer:
 * list and conversation side by side. The open chat is in the address (?thread=), so the phone's Back button returns to the list.
 */
export default function TeamChat() {
  const { user } = useAuth();
  const readOnly = useReadOnlyMode();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { setActiveThread } = useNewEmailNotifications();
  const [params, setParams] = useSearchParams();
  const [newOpen, setNewOpen] = useState(false);
  const screen = useScreen();
  const threadId = params.get("thread");
  const tab = params.get("view") === "activity" ? "activity" : "chat";
  const userId = user?.id;

  const { data: rawThreads = [], isLoading, isError } = useQuery({
    queryKey: ["comm-threads-internal", "team-chat", userId],
    queryFn: () => base44.entities.CommunicationThread.filter({ source_channel: "internal" }, "-last_message_at", 500),
    enabled: !!userId, refetchInterval: 30000,
  });
  const extrasKey = ["comm-threads-internal", "extras", userId];
  const { data: extraRows } = useQuery({ queryKey: extrasKey, queryFn: chatListExtras, enabled: !!userId, refetchInterval: 30000, retry: false });
  const { data: unreadRows } = useQuery({
    queryKey: [CHAT_UNREAD_QUERY_KEY, userId], enabled: !!userId && !readOnly, refetchInterval: 30000, retry: false,
    queryFn: async () => { const { data, error } = await supabase.rpc("chat_unread_counts"); if (error) throw error; return data || []; },
  });
  const activityQ = useQuery({
    queryKey: [CHAT_UNREAD_QUERY_KEY, userId, "activity"], queryFn: () => chatActivity(), enabled: !!userId, refetchInterval: 30000, retry: false,
  });

  const extras = useMemo(() => Object.fromEntries((extraRows || []).map((r) => [r.thread_id, r])), [extraRows]);
  const unreadBy = useMemo(() => chatUnreadByThread(unreadRows), [unreadRows]);
  const threads = useMemo(() => {
    const at = (t) => new Date(extras[t.id]?.last_at || t.last_message_at || t.created_at || 0).getTime();
    return rawThreads.filter((t) => isInternalParticipant(t, user)).sort((a, b) => at(b) - at(a));
  }, [rawThreads, extras, user]);
  const thread = threads.find((t) => t.id === threadId) || null;

  const open = (id, message) => setParams({ ...(tab === "activity" ? { view: tab } : {}), thread: id, ...(message ? { msg: message } : {}) }, { replace: !!threadId });
  const close = () => setParams(tab === "activity" ? { view: tab } : {}, { replace: true });
  const openNew = async (t) => { await qc.invalidateQueries({ queryKey: ["comm-threads-internal"] }); open(t.id); };
  const person = useMutation({
    mutationFn: (u) => openDirectChat(user, u), onSuccess: openNew,
    onError: (e) => toast({ title: "Could not open the chat", description: e?.message, variant: "destructive" }),
  });
  const favorite = useMutation({
    mutationFn: ({ id, on }) => chatFavoriteSet(id, on),
    onSuccess: () => qc.invalidateQueries({ queryKey: extrasKey }),
    onError: (e) => toast({ title: "Could not save the favorite", description: e?.message, variant: "destructive" }),
  });

  // Reading a chat marks it read (the database checks the person is in it), and no pop-up rings for the chat on screen.
  const openId = thread?.id || null;
  const unreadHere = openId ? unreadBy[openId] || 0 : 0;
  useEffect(() => {
    if (!openId || readOnly) return;
    supabase.rpc("chat_mark_read", { p_thread: String(openId) }).then(() => qc.invalidateQueries({ queryKey: [CHAT_UNREAD_QUERY_KEY, userId], exact: true }), () => {});
  }, [openId, unreadHere, thread?.last_message_at, readOnly, qc, userId]);
  useEffect(() => { setActiveThread(openId); return () => setActiveThread(null); }, [openId, setActiveThread]);

  // Fill the page under whatever bars are above it.
  const root = useRef(null);
  const [topGap, setTopGap] = useState(0);
  useLayoutEffect(() => { if (root.current) setTopGap(root.current.getBoundingClientRect().top - screen.top); }, [screen]);
  const full = screen.compact && (!!thread || screen.zoom > 1);
  useEffect(() => {
    if (!full) return undefined;
    document.body.setAttribute("data-chat-full", "");
    return () => document.body.removeAttribute("data-chat-full");
  }, [full]);

  const side = (
    <ChatSidebar user={user} threads={threads} extras={extras} unreadBy={unreadBy} loading={isLoading} error={isError} activeId={openId} tab={tab} readOnly={readOnly}
      onTab={(k) => setParams({ ...(k === "activity" ? { view: k } : {}), ...(threadId && !screen.compact ? { thread: threadId } : {}) }, { replace: true })}
      onOpen={open} onOpenPerson={(u) => person.mutate(u)} onNew={() => setNewOpen(true)} activity={activityQ.data} activityError={activityQ.isError} />
  );
  const talk = thread && (
    <ConversationView key={thread.id} thread={thread} user={user} compact={screen.compact} readOnly={readOnly} favorite={!!extras[thread.id]?.favorite}
      onToggleFavorite={() => { if (!readOnly) favorite.mutate({ id: thread.id, on: !extras[thread.id]?.favorite }); }} onBack={close} focusMessageId={params.get("msg")} />
  );
  const missing = threadId && !thread && !isLoading;

  let body;
  if (!screen.compact) {
    body = (
      <div ref={root} className="-m-6 flex border-t border-border" style={{ height: Math.max(360, screen.height - topGap) }}>
        <div className="w-80 xl:w-96 shrink-0 border-r border-border">{side}</div>
        {talk || (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-muted-foreground">
            <MessageSquare className="w-10 h-10" /><p>{missing ? "That chat is not available to you." : "Pick a chat to read it, or start a new one."}</p>
          </div>
        )}
      </div>
    );
  } else if (full) {
    // Over the app's own bars, sized to the visible part of the screen so the message box stays above the keyboard.
    body = createPortal(
      <div data-testid="chat-full-screen" className="fixed left-0 right-0 z-[45] bg-background text-foreground flex flex-col" style={{ top: screen.top / screen.zoom, height: screen.height / screen.zoom, zoom: screen.zoom }}>
        {talk || (
          <>
            <a href="/" className="px-4 pt-3 text-sm text-[#5b5fc7] dark:text-[#a6a9f5]">Back to the CRM</a>
            <div className="flex-1 min-h-0">{side}</div>
          </>
        )}
      </div>,
      document.body,
    );
  } else {
    // the phone's top bar and tab bar stay around the list (Layout pads 64px + 24px for the tab bar)
    body = <div ref={root} className="-mx-4 -mt-4" style={{ height: `calc(${screen.height - topGap}px - 64px - env(safe-area-inset-bottom))`, marginBottom: "-24px" }}>{side}</div>;
  }
  return (
    <>
      <style>{"body[data-chat-full] [data-ask-ai-tab]{display:none}"}</style>
      {body}
      {newOpen && <NewDirectMessageModal open onClose={() => setNewOpen(false)} onThreadCreated={openNew} />}
    </>
  );
}
