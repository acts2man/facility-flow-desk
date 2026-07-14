import React, { useEffect, useState, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Loader2, ArrowLeft, AlertTriangle, RefreshCw, Send, Bot, User as UserIcon, Headset,
} from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge, PriorityBadge } from "./TicketBadges";
import { categoryLabel, formatPacific } from "./supportConstants";
import { fetchTicket, fetchTicketMessages, postReply } from "./supportApi";

// Author-kind → bubble styling + icon. status_change / system rows are handled
// separately as centered system lines.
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
        {formatPacific(message.created_at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", year: undefined })}
      </span>
    </div>
  );
}

function MessageBubble({ message }) {
  const kind = message.author_kind === "system" ? "system" : message.author_kind;
  const style = AUTHOR_STYLES[kind] || AUTHOR_STYLES.staff;
  const Icon = style.icon;
  const isUser = kind === "user";
  return (
    <div className={`flex flex-col ${style.align} gap-1`}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-1">
        {!isUser && <Icon className="w-3.5 h-3.5" />}
        <span>{message.author_name || style.label}</span>
        {isUser && <Icon className="w-3.5 h-3.5" />}
      </div>
      <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap break-words ${style.bubble}`}>
        {message.body}
      </div>
      <span className="text-[11px] text-muted-foreground px-1">
        {formatPacific(message.created_at)}
      </span>
    </div>
  );
}

export default function TicketDetail() {
  const { ticketId } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();

  const [ticket, setTicket] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reply, setReply] = useState("");
  const [posting, setPosting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [t, msgs] = await Promise.all([
        fetchTicket(ticketId),
        fetchTicketMessages(ticketId),
      ]);
      setTicket(t);
      setMessages(msgs);
    } catch (err) {
      setError(err?.message || "Failed to load this ticket.");
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  useEffect(() => {
    load();
  }, [load]);

  const refreshThread = useCallback(async () => {
    try {
      const msgs = await fetchTicketMessages(ticketId);
      setMessages(msgs);
    } catch {
      /* keep existing thread on refresh failure */
    }
  }, [ticketId]);

  const handleReply = async (e) => {
    e.preventDefault();
    const body = reply.trim();
    if (!body) return;
    setPosting(true);
    try {
      await postReply({ ticketId, user, body });
      setReply("");
      await refreshThread();
    } catch (err) {
      toast({
        title: "Couldn't send your reply",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setPosting(false);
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
                Opened {formatPacific(ticket.created_at)}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <PriorityBadge priority={ticket.priority} />
              <StatusBadge status={ticket.status} />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Thread */}
      <Card>
        <CardContent className="py-5">
          <div className="flex flex-col gap-4">
            {messages.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No messages yet.</p>
            ) : (
              messages.map((m) =>
                SYSTEM_KINDS.has(m.kind) ? (
                  <SystemLine key={m.id} message={m} />
                ) : (
                  <MessageBubble key={m.id} message={m} />
                )
              )
            )}
          </div>

          {/* Reply box */}
          <form onSubmit={handleReply} className="mt-6 border-t border-border pt-4">
            <Textarea
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              placeholder={isClosed ? "This ticket is closed — replying will re-open the conversation." : "Write a reply…"}
              rows={3}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") handleReply(e);
              }}
            />
            <div className="flex justify-end mt-3">
              <Button type="submit" disabled={posting || !reply.trim()}>
                {posting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
                Send Reply
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
