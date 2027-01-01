import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  statusForDischargeType, DISCHARGE_REASONS, MOVE_OUT_FORM_DOC_TYPE, moveOutFormsForStay,
  dischargeBlocker, dischargeMinDate,
} from "@/lib/dischargeTypes";
import { dischargeResidentWithRules } from "@/lib/dischargeApi";

const EMPTY = { date: "", type: "", reason: "", formDocId: "", formFile: null };

/**
 * The one Discharge pop-up (owner decision 2026-12-31: same pop-up, same rules for everyone). Used on the staff
 * resident page and on the Administrator Overseer's resident page. It goes through discharge_resident_with_rules(),
 * which repeats every rule below; for an overseer it also limits the date to 31 days back and her own homes.
 * A self-discharge needs the signed move-out form: pick one already on file for this stay or upload it here; it is
 * saved to the resident's Documents (type move_out_form) BEFORE the discharge runs.
 * onDischarged(result) runs after a discharge went through (the page shows its own summary there).
 */
export default function DischargeDialog({ open, onOpenChange, resident, placementStart, isOverseer = false, onDischarged }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState(EMPTY);
  const today = todayLA();

  const { data: docs = [] } = useQuery({
    queryKey: ["resident-docs", resident.id],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: resident.id }),
    enabled: open && form.type === "self_discharge",
  });
  const formsOnFile = moveOutFormsForStay(docs, placementStart);
  const blocker = dischargeBlocker(form, today, placementStart, { isOverseer });

  const close = (v) => { onOpenChange(v); if (!v) setForm(EMPTY); };

  const discharge = useMutation({
    mutationFn: async () => {
      let moveOutDocumentId = null;
      if (form.type === "self_discharge") {
        moveOutDocumentId = form.formDocId || null;
        if (!moveOutDocumentId) {
          const up = await uploadFileToSupabase(form.formFile, "uploadResidentDocument", { resident_id: resident.id });
          if (!up.success || !up.file_url) throw new Error(up.error || "The form did not upload.");
          const doc = await base44.entities.ResidentDocument.create({
            resident_id: resident.id,
            document_type: MOVE_OUT_FORM_DOC_TYPE,
            document_name: "Move-Out Form (Self-Discharge)",
            file_url: up.file_url,
            uploaded_at: new Date().toISOString(),
            document_month_year: `${today.slice(0, 7)}-01`,
          });
          if (!doc?.id) throw new Error("The form was uploaded but could not be saved to the resident's documents.");
          moveOutDocumentId = doc.id;
          // A retry after a refused discharge reuses this upload instead of saving a second copy.
          setForm((f) => ({ ...f, formDocId: doc.id, formFile: null }));
          qc.invalidateQueries({ queryKey: ["resident-docs", resident.id] });
        }
      }
      return dischargeResidentWithRules({
        residentId: resident.id, date: form.date, type: form.type, reason: form.reason, moveOutDocumentId,
      });
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["resident-assignments", resident.id] });
      qc.invalidateQueries({ queryKey: ["hold-events", resident.id] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles", resident.id] });
      qc.invalidateQueries({ queryKey: ["resident-stays", resident.id] });
      qc.invalidateQueries({ queryKey: ["resident-invoices", resident.id] });
      qc.invalidateQueries({ queryKey: ["bed-lease-active-rate", resident.id] });
      close(false);
      if (onDischarged) onDischarged(data, form);
      else toast({
        title: `${resident.first_name} ${resident.last_name} discharged`,
        description: `Status: ${data.status_set}. The office has a task to check final billing.`,
      });
    },
    onError: (err) => toast({ title: "Not discharged", description: err.message, variant: "destructive" }),
  });

  const leftWithoutSigning = form.type === "left_without_signing";
  const shownStatusType = form.type === "deceased" ? "deceased" : "discharged";

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Discharge {resident.first_name} {resident.last_name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            This ends their stay, frees the bed, stops their monthly billing and makes the final invoice(s) through the
            discharge date. Accounting gets a task to check the final bill. It is hard to undo, so check the date first.
          </p>
          <div>
            <Label>Discharge date *</Label>
            <Input type="date" className="mt-1" max={today} min={dischargeMinDate(today, placementStart, { isOverseer })}
              value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
            <p className="text-xs text-muted-foreground mt-1">
              The day they actually left.{isOverseer ? " Up to 31 days back." : ""}
            </p>
          </div>
          <div>
            <Label>Reason for discharge *</Label>
            <Select value={form.type} onValueChange={v => setForm(f => ({ ...f, type: v, formDocId: "", formFile: null }))}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select a reason" /></SelectTrigger>
              <SelectContent>
                {DISCHARGE_REASONS.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {form.type && (
              <p className="text-xs text-muted-foreground mt-1">
                Status will be set to <span className="font-medium">{statusForDischargeType(shownStatusType)}</span>.
              </p>
            )}
          </div>
          {form.type === "self_discharge" && (
            <div className="space-y-2">
              <Label>Signed self-discharge (move-out) form *</Label>
              {formsOnFile.length > 0 && (
                <Select value={form.formDocId || "__upload"}
                  onValueChange={v => setForm(f => ({ ...f, formDocId: v === "__upload" ? "" : v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {formsOnFile.map(d => (
                      <SelectItem key={d.id} value={d.id}>
                        On file, added {String(d.created_at || d.uploaded_at || "").slice(0, 10)}
                      </SelectItem>
                    ))}
                    <SelectItem value="__upload">Upload a new one</SelectItem>
                  </SelectContent>
                </Select>
              )}
              {!form.formDocId && (
                <Input type="file" accept="image/*,application/pdf"
                  onChange={e => setForm(f => ({ ...f, formFile: e.target.files?.[0] || null }))} />
              )}
              <p className="text-xs text-muted-foreground">It is saved to the resident's Documents first.</p>
            </div>
          )}
          <div>
            <Label>{leftWithoutSigning ? "What happened when they left without signing? *" : "Note *"}</Label>
            <Textarea className="mt-1 min-h-[72px]" maxLength={1000}
              placeholder={leftWithoutSigning ? "When they left, who saw it, and that they would not sign" : "Where they went and why"}
              value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
          </div>
          {blocker && <p className="text-xs text-muted-foreground">{blocker}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
          <Button className="bg-orange-600 text-white hover:bg-orange-700"
            disabled={!!blocker || discharge.isPending} onClick={() => discharge.mutate()}>
            {discharge.isPending ? "Discharging..." : "Confirm discharge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
