import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Copy, FileText, Loader2, Pencil, Reply, SmilePlus, Star, Trash2, Users } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";
import { ChatGroupDialog, useChatPeople } from "@/components/communications/chat/ChatExtras";
import {
  CHAT_EDIT_WINDOW_NOTE, CHAT_FILES_KEY, CHAT_MAX_FILE_BYTES, CHAT_META_KEY, CHAT_SEEN_KEY, chatAttachFile, chatAttachments, chatDelete, chatEdit,
  chatFileUrl, chatMeta, chatSeenBy, parseChatNotes,
} from "@/lib/chatV1";
import {
  REACTIONS, chatReact, chatReplySet, chatThreadExtras, clockTime, dayLabel, filesFrom, linkParts, personName, reactionOf, seenSummary,
} from "@/lib/chatTeams";
import { getInternalCounterpartName, getMessageSenderName } from "@/lib/internalChat";
import ChatAvatar from "@/components/chat/ChatAvatar";
import ChatComposer from "@/components/chat/ChatComposer";

const POLL = { refetchInterval: 15000, retry: false };

// The window is opened during the tap itself: phones block a window opened after waiting for the link.
async function openFile(path, toast) {
  const w = window.open("about:blank", "_blank");
  try {
    const url = await chatFileUrl(path);
    if (w) { w.opener = null; w.location.replace(url); } else window.location.assign(url);
  } catch {
    w?.close();
    toast({ title: "Could not open this file", variant: "destructive" });
  }
}

function MessageFile({ f }) {
  const { toast } = useToast();
  const isImage = /^image\/(png|jpe?g|gif|webp)$/i.test(f.content_type || "");
  const { data: url } = useQuery({
    queryKey: ["chat-image", f.id], queryFn: () => chatFileUrl(f.storage_path), enabled: isImage,
    staleTime: Infinity, gcTime: 50000, refetchOnWindowFocus: false, retry: false,
  });
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); openFile(f.storage_path, toast); }} className="block text-left mt-1 max-w-full" title={f.filename}>
      {isImage && url
        ? <img src={url} alt={f.filename} className="rounded-lg max-h-64 max-w-full object-contain" />
        : <span className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"><FileText className="w-5 h-5 shrink-0" /><span className="truncate">{f.filename}</span></span>}
    </button>
  );
}

const Body = ({ text }) => linkParts(text).map((p, i) => p.link
  ? <a key={i} href={p.text} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="underline break-all">{p.text}</a>
  : <React.Fragment key={i}>{p.text}</React.Fragment>);

