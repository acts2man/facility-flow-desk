/**
 * InlineCollectionsPanel
 * Renders inline log-activity, PTP create/edit, and follow-up edit
 * for a collection case row.
 */
import React, { useState, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { X } from "lucide-react";
import { format } from "date-fns";
import { displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { editablePromise, ptpStatusLabel } from "@/lib/ptpStatus";

const METHOD_LABELS = {
  phone: "Phone", text: "Text", email: "Email",
  in_person: "In Person", mail: "Mail", other: "Other",
};

const OUTCOME_LABELS = {
  no_answer: "No Answer", left_voicemail: "Voicemail", spoke_to_rp: "Spoke to RP",
  payment_promised: "Payment Promised", payment_received: "Payment Received",
  disputed: "Disputed", other: "Other",
};

export default function InlineCollectionsPanel({ collectionCase, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // modes: "log" | "ptp" | "followup"
  const [mode, setMode] = useState("log");

  // Fetch existing PTP for this case (for edit)
  const { data: existingPTPs = [] } = useQuery({
    queryKey: ["case-ptps", collectionCase.id],
    queryFn: () => base44.entities.PromiseToPay.filter({ collection_case_id: collectionCase.id }, "-created_date", 5),
    enabled: !!collectionCase.id,
  });
  // Only a promise that is still PENDING may be edited here. A `recorded` row
  // is a remittance line (nobody promised anything), and a kept, partial or
  // broken promise is history: overwriting it would reset it to pending and
  // lose the record of the broken promise. Those get a NEW promise instead.
  const existingPTP = editablePromise(existingPTPs);

  const [logForm, setLogForm] = useState({
    contact_date: format(new Date(), "yyyy-MM-dd"),
    contact_method: "phone",
    outcome: "no_answer",
    amount_collected: "",
    follow_up_date: "",
    notes: "",
  });

  const [ptpForm, setPtpForm] = useState({ amount: "", promise_date: "", notes: "" });
  const [followUpDate, setFollowUpDate] = useState(collectionCase.next_follow_up_date || "");

  // Pre-populate PTP form when editing existing
  useEffect(() => {
    if (existingPTP && mode === "ptp") {
      setPtpForm({
        amount: existingPTP.amount?.toString() || "",
        promise_date: existingPTP.promise_date || "",
        notes: existingPTP.notes || "",
      });
    }
  }, [existingPTP, mode]);

  const logMutation = useMutation({
    mutationFn: async () => {
      const user = await resolveCurrentActor(base44);
      // NOTE: this inserts into collection_effort DIRECTLY rather than through
      // the log_collection_effort RPC (which owns the payer-attribution rule and
      // the case-counter side effects). Routing it through the RPC is tracked
      // separately. Until then, apply the same rule here: no specific invoice is
      // captured by this form, and the case's payer is only whoever owned its
      // oldest overdue invoice, so leave the payer null instead of guessing.
      await base44.entities.CollectionEffort.create({
        collection_case_id: collectionCase.id,
        llc_id: collectionCase.llc_id,
        resident_id: collectionCase.resident_id,
        payer_alias_id: null,
        contact_date: logForm.contact_date,
        contact_method: logForm.contact_method,
        outcome: logForm.outcome,
        amount_collected: logForm.amount_collected ? parseFloat(logForm.amount_collected) : 0,
        follow_up_date: logForm.follow_up_date || undefined,
        notes: logForm.notes || undefined,
        performed_by: displayActor(user),
      });
      // Always write follow_up_date to CollectionCase when provided
      await base44.entities.CollectionCase.update(collectionCase.id, {
        last_attempt_date: logForm.contact_date,
        last_attempt_method: logForm.contact_method,
        attempt_count: (collectionCase.attempt_count || 0) + 1,
        ...(logForm.follow_up_date ? { next_follow_up_date: logForm.follow_up_date } : {}),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: "Attempt logged" });
      onClose?.();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const ptpMutation = useMutation({
    mutationFn: async () => {
      const amount = parseFloat(ptpForm.amount);
      if (!amount || !ptpForm.promise_date) throw new Error("Amount and date required");

      if (existingPTP) {
        // Edit existing PTP
        await base44.entities.PromiseToPay.update(existingPTP.id, {
          amount,
          promise_date: ptpForm.promise_date,
          notes: ptpForm.notes || undefined,
          status: "pending", // Reset to pending on edit
        });
      } else {
        // Create new PTP. Payer left null — this form captures no specific
        // invoice, and the case payer is only its oldest overdue invoice's payer.
        await base44.entities.PromiseToPay.create({
          collection_case_id: collectionCase.id,
          resident_id: collectionCase.resident_id,
          payer_alias_id: null,
          payer_name: null,
          llc_id: collectionCase.llc_id,
          amount,
          promise_date: ptpForm.promise_date,
          status: "pending",
          notes: ptpForm.notes || undefined,
        });
        await base44.entities.CollectionCase.update(collectionCase.id, { status: "payment_plan" });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["report-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-ptps", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["resident-ptp", collectionCase.resident_id] });
      toast({ title: existingPTP ? "PTP updated" : "Promise to Pay recorded" });
      onClose?.();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const followUpMutation = useMutation({
    mutationFn: async () => {
      await base44.entities.CollectionCase.update(collectionCase.id, {
        next_follow_up_date: followUpDate || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: "Follow-up date updated" });
      onClose?.();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="mt-2 p-3 bg-muted/40 border border-border rounded-lg space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex gap-1 flex-wrap">
          <Button size="sm" variant={mode === "log" ? "default" : "outline"} className="h-7 text-xs" onClick={() => setMode("log")}>
            Log Attempt
          </Button>
          <Button size="sm" variant={mode === "ptp" ? "default" : "outline"} className="h-7 text-xs" onClick={() => setMode("ptp")}>
            {existingPTP ? "Edit PTP" : "Promise to Pay"}
          </Button>
          <Button size="sm" variant={mode === "followup" ? "default" : "outline"} className="h-7 text-xs" onClick={() => setMode("followup")}>
            Edit Follow-Up
          </Button>
        </div>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onClose}>
          <X className="w-3 h-3" />
        </Button>
      </div>

      {mode === "log" && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div>
            <p className="text-xs text-muted-foreground mb-1">Date</p>
            <Input type="date" className="h-7 text-xs" value={logForm.contact_date} onChange={e => setLogForm({ ...logForm, contact_date: e.target.value })} />
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-1">Method</p>
            <Select value={logForm.contact_method} onValueChange={v => setLogForm({ ...logForm, contact_method: v })}>
              <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(METHOD_LABELS).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-1">Outcome</p>
            <Select value={logForm.outcome} onValueChange={v => setLogForm({ ...logForm, outcome: v })}>
              <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(OUTCOME_LABELS).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-1">Follow-Up Date</p>
            <Input type="date" className="h-7 text-xs" value={logForm.follow_up_date} onChange={e => setLogForm({ ...logForm, follow_up_date: e.target.value })} />
          </div>
          <div className="col-span-2 sm:col-span-3">
            <Input className="h-7 text-xs" placeholder="Notes (optional)" value={logForm.notes} onChange={e => setLogForm({ ...logForm, notes: e.target.value })} />
          </div>
          <div>
            <Button size="sm" className="w-full h-7 text-xs" onClick={() => logMutation.mutate()} disabled={logMutation.isPending}>
              {logMutation.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      )}

      {mode === "ptp" && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {existingPTP && (
            <div className="col-span-full text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
              Editing existing PTP · current status: <strong>{ptpStatusLabel(existingPTP.status)}</strong> · will reset to pending
            </div>
          )}
          <div>
            <p className="text-xs text-muted-foreground mb-1">Promise Date *</p>
            <Input type="date" className="h-7 text-xs" value={ptpForm.promise_date} onChange={e => setPtpForm({ ...ptpForm, promise_date: e.target.value })} />
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-1">Amount ($) *</p>
            <Input type="number" step="0.01" className="h-7 text-xs" placeholder="0.00" value={ptpForm.amount} onChange={e => setPtpForm({ ...ptpForm, amount: e.target.value })} />
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-1">Notes</p>
            <Input className="h-7 text-xs" placeholder="Optional" value={ptpForm.notes} onChange={e => setPtpForm({ ...ptpForm, notes: e.target.value })} />
          </div>
          <div className="flex items-end">
            <Button size="sm" className="w-full h-7 text-xs" onClick={() => ptpMutation.mutate()} disabled={!ptpForm.promise_date || !ptpForm.amount || ptpMutation.isPending}>
              {ptpMutation.isPending ? "Saving…" : existingPTP ? "Update PTP" : "Save PTP"}
            </Button>
          </div>
        </div>
      )}

      {mode === "followup" && (
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <p className="text-xs text-muted-foreground mb-1">Next Follow-Up Date</p>
            <Input type="date" className="h-7 text-xs" value={followUpDate} onChange={e => setFollowUpDate(e.target.value)} />
          </div>
          <Button size="sm" className="h-7 text-xs" onClick={() => followUpMutation.mutate()} disabled={followUpMutation.isPending}>
            {followUpMutation.isPending ? "Saving…" : "Save"}
          </Button>
          {followUpDate && (
            <Button size="sm" variant="outline" className="h-7 text-xs text-red-600" onClick={() => { setFollowUpDate(""); followUpMutation.mutate(); }}>
              Clear
            </Button>
          )}
        </div>
      )}
    </div>
  );
}