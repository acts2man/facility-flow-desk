import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BLOCK_OUTSIDE_CLOSE, useDiscardGuard } from "@/components/common/DiscardGuard";
import MedicationFormFields, { EMPTY_MED, medFormReady } from "@/components/care/MedicationFormFields";
import { newMedicationRow } from "@/lib/medicationFields";
import { newMedChecks, newMedFromBottle } from "@/lib/bottleScan";

// A new medication started from a bottle photo. The label fills the normal Add Medication form as printed; anything unreadable is
// blank, and route and start date are always the person's to choose. Nothing is saved until they tick that every box was checked
// against the bottle and press Add. What was read is not kept as a draft on the device.
export default function AddFromBottleDialog({ residentId, read, medications, onClose, onAdded }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setFormRaw] = useState(() => ({ ...EMPTY_MED, ...newMedFromBottle(read) }));
  const [checked, setChecked] = useState(false);
  // A change after the tick means the boxes have to be checked again.
  const setForm = (next) => { setChecked(false); setFormRaw(next); };
  const guard = useDiscardGuard({ dirty: true, onDiscard: onClose });
  const flags = newMedChecks(read, form, medications);

  const add = useMutation({
    mutationFn: () => base44.entities.Medication.create(newMedicationRow(form, residentId)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications", residentId] });
      toast({ title: "Medication added" });
      onAdded();
    },
    onError: (err) => toast({ title: "Not added", description: err.message, variant: "destructive" }),
  });

  return (
    <>
      <Dialog open onOpenChange={(o) => { if (!o) guard.requestClose(); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" {...BLOCK_OUTSIDE_CLOSE}>
          <DialogHeader><DialogTitle>New medication from the bottle</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Filled in from the label. Check every box against the bottle. Blank boxes were not printed or not readable.</p>
          {flags.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" role="status">
              <div className="flex items-center gap-1.5 font-medium"><AlertTriangle className="w-4 h-4" />Needs a person</div>
              <ul className="list-disc pl-5">{flags.map((t) => <li key={t}>{t}</li>)}</ul>
            </div>
          )}
          <MedicationFormFields form={form} setForm={setForm} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            <span>I checked every box against the bottle.</span>
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={guard.requestClose}>Cancel</Button>
            <Button onClick={() => add.mutate()} disabled={!checked || !medFormReady(form) || add.isPending}>{add.isPending ? "Saving..." : "Add Medication"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.prompt}
    </>
  );
}
