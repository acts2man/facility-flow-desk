import React, { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { nextReviewDate, stageLabel, weekdayLabel } from "@/lib/legalCases";
import { logUpdate } from "@/lib/legalCasesData";

export function invalidateLawsuitQueries(qc, caseId) {
  qc.invalidateQueries({ queryKey: ["lawsuits"] });
  qc.invalidateQueries({ queryKey: ["review-due-items"] });
  qc.invalidateQueries({ queryKey: ["tasks"] });
  if (caseId) qc.invalidateQueries({ queryKey: ["lawsuit", caseId] });
}

/**
 * Log update — note (required), update date (default today), next review
 * (default: next review day on the case's cadence, overridable). Saving writes
 * one legal_case_update row, mirrors a short comment onto the case's review
 * task and moves THAT task's due date. It never creates a task.
 *
 * @param {{ legalCase: {id, nickname, stage, review_every_days, review_weekday} }} props
 */
export default function LogUpdateDialog({ open, onOpenChange, legalCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const defaultNext = legalCase
    ? nextReviewDate(today, legalCase.review_every_days ?? 7, legalCase.review_weekday ?? null)
    : "";
  const [note, setNote] = useState("");
  const [updateDate, setUpdateDate] = useState(today);
  const [nextDate, setNextDate] = useState(defaultNext);

  useEffect(() => {
    if (open) {
      setNote("");
      setUpdateDate(todayLA());
      setNextDate(defaultNext);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, legalCase?.id]);

  const save = useMutation({
    mutationFn: () => logUpdate({ caseId: legalCase.id, note: note.trim(), updateDate, nextReviewDate: nextDate }),
    onSuccess: () => {
      invalidateLawsuitQueries(qc, legalCase.id);
      toast({ title: "Update logged", description: `Next review ${nextDate}.` });
      onOpenChange(false);
    },
    onError: (e) => toast({ title: "Could not log the update", description: e.message, variant: "destructive" }),
  });

  if (!legalCase) return null;
  const cadence = legalCase.review_weekday
    ? `every ${legalCase.review_every_days ?? 7} days, on ${weekdayLabel(legalCase.review_weekday)}`
    : `every ${legalCase.review_every_days ?? 7} days`;
  const valid = note.trim() && updateDate && nextDate && nextDate >= today;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Log update — {legalCase.nickname}</DialogTitle>
          <DialogDescription>
            Recorded under the current stage: {stageLabel(legalCase.stage)}. Review cadence: {cadence}.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="lu-note">Update *</Label>
            <Textarea id="lu-note" rows={5} value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="What changed, what's next, who's waiting on whom." />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="lu-date">Update date</Label>
              <Input id="lu-date" type="date" value={updateDate} onChange={(e) => setUpdateDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lu-next">Next review</Label>
              <Input id="lu-next" type="date" min={today} value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
            </div>
          </div>
          {nextDate && nextDate < today && (
            <p className="text-xs text-red-600">The next review date cannot be in the past.</p>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save update"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
