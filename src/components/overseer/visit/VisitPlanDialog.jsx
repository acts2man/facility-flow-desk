import React from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { visitPlan, durationLabel } from "@/lib/visitLogic";

/**
 * The visit plan (owner decision 2026-12-18): one pop-up before the clock starts that shows how a good visit uses her allowed time, instead of
 * five "Next step" screens. The minutes are a guide only. With onStart it is the opening pop-up ("Start my visit" begins the visit); without it
 * it is the "Visit plan" reminder during the visit (Close only).
 * Props: open, onClose(), onStart?(), allowed (minutes or null), homeName, busy
 */
export default function VisitPlanDialog({ open, onClose, onStart, allowed = null, homeName = "", busy = false }) {
  const parts = visitPlan(allowed);
  const total = durationLabel(allowed);
  return (
    <Dialog open={!!open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-testid="visit-plan" aria-label="Visit plan" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Your visit plan{homeName ? `: ${homeName}` : ""}</DialogTitle>
          <DialogDescription data-testid="visit-plan-total">
            {total
              ? `You have ${total} from your arrival photo to your departure photo. Here is how a strong visit uses that time.`
              : "Your time runs from your arrival photo to your departure photo. Here is how a strong visit uses it."}
          </DialogDescription>
        </DialogHeader>
        <ol className="space-y-3">
          {parts.map((p, i) => (
            <li key={p.key} data-testid={`plan-part-${i + 1}`} className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-900 text-sm font-semibold text-white">{i + 1}</span>
              <div>
                <div className="font-semibold">{p.label}{p.minutes != null ? <span className="font-normal text-muted-foreground"> · about {p.minutes} min</span> : null}</div>
                <p className="text-sm">{p.text}</p>
              </div>
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">The minutes are a guide. Nothing stops you if one part runs long. You move through the visit at your own pace.</p>
        {onStart ? (
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="button" className="h-12 text-base" data-testid="plan-start" onClick={onStart} disabled={busy}>
              {busy ? "Starting..." : "Start my visit"}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={onClose} disabled={busy}>Not yet</Button>
          </div>
        ) : (
          <Button type="button" className="min-h-11" data-testid="plan-close" onClick={onClose}>Close</Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
