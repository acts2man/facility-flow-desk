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
import { resolveLoggedEffort } from "@/lib/collectionEffort";
import { AlertTriangle } from "lucide-react";

/**
 * LogEscalationDialog
 *
 * Records an escalation event as its own CollectionEffort. Separate dialog
 * (not merged into Log Contact) because escalation can co-occur with another
 * outcome on the same case the same day — e.g. operator logs "Promised to
 * Pay" via Log Contact AND "Escalated — billing questions" via this dialog
 * as two distinct timeline entries.
 *
 * Phase 1 of collections: data only. NO routing, NO notification, NO task
 * creation. The escalated_to_role / _user / _reason fields persist on the
 * effort row for the timeline to display. Routing is Phase 2.
 *
 * Routed through logCollectionEffort backend for the case-counter side
 * effects, then patched with the escalation fields (which the backend
 * doesn't currently accept).
 */

const ESCALATION_TARGETS = [
  { value: "home_director",          label: "Home Director" },
  { value: "executive_director",     label: "Executive Director" },
  { value: "owner",                  label: "Owner" },
  { value: "accounting_manager",     label: "Accountant" },
  { value: "payee_service",          label: "Payee Service" },
  { value: "family_responsible_party", label: "Family / Responsible Party" },
  { value: "payer_rep",              label: "Payer Representative" },
  { value: "sent_to_legal",          label: "Sent to Legal" },
  { value: "demand_letter_sent",     label: "Demand Letter Sent" },
  { value: "other",                  label: "Other" },
];

export default function LogEscalationDialog({ open, onOpenChange, collectionCase, residentName }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    escalated_to_role: "home_director",
    escalated_to_user: "",
    escalation_reason: "",
    follow_up_date: "",
  });
  const [submitError, setSubmitError] = useState(null);

  useEffect(() => {
    if (open) {
      setForm({ escalated_to_role: "home_director", escalated_to_user: "", escalation_reason: "", follow_up_date: "" });
      setSubmitError(null);
    }
  }, [open]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      setSubmitError(null);
      if (!form.escalated_to_role) throw new Error("Target role is required");
      if (!form.escalation_reason || !form.escalation_reason.trim()) throw new Error("Reason is required");

      // Route the canonical effort write through logCollectionEffort so the
      // case attempt counters and last_activity_at update server-side just
      // like any other contact effort.
      // Commit (not a preview): p_dry_run:false so the RPC actually inserts the
      // effort. Omitting it defaults to dry_run:true — validates and returns no
      // effort_id, recording nothing.
      const resp = await base44.functions.invoke("logCollectionEffort", {
        collection_case_id: collectionCase.id,
        action_type: "other",
        outcome: "escalated",
        notes: form.escalation_reason,
        follow_up_date: form.follow_up_date || undefined,
        dry_run: false,
      });
      const { effortId } = resolveLoggedEffort(resp);

      // The backend doesn't take escalated_to_* fields, so patch them on.
      // Phase 2 (PR-3-B): a follow-up triggerCollectionEscalation call below
      // creates the CollectionEscalation + SystemAlert + (when applicable)
      // sends the email. Phase 1 behavior is preserved: if triggering fails,
      // the effort + escalation fields still persist.
      const patch = {
        escalated_to_role: form.escalated_to_role,
        escalation_reason: form.escalation_reason,
      };
      if (form.escalated_to_user) patch.escalated_to_user = form.escalated_to_user;
      await base44.entities.CollectionEffort.update(effortId, patch);

      // Phase 2 trigger: create the CollectionEscalation + SystemAlert and
      // dispatch any email. Wrapped so a routing failure does NOT roll back
      // the effort — the workspace timeline + effort row remain the source
      // of truth, and the operator can retry routing manually later.
      const triggerResp = await base44.functions
        .invoke("triggerCollectionEscalation", { collection_effort_id: effortId })
        .catch((err) => ({ data: { success: false, error: err?.message || String(err) } }));
      return triggerResp?.data || triggerResp || { success: false };
    },
    onSuccess: (triggerResult) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["case-efforts", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["case-escalations", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["alerts"] });

      // Surface what the trigger function actually did. Phase 2: the trigger
      // creates the CollectionEscalation + (when target_type=role) a
      // SystemAlert, and dispatches email if escalated_to_user was set.
      // A trigger failure is non-blocking — the effort still persisted.
      const tr = triggerResult || {};
      const roleLabel = tr.role_label || "the assigned role";
      if (tr.success === false || tr.error) {
        toast({
          title: "Escalation logged",
          description: `Routing didn't complete: ${tr.error || "trigger failed"}. The escalation is in the case timeline — retry routing or contact an admin.`,
          variant: "destructive",
        });
      } else if (tr.email_status === "sent") {
        toast({
          title: "Escalation sent",
          description: `${roleLabel} notified — email sent to ${(tr.recipients || []).join(", ")}.`,
        });
      } else if (tr.email_status === "no_recipient") {
        toast({
          title: "Escalation logged",
          description: tr.target_type === "role"
            ? `${roleLabel} notified in-app — no specific user email provided.`
            : `Logged for ${roleLabel} — no email recipient provided.`,
        });
      } else if (tr.email_status === "failed") {
        toast({
          title: "Escalation logged (email failed)",
          description: `${roleLabel} notified in-app, but the courtesy email could not be sent. Forensic record in audit log.`,
          variant: "destructive",
        });
      } else if (tr.was_duplicate) {
        toast({ title: "Escalation already logged" });
      } else {
        toast({ title: "Escalation logged" });
      }
      onOpenChange(false);
    },
    onError: (err) => setSubmitError(err.message || String(err)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Mark Escalated{residentName ? ` — ${residentName}` : ""}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-1">
          <div className="p-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-800">
            Logs an escalation event and routes it: a functional role gets an in-app alert; an email is sent if you specify a user below. Daily auto-reminders for unhandled escalations land in a follow-up release.
          </div>

          <div>
            <Label className="text-sm">Escalated to (role) <span className="text-red-500">*</span></Label>
            <Select value={form.escalated_to_role} onValueChange={v => setForm({ ...form, escalated_to_role: v })}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ESCALATION_TARGETS.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-sm">Specific user (optional)</Label>
            <Input className="mt-1" value={form.escalated_to_user} onChange={e => setForm({ ...form, escalated_to_user: e.target.value })} placeholder="email or user id" />
            <p className="text-xs text-muted-foreground mt-1">Optional — for a named person rather than a role.</p>
          </div>

          <div>
            <Label className="text-sm">Reason <span className="text-red-500">*</span></Label>
            <Textarea rows={3} className="mt-1" value={form.escalation_reason} onChange={e => setForm({ ...form, escalation_reason: e.target.value })} placeholder="Why is this case being escalated?" />
          </div>

          <div>
            <Label className="text-sm">Next follow-up date</Label>
            <Input type="date" className="mt-1 w-48" value={form.follow_up_date} onChange={e => setForm({ ...form, follow_up_date: e.target.value })} />
            <p className="text-xs text-muted-foreground mt-1">Optional — updates the case's next follow-up.</p>
          </div>

          {submitError && (
            <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? "Logging…" : "Mark Escalated"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
