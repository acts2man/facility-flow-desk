import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Stethoscope, MessageSquare, Lock } from "lucide-react";
import { base44 } from "@/api/base44Client";
import MobileBottomSheet from "@/components/mobile/MobileBottomSheet";
import { useToast } from "@/components/ui/use-toast";
import VoiceToTextButton from "@/components/mobile/VoiceToTextButton";

// Care-note composer rendered as a bottom-sheet overlay.
// Used from the resident detail header's "Care Note" primary action, and
// from the Notes tab's "Add note" button.
//
// Backed by base44.entities.CareNote (matches desktop CareNotesTab.jsx).
// Fields: resident_id, note_type ("care" | "communication" | "internal"),
//         note_text, created_by (optional).
//
// Voice-to-text appends the recognized transcript to the current note text
// using a separator. Web Speech API only — silently hidden in unsupported
// browsers.

const TYPES = [
  { key: "care",          label: "Care",          icon: Stethoscope },
  { key: "communication", label: "Communication", icon: MessageSquare },
  { key: "internal",      label: "Internal",      icon: Lock },
];

export default function CareNoteComposer({ open, onOpenChange, residentId, residentName }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [noteType, setNoteType] = useState("care");
  const [text, setText] = useState("");
  const [author, setAuthor] = useState("");
  // Interim transcript chunks come in repeatedly; we replace the live preview
  // segment until a final commit appends it to `text`.
  const liveRef = useRef("");

  const reset = () => {
    setNoteType("care");
    setText("");
    setAuthor("");
    liveRef.current = "";
  };

  const close = () => {
    reset();
    onOpenChange(false);
  };

  const create = useMutation({
    mutationFn: () => base44.entities.CareNote.create({
      resident_id: residentId,
      note_type: noteType,
      note_text: text.trim(),
      ...(author.trim() ? { created_by: author.trim() } : {}),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["care-notes", residentId] });
      toast({ title: "Note added", description: residentName ? `Saved to ${residentName}` : undefined });
      close();
    },
    onError: (err) => toast({ title: "Could not save", description: err.message, variant: "destructive" }),
  });

  const onTranscript = (chunk) => {
    // Replace the working interim suffix with the latest chunk.
    setText(prev => {
      const base = liveRef.current ? prev.slice(0, prev.length - liveRef.current.length) : prev;
      liveRef.current = chunk;
      const sep = base && !base.endsWith(" ") && !base.endsWith("\n") ? " " : "";
      return `${base}${sep}${chunk}`;
    });
  };
  const onCommit = () => {
    // Final chunk landed — bake it into `text` and reset the working buffer.
    liveRef.current = "";
  };

  const footer = (
    <>
      <button
        type="button"
        onClick={close}
        className="flex-1 min-h-[44px] rounded-md border border-border bg-card text-sm font-medium text-foreground"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={() => create.mutate()}
        disabled={!text.trim() || create.isPending}
        className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
      >
        {create.isPending ? "Saving…" : "Save note"}
      </button>
    </>
  );

  return (
    <MobileBottomSheet
      open={open}
      onOpenChange={v => (v ? null : close())}
      title="Add care note"
      subtitle={residentName ? `For ${residentName}` : null}
      footer={footer}
    >
      <div className="space-y-4">
          {/* Type segmented control */}
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Type</p>
            <div className="grid grid-cols-3 gap-2">
              {TYPES.map(t => {
                const Icon = t.icon;
                const active = noteType === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setNoteType(t.key)}
                    aria-pressed={active}
                    className={`min-h-[44px] flex items-center justify-center gap-1.5 rounded-md text-xs font-medium border transition-colors ${
                      active
                        ? "bg-primary/10 border-primary text-primary"
                        : "bg-card border-border text-foreground/80"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Note text + mic */}
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Note</p>
            <div className="flex items-start gap-2">
              <textarea
                value={text}
                onChange={e => { setText(e.target.value); liveRef.current = ""; }}
                placeholder="What happened? Tap the mic to dictate."
                className="flex-1 min-h-[140px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-y focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
              <VoiceToTextButton onTranscript={onTranscript} onCommit={onCommit} />
            </div>
          </div>

          {/* Author (optional) */}
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Your name (optional)</p>
            <input
              value={author}
              onChange={e => setAuthor(e.target.value)}
              placeholder="Author"
              className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
      </div>
    </MobileBottomSheet>
  );
}
