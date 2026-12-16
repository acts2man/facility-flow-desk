import React from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

/** The short hints popup that opens at the start of each step (text from visit_steps_get). "Got it" closes it; "Show tip" on the step reopens it. */
export default function StepHintDialog({ open, onClose, stepNo, stepCount, title, text, guideMinutes }) {
  return (
    <Dialog open={!!open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-testid="hint" aria-label="Step tips">
        <DialogHeader>
          <DialogTitle>Step {stepNo} of {stepCount}: {title}</DialogTitle>
          <DialogDescription>{guideMinutes ? `Guide: about ${guideMinutes} minutes. It is a guide, not a limit.` : "A guide, not a limit."}</DialogDescription>
        </DialogHeader>
        <p className="text-sm">{text}</p>
        <Button type="button" className="min-h-11" onClick={onClose}>Got it</Button>
      </DialogContent>
    </Dialog>
  );
}
