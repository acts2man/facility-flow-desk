import React, { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { nextReviewDate, stageLabel, weekdayLabel } from "@/lib/licensingItems";
import { logUpdate } from "@/lib/licensingItemsData";

export function invalidateLicensingQueries(qc, itemId) {
  qc.invalidateQueries({ queryKey: ["licensing"] });
  qc.invalidateQueries({ queryKey: ["review-due-items"] });
  qc.invalidateQueries({ queryKey: ["tasks"] });
  if (itemId) qc.invalidateQueries({ queryKey: ["licensing-item", itemId] });
}

/**
 * Log update — note (required), update date (default today), next review
 * (default: next review day on the item's cadence, overridable). Saving writes
 * one licensing_update row, mirrors a short comment onto the item's review task
 * and moves THAT task's due date for every executive. It never creates a task.
 *
 * @param {{ item: {id, nickname, stage, review_every_days, review_weekday} }} props
 */
export default function LogUpdateDialog({ open, onOpenChange, item }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const defaultNext = item
    ? nextReviewDate(today, item.review_every_days ?? 7, item.review_weekday ?? null)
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
  }, [open, item?.id]);

  const save = useMutation({
    mutationFn: () => logUpdate({ itemId: item.id, note: note.trim(), updateDate, nextReviewDate: nextDate }),
    onSuccess: () => {
      invalidateLicensingQueries(qc, item.id);
      toast({ title: "Update logged", description: `Next review ${nextDate}.` });
      onOpenChange(false);
    },
    onError: (e) => toast({ title: "Could not log the update", description: e.message, variant: "destructive" }),
  });

  if (!item) return null;
  const cadence = item.review_weekday
    ? `every ${item.review_every_days ?? 7} days, on ${weekdayLabel(item.review_weekday)}`
    : `every ${item.review_every_days ?? 7} days`;
  const valid = note.trim() && updateDate && nextDate && nextDate >= today;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Log update — {item.nickname}</DialogTitle>
          <DialogDescription>
            Recorded under the current stage: {stageLabel(item.stage)}. Review cadence: {cadence}.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="plu-note">Update *</Label>
            <Textarea id="plu-note" rows={5} value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="What changed, what's next, who's waiting on whom." />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="plu-date">Update date</Label>
              <Input id="plu-date" type="date" value={updateDate} onChange={(e) => setUpdateDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="plu-next">Next review</Label>
              <Input id="plu-next" type="date" min={today} value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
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
