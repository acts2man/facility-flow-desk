import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { Ban } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { DISCHARGE_TYPES } from "@/lib/dischargeTypes";
import { todayLA } from "@/lib/dateLA";
import { isDoNotReadmit } from "@/lib/doNotReadmit";
import {
  editResidentDischarge,
  setResidentDoNotReadmit,
  invalidateAfterDischargeEdit,
} from "@/lib/dischargeEditApi";

// Correct a discharge that already happened: date, type, reason/notes.
//
// edit_resident_discharge does it in one transaction: resident fields, the
// latest stay (closed with the new date + reason), and — only when the old date
// was not blank — the END DATES of the assignment and billing profile(s) the
// original discharge closed. It NEVER re-runs final invoicing, re-activates
// billing, or touches a bed, hold, invoice, PNI or payout. When the date moves,
// a database trigger writes an Administrative note, re-opens accounting's
// discharge billing review and, for a bed-lease resident, raises a task to
// re-check the payout stop. None of that is done here.
export default function EditDischargeDialog({ open, onOpenChange, resident, canFlagDnr = false }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({ date: "", type: "", reason: "" });
  const [dnrOn, setDnrOn] = useState(false);
  const [dnrReason, setDnrReason] = useState("");

  useEffect(() => {
    if (open && resident) {
      setForm({
        date: resident.discharge_date ? String(resident.discharge_date).slice(0, 10) : "",
        type: resident.discharge_type || "",
        reason: resident.discharge_reason || "",
      });
      setDnrOn(false);
      setDnrReason("");
    }
  }, [open, resident]);

  // Latest stay — the new date may not be before its move-in.
  const { data: latestStay } = useQuery({
    queryKey: ["resident-stays", resident?.id, "latest"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("resident_stay")
        .select("id, stay_number, move_in_date")
        .eq("resident_id", resident.id)
        .order("stay_number", { ascending: false })
        .limit(1);
      if (error) throw error;
      return data?.[0] || null;
    },
    enabled: open && !!resident?.id,
  });

  const minDate = latestStay?.move_in_date ? String(latestStay.move_in_date).slice(0, 10) : undefined;
  const maxDate = todayLA();
  const isDeceased = resident?.status === "deceased";
  // Editing does not change status, so "Deceased" is offered only for a
  // deceased resident (the RPC refuses it otherwise). A legacy type that is not
  // in the list (e.g. "discharged") stays selectable so an unchanged save works.
  const typeOptions = [
    ...DISCHARGE_TYPES.filter((t) => t.value !== "deceased" || isDeceased),
    ...(resident?.discharge_type && !DISCHARGE_TYPES.some((t) => t.value === resident.discharge_type)
      ? [{ value: resident.discharge_type, label: `${resident.discharge_type} (current)` }]
      : []),
  ];

  const dateError = !form.date
    ? "Discharge date is required."
    : form.date > maxDate
      ? "Cannot be in the future."
      : minDate && form.date < minDate
        ? `Cannot be before the stay's move-in date (${minDate}).`
        : null;
  const alreadyFlagged = isDoNotReadmit(resident);
  const canSave = !dateError && !!form.type && (!dnrOn || !!dnrReason.trim());

  const mutation = useMutation({
    mutationFn: async () => {
      const result = await editResidentDischarge({
        residentId: resident.id,
        dischargeDate: form.date,
        dischargeType: form.type,
        reason: form.reason,
      });
      let dnrError = null;
      if (dnrOn && !alreadyFlagged) {
        try {
          await setResidentDoNotReadmit({ residentId: resident.id, reason: dnrReason });
        } catch (err) {
          dnrError = err.message;
        }
      }
      return { result, dnrError };
    },
    onSuccess: ({ result, dnrError }) => {
      invalidateAfterDischargeEdit(qc, resident.id);
      onOpenChange(false);
      const bits = [];
      if (result?.date_changed) bits.push("accounting review re-opened, note added");
      if (result?.assignments_moved) bits.push(`${result.assignments_moved} placement end date(s) moved`);
      if (result?.profiles_moved) bits.push(`${result.profiles_moved} billing profile end date(s) moved`);
      toast({ title: "Discharge updated", description: bits.join(" · ") || undefined });
      if (result?.bed_overlaps) {
        toast({
          title: "Check the bed history",
          description: `The new date overlaps ${result.bed_overlaps} later placement(s) in the same bed. Nothing was changed for them.`,
        });
      }
      if (dnrError) {
        toast({ title: "Discharge saved, but the Do Not Readmit flag was not", description: dnrError, variant: "destructive" });
      }
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (!resident) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Edit discharge — {resident.first_name} {resident.last_name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Corrects the record only. Final invoices, billing, holds and payouts are not re-run or changed.
            If the date moves, accounting's discharge review is re-opened to re-check billing.
          </p>
          <div>
            <Label>Discharge Date *</Label>
            <Input
              type="date"
              className="mt-1"
              min={minDate}
              max={maxDate}
              value={form.date}
              onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
            />
            {dateError && form.date && <p className="text-xs text-destructive mt-1">{dateError}</p>}
          </div>
          <div>
            <Label>Discharge Type *</Label>
            <Select value={form.type} onValueChange={(v) => setForm((f) => ({ ...f, type: v }))}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select a discharge type" /></SelectTrigger>
              <SelectContent>
                {typeOptions.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Reason / Notes</Label>
            <Textarea
              className="mt-1 min-h-[72px]"
              placeholder="Reason for discharge, destination, notes..."
              value={form.reason}
              onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
            />
          </div>
          {canFlagDnr && !alreadyFlagged && (
            <DoNotReadmitCheckbox
              id="edit-discharge-dnr"
              checked={dnrOn}
              onCheckedChange={setDnrOn}
              reason={dnrReason}
              onReasonChange={setDnrReason}
            />
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>Cancel</Button>
          <Button onClick={() => mutation.mutate()} disabled={!canSave || mutation.isPending}>
            {mutation.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Shared by this dialog and the Discharge dialog: tick + required reason.
export function DoNotReadmitCheckbox({ id, checked, onCheckedChange, reason, onReasonChange }) {
  return (
    <div className="rounded-md border border-red-200 bg-red-50/40 p-3 space-y-2">
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          id={id}
          checked={checked}
          onChange={(e) => onCheckedChange(e.target.checked)}
          className="w-4 h-4 mt-0.5 accent-red-600"
        />
        <Label htmlFor={id} className="cursor-pointer flex items-center gap-1.5 text-red-800 font-semibold">
          <Ban className="w-4 h-4" />
          Do not readmit this resident
        </Label>
      </div>
      {checked && (
        <div>
          <Label className="text-red-800">Reason *</Label>
          <Textarea
            className="mt-1 min-h-[64px]"
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
            placeholder="Why must this resident not be readmitted? (required)"
          />
        </div>
      )}
    </div>
  );
}
