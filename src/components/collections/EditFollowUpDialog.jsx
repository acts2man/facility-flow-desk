import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";

/**
 * EditFollowUpDialog
 *
 * Updates next_follow_up_date on a CollectionCase. Pure case-level mutation —
 * no effort is logged for a pure follow-up reschedule.
 */
export default function EditFollowUpDialog({ open, onOpenChange, collectionCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [followUpDate, setFollowUpDate] = useState("");

  useEffect(() => {
    if (open) setFollowUpDate(collectionCase?.next_follow_up_date || "");
  }, [open, collectionCase?.next_follow_up_date]);

  const mutation = useMutation({
    mutationFn: async () => {
      await base44.entities.CollectionCase.update(collectionCase.id, {
        next_follow_up_date: followUpDate || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: "Follow-up date updated" });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Edit Follow-Up Date</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-1">
          <div>
            <Label className="text-sm">Next Follow-Up</Label>
            <Input type="date" className="mt-1" value={followUpDate} onChange={e => setFollowUpDate(e.target.value)} />
            <p className="text-xs text-muted-foreground mt-1">Leave blank to clear.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
