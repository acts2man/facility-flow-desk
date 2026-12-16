import React, { useState, useRef, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Send, Loader2, Paperclip, Mail, MessageSquare, ChevronDown, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";

import { getDepartmentEmailConfig } from "@/lib/departmentEmailConfig";
import { uploadCommunicationAttachment } from "@/lib/supabaseStorageClient";
import { sendCrmMessageChecked } from "@/lib/crmSendResult";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { signLinksForServerFetch } from "@/lib/storageUrls";

function formatMsgTime(dateStr) {
  if (!dateStr) return "";
  // Ensure timestamp has Z suffix for UTC interpretation
  const normalizedStr = typeof dateStr === 'string' && !dateStr.endsWith('Z') && !dateStr.includes('+') ? `${dateStr}Z` : dateStr;
  const d = new Date(normalizedStr);
  if (isNaN(d)) return "";
  const tz = "America/Los_Angeles";
  const pstDate = d.toLocaleDateString("en-US", { timeZone: tz });
  const nowPst = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const yesterdayPst = new Date(Date.now() - 86400000).toLocaleDateString("en-US", { timeZone: tz });
  const timeStr = d.toLocaleString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true });
  if (pstDate === nowPst) return timeStr;
  if (pstDate === yesterdayPst) return `Yesterday ${timeStr}`;
  const dayStr = d.toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric" });
  return `${dayStr}, ${timeStr}`;
}

function DateDivider({ dateStr }) {
  // Ensure timestamp has Z suffix for UTC interpretation
  const normalizedStr = typeof dateStr === 'string' && !dateStr.endsWith('Z') && !dateStr.includes('+') ? `${dateStr}Z` : dateStr;
  const d = new Date(normalizedStr);
  const tz = "America/Los_Angeles";
  const pstDateStr = d.toLocaleDateString("en-US", { timeZone: tz });
  const nowPstStr = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const yesterdayPst = new Date(Date.now() - 86400000).toLocaleDateString("en-US", { timeZone: tz });
  let label;
  if (pstDateStr === nowPstStr) label = "Today";
  else if (pstDateStr === yesterdayPst) label = "Yesterday";
  else label = d.toLocaleString("en-US", { timeZone: tz, month: "long", day: "numeric", year: "numeric" });
  return (
    <div className="flex items-center gap-3 my-5">
      <div className="flex-1 h-px bg-border/60" />
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-2 py-1 rounded-full border border-border/60 bg-muted/30">
        <span className="text-[10px]">📅</span>
        {label}
      </div>
      <div className="flex-1 h-px bg-border/60" />
    </div>
  );
}

const AVATAR_COLORS = [
  "bg-blue-500","bg-emerald-500","bg-purple-500","bg-amber-500","bg-rose-500","bg-cyan-500"
];
function avatarColor(str = "") {
  let n = 0; for (const c of str) n += c.charCodeAt(0);
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}

