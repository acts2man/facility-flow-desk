import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Camera, FileText, Image as ImageIcon, Loader2, Plus, Send, Smile, X } from "lucide-react";
import VoiceToTextButton from "@/components/communications/VoiceToTextButton";
import { MentionList, PendingFiles } from "@/components/communications/chat/ChatExtras";
import { applyMention, enterSends, mentionMatches, mentionQuery } from "@/lib/chatV1";
import { EMOJIS, filesFrom } from "@/lib/chatTeams";

// Half-typed text per chat, kept only in memory so switching chats does not lose it and nothing is stored on the device.
const drafts = new Map();

/** The message bar: "+" (photos, camera, files), a box that grows, emoji, voice typing, paste or drop a picture, @mention. */
export default function ChatComposer({ threadId, people, compact, disabled, disabledReason, replyTo, onCancelReply, onSend, files, setFiles }) {
  const [text, setText] = useState(drafts.get(threadId) || "");
  const [tray, setTray] = useState(null); // "add" | "emoji" | null
  const [sending, setSending] = useState(false);
  const box = useRef(null);
  const photo = useRef(null);
  const camera = useRef(null);
  const file = useRef(null);

  useEffect(() => { drafts.set(threadId, text); }, [threadId, text]);
  useEffect(() => { if (replyTo) box.current?.focus(); }, [replyTo]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text]);

  const add = (list) => { if (list.length) setFiles((f) => [...f, ...list].slice(0, 10)); setTray(null); };
  const insert = (s) => {
    const el = box.current;
    const at = el?.selectionStart ?? text.length;
    setText(text.slice(0, at) + s + text.slice(el?.selectionEnd ?? at));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + s.length, at + s.length); });
  };
  const canSend = !disabled && !sending && (text.trim() || files.length > 0);
  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      if (await onSend(text.trim(), files)) { setText(""); setFiles([]); setTray(null); }
    } finally {
      setSending(false);
      requestAnimationFrame(() => box.current?.focus());
    }
  };
  const pick = (ref) => (
    <input ref={ref} type="file" multiple className="hidden" accept={ref === file ? undefined : "image/*,video/*"}
      capture={ref === camera ? "environment" : undefined} data-testid={ref === file ? "chat-file-input" : undefined}
      onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
  );
  const round = "h-11 w-11 shrink-0 inline-flex items-center justify-center rounded-full hover:bg-muted text-foreground/80 disabled:opacity-40";
  return (
    <div className="border-t border-border bg-card px-2 pt-2" style={{ paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom))" }}>
      {replyTo && (
        <div className="flex items-start gap-2 mb-2 rounded-md bg-muted px-3 py-2 border-l-4 border-[#5b5fc7]">
          <div className="min-w-0 flex-1 text-sm">
            <div className="font-semibold truncate">Reply to {replyTo.name}</div>
            <div className="text-muted-foreground truncate">{replyTo.text}</div>
          </div>
          <button type="button" aria-label="Cancel reply" onClick={onCancelReply} className="p-1"><X className="w-4 h-4" /></button>
        </div>
      )}
      <MentionList matches={mentionMatches(mentionQuery(text), people)} onPick={(m) => { setText(applyMention(text, m.name)); box.current?.focus(); }} />
      <PendingFiles files={files} onRemove={(i) => setFiles((f) => f.filter((_, j) => j !== i))} />
      {tray === "emoji" && (
        <div className="grid grid-cols-8 gap-1 mb-2 p-1" role="group" aria-label="Emoji">
          {EMOJIS.map((e) => <button key={e} type="button" onClick={() => insert(e)} className="h-10 text-2xl rounded hover:bg-muted">{e}</button>)}
        </div>
      )}
      <div className="flex flex-wrap justify-end items-end gap-1">
        <button type="button" aria-label="Add photo or file" aria-expanded={tray === "add"} disabled={disabled}
          onClick={() => setTray(tray === "add" ? null : "add")} className={round}>
          <Plus className={`w-6 h-6 transition-transform ${tray === "add" ? "rotate-45" : ""}`} />
        </button>
        <div className="flex-1 min-w-[9rem] flex items-end rounded-3xl border border-border bg-background focus-within:border-[#5b5fc7]">
          <textarea ref={box} rows={1} value={text} disabled={disabled} aria-label="Type a message" maxLength={4000}
            placeholder={disabled ? disabledReason : "Type a message"}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => setTray(null)}
            onPaste={(e) => { const f = filesFrom(e.clipboardData); if (f.length) { e.preventDefault(); add(f); } }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !compact && enterSends() && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
            className="flex-1 min-w-0 resize-none bg-transparent outline-none px-4 py-2.5 text-base leading-6" style={{ fontSize: 16 }} />
          <button type="button" aria-label="Emoji" disabled={disabled} onClick={() => setTray(tray === "emoji" ? null : "emoji")} className={round}>
            <Smile className="w-5 h-5" />
          </button>
        </div>
        {canSend || sending ? (
          <button type="button" aria-label="Send" onClick={send} disabled={!canSend}
            className="h-11 w-11 shrink-0 inline-flex items-center justify-center rounded-full bg-[#5b5fc7] text-white disabled:opacity-60">
            {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
          </button>
        ) : (
          <>
            {compact && <button type="button" aria-label="Take a photo" disabled={disabled} onClick={() => camera.current?.click()} className={round}><Camera className="w-5 h-5" /></button>}
            <span className="h-11 min-w-9 inline-flex items-center justify-center"><VoiceToTextButton isDisabled={disabled} title="Speak instead of typing" onTranscript={(t) => setText((v) => (v ? `${v} ${t}` : t))} /></span>
          </>
        )}
      </div>
      {tray === "add" && (
        <div className="grid grid-cols-3 gap-2 pt-3 pb-1 max-w-md">
          {[["Photos", ImageIcon, photo], ["Camera", Camera, camera], ["Files", FileText, file]].map(([label, Icon, ref]) => (
            <button key={label} type="button" onClick={() => ref.current?.click()} className="flex flex-col items-center gap-1 rounded-xl bg-muted py-3 text-sm">
              <Icon className="w-6 h-6" /> {label}
            </button>
          ))}
        </div>
      )}
      {pick(photo)}{pick(camera)}{pick(file)}
    </div>
  );
}
