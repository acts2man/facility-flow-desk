import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle } from "lucide-react";
import { useActor } from "@/hooks/useActor";
import AssessmentSummary from "@/components/assessment/AssessmentSummary";
import { useIsPlacementApprover, resolveApprovalAlerts } from "@/components/assessment/PlacementApprovalControls";

const ACCEPT_REASONS = {
  good_fit: "Good fit",
  bed_available: "Bed available",
  payer_confirmed: "Payer confirmed",
  other: "Other",
};

const DECLINE_REASONS = {
  prohibited_unresolvable: "Prohibited condition – not resolvable",
  loc_too_high: "Level of care too high (needs SNF/higher)",
  behavioral_unsafe: "Behavioral risk – not a safe fit",
  payer_not_viable: "Payer not accepted/rate not viable",
  chose_other_facility: "Family chose another facility",
  family_declined: "Family declined our offer",
  no_bed_lost: "No bed available/lost to time",
  deceased: "Resident deceased",
  lost_contact: "Lost contact/unresponsive",
  other: "Other",
};

export default function PlacementDecisionForm({ open, onOpenChange, leadId, lead, existing, onDecisionMade }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actorUserId, actorRole, user } = useActor();
  const [form, setForm] = useState({ decision: "", decision_date: "", decision_by: "", accept_reason: "", not_accepted_reason: "", other_text: "", notes: "" });

  useEffect(() => {
    if (existing) {
      setForm({
        decision: existing.decision || "",
        // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
        decision_date: existing.decision_date || new Date().toISOString().slice(0, 10),
        decision_by: existing.decision_by || user?.full_name || "",
        accept_reason: existing.accept_reason || "",
        not_accepted_reason: existing.not_accepted_reason || "",
        other_text: existing.other_text || "",
        notes: existing.notes || "",
      });
    } else {
      // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
      setForm({ decision: "", decision_date: new Date().toISOString().slice(0, 10), decision_by: user?.full_name || "", accept_reason: "", not_accepted_reason: "", other_text: "", notes: "" });
    }
  }, [existing, open, user?.full_name]);

  const f = (field) => (e) => setForm((p) => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm((p) => ({ ...p, [field]: v }));

  const isAccepted = form.decision === "accepted";
  const isDeclined = form.decision === "not_accepted";
  const needsOther = (isAccepted && form.accept_reason === "other") || (isDeclined && form.not_accepted_reason === "other");

  // Acceptance is allowed when the lead is approved OR the current user is an
  // approver (Home Director / Executive Director / platform admin / app_builder),
  // who may finalize directly. Non-approvers must route for approval first.
  // Decline is always allowed.
  const isApprover = useIsPlacementApprover();
  const approved = lead?.approval_status === "approved";
  const selfFinalizing = isAccepted && !approved && isApprover;
  const blockAccept = isAccepted && !approved && !isApprover;

  const canSubmit =
    !!form.decision &&
    (!isDeclined || !!form.not_accepted_reason) &&
    (!needsOther || form.other_text.trim().length > 0) &&
    !blockAccept;

  const mutation = useMutation({
    mutationFn: async () => {
      const now = new Date().toISOString();
      // Persist the PlacementDecision record (as today).
      const record = existing
        ? await base44.entities.PlacementDecision.update(existing.id, {
            decision: form.decision, decision_date: form.decision_date, decision_by: form.decision_by,
            accept_reason: form.accept_reason || null, not_accepted_reason: form.not_accepted_reason || null,
            other_text: form.other_text || null, notes: form.notes || null,
          })
        : await base44.entities.PlacementDecision.create({
            resident_id: leadId, decision: form.decision, decision_date: form.decision_date, decision_by: form.decision_by,
            accept_reason: form.accept_reason || null, not_accepted_reason: form.not_accepted_reason || null,
            other_text: form.other_text || null, notes: form.notes || null,
          });

      const actor = { lead_id: leadId, actor_user_id: actorUserId, actor_role: actorRole, occurred_at: now };
      if (form.decision === "accepted") {
        const detail = [
          (form.notes || "").trim(),
          selfFinalizing ? "(self-approved by approver)" : "",
        ].filter(Boolean).join(" ") || null;
        const leadUpdate = {
          status: "placed", stage_entered_at: now, last_activity_at: now, snooze_until: null,
        };
        // Approver finalizing an un-approved lead: stamp a self-approval.
        if (selfFinalizing) {
          const actorName = user?.full_name || user?.email || "Unknown";
          leadUpdate.approval_status = "approved";
          leadUpdate.approval_decided_by = actorName;
          leadUpdate.approval_decided_at = now;
          leadUpdate.approval_note = "Self-approved by approver at decision";
        }
        await base44.entities.Lead.update(leadId, leadUpdate);
        await base44.entities.LeadEvent.create({
          ...actor, event_type: "decision", reason_code: form.accept_reason || "accepted", detail,
        });
        // Clear any open placement-approval alerts (same as the normal approve path).
        if (selfFinalizing) {
          await resolveApprovalAlerts(lead);
        }
      } else {
        const detail = [form.other_text.trim(), form.notes.trim()].filter(Boolean).join(" — ") || null;
        await base44.entities.Lead.update(leadId, {
          status: "closed_lost", stage_entered_at: now, last_activity_at: now, snooze_until: null,
        });
        await base44.entities.LeadEvent.create({
          ...actor, event_type: "closed_lost", reason_code: form.not_accepted_reason, detail,
        });
      }
      return record;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["placement-decision", leadId] });
      qc.invalidateQueries({ queryKey: ["lead", leadId] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      qc.invalidateQueries({ queryKey: ["lead-events", leadId] });
      qc.invalidateQueries({ queryKey: ["pending-placement-approvals"] });
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      toast({ title: isAccepted ? "Lead placed!" : "Lead closed as not accepted" });
      onDecisionMade?.();
      onOpenChange(false);
    },
    onError: (err) => {
      console.error("Placement decision save failed:", err);
      toast({ title: "Couldn't save decision", description: err?.message || String(err), variant: "destructive" });
    },
  });

  const screening = lead?.screening_result;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md flex flex-col gap-0 p-0 overflow-hidden h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[90vh]">
        <DialogHeader className="px-4 pt-4 shrink-0">
          <DialogTitle>Placement Decision</DialogTitle>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4">
          {/* ---- Decision support (read-only, shared with the lead page) ---- */}
          <AssessmentSummary lead={lead} leadId={leadId} />

          {/* ---- Decision inputs ---- */}
          <div className="space-y-1">
            <Label className="text-xs">Decision *</Label>
            <Select value={form.decision} onValueChange={fs("decision")}>
              <SelectTrigger className="h-11 text-base"><SelectValue placeholder="Select decision" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="accepted">Accepted</SelectItem>
                <SelectItem value="not_accepted">Not Accepted</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {isAccepted && (
            <div className="space-y-1">
              <Label className="text-xs">Reason (optional)</Label>
              <Select value={form.accept_reason} onValueChange={fs("accept_reason")}>
                <SelectTrigger className="h-11 text-base"><SelectValue placeholder="Select reason" /></SelectTrigger>
                <SelectContent>
                  {Object.entries(ACCEPT_REASONS).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          {isDeclined && (
            <div className="space-y-1">
              <Label className="text-xs">Reason *</Label>
              <Select value={form.not_accepted_reason} onValueChange={fs("not_accepted_reason")}>
                <SelectTrigger className="h-11 text-base"><SelectValue placeholder="Select reason" /></SelectTrigger>
                <SelectContent>
                  {Object.entries(DECLINE_REASONS).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          {needsOther && (
            <div className="space-y-1">
              <Label className="text-xs">Other — describe *</Label>
              <Textarea value={form.other_text} onChange={f("other_text")} rows={2} className="text-base" />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Decision date</Label>
              <Input type="date" value={form.decision_date} onChange={f("decision_date")} className="h-11 text-base" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Decision by</Label>
              <Input value={form.decision_by} onChange={f("decision_by")} placeholder="Staff name" className="h-11 text-base" />
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Notes</Label>
            <Textarea value={form.notes} onChange={f("notes")} rows={3} className="text-base" />
          </div>

          {screening === "prohibited_hold" && isAccepted && (
            <div className="flex items-start gap-2 rounded-md bg-amber-50 text-amber-800 px-2.5 py-1.5 text-xs">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>This lead screened Prohibited – hold. Confirm the condition is resolved before accepting.</span>
            </div>
          )}

          {blockAccept && (
            <div className="flex items-start gap-2 rounded-md bg-red-50 text-red-700 px-2.5 py-1.5 text-xs">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>Needs management approval before placement — submit for approval first.</span>
            </div>
          )}
        </div>

        <DialogFooter className="px-4 py-3 border-t border-border bg-background shrink-0">
          <div className="flex gap-2 w-full justify-end">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              onClick={() => mutation.mutate()}
              disabled={!canSubmit || mutation.isPending}
              className={isAccepted ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""}
            >
              {mutation.isPending ? "Saving..." : "Record Decision"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
