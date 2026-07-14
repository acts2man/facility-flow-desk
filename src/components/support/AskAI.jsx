import React, { useEffect, useRef, useState } from "react";
import { Sparkles, Send, Loader2, Bot, User as UserIcon, Ticket } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import MarkdownView from "@/components/teamhub/MarkdownView";

// Display-only welcome. Marked with `welcome: true` so it is rendered in the
// thread but NEVER sent to the stateless edge function (which expects only the
// real user/assistant turns).
const WELCOME_MESSAGE = {
  role: "assistant",
  welcome: true,
  content:
    "Hi! I'm the CRM help assistant. I can explain how the system works — billing, residents, placement, scheduling, and more — and help you troubleshoot. Ask me anything below.\n\nIf something needs action on your specific account or data, open a support ticket and a person will help.",
};

const ERROR_REPLY =
  "Sorry — I hit a snag reaching the assistant. Please try again, or open a ticket and a person will help.";

function TypingIndicator() {
  return (
    <div className="flex items-center gap-1 py-1">
      <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: "0ms" }} />
      <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: "150ms" }} />
      <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: "300ms" }} />
    </div>
  );
}

function MessageRow({ message }) {
  const isUser = message.role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div className={`flex flex-col gap-1 max-w-[85%] ${isUser ? "items-end" : "items-start"}`}>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-1">
          {isUser ? (
            <>
              <span>You</span>
              <UserIcon className="w-3.5 h-3.5" />
            </>
          ) : (
            <>
              <Bot className="w-3.5 h-3.5" />
              <span>Help Assistant</span>
            </>
          )}
        </div>
        <div
          className={
            isUser
              ? "rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap break-words bg-primary text-primary-foreground"
              : "rounded-2xl px-4 py-2.5 text-sm break-words bg-muted text-foreground border border-border"
          }
        >
          {isUser ? (
            message.content
          ) : (
            <div className="[&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
              <MarkdownView>{message.content}</MarkdownView>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AskAI({ onOpenTicket }) {
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef(null);

  // Auto-scroll to the newest message / typing indicator.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const send = async () => {
    const content = input.trim();
    if (!content || loading) return;

    const userMsg = { role: "user", content };
    const next = [...messages, userMsg];
    setMessages(next);
    setInput("");
    setLoading(true);

    // Full conversation minus the display-only welcome, reduced to the
    // { role, content } shape the stateless function expects. Ends with the
    // new user turn.
    const outgoing = next
      .filter((m) => !m.welcome)
      .map(({ role, content: c }) => ({ role, content: c }));

    try {
      const { data, error } = await supabase.functions.invoke("ai-help-assistant", {
        body: { messages: outgoing },
      });
      if (error || !data || data.success === false || !data.reply) {
        setMessages((prev) => [...prev, { role: "assistant", content: ERROR_REPLY }]);
      } else {
        setMessages((prev) => [...prev, { role: "assistant", content: data.reply }]);
      }
    } catch {
      setMessages((prev) => [...prev, { role: "assistant", content: ERROR_REPLY }]);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  return (
    <Card className="max-w-3xl">
      <CardContent className="p-0 flex flex-col" style={{ height: "min(70vh, 640px)" }}>
        {/* Header strip */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
          <Sparkles className="w-5 h-5 text-primary" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground leading-tight">Ask AI</p>
            <p className="text-xs text-muted-foreground leading-tight">
              Answers about how the CRM works and troubleshooting help
            </p>
          </div>
        </div>

        {/* Message list */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {messages.map((m, i) => (
            <MessageRow key={i} message={m} />
          ))}
          {loading && (
            <div className="flex justify-start">
              <div className="flex flex-col gap-1 items-start">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-1">
                  <Bot className="w-3.5 h-3.5" />
                  <span>Help Assistant</span>
                </div>
                <div className="rounded-2xl px-4 py-2.5 bg-muted border border-border">
                  <TypingIndicator />
                </div>
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Composer */}
        <div className="border-t border-border p-3 sm:p-4 space-y-2">
          <div className="flex items-end gap-2">
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask a question… (Enter to send, Shift+Enter for a new line)"
              rows={2}
              className="resize-none"
              disabled={loading}
            />
            <Button onClick={send} disabled={loading || !input.trim()} className="shrink-0">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span className="sr-only">Send</span>
            </Button>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              AI can make mistakes and can't see your live data yet. For account-specific issues, open a ticket.
            </p>
            {onOpenTicket && (
              <Button
                variant="outline"
                size="sm"
                onClick={onOpenTicket}
                className="shrink-0 self-start sm:self-auto"
              >
                <Ticket className="w-4 h-4 mr-2" />
                Still need help? Open a ticket
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
