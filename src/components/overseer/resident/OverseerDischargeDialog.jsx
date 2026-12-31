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
import { statusForDischargeType } from "@/lib/dischargeTypes";
import {
  OVERSEER_DISCHARGE_REASONS, MOVE_OUT_FORM_DOC_TYPE, moveOutFormsForStay,
  overseerDischargeBlocker, overseerDischargeMinDate,
} from "@/lib/overseerResident";
import { overseerDischargeResident } from "@/lib/overseerDischargeApi";

const EMPTY = { date: "", type: "", reason: "", formDocId: "", formFile: null };

/**
 * Discharge dialog on the Administrator Overseer's resident page. The office runs the same discharge from the staff
 * resident page; this one goes through overseer_discharge_resident(), which limits her to her own homes.
 * A self-discharge needs the signed move-out form: she picks one already on file for this stay or uploads it here,
 * and it is saved to the resident's Documents (type move_out_form) BEFORE the discharge runs.
 */
export default function OverseerDischargeDialog({ open, onOpenChange, resident, placementStart }) {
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
  const blocker = overseerDischargeBlocker(form, today, placementStart);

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
          qc.invalidateQueries({ queryKey: ["resident-docs", resident.id] });
        }
      }
      return overseerDischargeResident({
        residentId: resident.id, date: form.date, type: form.type, reason: form.reason, moveOutDocumentId,
      });
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["resident-assignments", resident.id] });
      qc.invalidateQueries({ queryKey: ["hold-events", resident.id] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      close(false);
      toast({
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
            This ends their stay, frees the bed and stops their monthly billing. The office gets a task to check the
            final bill. It is hard to undo, so check the date first.
          </p>
          <div>
            <Label>Discharge date *</Label>
            <Input type="date" className="mt-1" max={today} min={overseerDischargeMinDate(today, placementStart)}
              value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
            <p className="text-xs text-muted-foreground mt-1">The day they actually left. Up to 31 days back.</p>
          </div>
          <div>
            <Label>Reason for discharge *</Label>
            <Select value={form.type} onValueChange={v => setForm(f => ({ ...f, type: v, formDocId: "", formFile: null }))}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select a reason" /></SelectTrigger>
              <SelectContent>
                {OVERSEER_DISCHARGE_REASONS.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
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