function MessageBubble({ msg, isAdmin, onDelete, contactName }) {
  const isInbound = msg.direction === "inbound";
  const body = msg.body_text || (msg.body_html ? msg.body_html.replace(/<[^>]+>/g, " ").trim() : "") || "(No content)";
  // Prefer the resolved contact name passed in; fall back to from_name if it's not an email, else from_email
  const rawName = msg.from_name || "";
  const isNameJustEmail = !rawName || rawName === msg.from_email || rawName.includes("@");
  const senderLabel = contactName || (!isNameJustEmail ? rawName : (msg.from_email || "System"));
  const msgDate = msg.created_date || msg.updated_date;
  const timeLabel = msgDate ? formatMsgTime(msgDate) : "";

  if (isInbound) {
    return (
      <div className="group flex justify-start mb-4">
        <div className="max-w-[72%]">
          <div className="flex items-center gap-2 mb-1">
            <div className={`w-7 h-7 rounded-full ${avatarColor(senderLabel)} text-white text-xs font-bold flex items-center justify-center shrink-0`}>
              {senderLabel[0]?.toUpperCase()}
            </div>
            <span className="text-xs font-semibold text-foreground">{senderLabel}</span>
          </div>
          <div className="ml-9">
            <div className="bg-muted/60 border border-border/60 rounded-2xl rounded-tl-sm px-4 py-3 text-sm text-foreground leading-relaxed whitespace-pre-wrap">
              {body}
            </div>
            <div className="flex items-center gap-2 mt-1 px-1">
              <span className="text-[11px] text-muted-foreground">{timeLabel}</span>
              {msg.attachment_count > 0 && (
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Paperclip className="w-3 h-3" />{msg.attachment_count}
                </span>
              )}
              {isAdmin && (
                <button
                  onClick={() => onDelete(msg.id)}
                  className="opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-destructive ml-1"
                  title="Delete message"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const staffLabel = msg.from_name || "Staff";

  return (
    <div className="group flex justify-end mb-4">
      <div className="max-w-[72%]">
        <div className="bg-primary text-primary-foreground rounded-2xl rounded-tr-sm px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap">
          {body}
        </div>
        <div className="flex items-center justify-end gap-2 mt-1 px-1">
          {isAdmin && (
            <button
              onClick={() => onDelete(msg.id)}
              className="opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-destructive"
              title="Delete message"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
          <span className="text-[11px] text-muted-foreground">{timeLabel}</span>
          <span className="text-[11px] text-muted-foreground font-medium">{staffLabel}</span>
        </div>
      </div>
    </div>
  );
}

export default function ThreadView({ thread, onThreadUpdated }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const qc = useQueryClient();
  const threadRef = useRef(null);
  const [replyBody, setReplyBody] = useState("");
  const [replySubject, setReplySubject] = useState("");
  const [showSubject, setShowSubject] = useState(false);
  const [attachments, setAttachments] = useState([]); // [{name, url, uploading}]
  const [uploadingFile, setUploadingFile] = useState(false);
  const fileInputRef = useRef(null);

  // Load the linked CommunicationContact for display name
  const { data: linkedContact } = useQuery({
    queryKey: ["comm-contact", thread?.contact_id],
    queryFn: () => base44.entities.CommunicationContact.filter({ id: thread.contact_id }),
    enabled: !!thread?.contact_id,
    select: (res) => res[0] || null,
  });

  const { data: messages = [], isLoading: loadingMsgs } = useQuery({
    queryKey: ["thread-messages", thread?.id],
    queryFn: () => base44.entities.CommunicationMessage.filter(
      { thread_id: thread.id }, "created_date", 500
    ),
    enabled: !!thread?.id,
    refetchInterval: 15000,
  });

  useEffect(() => {
    if (threadRef.current) {
      setTimeout(() => {
        if (threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight;
      }, 50);
    }
  }, [messages.length, thread?.id]);

  useEffect(() => {
    if (thread?.subject) {
      const subj = thread.subject.startsWith("Re:") ? thread.subject : `Re: ${thread.subject}`;
      setReplySubject(subj);
    }
    setReplyBody("");
    setShowSubject(false);
    setAttachments([]);
  }, [thread?.id]);

  const handleFileAttach = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setUploadingFile(true);
    try {
      const uploaded = await Promise.all(files.map(async (file) => {
        const { file_url } = await uploadCommunicationAttachment(file);
        return { name: file.name, url: file_url };
      }));
      setAttachments(prev => [...prev, ...uploaded]);
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const removeAttachment = (idx) => {
    setAttachments(prev => prev.filter((_, i) => i !== idx));
  };

  const departmentConfig = thread?.department_key ? getDepartmentEmailConfig(thread.department_key) : null;
  const fromEmail = departmentConfig?.public_email || "noreply@sacseniorcarecrm.com";
  const fromDisplayName = departmentConfig?.display_name || "Sacramento Senior Care";
  const lastInbound = [...messages].reverse().find(m => m.direction === "inbound");
  const replyToEmail = lastInbound?.from_email || null;
  const isEmail = thread?.source_channel === "email";

  const deleteMessageMutation = useMutation({
    mutationFn: (msgId) => base44.entities.CommunicationMessage.delete(msgId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["thread-messages", thread?.id] }),
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const deleteThreadMutation = useMutation({
    mutationFn: async () => {
      const msgs = await base44.entities.CommunicationMessage.filter({ thread_id: thread.id }, "created_date", 500);
      await Promise.all(msgs.map(m => base44.entities.CommunicationMessage.delete(m.id)));
      await base44.entities.CommunicationThread.delete(thread.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["communication-threads-all"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!replyBody.trim() || !replyToEmail) throw new Error("Missing reply body or recipient");
      // crm-send-messages answers HTTP 200 even on failure; throw on { error } so onError keeps the reply.
      await sendCrmMessageChecked((name, args) => base44.functions.invoke(name, args), {
        type: "email",
        to_email: replyToEmail,
        from_email: fromEmail,
        from_display_name: departmentConfig?.display_name || null,
        reply_to_email: departmentConfig?.reply_to_email || null,
        contact_name: lastInbound?.from_name || replyToEmail,
        conversation_id: thread.id,
        thread_id: thread.id,
        text: replyBody.trim(),
        subject: replySubject.trim() || `Re: ${thread.subject || "(No subject)"}`,
        attachment_urls: await signLinksForServerFetch(attachments.map(a => a.url)),
      });
      await base44.entities.CommunicationThread.update(thread.id, {
        last_message_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      setReplyBody("");
      setAttachments([]);
      qc.invalidateQueries({ queryKey: ["thread-messages", thread?.id] });
      qc.invalidateQueries({ queryKey: ["communication-threads-all"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: (err) => {
      toast({ title: "Failed to send", description: err.message, variant: "destructive" });
    },
  });

  if (!thread) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-3">
        <MessageSquare className="w-10 h-10 text-muted-foreground/30" />
        <p className="text-sm">Select a conversation to view messages</p>
      </div>
    );
  }

  // Header avatar — prefer linked contact name, fallback to message from_name, then subject
  const contactFullName = linkedContact
    ? `${linkedContact.first_name || ""} ${linkedContact.last_name || ""}`.trim()
    : null;

  // Build rendered messages with date dividers
  const renderedMessages = [];
  let lastDate = null;
  for (const msg of messages) {
    const dateKey = msg.created_date ? new Date(msg.created_date).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" }) : null;
    if (dateKey && dateKey !== lastDate) {
      renderedMessages.push(<DateDivider key={`div-${dateKey}`} dateStr={msg.created_date} />);
      lastDate = dateKey;
    }
    const resolvedName = msg.direction === "inbound" ? (contactFullName && contactFullName !== linkedContact?.email ? contactFullName : null) : null;
    renderedMessages.push(<MessageBubble key={msg.id} msg={msg} isAdmin={isAdmin} contactName={resolvedName} onDelete={(id) => { if (window.confirm("Delete this message?")) deleteMessageMutation.mutate(id); }} />);
  }
  const rawMsgName = lastInbound?.from_name || "";
  const msgNameIsEmail = !rawMsgName || rawMsgName.includes("@");
  const headerName = (contactFullName && contactFullName !== linkedContact?.email)
    ? contactFullName
    : (!msgNameIsEmail ? rawMsgName : null)
    || thread.subject || "?";

  return (
    <div className="flex flex-col h-full min-h-0 bg-background">
      {/* Thread Header */}
      <div className="px-5 py-3 border-b border-border bg-card shrink-0 flex items-center gap-3">
        <div className={`w-9 h-9 rounded-full ${avatarColor(headerName)} text-white text-sm font-bold flex items-center justify-center shrink-0`}>
          {headerName[0]?.toUpperCase()}
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="text-sm font-semibold text-foreground truncate">{headerName}</h2>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-xs text-muted-foreground capitalize">{thread.department_key || "unassigned"}</span>
            <span className="text-muted-foreground/40">·</span>
            <span className="text-xs text-muted-foreground capitalize">{thread.status}</span>
            {isEmail && <span className="text-xs text-amber-600 flex items-center gap-0.5"><Mail className="w-3 h-3" /> Email</span>}
          </div>
        </div>
        {isAdmin && (
          <button
            onClick={() => { if (window.confirm("Delete this entire conversation? This cannot be undone.")) deleteThreadMutation.mutate(); }}
            disabled={deleteThreadMutation.isPending}
            className="shrink-0 p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
            title="Delete conversation (admin only)"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Messages */}
      <div ref={threadRef} className="flex-1 overflow-y-auto px-6 py-5">
        {loadingMsgs ? (
          <div className="flex justify-center py-10">
            <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : messages.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-10">No messages in this thread yet</p>
        ) : renderedMessages}
      </div>

      {/* Composer */}
      <div className="border-t border-border bg-card shrink-0">
        {replyToEmail ? (
          <div className="px-4 py-3">
            {/* To / From info */}
            <div className="flex items-center gap-3 text-xs text-muted-foreground mb-2">
              <span><span className="font-medium text-foreground/70">From:</span> {fromDisplayName} &lt;{fromEmail}&gt;</span>
              <span><span className="font-medium text-foreground/70">To:</span> {replyToEmail}</span>
              <button
                onClick={() => setShowSubject(s => !s)}
                className="ml-auto flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                Subject <ChevronDown className={`w-3 h-3 transition-transform ${showSubject ? "rotate-180" : ""}`} />
              </button>
            </div>

            {showSubject && (
              <Input
                value={replySubject}
                onChange={e => setReplySubject(e.target.value)}
                placeholder="Subject"
                className="text-sm mb-2 h-8"
              />
            )}

            {/* Composer row */}
            <div className="bg-muted/30 border border-border rounded-xl overflow-hidden">
              {/* Text area */}
              <div className="flex items-start gap-2 px-3 pt-2 pb-1">
                <div className="flex items-center shrink-0 pt-1.5">
                  {isEmail
                    ? <Mail className="w-3.5 h-3.5 text-amber-500" />
                    : <MessageSquare className="w-3.5 h-3.5 text-blue-500" />
                  }
                </div>
                <Textarea
                  value={replyBody}
                  onChange={e => setReplyBody(e.target.value)}
                  placeholder="Type a message…"
                  rows={3}
                  className="resize-none text-sm flex-1 border-0 bg-transparent shadow-none focus-visible:ring-0 px-0 py-0"
                  onKeyDown={e => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      if (replyBody.trim()) sendMutation.mutate();
                    }
                  }}
                />
              </div>

              {/* Attachments list */}
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5 px-3 pb-2">
                  {attachments.map((a, i) => (
                    <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-xs text-blue-700 max-w-[180px]">
                      <Paperclip className="w-3 h-3 shrink-0" />
                      <span className="truncate">{a.name}</span>
                      <button onClick={() => removeAttachment(i)} className="shrink-0 hover:text-blue-900 ml-0.5">
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {/* Toolbar row */}
              <div className="flex items-center gap-2 px-3 py-2 border-t border-border/50">
                <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileAttach} />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingFile}
                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors px-2 py-1 rounded hover:bg-accent"
                  title="Attach file"
                >
                  {uploadingFile
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <Paperclip className="w-3.5 h-3.5" />
                  }
                  <span>Attach file</span>
                </button>
                <div className="flex-1" />
                <Button
                  onClick={() => sendMutation.mutate()}
                  disabled={!replyBody.trim() || sendMutation.isPending || uploadingFile}
                  size="sm"
                  className="gap-1.5"
                >
                  {sendMutation.isPending
                    ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Sending…</>
                    : <><Send className="w-3.5 h-3.5" /> Send</>
                  }
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground text-center py-4">
            No inbound message to reply to yet.
          </p>
        )}
      </div>
    </div>
  );
}