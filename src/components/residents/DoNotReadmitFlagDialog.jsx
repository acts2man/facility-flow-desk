import React, { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { Ban } from "lucide-react";
import {
  setResidentDoNotReadmit,
  clearResidentDoNotReadmit,
  invalidateAfterDischargeEdit,
} from "@/lib/dischargeEditApi";

// Set or remove the Do-Not-Readmit flag. Both need a reason.
//   mode "set"    — set_resident_do_not_readmit (who/when stamped by the DB)
//   mode "remove" — clear_resident_do_not_readmit (Executive Director / App
//                   Manager only, enforced in the database; writes an
//                   Administrative note with who/when/why)
export default function DoNotReadmitFlagDialog({ open, onOpenChange, resident, mode = "set" }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const isRemove = mode === "remove";

  useEffect(() => {
    if (!open) setReason("");
  }, [open]);

  const mutation = useMutation({
    mutationFn: () => (isRemove ? clearResidentDoNotReadmit : setResidentDoNotReadmit)({
      residentId: resident.id,
      reason,
    }),
    onSuccess: () => {
      invalidateAfterDischargeEdit(qc, resident.id);
      onOpenChange(false);
      toast({ title: isRemove ? "Do Not Readmit flag removed" : "Flagged Do Not Readmit" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (!resident) return null;
  const name = `${resident.first_name || ""} ${resident.last_name || ""}`.trim();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-700">
            <Ban className="h-5 w-5" />
            {isRemove ? `Remove Do Not Readmit — ${name}` : `Flag Do Not Readmit — ${name}`}
          </DialogTitle>
          <DialogDescription>
            {isRemove
              ? "Clears the flag and its reason. An Administrative note records who removed it, when and why."
              : "Placing or readmitting this resident will show an override warning. Not the medical DNR (Do Not Resuscitate)."}
          </DialogDescription>
        </DialogHeader>
        {isRemove && resident.do_not_readmit_reason && (
          <p className="rounded-md border-l-4 border-red-600 bg-red-50 px-3 py-2 text-sm text-red-900">
            Current reason: {resident.do_not_readmit_reason}
          </p>
        )}
        <div>
          <Label className="text-red-800">{isRemove ? "Why is the flag being removed? *" : "Reason *"}</Label>
          <Textarea
            className="mt-1 min-h-[72px]"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={isRemove ? "Required" : "Why must this resident not be readmitted? (required)"}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>Cancel</Button>
          <Button
            className="bg-red-600 text-white hover:bg-red-700"
            disabled={!reason.trim() || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "Saving..." : isRemove ? "Remove flag" : "Flag Do Not Readmit"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
