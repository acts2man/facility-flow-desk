import React, { useState, useEffect } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { CalendarOff, AlertTriangle } from "lucide-react";
import { unavailabilityConflictMessage } from "@/lib/unavailabilityConflicts";

// Blocking confirmation shown before a shift is booked over a day the caregiver
// told us they're unavailable AND the office acknowledged. Warn-and-override
// (NOT a hard block): a typed reason is required, then the caller stamps
// "UNAVAILABLE OVERRIDE: <reason>" onto the assignment note.
//
// Behaviour is exactly as built in PR #537 — only the wording changed.
//
// Controlled by the parent via a `request` object:
//   { mode: 'single', name, block }            — one caregiver/one day
//   { mode: 'bulk',  conflicts: [{name,dateLabel,reason}] } — many (paste/copy)
// The parent supplies onConfirm(reason) and onCancel(); both close the dialog.
export default function UnavailabilityOverrideDialog({ request, onConfirm, onCancel }) {
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  useEffect(() => { setReason(""); setTouched(false); }, [request]);

  if (!request) return null;
  const bulk = request.mode === "bulk";
  const conflicts = bulk ? (request.conflicts || []) : [];
  const canConfirm = reason.trim().length > 0;

  const confirm = () => {
    if (!canConfirm) { setTouched(true); return; }
    onConfirm(reason.trim());
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarOff className="w-5 h-5 text-amber-600" />
            Marked unavailable
          </DialogTitle>
          <DialogDescription>
            {bulk
              ? `${conflicts.length} shift${conflicts.length === 1 ? "" : "s"} would be scheduled on days we acknowledged as unavailable. Scheduling anyway requires a reason.`
              : unavailabilityConflictMessage(request.name, request.block)}
          </DialogDescription>
        </DialogHeader>

        {bulk && (
          <div className="max-h-52 overflow-y-auto rounded-md border border-amber-200 dark:border-amber-900 divide-y divide-amber-100 dark:divide-amber-950">
            {conflicts.map((c, i) => (
              <div key={i} className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs">
                <span className="font-medium">{c.name}</span>
                <span className="text-muted-foreground text-right">
                  {c.dateLabel}{c.reason ? ` · ${c.reason}` : ""}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="space-y-1.5">
          <Label className="text-xs">Override reason (required)</Label>
          <Textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Coverage emergency — no other caregiver available"
            autoFocus
          />
          {touched && !canConfirm && (
            <p className="text-xs text-red-600 flex items-center gap-1"><AlertTriangle className="w-3 h-3" />A reason is required to override.</p>
          )}
          <p className="text-[11px] text-muted-foreground">Saved on the shift as “UNAVAILABLE OVERRIDE: …”.</p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button className="bg-amber-600 hover:bg-amber-700 text-white" onClick={confirm} disabled={!canConfirm}>
            Schedule anyway
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
