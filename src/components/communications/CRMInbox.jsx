import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { sendCrmMessageChecked } from "@/lib/crmSendResult";
import { useToast } from "@/components/ui/use-toast";
import ContactSidebar from "./ContactSidebar";
import NewConversationDialog from "./NewConversationDialog";
import {
  Search, Phone, Mail, MessageSquare,
  StickyNote, ChevronRight, ChevronLeft, Send, Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { format } from "date-fns";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Normalize a phone number to digits-only for matching */
function normalizePhone(p) {
  return (p || "").replace(/\D/g, "");
}

/** Derive a stable conversation_id from a contact */
function contactToConvId(contact) {
  if (contact.phone) return normalizePhone(contact.phone);
  if (contact.email) return (contact.email || "").toLowerCase().trim();
  return null;
}

function timeAgo(date) {
  const diff = Date.now() - new Date(date).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return format(new Date(date), "MMM d");
}

function msgAt(m) {
  return new Date(m.sent_at || m.created_date);
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function ConversationItem({ conv, selected, unread, onClick }) {
  return (
    <button
      onClick={onClick}
      className={`w-full text-left px-4 py-3.5 border-b border-border/50 transition-all duration-150
        ${selected
          ? "bg-primary/8 border-l-[3px] border-l-primary shadow-[inset_0_0_0_0_transparent]"
          : "border-l-[3px] border-l-transparent hover:bg-muted/50 hover:border-l-muted-foreground/20"}
      `}
    >
      <div className="flex items-center justify-between mb-1">
        <span className={`text-sm truncate ${unread ? "font-bold text-foreground" : "font-medium text-foreground/80"}`}>
          {conv.contact.name}
        </span>
        <div className="flex items-center gap-1.5 shrink-0 ml-2">
          {conv.lastAt && (
            <span className={`text-xs ${unread ? "text-primary font-medium" : "text-muted-foreground"}`}>
              {timeAgo(conv.lastAt)}
            </span>
          )}
          {unread && (
            <span className="w-2 h-2 rounded-full bg-primary shrink-0" />
          )}
        </div>
      </div>
      <p className={`text-xs truncate pr-2 ${unread ? "text-foreground/70 font-medium" : "text-muted-foreground"}`}>
        {conv.lastMessage}
      </p>
    </button>
  );
}

function DateSeparator({ date }) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const d = new Date(date);
  let label;
  if (format(d, "yyyy-MM-dd") === format(today, "yyyy-MM-dd")) label = "Today";
  else if (format(d, "yyyy-MM-dd") === format(yesterday, "yyyy-MM-dd")) label = "Yesterday";
  else label = format(d, "MMMM d, yyyy");
  return (
    <div className="flex items-center gap-3 my-5">
      <div className="flex-1 h-px bg-border" />
      <span className="text-xs font-medium text-muted-foreground px-2">{label}</span>
      <div className="flex-1 h-px bg-border" />
    </div>
  );
}

function SMSBubble({ msg }) {
  const isInbound = msg.direction === "inbound";
  return (
    <div className={`flex ${isInbound ? "justify-start" : "justify-end"}`}>
      <div className={`flex flex-col gap-1 max-w-xs ${isInbound ? "items-start" : "items-end"}`}>
        <div className={`px-4 py-2.5 text-sm leading-relaxed shadow-sm ${
          isInbound
            ? "rounded-2xl rounded-tl-sm bg-muted text-foreground"
            : "rounded-2xl rounded-tr-sm bg-primary text-primary-foreground"
        }`}>
          {msg.text}
        </div>
        <p className="text-xs text-muted-foreground px-1">{format(msgAt(msg), "h:mm a")}</p>
      </div>
    </div>
  );
}

function EmailBlock({ msg }) {
  const isInbound = msg.direction === "inbound";
  return (
    <div className={`flex ${isInbound ? "justify-start" : "justify-end"}`}>
      <div className={`flex flex-col gap-1 max-w-md w-full ${isInbound ? "items-start" : "items-end"}`}>
        <div className="flex items-center gap-1.5 px-1">
          <Mail className="w-3 h-3 text-amber-500" />
          <span className="text-xs font-medium text-amber-600">Email</span>
        </div>
        <div className="w-full rounded-xl border border-amber-200 bg-amber-50 overflow-hidden shadow-sm">
          {msg.subject && (
            <div className="px-4 py-2 border-b border-amber-200 bg-amber-100/60">
              <p className="text-xs font-semibold text-amber-800">{msg.subject}</p>
            </div>
          )}
          <div className="px-4 py-3 text-sm text-foreground leading-relaxed">{msg.text}</div>
        </div>
        <p className="text-xs text-muted-foreground px-1">{format(msgAt(msg), "h:mm a")}</p>
      </div>
    </div>
  );
}

function highlightMentions(text) {
  // Split on @word boundaries and highlight
  const parts = text.split(/(@\w+)/g);
  return parts.map((part, i) =>
    part.startsWith("@")
      ? <span key={i} className="inline-flex items-center px-1 py-0.5 rounded bg-amber-200 text-amber-900 font-semibold text-xs">{part}</span>
      : <span key={i}>{part}</span>
  );
}

function InternalNote({ msg }) {
  return (
    <div className="flex justify-center">
      <div className="max-w-md w-full rounded-xl border-2 border-dashed border-yellow-300 bg-yellow-50 px-4 py-3 shadow-sm">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5">
            <StickyNote className="w-3.5 h-3.5 text-yellow-600" />
            <span className="text-xs font-bold text-yellow-700 uppercase tracking-wide">Internal Note</span>
          </div>
          <span className="text-xs bg-yellow-200 text-yellow-700 font-medium px-2 py-0.5 rounded-full">Not sent to contact</span>
        </div>
        <p className="text-sm text-yellow-900 leading-relaxed">{highlightMentions(msg.text)}</p>
        <p className="text-xs text-yellow-600/70 mt-2">{format(msgAt(msg), "h:mm a")}</p>
      </div>
    </div>
  );
}

function MessageBubble({ msg }) {
  if (msg.type === "note") return <InternalNote msg={msg} />;
  if (msg.type === "email") return <EmailBlock msg={msg} />;
  return <SMSBubble msg={msg} />;
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function CRMInbox() {
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("all");
  const [selectedConvId, setSelectedConvId] = useState(null);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [composeTab, setComposeTab] = useState("sms");
  const [smsDraft, setSmsDraft] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [rightOpen, setRightOpen] = useState(true);
  const [sending, setSending] = useState(false);
  const [mentionQuery, setMentionQuery] = useState(null); // null or string being typed
  const [mentionIndex, setMentionIndex] = useState(0);
  const noteRef = useRef(null);
  const { toast } = useToast();

  const TEAM_MEMBERS = ["Sarah M.", "James R.", "Linda K.", "Maria T.", "David S."];

  function handleNoteChange(e) {
    const val = e.target.value;
    setNoteDraft(val);
    // Detect @mention: find last @ and capture word after it
    const cursor = e.target.selectionStart;
    const textUpToCursor = val.slice(0, cursor);
    const match = textUpToCursor.match(/@(\w*)$/);
    if (match) {
      setMentionQuery(match[1]);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
    }
  }

  function insertMention(name) {
    const el = noteRef.current;
    if (!el) return;
    const cursor = el.selectionStart;
    const before = noteDraft.slice(0, cursor);
    const after = noteDraft.slice(cursor);
    // Replace partial @query with full @Name
    const newBefore = before.replace(/@(\w*)$/, `@${name.split(" ")[0]} `);
    const newVal = newBefore + after;
    setNoteDraft(newVal);
    setMentionQuery(null);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(newBefore.length, newBefore.length);
    }, 0);
  }

  const mentionSuggestions = mentionQuery !== null
    ? TEAM_MEMBERS.filter(m => m.toLowerCase().startsWith(mentionQuery.toLowerCase()))
    : [];

  function handleNoteKeyDown(e) {
    if (mentionSuggestions.length > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setMentionIndex(i => Math.min(i + 1, mentionSuggestions.length - 1)); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setMentionIndex(i => Math.max(i - 1, 0)); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertMention(mentionSuggestions[mentionIndex]); return; }
      if (e.key === "Escape") { setMentionQuery(null); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && mentionSuggestions.length === 0) {
      e.preventDefault();
      handleSend();
    }
  }
  const [readConvIds, setReadConvIds] = useState(new Set());
  const [prevMessageCounts, setPrevMessageCounts] = useState({});

  // Raw CRMMessage records indexed by conversation_id
  const [messageMap, setMessageMap] = useState({});
  const threadRef = useRef(null);

  // ── Load all messages ──────────────────────────────────────────────────────
  const loadMessages = useCallback(async () => {
    const msgs = await listAll("CRMMessage", "-sent_at");
    const map = {};
    for (const m of msgs) {
      const key = m.conversation_id;
      if (!map[key]) map[key] = [];
      map[key].push(m);
    }
    // Sort each thread oldest-first
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => new Date(a.sent_at || a.created_date) - new Date(b.sent_at || b.created_date));
    }
    setMessageMap(map);
  }, []);

  useEffect(() => {
    loadMessages();
    const unsub = base44.entities.CRMMessage.subscribe((event) => {
      const m = event.data;
      if (!m) return;
      setMessageMap(prev => {
        const key = m.conversation_id;
        const existing = prev[key] || [];
        let updated;
        if (event.type === "delete") {
          updated = existing.filter(x => x.id !== m.id);
        } else {
          const idx = existing.findIndex(x => x.id === m.id);
          updated = idx >= 0
            ? existing.map(x => x.id === m.id ? m : x)
            : [...existing, m].sort((a, b) => new Date(a.sent_at || a.created_date) - new Date(b.sent_at || b.created_date));
        }
        return { ...prev, [key]: updated };
      });
    });
    return unsub;
  }, [loadMessages]);

  // Auto-scroll when conversation changes or new message arrives
  useEffect(() => {
    if (!threadRef.current) return;
    // Small timeout so DOM has painted before scrolling
    const t = setTimeout(() => {
      if (threadRef.current)
        threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }, 50);
    return () => clearTimeout(t);
  }, [selectedConvId, messageMap]);

  // Mark incoming messages as unread when not the selected conversation
  useEffect(() => {
    setMessageMap(prev => {
      Object.entries(prev).forEach(([convId, msgs]) => {
        const prev_count = prevMessageCounts[convId] || 0;
        if (msgs.length > prev_count && convId !== selectedConvId) {
          setReadConvIds(r => { const n = new Set(r); n.delete(convId); return n; });
        }
      });
      return prev;
    });
    setPrevMessageCounts(prev => {
      const next = {};
      Object.entries(messageMap).forEach(([k, v]) => { next[k] = v.length; });
      return next;
    });
  }, [messageMap]);

  // ── Derive conversation list from messageMap ───────────────────────────────
  const conversations = useMemo(() => {
    return Object.entries(messageMap)
      .map(([convId, msgs]) => {
        // Build contact from message metadata
        const latest = msgs[msgs.length - 1];
        const first = msgs[0];
        const name = latest.contact_name || first.contact_name || "Unknown";
        const phone = latest.contact_phone || first.contact_phone || null;
        const email = latest.contact_email || first.contact_email || null;
        const lastMessage = latest.text || "";
        const lastAt = msgAt(latest);
        return {
          convId,
          contact: { name, phone, email, tags: [] },
          messages: msgs,
          lastMessage,
          lastAt,
        };
      })
      .sort((a, b) => new Date(b.lastAt) - new Date(a.lastAt));
  }, [messageMap]);

  // Filter by search / tab
  const filteredConvos = useMemo(() => {
    let list = conversations;
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(c =>
        c.contact.name.toLowerCase().includes(q) ||
        (c.contact.phone || "").includes(q) ||
        (c.contact.email || "").toLowerCase().includes(q)
      );
    }
    return list;
  }, [conversations, search, tab]);

  const selected = conversations.find(c => c.convId === selectedConvId) || null;

  // Auto-select first conversation
  useEffect(() => {
    if (!selectedConvId && filteredConvos.length > 0) {
      setSelectedConvId(filteredConvos[0].convId);
    }
  }, [filteredConvos, selectedConvId]);

  function selectConv(convId) {
    setSelectedConvId(convId);
    setReadConvIds(prev => { const n = new Set(prev); n.add(convId); return n; });
  }

  function isUnread(convId) {
    return !readConvIds.has(convId);
  }

  // ── Send ───────────────────────────────────────────────────────────────────
  async function handleSend() {
    if (!selected || sending) return;
    const { contact, convId } = selected;

    if (composeTab === "note" && noteDraft.trim()) {
      // Save note as CRMMessage
      await base44.entities.CRMMessage.create({
        conversation_id: convId,
        contact_name: contact.name,
        contact_phone: contact.phone || null,
        contact_email: contact.email || null,
        type: "note",
        direction: "internal",
        text: noteDraft.trim(),
        sent_at: new Date().toISOString(),
      });
      setNoteDraft("");
      return;
    }

    let payload = null;
    let clearDraft = () => {};
    if (composeTab === "sms" && smsDraft.trim()) {
      payload = {
        type: "sms",
        to_phone: contact.phone,
        contact_name: contact.name,
        conversation_id: convId,
        text: smsDraft.trim(),
      };
      clearDraft = () => setSmsDraft("");
    } else if (composeTab === "email" && emailBody.trim()) {
      payload = {
        type: "email",
        to_email: contact.email,
        contact_name: contact.name,
        conversation_id: convId,
        text: emailBody.trim(),
        subject: emailSubject.trim() || "(no subject)",
      };
      clearDraft = () => { setEmailSubject(""); setEmailBody(""); };
    }
    if (!payload) return;

    // crm-send-messages answers HTTP 200 even on failure. Clear the draft only
    // after a confirmed send; on failure keep it and say why. `finally` so a
    // failure can never leave the send button stuck disabled.
    setSending(true);
    try {
      await sendCrmMessageChecked((name, args) => base44.functions.invoke(name, args), payload);
      clearDraft();
    } catch (err) {
      toast({ title: "Failed to send", description: err.message, variant: "destructive" });
    } finally {
      setSending(false);
    }
  }

  function handleKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); }
  }

  // ── Render thread with date separators ────────────────────────────────────
  function renderThread(msgs) {
    const items = [];
    let lastDate = null;
    for (const msg of msgs) {
      const dateKey = format(msgAt(msg), "yyyy-MM-dd");
      if (dateKey !== lastDate) {
        items.push(<DateSeparator key={`sep-${dateKey}`} date={msgAt(msg)} />);
        lastDate = dateKey;
      }
      items.push(<div key={msg.id} className="mb-4"><MessageBubble msg={msg} /></div>);
    }
    return items;
  }

  return (
    <div className="flex h-[calc(100vh-120px)] bg-background rounded-xl border border-border shadow-sm overflow-hidden">

      {/* ── Left Sidebar ── */}
      <div className="w-[300px] shrink-0 flex flex-col border-r border-border bg-card">
        <div className="p-3 border-b border-border space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search conversations…"
              className="w-full pl-8 pr-3 py-2 text-sm bg-muted/50 border border-border rounded-lg outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
          <button
            onClick={() => setNewConvOpen(true)}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-md border border-dashed border-primary/50 text-xs font-medium text-primary hover:bg-primary/5 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> New Conversation
          </button>
        </div>
        <div className="flex border-b border-border">
          {["all", "unread"].map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`flex-1 py-2 text-xs font-medium capitalize transition-colors ${tab === t ? "text-primary border-b-2 border-primary" : "text-muted-foreground hover:text-foreground"}`}>
              {t}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto">
          {filteredConvos.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-8">No conversations yet</p>
          ) : (
            filteredConvos.map(c => (
              <ConversationItem
                key={c.convId}
                conv={c}
                selected={selectedConvId === c.convId}
                unread={isUnread(c.convId)}
                onClick={() => selectConv(c.convId)}
              />
            ))
          )}
        </div>
      </div>

      {/* ── Center Panel ── */}
      <div className="flex-1 flex flex-col min-w-0">
        {selected ? (
          <>
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-card shrink-0">
              <div>
                <h2 className="text-base font-semibold">{selected.contact.name}</h2>
                <p className="text-xs text-muted-foreground">
                  {selected.contact.phone || selected.contact.email || ""}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <button className="p-2 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"><Phone className="w-4 h-4" /></button>
                <button className="p-2 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"><Mail className="w-4 h-4" /></button>
                <button
                  onClick={() => setRightOpen(v => !v)}
                  className="p-2 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground ml-1"
                >
                  {rightOpen ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Thread */}
            <div ref={threadRef} className="flex-1 overflow-y-auto px-6 py-4">
              {renderThread(selected.messages)}
            </div>

            {/* Compose */}
            <div className="border-t border-border bg-card px-4 pt-3 pb-4 shrink-0">
              <div className="flex gap-1 mb-3">
                {[
                  { key: "sms", label: "SMS", icon: MessageSquare },
                  { key: "email", label: "Email", icon: Mail },
                  { key: "note", label: "Internal Note", icon: StickyNote },
                ].map(({ key, label, icon: TabIcon }) => (
                  <button key={key} onClick={() => setComposeTab(key)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      composeTab === key
                        ? key === "note" ? "bg-yellow-100 text-yellow-800" : "bg-primary/10 text-primary"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}>
                    <TabIcon className="w-3.5 h-3.5" />{label}
                  </button>
                ))}
              </div>

              {composeTab === "sms" && (
                <div className="flex gap-2 items-end">
                  <Textarea
                    placeholder="Type an SMS message…"
                    value={smsDraft}
                    onChange={e => setSmsDraft(e.target.value)}
                    onKeyDown={handleKeyDown}
                    rows={2}
                    className="resize-none text-sm flex-1"
                  />
                  <Button size="icon" disabled={!smsDraft.trim() || sending} onClick={handleSend}>
                    <Send className="w-4 h-4" />
                  </Button>
                </div>
              )}

              {composeTab === "email" && (
                <div className="space-y-2">
                  <Input
                    placeholder="Subject…"
                    value={emailSubject}
                    onChange={e => setEmailSubject(e.target.value)}
                    className="text-sm"
                  />
                  <div className="flex gap-2 items-end">
                    <Textarea
                      placeholder="Type your email…"
                      value={emailBody}
                      onChange={e => setEmailBody(e.target.value)}
                      rows={3}
                      className="resize-none text-sm flex-1"
                    />
                    <Button size="icon" disabled={!emailBody.trim() || sending} onClick={handleSend}>
                      <Send className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              )}

              {composeTab === "note" && (
                <div>
                  <div className="flex items-center gap-1.5 mb-2 text-xs text-yellow-700 bg-yellow-50 border border-yellow-200 rounded-md px-2.5 py-1.5">
                    <StickyNote className="w-3 h-3" />
                    <span>Internal only — <strong>not visible to the contact.</strong> Use <strong>@name</strong> to tag a team member.</span>
                  </div>
                  <div className="relative">
                    {mentionSuggestions.length > 0 && (
                      <div className="absolute bottom-full mb-1 left-0 z-30 bg-popover border border-border rounded-lg shadow-md overflow-hidden min-w-[180px]">
                        {mentionSuggestions.map((name, i) => (
                          <button
                            key={name}
                            onMouseDown={(e) => { e.preventDefault(); insertMention(name); }}
                            className={`w-full text-left flex items-center gap-2 px-3 py-2 text-sm transition-colors ${
                              i === mentionIndex ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted"
                            }`}
                          >
                            <span className="w-5 h-5 rounded-full bg-primary/10 text-primary text-xs flex items-center justify-center font-bold">
                              {name[0]}
                            </span>
                            {name}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="flex gap-2 items-end">
                      <Textarea
                        ref={noteRef}
                        placeholder="Add internal note… type @name to mention someone"
                        value={noteDraft}
                        onChange={handleNoteChange}
                        onKeyDown={handleNoteKeyDown}
                        rows={2}
                        className="resize-none text-sm flex-1 bg-yellow-50 border-yellow-200 focus-visible:ring-yellow-300"
                      />
                      <Button
                        disabled={!noteDraft.trim() || sending}
                        onClick={handleSend}
                        className="bg-yellow-500 hover:bg-yellow-600 text-white shrink-0"
                      >
                        Save Note
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
            {conversations.length === 0
              ? "No messages yet. Send the first one!"
              : "Select a conversation"}
          </div>
        )}
      </div>

      {/* ── Right Sidebar ── */}
      {rightOpen && selected && (
        <div className="w-[280px] shrink-0 border-l border-border bg-card">
          <ContactSidebar conversation={selected} />
        </div>
      )}

      <NewConversationDialog
        open={newConvOpen}
        onOpenChange={setNewConvOpen}
        onCreated={(convId) => { setSelectedConvId(convId); }}
      />
    </div>
  );
}