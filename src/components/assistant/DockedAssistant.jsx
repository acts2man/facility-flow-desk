import React, { useEffect, useRef, useState } from "react";
import { Sparkles, Send, Loader2, Bot, User as UserIcon, X, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import MarkdownView from "@/components/teamhub/MarkdownView";
import { useAssistant } from "./AssistantContext";

function TypingIndicator() {
  return (
    <div className="flex items-center gap-1 py-1">
      <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: "0ms" }} />
      <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: "150ms" }} />
      <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: "300ms" }} />
    </div>
  );
}

// Subtle centered system line for co-navigation events.
function SystemChip({ message }) {
  return (
    <div className="flex justify-center my-1">
      <span className="text-xs text-muted-foreground bg-muted/60 rounded-full px-3 py-1 max-w-full truncate">
        {message.content}
      </span>
    </div>
  );
}

function MessageRow({ message }) {
  if (message.chip) return <SystemChip message={message} />;
  const isUser = message.role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div className={`flex flex-col gap-1 max-w-[88%] ${isUser ? "items-end" : "items-start"}`}>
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

export default function DockedAssistant() {
  const { messages, isOpen, isSending, close, open, sendMessage } = useAssistant();
  const [input, setInput] = useState("");
  const bottomRef = useRef(null);

  useEffect(() => {
    if (isOpen) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending, isOpen]);

  const submit = () => {
    const text = input.trim();
    if (!text || isSending) return;
    setInput("");
    sendMessage(text);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  // Collapsed → thin vertical tab pinned to the right edge that reopens.
  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={open}
        aria-label="Open help assistant"
        className="fixed right-0 top-1/2 -translate-y-1/2 z-[60] flex flex-col items-center gap-1.5 rounded-l-lg bg-primary text-primary-foreground px-2 py-3 shadow-lg hover:opacity-95"
      >
        <Sparkles className="w-4 h-4" />
        <span className="text-[11px] font-medium [writing-mode:vertical-rl] rotate-180 tracking-wide">
          Ask AI
        </span>
      </button>
    );
  }

  return (
    <div className="fixed right-0 top-0 bottom-0 z-[60] w-full sm:w-[400px] max-w-full bg-background border-l border-border shadow-2xl flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-5 h-5 text-primary shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground leading-tight">Ask AI</p>
            <p className="text-xs text-muted-foreground leading-tight truncate">
              CRM help &amp; co-navigation
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button variant="ghost" size="icon" onClick={close} title="Collapse" aria-label="Collapse assistant">
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={close} title="Close" aria-label="Close assistant">
            <X className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Thread */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.map((m, i) => (
          <MessageRow key={i} message={m} />
        ))}
        {isSending && (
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
      <div className="border-t border-border p-3 space-y-2 shrink-0">
        <div className="flex items-end gap-2">
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask a question… (Enter to send, Shift+Enter for a new line)"
            rows={2}
            className="resize-none"
            disabled={isSending}
          />
          <Button onClick={submit} disabled={isSending || !input.trim()} className="shrink-0">
            {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span className="sr-only">Send</span>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          AI can make mistakes and can't see your live data yet. For account-specific issues, open a ticket.
        </p>
      </div>
    </div>
  );
}