/** One chat, edge to edge: header, messages, message bar. */
export default function ConversationView({ thread, user, compact, readOnly, favorite, onToggleFavorite, onBack, focusMessageId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const scroller = useRef(null);
  const stick = useRef(true);
  const [files, setFiles] = useState([]);
  const [replyTo, setReplyTo] = useState(null);
  const [menu, setMenu] = useState(null);
  const [editing, setEditing] = useState(null);
  const [groupOpen, setGroupOpen] = useState(false);
  const [flash, setFlash] = useState(null);

  const id = thread.id;
  const notes = parseChatNotes(thread);
  const title = getInternalCounterpartName(thread, user);
  const { data: messages = [], isLoading, isError } = useQuery({
    // newest 500, shown oldest first; prefix "thread-messages" so a live message refreshes it
    queryKey: ["thread-messages", id, "chat"],
    queryFn: async () => (await base44.entities.CommunicationMessage.filter({ thread_id: id }, "-created_date", 500)).slice().reverse(),
    refetchInterval: 15000,
  });
  const { data: metaRows = [] } = useQuery({ queryKey: [CHAT_META_KEY, id], queryFn: () => chatMeta(id), ...POLL });
  const { data: fileRows = [] } = useQuery({ queryKey: [CHAT_FILES_KEY, id], queryFn: () => chatAttachments(id), ...POLL });
  const { data: seenRows = [] } = useQuery({ queryKey: [CHAT_SEEN_KEY, id], queryFn: () => chatSeenBy(id), ...POLL });
  const extrasKey = ["thread-messages", id, "extras"];
  const { data: extras } = useQuery({ queryKey: extrasKey, queryFn: () => chatThreadExtras(id), ...POLL });
  const { data: everyone = [] } = useChatPeople(true);
  const people = useMemo(() => everyone.filter((u) => notes.ids.includes(u.id) && u.id !== user?.id).map((u) => ({ id: u.id, name: personName(u) })),
    [everyone, thread.notes, user?.id]);

  const meta = useMemo(() => Object.fromEntries((metaRows || []).map((m) => [m.message_id, m])), [metaRows]);
  const filesBy = useMemo(() => (fileRows || []).reduce((a, f) => { (a[f.message_id] ||= []).push(f); return a; }, {}), [fileRows]);
  const reactionsBy = useMemo(() => (extras?.reactions || []).reduce((a, r) => { (a[r.message_id] ||= []).push(r); return a; }, {}), [extras]);
  const replyBy = useMemo(() => Object.fromEntries((extras?.replies || []).map((r) => [r.message_id, r])), [extras]);
  const isMine = (m) => !!user?.email && String(m.from_email || "").toLowerCase() === user.email.toLowerCase();
  const textOf = (m) => meta[m.id]?.edited_body ?? m.body_text ?? "";
  const lastMine = [...messages].reverse().find((m) => isMine(m) && !meta[m.id]?.deleted_at);

  const jumpTo = (mid) => {
    const el = scroller.current?.querySelector(`[data-mid="${mid}"]`);
    if (!el) { toast({ title: "That message is further back than this screen loads" }); return; }
    stick.current = false;
    el.scrollIntoView({ block: "center" });
    setFlash(mid);
    setTimeout(() => setFlash(null), 1800);
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, fileRows.length, extras]);
  const focused = useRef(null);
  useEffect(() => {
    if (focusMessageId && messages.length && focused.current !== focusMessageId) { focused.current = focusMessageId; jumpTo(focusMessageId); }
  }, [focusMessageId, messages.length]);

  const fail = (t) => (e) => toast({ title: t, description: e?.message, variant: "destructive" });
  const refresh = () => {
    for (const k of [["thread-messages", id], [CHAT_META_KEY, id], [CHAT_FILES_KEY, id], ["comm-threads-internal"]]) qc.invalidateQueries({ queryKey: k });
  };
  const send = async (text, list) => {
    const big = list.find((f) => f.size > CHAT_MAX_FILE_BYTES);
    if (big) { toast({ title: `${big.name} is over 25 MB`, variant: "destructive" }); return false; }
    let created;
    try {
      created = await base44.entities.CommunicationMessage.create({
        thread_id: id, channel: "internal", direction: "internal", from_email: user?.email || "", from_name: personName(user),
        body_text: text || "(file)", attachment_count: list.length,
      });
    } catch (e) { fail("Not sent. Your message is still here, try again.")(e); return false; }
    // From here the message exists, so a later problem is reported and never makes a retry send it twice.
    stick.current = true;
    if (replyTo) await chatReplySet(created.id, replyTo.id).catch(fail("Sent, but not linked as a reply"));
    for (const f of list) await chatAttachFile(id, created.id, f).catch(fail(`Sent, but ${f.name} did not upload`));
    await base44.entities.CommunicationThread.update(id, { last_message_at: new Date().toISOString(), status: "open" }).catch(() => {});
    setReplyTo(null);
    refresh();
    return true;
  };
  const react = async (m, kind) => {
    setMenu(null);
    if (readOnly) return;
    const on = !reactionsBy[m.id]?.some((r) => r.kind === kind && r.mine);
    try { await chatReact(m.id, kind, on); qc.invalidateQueries({ queryKey: extrasKey }); } catch (e) { fail("Could not save your reaction")(e); }
  };
  const saveEdit = async () => {
    const next = editing.text.trim();
    if (!next) return;
    try { if (next !== editing.old) await chatEdit(editing.id, next); setEditing(null); refresh(); } catch (e) { fail("Could not edit")(e); }
  };
  const remove = async (m) => {
    setMenu(null);
    if (!window.confirm("Delete this message? It will show as deleted; a record is kept.")) return;
    try { await chatDelete(m.id); refresh(); } catch (e) { fail("Could not delete")(e); }
  };
  const copy = async (m) => {
    setMenu(null);
    try { await navigator.clipboard.writeText(textOf(m)); toast({ title: "Copied" }); } catch { toast({ title: "Could not copy", variant: "destructive" }); }
  };

  const icon = "h-11 w-11 inline-flex items-center justify-center rounded-full hover:bg-muted shrink-0";
  const item = "w-full flex items-center gap-3 px-3 py-3 rounded-md hover:bg-muted text-base";
  return (
    <section className="flex flex-col h-full min-h-0 min-w-0 flex-1 bg-background" aria-label={`Chat with ${title}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const f = filesFrom(e.dataTransfer); if (f.length && !readOnly) setFiles((v) => [...v, ...f].slice(0, 10)); }}>
      <header className="flex items-center gap-2 border-b border-border bg-card px-2 shrink-0" style={{ paddingTop: compact ? "env(safe-area-inset-top)" : 0, minHeight: 60 }}>
        {compact && <button type="button" aria-label="Back to chats" onClick={onBack} className={icon}><ArrowLeft className="w-6 h-6" /></button>}
        <ChatAvatar name={title} group={notes.isGroup} size={38} />
        <div className="min-w-0 flex-1 py-2">
          <h1 className="font-semibold text-base truncate leading-tight">{title}</h1>
          {notes.isGroup && <div className="text-sm text-muted-foreground">{notes.ids.length} participants</div>}
        </div>
        <button type="button" aria-label={favorite ? "Remove from favorites" : "Add to favorites"} aria-pressed={favorite} onClick={onToggleFavorite} className={icon}>
          <Star className={`w-5 h-5 ${favorite ? "fill-amber-400 text-amber-500" : ""}`} />
        </button>
        {notes.isGroup && <button type="button" aria-label="Group people and name" onClick={() => setGroupOpen(true)} className={icon}><Users className="w-5 h-5" /></button>}
      </header>

      <div ref={scroller} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-3"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {isLoading && <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>}
        {isError && <p className="text-center text-sm text-red-600 py-10">Could not load this chat. It will try again by itself.</p>}
        {!isLoading && !isError && messages.length === 0 && <p className="text-center text-muted-foreground py-10">No messages yet. Say hello below.</p>}
        {messages.map((m, i) => {
          const mine = isMine(m);
          const prev = messages[i - 1];
          const newDay = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at);
          const joined = !newDay && prev.from_email === m.from_email && new Date(m.created_at) - new Date(prev.created_at) < 5 * 60000;
          const gone = !!meta[m.id]?.deleted_at;
          const name = getMessageSenderName(m, thread, user);
          const quote = replyBy[m.id];
          const attached = filesBy[m.id] || [];
          const text = textOf(m);
          return (
            <div key={m.id} data-mid={m.id}>
              {newDay && <div className="text-center text-xs font-medium text-muted-foreground my-3">{dayLabel(m.created_at)}</div>}
              <div className={`group flex gap-2 ${mine ? "justify-end" : ""} ${joined ? "mt-1" : "mt-3"}`}>
                {!mine && <span className="w-8 shrink-0">{!joined && <ChatAvatar name={name} size={32} />}</span>}
                <div className={`min-w-0 flex flex-col ${mine ? "items-end" : "items-start"}`} style={{ maxWidth: "82%" }}>
                  {!joined && <div className="text-xs text-muted-foreground mb-1 px-1">{!mine && <span className="font-medium">{name}  </span>}{clockTime(m.created_at)}</div>}
                  <div className={`flex items-center gap-1 max-w-full ${mine ? "flex-row-reverse" : ""}`}>
                    <div role={gone ? undefined : "button"} tabIndex={gone ? undefined : 0} aria-label={gone ? undefined : "Message options"}
                      onClick={() => { if (!gone && compact && !window.getSelection()?.toString()) setMenu(m); }}
                      onKeyDown={(e) => { if (!gone && e.key === "Enter" && e.target === e.currentTarget) setMenu(m); }}
                      className={`min-w-0 rounded-2xl px-3.5 py-2 text-base leading-snug transition-shadow ${mine ? "bg-[#dfe2fa] dark:bg-[#41457f]" : "bg-muted"} ${meta[m.id]?.mentioned_me ? "border-l-4 border-orange-500" : ""} ${flash === m.id ? "ring-2 ring-[#5b5fc7]" : ""}`}>
                      {gone ? <em className="text-muted-foreground">Message deleted</em> : (
                        <>
                          {quote && (
                            <button type="button" onClick={(e) => { e.stopPropagation(); jumpTo(quote.reply_to); }} className="block w-full text-left rounded-md bg-background/70 border-l-4 border-[#5b5fc7] px-2 py-1 mb-1.5 text-sm">
                              <span className="font-semibold block truncate">{quote.from_name}</span>
                              <span className="text-muted-foreground line-clamp-2 break-words">{quote.deleted ? "Message deleted" : quote.snippet}</span>
                            </button>
                          )}
                          {!(text === "(file)" && attached.length) && <span className="whitespace-pre-wrap break-words" style={{ overflowWrap: "anywhere" }}><Body text={text} /></span>}
                          {attached.map((f) => <MessageFile key={f.id} f={f} />)}
                          {meta[m.id]?.edited_body && <span className="text-xs text-muted-foreground ml-1">(edited)</span>}
                        </>
                      )}
                    </div>
                    {!gone && !compact && (
                      <button type="button" aria-label="React or reply" onClick={() => setMenu(m)} className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 rounded-full hover:bg-muted text-muted-foreground">
                        <SmilePlus className="w-5 h-5" />
                      </button>
                    )}
                  </div>
                  {!gone && reactionsBy[m.id] && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {reactionsBy[m.id].map((r) => (
                        <button key={r.kind} type="button" title={(r.names || []).join(", ")} aria-label={`${r.n} ${r.kind}`} aria-pressed={r.mine} onClick={() => react(m, r.kind)}
                          className={`rounded-full border px-2 py-0.5 text-sm ${r.mine ? "border-[#5b5fc7] bg-[#5b5fc7]/10" : "border-border bg-card"}`}>
                          {reactionOf(r.kind).emoji} {r.n}
                        </button>
                      ))}
                    </div>
                  )}
                  {lastMine?.id === m.id && seenSummary(seenRows, m.created_at) && <div className="text-xs text-muted-foreground mt-1 px-1">{seenSummary(seenRows, m.created_at)}</div>}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <ChatComposer key={id} threadId={id} people={people} compact={compact} disabled={readOnly} disabledReason={READ_ONLY_MESSAGE}
        replyTo={replyTo} onCancelReply={() => setReplyTo(null)} onSend={send} files={files} setFiles={setFiles} />

      <Dialog open={!!menu} onOpenChange={(v) => { if (!v) setMenu(null); }}>
        <DialogContent className="max-w-sm gap-2 p-4" aria-describedby={undefined}>
          <DialogHeader><DialogTitle className="sr-only">Message options</DialogTitle></DialogHeader>
          {menu && (
            <>
              {!readOnly && (
                <div className="flex justify-between pr-6">
                  {REACTIONS.map((r) => (
                    <button key={r.kind} type="button" aria-label={`React ${r.kind}`} onClick={() => react(menu, r.kind)} className="h-11 w-11 text-2xl rounded-full hover:bg-muted">{r.emoji}</button>
                  ))}
                </div>
              )}
              {!readOnly && <button type="button" className={item} onClick={() => { setReplyTo({ id: menu.id, name: getMessageSenderName(menu, thread, user), text: textOf(menu) }); setMenu(null); }}><Reply className="w-5 h-5" /> Reply</button>}
              <button type="button" className={item} onClick={() => copy(menu)}><Copy className="w-5 h-5" /> Copy text</button>
              {isMine(menu) && !readOnly && (
                <>
                  <button type="button" className={item} onClick={() => { setEditing({ id: menu.id, text: textOf(menu), old: textOf(menu) }); setMenu(null); }}><Pencil className="w-5 h-5" /> Edit</button>
                  <button type="button" className={`${item} text-red-600`} onClick={() => remove(menu)}><Trash2 className="w-5 h-5" /> Delete</button>
                </>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!editing} onOpenChange={(v) => { if (!v) setEditing(null); }}>
        <DialogContent className="max-w-md" aria-describedby={undefined}>
          <DialogHeader><DialogTitle>Edit message</DialogTitle></DialogHeader>
          <textarea autoFocus aria-label="Edit message" rows={4} maxLength={4000} value={editing?.text || ""} onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            className="w-full rounded-md border border-border bg-background p-3 text-base" />
          <p className="text-xs text-muted-foreground">{CHAT_EDIT_WINDOW_NOTE}</p>
          <button type="button" onClick={saveEdit} className="h-11 rounded-md bg-[#5b5fc7] text-white font-semibold">Save</button>
        </DialogContent>
      </Dialog>
      {groupOpen && <ChatGroupDialog thread={thread} open onClose={() => setGroupOpen(false)} />}
    </section>
  );
}
