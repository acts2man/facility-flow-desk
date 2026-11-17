import React, { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Loader2, ArrowLeft, AlertTriangle, RefreshCw, Send, StickyNote, Lock,
  Bot, User as UserIcon, Headset, Archive,
} from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { supabase } from "@/lib/supabaseClient";
import { useSupportNotifications } from "./SupportNotificationsProvider";
import { useSupportAdminNotifications } from "./SupportAdminNotificationsProvider";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { StatusBadge, PriorityBadge } from "./TicketBadges";
import { categoryLabel, supportAuthorDisplay, statusLabelForViewer } from "./supportConstants";
import { formatTimestamp } from "@/lib/dates";
import { fetchTicket, fetchTicketMessages, postReply, postStaffMessage, notifySupport, listTicketAttachments, uploadTicketAttachment } from "./supportApi";
import { useSupportAdmin } from "./supportAdmin";
import AdminControlBar from "./AdminControlBar";
import AiTriagePanel from "./AiTriagePanel";
import EngineeringThreadPanel from "./EngineeringThreadPanel";
import AssessmentCard from "./AssessmentCard";
import { useTicketAssessment } from "@/hooks/useTicketAssessment";
import AttachmentPicker from "./AttachmentPicker";
import AttachmentList from "./AttachmentList";
import ComposeToolbar from "./ComposeToolbar";
import SupportMarkdown from "./SupportMarkdown";

// Author-kind → bubble styling + icon. status_change / system rows are handled
// separately as centered system lines; internal notes as their own block.
const AUTHOR_STYLES = {
  user: {
    align: "items-end",
    bubble: "bg-primary text-primary-foreground",
    icon: UserIcon,
    label: "You",
  },
  staff: {
    align: "items-start",
    bubble: "bg-muted text-foreground border border-border",
    icon: Headset,
    label: "Support",
  },
  ai: {
    align: "items-start",
    bubble: "bg-indigo-50 text-indigo-900 border border-indigo-200",
    icon: Bot,
    label: "AI Assistant",
  },
};

// Message kinds rendered as a small centered system line rather than a bubble.
const SYSTEM_KINDS = new Set(["status_change", "system"]);

function SystemLine({ message }) {
  return (
    <div className="flex justify-center my-2">
      <span className="text-xs text-muted-foreground bg-muted/60 rounded-full px-3 py-1">
        {message.body || "Status updated"}
        <span className="mx-1.5">·</span>
        {formatTimestamp(message.created_at)}
      </span>
    </div>
  );
}

// Internal note — staff-only, visually distinct (amber). Only ever rendered for
// admin viewers, since non-internal fetches exclude these rows entirely.
function InternalNote({ message, attachments }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
      <div className="flex items-center gap-1.5 text-xs font-medium text-amber-800 mb-1">
        <Lock className="w-3.5 h-3.5" />
        Internal note — staff only
        <span className="mx-1 text-amber-600">·</span>
        <span className="font-normal text-amber-700">{message.author_name || "Staff"}</span>
      </div>
      <SupportMarkdown className="text-amber-900">{message.body}</SupportMarkdown>
      {attachments?.length > 0 && <AttachmentList attachments={attachments} className="mt-2" />}
      <div className="text-[11px] text-amber-700 mt-1">{formatTimestamp(message.created_at)}</div>
    </div>
  );
}

