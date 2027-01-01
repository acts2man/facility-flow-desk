import React, { useEffect, useRef, useState } from "react";
import { Sparkles, Send, Loader2, Bot, User as UserIcon, X, MessageCircleQuestion, Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import MarkdownView from "@/components/teamhub/MarkdownView";
import { useAssistant } from "./AssistantContext";
import { BUBBLE } from "@/lib/assistantPresence";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMyOpenQuestion } from "@/hooks/useMyOpenQuestion";
import { answerOpenQuestion } from "@/lib/aiDeveloperQuestionApi";
import { promptHeadline, questionThread, validateAnswer } from "@/lib/aiDeveloperQuestion";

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

function ProposalCard({ message, index }) {
  const { confirmProposal, cancelProposal } = useAssistant();
  const p = message.proposal;
  const st = message.status;
  return (
    <div className="rounded-xl border border-primary/40 bg-background p-3 text-sm space-y-2 max-w-[92%]">
      <p className="font-semibold">{p.heading}</p>
      <ul className="space-y-0.5">
        {p.lines.map((l, i) => <li key={i} className="break-words">{l}</li>)}
      </ul>
      {st === "done" && <p className="text-xs text-green-700">Saved.</p>}
      {st === "cancelled" && <p className="text-xs text-muted-foreground">Cancelled. Nothing was saved.</p>}
      {(st === "pending" || st === "working") && (
        <div className="flex gap-2">
          <Button size="sm" disabled={st === "working"} onClick={() => confirmProposal(index)}>
            {st === "working" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : null}Confirm
          </Button>
          <Button size="sm" variant="outline" disabled={st === "working"} onClick={() => cancelProposal(index)}>Cancel</Button>
        </div>
      )}
    </div>
  );
}

