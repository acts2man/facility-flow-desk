import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, Flag } from "lucide-react";
import { useActor } from "@/hooks/useActor";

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

const SCREENING_BADGE = {
  pass: "bg-emerald-100 text-emerald-700",
  restricted_flagged: "bg-amber-100 text-amber-800",
  prohibited_hold: "bg-red-100 text-red-700",
};
const SCREENING_LABEL = {
  pass: "Pass",
  restricted_flagged: "Restricted – flagged",
  prohibited_hold: "Prohibited – hold",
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
        decision_date: existing.decision_date || new Date().toISOString().slice(0, 10),
        decision_by: existing.decision_by || user?.full_name || "",
        accept_reason: existing.accept_reason || "",
        not_accepted_reason: existing.not_accepted_reason || "",
        other_text: existing.other_text || "",
        notes: existing.notes || "",
      });
    } else {
      setForm({ decision: "", decision_date: new Date().toISOString().slice(0, 10), decision_by: user?.full_name || "", accept_reason: "", not_accepted_reason: "", other_text: "", notes: "" });
    }
  }, [existing, open, user?.full_name]);

  // ---- Decision-support data for this lead -------------------------------------
  const { data: leadConditions = [] } = useQuery({
    queryKey: ["lead-conditions", leadId],
    queryFn: () => base44.entities.LeadCondition.filter({ lead_id: leadId }),
    enabled: open && !!leadId,
  });
  const { data: title22 = [] } = useQuery({
    queryKey: ["title22-conditions"],
    queryFn: () => base44.entities.Title22Condition.list(),
    enabled: open,
  });
  const { data: leadEvents = [] } = useQuery({
    queryKey: ["lead-events", leadId],
    queryFn: () => base44.entities.LeadEvent.filter({ lead_id: leadId }, "-occurred_at"),
    enabled: open && !!leadId,
  });
  const { data: inPersonAssessments = [] } = useQuery({
    queryKey: ["inperson-assessment", leadId],
    queryFn: () => base44.entities.InPersonAssessment.filter({ resident_id: leadId }),
    enabled: open && !!leadId,
  });
  const inPerson = inPersonAssessments[0];

  const t22ByCode = Object.fromEntries(title22.map((c) => [c.code, c]));
  const flaggedConditions = leadConditions
    .filter((lc) => lc.present !== false)
    .map((lc) => {
      const c = t22ByCode[lc.condition_code] || {};
      return {
        code: lc.condition_code,
        label: c.label || lc.condition_code,
        classification: String(c.classification || "").toLowerCase(),
        detail: lc.detail || "",
      };
    });
  const flagEvents = leadEvents.filter((e) => e.event_type === "flag").slice(0, 6);

  const f = (field) => (e) => setForm((p) => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm((p) => ({ ...p, [field]: v }));

  const isAccepted = form.decision === "accepted";
  const isDeclined = form.decision === "not_accepted";
  const needsOther = (isAccepted && form.accept_reason === "other") || (isDeclined && form.not_accepted_reason === "other");
  const canSubmit =
    !!form.decision &&
    (!isDeclined || !!form.not_accepted_reason) &&
    (!needsOther || form.other_text.trim().length > 0);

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
        await base44.entities.Lead.update(leadId, {
          status: "placed", stage_entered_at: now, last_activity_at: now, snooze_until: null,
        });
        await base44.entities.LeadEvent.create({
          ...actor, event_type: "decision", reason_code: form.accept_reason || "accepted", detail: form.notes || null,
        });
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
          {/* ---- Decision support (read-only) ---- */}
          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Assessment summary</p>

            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Screening:</span>
              {screening ? (
                <Badge className={`${SCREENING_BADGE[screening] || "bg-slate-100 text-slate-700"} border-0`}>
                  {SCREENING_LABEL[screening] || screening}
                </Badge>
              ) : (
                <span className="text-sm text-muted-foreground">—</span>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">Flagged conditions</p>
              {flaggedConditions.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">None recorded</p>
              ) : (
                flaggedConditions.map((c) => (
                  <div key={c.code} className={`rounded-md px-2 py-1 text-xs ${c.classification === "prohibited" ? "bg-red-50 text-red-700" : c.classification === "restricted" ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-700"}`}>
                    <span className="font-medium">{c.label}</span>
                    {c.classification && <span className="opacity-70"> · {c.classification}</span>}
                    {c.detail && <span className="block opacity-80">{c.detail}</span>}
                  </div>
                ))
              )}
            </div>

            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">Raised flags</p>
              {flagEvents.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">None</p>
              ) : (
                flagEvents.map((e, i) => (
                  <div key={e.id || i} className={`flex items-start gap-1.5 text-xs ${e.severity === "high" ? "text-red-700" : "text-amber-800"}`}>
                    <Flag className="w-3 h-3 mt-0.5 shrink-0" />
                    <span>{e.detail || "Flag"}{e.severity ? ` (${e.severity})` : ""}</span>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-0.5">
              <p className="text-sm text-muted-foreground">Assessor recommendation</p>
              {inPerson ? (
                <>
                  <p className="text-sm font-medium text-foreground">{inPerson.recommendation || "—"}</p>
                  {inPerson.conditions_required && <p className="text-xs text-muted-foreground">Conditions: {inPerson.conditions_required}</p>}
                  {inPerson.not_recommended_reason && <p className="text-xs text-muted-foreground">Reason: {inPerson.not_recommended_reason}</p>}
                </>
              ) : (
                <p className="text-xs text-muted-foreground italic">No in-person assessment on file</p>
              )}
            </div>
          </div>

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