function MessageBubble({ message, attachments }) {
  const kind = message.author_kind === "system" ? "system" : message.author_kind;
  const style = AUTHOR_STYLES[kind] || AUTHOR_STYLES.staff;
  const Icon = style.icon;
  const isUser = kind === "user";
  return (
    <div className={`flex flex-col ${style.align} gap-1`}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-1">
        {!isUser && <Icon className="w-3.5 h-3.5" />}
        <span>{supportAuthorDisplay(message)}</span>
        {isUser && <Icon className="w-3.5 h-3.5" />}
      </div>
      <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 ${style.bubble}`}>
        <SupportMarkdown>{message.body}</SupportMarkdown>
      </div>
      {attachments?.length > 0 && (
        <div className={`max-w-[80%] ${isUser ? "self-end" : "self-start"}`}>
          <AttachmentList attachments={attachments} />
        </div>
      )}
      <span className="text-[11px] text-muted-foreground px-1">
        {formatTimestamp(message.created_at)}
      </span>
    </div>
  );
}

function renderMessage(m, attachments) {
  if (m.is_internal) return <InternalNote key={m.id} message={m} attachments={attachments} />;
  if (SYSTEM_KINDS.has(m.kind)) return <SystemLine key={m.id} message={m} />;
  return <MessageBubble key={m.id} message={m} attachments={attachments} />;
}

export default function TicketDetail() {
  const { ticketId } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = useSupportAdmin();
  const assessment = useTicketAssessment(ticketId, { enabled: isAdmin });
  const { markSeen, setActiveTicket } = useSupportNotifications();
  const { markSeen: markAdminSeen, setActiveTicket: setAdminActiveTicket } = useSupportAdminNotifications();

  const [ticket, setTicket] = useState(null);
  const [messages, setMessages] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Reporter reply (non-admin path + admin "reply to reporter")
  const [reply, setReply] = useState("");
  const [postingReply, setPostingReply] = useState(false);
  const replyRef = useRef(null);
  const replyPickerRef = useRef(null);
  const [replyAttachCount, setReplyAttachCount] = useState(0);

  // Populate the admin reply composer with the AI's drafted reply (admin edits
  // before sending — never auto-sent). Focus + scroll so the edit is obvious.
  const handleUseDraftedReply = useCallback((text) => {
    setReply(text || "");
    requestAnimationFrame(() => {
      const el = replyRef.current;
      if (!el) return;
      el.focus();
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, []);
  // Admin internal note
  const [note, setNote] = useState("");
  const [postingNote, setPostingNote] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [t, msgs, atts] = await Promise.all([
        fetchTicket(ticketId),
        fetchTicketMessages(ticketId, { includeInternal: isAdmin }),
        listTicketAttachments(ticketId),
      ]);
      setTicket(t);
      setMessages(msgs);
      setAttachments(atts);
    } catch (err) {
      setError(err?.message || "Failed to load this ticket.");
    } finally {
      setLoading(false);
    }
  }, [ticketId, isAdmin]);

  useEffect(() => {
    load();
  }, [load]);

  // Quiet refetch of ticket + thread — used after status/priority/assignment
  // changes and message posts so the auto-generated status_change lines and the
  // updated badges appear without blanking the page.
  const refresh = useCallback(async () => {
    try {
      const [t, msgs, atts] = await Promise.all([
        fetchTicket(ticketId),
        fetchTicketMessages(ticketId, { includeInternal: isAdmin }),
        listTicketAttachments(ticketId),
      ]);
      setTicket(t);
      setMessages(msgs);
      setAttachments(atts);
    } catch {
      /* keep existing view on refresh failure */
    }
  }, [ticketId, isAdmin]);

  // Group attachments by their message (null message_id → the opening ticket).
  const attachmentsByMessage = useMemo(() => {
    const map = {};
    for (const a of attachments) {
      const key = a.ticket_message_id || "__opening__";
      (map[key] ||= []).push(a);
    }
    return map;
  }, [attachments]);
  const openingAttachments = attachmentsByMessage.__opening__ || [];

  // The viewer is the reporter when the ticket's reporter_id matches them. Only
  // reporters have "unread" state to clear (staff/admin read via the queue).
  const isReporter = !!(ticket && user?.id && ticket.reporter_id === user.id);

  // Register this ticket as the "active" one for as long as the detail view is
  // mounted so the app-wide notifier suppresses toasts for the thread the user
  // is already reading.
  useEffect(() => {
    setActiveTicket(ticketId);
    setAdminActiveTicket(ticketId);
    return () => {
      setActiveTicket(null);
      setAdminActiveTicket(null);
    };
  }, [ticketId, setActiveTicket, setAdminActiveTicket]);

  // Mark the ticket seen on open so the unread badge clears for this ticket.
  // Reporters clear the reporter badge; admins clear the admin badge (each
  // markSeen is a no-op for the other role).
  useEffect(() => {
    if (isReporter) markSeen(ticketId);
    if (isAdmin) markAdminSeen(ticketId);
  }, [isReporter, isAdmin, ticketId, markSeen, markAdminSeen]);

  // Live thread updates: when a new public message lands on this ticket while
  // it's open, pull it into the thread and (for the reporter) re-mark it seen so
  // the badge doesn't tick up for a reply they're looking at. Best-effort —
  // subscription failures are swallowed and never crash the view.
  const liveRef = useRef({ refresh, isReporter, isAdmin, markSeen, markAdminSeen });
  useEffect(() => {
    liveRef.current = { refresh, isReporter, isAdmin, markSeen, markAdminSeen };
  }, [refresh, isReporter, isAdmin, markSeen, markAdminSeen]);

  useEffect(() => {
    if (!ticketId) return undefined;
    let channel;
    try {
      channel = supabase
        .channel(`ticket-thread-${ticketId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "ticket_message",
            filter: `ticket_id=eq.${ticketId}`,
          },
          (payload) => {
            const m = payload?.new;
            if (!m || m.is_internal === true) return;
            liveRef.current.refresh?.();
            // Re-mark seen for whichever role is reading, so the badge doesn't
            // tick up for a message they're already looking at.
            if (liveRef.current.isReporter) liveRef.current.markSeen?.(ticketId);
            if (liveRef.current.isAdmin) liveRef.current.markAdminSeen?.(ticketId);
          }
        )
        .subscribe();
    } catch (e) {
      console.warn("ticket thread realtime subscribe failed", e);
    }
    return () => {
      if (channel) {
        try {
          supabase.removeChannel(channel);
        } catch (e) {
          console.warn("ticket thread realtime cleanup failed", e);
        }
      }
    };
  }, [ticketId]);

  const handleReply = async (e) => {
    e.preventDefault();
    const body = reply.trim();
    const pendingFiles = replyPickerRef.current?.getFiles?.() || [];
    // Allow sending with attachments only (no text).
    if (!body && pendingFiles.length === 0) return;
    setPostingReply(true);
    try {
      let created;
      if (isAdmin) {
        // Staff reply to the reporter (public).
        created = await postStaffMessage({ ticketId, user, body, isInternal: false });
        // Notify the reporter of the staff reply (fire-and-forget). Only for
        // public staff replies — never for internal notes or reporter replies.
        notifySupport("reporter_update", ticketId);
      } else {
        created = await postReply({ ticketId, user, body });
        // Reporter (author_kind 'user') replied → email the ticket's admin.
        // Fire-and-forget; notifySupport swallows its own errors. Never fired for
        // admin/staff replies (those send reporter_update to the reporter above).
        notifySupport("manager_reporter_reply", ticketId);
      }

      // Upload any pending attachments under the new message (message_id when we
      // have it, else null). A failed upload never blocks the reply.
      const messageId = created?.id || null;
      let attachFailures = 0;
      for (const file of pendingFiles) {
        try {
          await uploadTicketAttachment({ ticketId, messageId, file });
        } catch {
          attachFailures += 1;
        }
      }
      replyPickerRef.current?.clear?.();
      setReply("");
      if (attachFailures > 0) {
        toast({
          title: "Some attachments didn't upload",
          description: `${attachFailures} file${attachFailures === 1 ? "" : "s"} couldn't be attached, but your reply was sent.`,
          variant: "destructive",
        });
      }
      await refresh();
    } catch (err) {
      toast({
        title: "Couldn't send your reply",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setPostingReply(false);
    }
  };

  const handleNote = async (e) => {
    e.preventDefault();
    const body = note.trim();
    if (!body) return;
    setPostingNote(true);
    try {
      await postStaffMessage({ ticketId, user, body, isInternal: true });
      setNote("");
      await refresh();
    } catch (err) {
      toast({
        title: "Couldn't save internal note",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setPostingNote(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="w-5 h-5 mr-2 animate-spin" />
        Loading ticket…
      </div>
    );
  }

  if (error || !ticket) {
    return (
      <div className="max-w-3xl mx-auto">
        <Button variant="ghost" size="sm" className="mb-4" onClick={() => navigate("/support")}>
          <ArrowLeft className="w-4 h-4 mr-2" /> Back to Support
        </Button>
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <AlertTriangle className="w-8 h-8 text-destructive mb-3" />
            <p className="text-sm text-foreground font-medium mb-1">Couldn't load this ticket</p>
            <p className="text-sm text-muted-foreground mb-4">{error || "Ticket not found."}</p>
            <Button variant="outline" size="sm" onClick={load}>
              <RefreshCw className="w-4 h-4 mr-2" /> Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const isClosed = ticket.status === "closed" || ticket.status === "resolved";

  return (
    <div className="max-w-3xl mx-auto">
      <Button variant="ghost" size="sm" className="mb-4" onClick={() => navigate("/support")}>
        <ArrowLeft className="w-4 h-4 mr-2" /> Back to Support
      </Button>

      {/* Header */}
      <Card className="mb-4">
        <CardContent className="py-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
                <span className="font-mono">{ticket.ticket_number || "—"}</span>
                <span>·</span>
                <span>{categoryLabel(ticket.category)}</span>
              </div>
              <h2 className="text-xl font-semibold text-foreground break-words">{ticket.subject}</h2>
              <p className="text-xs text-muted-foreground mt-1">
                {ticket.reporter_name ? `${ticket.reporter_name} · ` : ""}
                Opened {formatTimestamp(ticket.created_at)}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {ticket.archived_at && (
                <Badge variant="outline" className="bg-slate-100 text-slate-600 border-slate-300">
                  <Archive className="w-3 h-3 mr-1" />Archived
                </Badge>
              )}
              <PriorityBadge priority={ticket.priority} />
              <StatusBadge
                status={ticket.status}
                label={statusLabelForViewer(ticket.status, { isAdmin, isReporter })}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Admin control bar */}
      {isAdmin && (
        <div className="mb-4">
          <AdminControlBar
            ticket={ticket}
            user={user}
            onUpdated={refresh}
            onDeleted={() => navigate("/support?tab=queue")}
            toast={toast}
          />
        </div>
      )}

      {/* The AI Developer's assessment is the engineering evidence for this ticket when one exists; the triage below it is then
          labelled as history (it was produced from the wording alone, before any code was read). Admin only. */}
      {isAdmin && <AssessmentCard assessment={assessment} />}

      {/* AI triage review — admin only. Renders the diagnosis when present, or a
          diagnosing placeholder / manual run fallback when not. */}
      {isAdmin && (
        <AiTriagePanel ticket={ticket} assessment={assessment} onRefetch={refresh} onUseReply={handleUseDraftedReply} />
      )}

      {/* Engineering thread — persistent chat with the AI Developer, linked 1:1 to this ticket. Admin only. */}
      {isAdmin && <EngineeringThreadPanel ticketId={ticketId} />}

      {/* Thread */}
      <Card>
        <CardContent className="py-5">
          {/* Attachments on the opening ticket (not tied to a later message). */}
          {openingAttachments.length > 0 && (
            <div className="mb-4 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
              <p className="text-xs font-medium text-muted-foreground mb-1.5">Attached to this ticket</p>
              <AttachmentList attachments={openingAttachments} />
            </div>
          )}

          <div className="flex flex-col gap-4">
            {messages.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No messages yet.</p>
            ) : (
              messages.map((m) => renderMessage(m, attachmentsByMessage[m.id]))
            )}
          </div>

          {/* Inputs */}
          <div className="mt-6 border-t border-border pt-4 space-y-5">
            <form onSubmit={handleReply} onPaste={(e) => replyPickerRef.current?.handlePaste(e)}>
              {isAdmin && (
                <Label className="text-xs text-muted-foreground mb-1.5 block">Reply to reporter</Label>
              )}
              <Textarea
                ref={replyRef}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder={
                  isAdmin
                    ? "Write a reply the reporter will see…"
                    : isClosed
                    ? "This ticket is closed — replying will re-open the conversation."
                    : "Write a reply…"
                }
                rows={3}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") handleReply(e);
                }}
              />
              <div className="mt-1.5">
                <ComposeToolbar
                  textareaRef={replyRef}
                  value={reply}
                  onChange={setReply}
                  disabled={postingReply}
                />
              </div>
              <div className="mt-2">
                <AttachmentPicker
                  ref={replyPickerRef}
                  disabled={postingReply}
                  onFilesChange={setReplyAttachCount}
                  onReject={(msg) => toast({ title: "Attachment skipped", description: msg, variant: "destructive" })}
                />
              </div>
              <div className="flex justify-end mt-3">
                <Button type="submit" disabled={postingReply || (!reply.trim() && replyAttachCount === 0)}>
                  {postingReply ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
                  Send Reply
                </Button>
              </div>
            </form>

            {isAdmin && (
              <form onSubmit={handleNote} className="rounded-lg border border-amber-200 bg-amber-50/50 p-3">
                <Label className="text-xs font-medium text-amber-800 mb-1.5 flex items-center gap-1.5">
                  <StickyNote className="w-3.5 h-3.5" /> Internal note (staff only — reporter can't see this)
                </Label>
                <Textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Add a private note for the support team…"
                  rows={2}
                  className="bg-white"
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") handleNote(e);
                  }}
                />
                <div className="flex justify-end mt-2">
                  <Button
                    type="submit"
                    variant="outline"
                    className="border-amber-300 text-amber-900 hover:bg-amber-100"
                    disabled={postingNote || !note.trim()}
                  >
                    {postingNote ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <StickyNote className="w-4 h-4 mr-2" />}
                    Add Internal Note
                  </Button>
                </div>
              </form>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