function MessageRow({ message, index }) {
  if (message.chip) return <SystemChip message={message} />;
  if (message.proposal) return <ProposalCard message={message} index={index} />;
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


// The AI Developer asked this person something and is waiting. Answering writes
// an ordinary ticket reply, which is what resumes the engineering work
// (trg_ai_dev_reporter_reply_resumes_work, migration 20261202100000) - there is
// no second write path.
function OpenQuestionCard({ question, otherCount, onAnswered }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [showProblem, setShowProblem] = useState(false);

  const check = validateAnswer(text);

  const send = async () => {
    if (!check.ok) {
      setShowProblem(true);
      return;
    }
    setSending(true);
    try {
      await answerOpenQuestion({ ticketId: question.ticketId, user, text });
      setText("");
      setShowProblem(false);
      toast({
        title: "Answer sent",
        description: "The AI developer picks this up and carries on from here.",
      });
      onAnswered?.();
    } catch (err) {
      toast({
        title: "Couldn't send that",
        description: err?.message || "Please try again, or reply on the ticket itself.",
        variant: "destructive",
      });
    } finally {
      setSending(false);
    }
  };

  const [turn] = questionThread(question);

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <MessageCircleQuestion className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-amber-900">{promptHeadline(question)}</p>
          <p className="text-xs text-amber-800">
            It is waiting on your answer before it can carry on.
            {otherCount > 0 && ` ${otherCount} more ${otherCount === 1 ? "ticket" : "tickets"} also waiting.`}
          </p>
        </div>
      </div>

      <div className="text-sm text-amber-950 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
        <MarkdownView>{turn.content}</MarkdownView>
      </div>

      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
        placeholder="Answer in your own words…"
        rows={3}
        disabled={sending}
        className="bg-background"
      />
      {showProblem && check.problem && <p className="text-xs text-destructive">{check.problem}</p>}

      <div className="flex items-center justify-between gap-2">
        <a
          href={`/support/${question.ticketId}`}
          target="_blank"
          rel="noreferrer"
          className="text-xs underline text-amber-900 hover:opacity-80"
        >
          Open the ticket instead
        </a>
        <Button size="sm" onClick={send} disabled={sending}>
          {sending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
          Send answer
        </Button>
      </div>
    </div>
  );
}

export default function DockedAssistant() {
  const { messages, presence, isOpen, isSending, close, open, dismiss, sendMessage } = useAssistant();
  const { question, otherCount, refetch } = useMyOpenQuestion();
  const [input, setInput] = useState("");
  const bottomRef = useRef(null);
  const isMobile = useIsMobile();

  useEffect(() => {
    if (isOpen) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending, isOpen]);

  const submit = () => {
    const text = input.trim();
    if (!text || isSending) return;
    setInput("");
    sendMessage(text);
  };

  const SpeechRec = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
  const [listening, setListening] = useState(false);
  const startMic = () => {
    if (!SpeechRec || listening) return;
    const r = new SpeechRec();
    r.lang = "en-US";
    r.interimResults = false;
    r.onresult = (ev) => {
      const t = Array.from(ev.results).map((x) => x[0].transcript).join(" ");
      setInput((prev) => (prev ? prev + " " : "") + t);
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    setListening(true);
    r.start();
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  // Phones: no floating pill or edge tab (they covered the tab bar and the
  // right edge of every card). The top bar's Ask AI button opens it, and the
  // open panel fills the screen.
  if (isMobile && !isOpen) return null;

  // First visit → a floating invitation at the bottom right. Its X sends the
  // assistant to the edge tab for good; it never re-invites itself.
  if (presence === BUBBLE) {
    return (
      <div className="fixed bottom-4 right-4 z-[60] flex items-center gap-1 rounded-full bg-background border border-border shadow-lg pl-1 pr-1 py-1">
        <button
          type="button"
          onClick={open}
          aria-label="Open help assistant"
          className="flex items-center gap-2 rounded-full bg-primary text-primary-foreground pl-3 pr-4 py-2 hover:opacity-95"
        >
          {question ? (
            <MessageCircleQuestion className="w-4 h-4 shrink-0" />
          ) : (
            <Sparkles className="w-4 h-4 shrink-0" />
          )}
          <span className="text-sm font-medium whitespace-nowrap">
            {question ? "The AI developer has a question" : "Have a question?"}
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon"
          onClick={dismiss}
          title="Hide"
          aria-label="Hide help assistant"
          className="h-7 w-7 rounded-full shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </Button>
      </div>
    );
  }

  // Dismissed or closed → thin vertical tab pinned to the right edge.
  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={open}
        aria-label="Open help assistant"
        data-ask-ai-tab=""
        className="fixed right-0 top-1/2 -translate-y-1/2 z-[60] flex flex-col items-center gap-1.5 rounded-l-lg bg-primary text-primary-foreground px-2 py-3 shadow-lg hover:opacity-95"
      >
        {question ? (
          <span className="relative">
            <MessageCircleQuestion className="w-4 h-4" />
            <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-400 ring-2 ring-primary" />
          </span>
        ) : (
          <Sparkles className="w-4 h-4" />
        )}
        <span className="text-[11px] font-medium [writing-mode:vertical-rl] rotate-180 tracking-wide">
          {question ? "1 question" : "Ask AI"}
        </span>
      </button>
    );
  }

  // Open → a hovering panel anchored bottom right, not a full-height drawer,
  // so it covers as little of the screen as possible while you work.
  return (
    <div className="fixed z-[60] inset-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:pt-0 sm:pb-0 sm:inset-auto sm:bottom-4 sm:right-4 sm:w-[400px] sm:h-[min(600px,calc(100vh-2rem))] max-w-full bg-background border border-border sm:rounded-xl shadow-2xl flex flex-col overflow-hidden">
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
          <Button
            variant="ghost"
            size="icon"
            onClick={close}
            title="Close (stays on the right edge)"
            aria-label="Close assistant"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Thread */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {question && (
          <OpenQuestionCard question={question} otherCount={otherCount} onAnswered={refetch} />
        )}
        {messages.map((m, i) => (
          <MessageRow key={i} message={m} index={i} />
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
          {SpeechRec && (
            <Button type="button" variant={listening ? "default" : "outline"} onClick={startMic} className="shrink-0" aria-label="Speak your request" title="Speak your request">
              <Mic className="w-4 h-4" />
            </Button>
          )}
          <Button onClick={submit} disabled={isSending || !input.trim()} className="shrink-0">
            {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span className="sr-only">Send</span>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          AI can make mistakes. It can add events to your calendar, but only after you press Confirm. For account-specific issues, open a ticket.
        </p>
      </div>
    </div>
  );
}
