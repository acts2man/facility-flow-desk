import React, { useState } from "react";
import { formatPlainDate } from "@/lib/dateLA";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { CheckCircle2, Clock, UserPlus } from "lucide-react";
import { NOTE_TYPE_CONFIG } from "./noteTypeConfig";

/**
 * Follow-up completion modal. Shows the original note in context, an optional
 * reply, and the action buttons (Cancel / Reassign / Snooze / Mark complete).
 * Reassign and Snooze defer to the parent (which opens the respective modals).
 */
export default function FollowUpCompletionModal({ open, onOpenChange, note, followUp, onComplete, onSnooze, onReassign, busy }) {
  const [reply, setReply] = useState("");
  const cfg = note ? (NOTE_TYPE_CONFIG[note.note_type] || NOTE_TYPE_CONFIG.care) : NOTE_TYPE_CONFIG.care;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Complete follow-up</DialogTitle></DialogHeader>

        {/* Original note context */}
        {note && (
          <div className="rounded-md border bg-muted/40 p-3">
            <div className="flex items-center gap-2 mb-1">
              <span className={`text-xs px-2 py-0.5 rounded-full border ${cfg.color}`}>{cfg.label}</span>
              {followUp?.due_date && (
                <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Due {formatPlainDate(followUp.due_date, "MMM d, yyyy")}
                </span>
              )}
            </div>
            <p className="text-sm text-foreground whitespace-pre-wrap line-clamp-4">{note.body}</p>
          </div>
        )}

        <div className="space-y-1.5 mt-1">
          <Label className="text-xs">Reply (optional)</Label>
          <Textarea
            value={reply}
            onChange={e => setReply(e.target.value)}
            placeholder="Add a closing note — what happened, what was resolved…"
            className="min-h-[80px]"
          />
          <p className="text-xs text-muted-foreground">Reply will be visible in the note thread.</p>
        </div>

        <DialogFooter className="flex-wrap gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="outline" onClick={onReassign} disabled={busy}>
            <UserPlus className="w-3.5 h-3.5 mr-1.5" /> Reassign
          </Button>
          <Button variant="outline" onClick={onSnooze} disabled={busy}>
            <Clock className="w-3.5 h-3.5 mr-1.5" /> Snooze
          </Button>
          <Button onClick={() => onComplete(reply)} disabled={busy}>
            <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" /> {busy ? "Saving…" : "Mark complete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
