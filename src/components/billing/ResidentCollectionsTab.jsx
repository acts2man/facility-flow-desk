import React, { useState, useMemo, useEffect } from "react";
import { isCollectibleInvoice } from "@/lib/collectionsPredicate";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { computePTPStatus } from "@/lib/reportLogic";
import { isUnattributedPayer, payerNameLabel } from "@/lib/collectionsPayer";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { differenceInDays, parseISO, format, isPast } from "date-fns";
import {
  Phone, Mail, MessageSquare, Users, Plus, AlertCircle,
  CheckCircle2, Clock, XCircle, FileText, DollarSign, Calendar, HandCoins
} from "lucide-react";
import BillingFiltersBar from "./BillingFiltersBar";
import { Building2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { resolveLoggedEffort } from "@/lib/collectionEffort";
import { ptpStatusBadgeClass, ptpStatusLabel, isPromise } from "@/lib/ptpStatus";
import ArrangementCard from "@/components/collections/ArrangementCard";
import UsualPaymentMethodCard from "@/components/collections/UsualPaymentMethodCard";
import CollectionsMeetingNotesCard from "@/components/collections/CollectionsMeetingNotesCard";
import { residentPayerIds } from "@/lib/usualPaymentMethod";
import RecordArrangementDialog from "@/components/collections/RecordArrangementDialog";
import { useResidentArrangement, useArrangementMutations } from "@/hooks/usePaymentArrangements";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const METHOD_LABELS = { phone: "Phone", text: "Text", email: "Email", in_person: "In Person", mail: "Mail", other: "Other" };
const OUTCOME_LABELS = {
  no_answer: "No Answer", left_voicemail: "Voicemail", spoke_to_rp: "Spoke to RP",
  payment_promised: "Payment Promised", payment_received: "Payment Received",
  disputed: "Disputed", other: "Other",
};
const fmt = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2 });

function LogActivityDialog({ residentId, collectionCase, onClose, payerAliases }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    contact_date: format(new Date(), "yyyy-MM-dd"),
    contact_method: "phone",
    outcome: "no_answer",
    amount_collected: "",
    notes: "",
    follow_up_date: "",
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const user = await resolveCurrentActor(base44);
      let caseId = collectionCase?.id;

      // Get-or-create the resident's open case through the idempotent, race-safe
      // ensure_collection_case RPC. The old direct CollectionCase.create was not
      // idempotent and could fire more than once per save, colliding with the
      // partial unique index uq_open_case_per_resident and rolling back the whole
      // save. The RPC returns the existing open case id or atomically creates
      // exactly one. Pass the resident's own llc_id (text code, e.g. 'LLC-0006'),
      // or null when unknown — never derive it from anything else here.
      if (!caseId) {
        const residents = await base44.entities.Resident.filter({ id: residentId });
        const resident = residents[0];
        const { data: ensuredCaseId, error: ensureError } = await supabase.rpc("ensure_collection_case", {
          p_resident_id: residentId,
          p_llc_id: resident?.llc_id || null,
        });
        if (ensureError) throw new Error(ensureError.message);
        caseId = ensuredCaseId;
      }

      // Route the effort write through logCollectionEffort (matching the other
      // collections dialogs) so the case counters (attempt_count, last_attempt_*,
      // last_activity_at) and next_follow_up_date all update server-side, and the
      // row is created consistently. p_dry_run:false commits the insert — omitting
      // it defaults to dry_run:true and records nothing ("Effort creation failed").
      //
      // form.contact_method and form.outcome are already the DB's canonical values
      // (the Select options use the exact enum strings — phone|text|email|in_person|
      // mail|other and no_answer|left_voicemail|spoke_to_rp|payment_promised|
      // payment_received|disputed|other), so no label→value remap is needed.
      const resp = await base44.functions.invoke("logCollectionEffort", {
        collection_case_id: caseId,
        contact_method: form.contact_method,
        outcome: form.outcome,
        amount_collected: form.amount_collected ? parseFloat(form.amount_collected) : undefined,
        follow_up_date: form.follow_up_date || undefined,
        contact_date: form.contact_date,
        notes: form.notes || undefined,
        performed_by: displayActor(user),
        dry_run: false,
      });
      resolveLoggedEffort(resp);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["resident-collection-efforts", residentId] });
      toast({ title: "Activity logged" });
      onClose();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Log Collections Activity</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Date</Label>
              <Input type="date" className="mt-0.5 h-8 text-xs" value={form.contact_date} onChange={e => setForm({ ...form, contact_date: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">Method</Label>
              <Select value={form.contact_method} onValueChange={v => setForm({ ...form, contact_method: v })}>
                <SelectTrigger className="mt-0.5 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(METHOD_LABELS).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Outcome</Label>
              <Select value={form.outcome} onValueChange={v => setForm({ ...form, outcome: v })}>
                <SelectTrigger className="mt-0.5 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(OUTCOME_LABELS).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Amount Collected ($)</Label>
              <Input type="number" step="0.01" placeholder="0.00" className="mt-0.5 h-8 text-xs" value={form.amount_collected} onChange={e => setForm({ ...form, amount_collected: e.target.value })} />
            </div>
          </div>
          <div>
            <Label className="text-xs">Follow-Up Date (optional)</Label>
            <Input type="date" className="mt-0.5 h-8 text-xs" value={form.follow_up_date} onChange={e => setForm({ ...form, follow_up_date: e.target.value })} />
          </div>
          <div>
            <Label className="text-xs">Notes</Label>
            <textarea className="w-full mt-0.5 min-h-[60px] rounded-md border border-input bg-transparent px-3 py-2 text-xs resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Notes..." />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={saveMutation.isPending}>Cancel</Button>
          <Button size="sm" onClick={() => { if (!saveMutation.isPending) saveMutation.mutate(); }} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? "Saving..." : "Log Activity"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Handles both Create and Edit PTP
function PTPDialog({ residentId, payerAliases, existingPTP, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isEdit = !!existingPTP;
  const [form, setForm] = useState({
    payer_alias_id: existingPTP?.payer_alias_id || "",
    amount: existingPTP?.amount?.toString() || "",
    promise_date: existingPTP?.promise_date || "",
    notes: existingPTP?.notes || "",
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const user = await resolveCurrentActor(base44);
      const alias = payerAliases.find(a => a.id === form.payer_alias_id);

      if (isEdit) {
        await base44.entities.PromiseToPay.update(existingPTP.id, {
          amount: parseFloat(form.amount),
          promise_date: form.promise_date,
          notes: form.notes || undefined,
          status: "pending", // reset to pending on edit
        });
      } else {
        const existingCases = await base44.entities.CollectionCase.filter({ resident_id: residentId });
        let collectionCase = existingCases.find(c => c.payer_alias_id === form.payer_alias_id && c.status !== "closed")
                          || existingCases.find(c => c.status !== "closed")
                          || existingCases[0];
        if (!collectionCase) {
          const residents = await base44.entities.Resident.filter({ id: residentId });
          const resident = residents[0];
          collectionCase = await base44.entities.CollectionCase.create({
            resident_id: residentId,
            payer_alias_id: form.payer_alias_id,
            payer_name: alias?.alias || "",
            llc_id: resident?.llc_id || "",
            facility_id: resident?.assigned_facility_id || undefined,
            status: "active",
            balance_due: parseFloat(form.amount),
          });
        }
        await base44.entities.PromiseToPay.create({
          resident_id: residentId,
          payer_alias_id: form.payer_alias_id,
          payer_name: alias?.alias || "",
          collection_case_id: collectionCase.id,
          amount: parseFloat(form.amount),
          promise_date: form.promise_date,
          status: "pending",
          notes: form.notes || undefined,
          created_by: user?.email,
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-ptp", residentId] });
      qc.invalidateQueries({ queryKey: ["report-ptps"] });
      toast({ title: isEdit ? "Promise updated" : "Promise to Pay recorded" });
      onClose();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{isEdit ? "Edit Promise to Pay" : "Add Promise to Pay"}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {!isEdit && (
            <div>
              <Label className="text-xs">Payer *</Label>
              <Select value={form.payer_alias_id} onValueChange={v => setForm({ ...form, payer_alias_id: v })}>
                <SelectTrigger className="mt-0.5 h-8 text-xs"><SelectValue placeholder="Select payer..." /></SelectTrigger>
                <SelectContent>{payerAliases.map(a => <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {isEdit && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
              Editing existing PTP for <strong>{payerNameLabel(existingPTP.payer_name)}</strong> — status will reset to pending.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Amount Promised ($) *</Label>
              <Input type="number" step="0.01" className="mt-0.5 h-8 text-xs" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">Promise Date *</Label>
              <Input type="date" className="mt-0.5 h-8 text-xs" value={form.promise_date} onChange={e => setForm({ ...form, promise_date: e.target.value })} />
            </div>
          </div>
          <div>
            <Label className="text-xs">Notes</Label>
            <textarea className="w-full mt-0.5 min-h-[50px] rounded-md border border-input bg-transparent px-3 py-2 text-xs resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Optional notes..." />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={() => saveMutation.mutate()} disabled={(!isEdit && !form.payer_alias_id) || !form.amount || !form.promise_date || saveMutation.isPending}>
            {saveMutation.isPending ? "Saving..." : isEdit ? "Update Promise" : "Save Promise"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * ChooseArrangementCaseDialog — which payer's balance is the arrangement against?
 *
 * An arrangement is PAYER-SCOPED, and the scoping is the case: the plan row
 * hangs off `collection_case_id`, and the case is what carries the payer. A
 * resident can hold more than one open case (49 of 179 open cases involve two
 * or more payers), so taking the first one silently would file "$25 a month"
 * against the wrong balance — and there is one active plan per case, so the
 * mistake is not one a second arrangement could paper over.
 *
 * So it is asked, plainly, and only when there is genuinely a choice. One open
 * case goes straight to the form.
 */
function ChooseArrangementCaseDialog({ cases, residentName, aliasNameById, onPick, onClose }) {
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Which payer is this arrangement with?</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          {residentName || "This resident"} has more than one open collection case. An arrangement is
          recorded against one payer's balance, so pick the payer who agreed to it.
        </p>
        <div className="space-y-2">
          {cases.map(c => {
            const label = payerNameLabel(c.payer_name || aliasNameById[c.payer_alias_id] || "");
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onPick(c)}
                className="w-full text-left rounded-md border px-3 py-2.5 transition-colors hover:border-blue-400 hover:bg-blue-50/60"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className={`font-medium text-sm ${isUnattributedPayer(c) ? "text-muted-foreground italic" : ""}`}>
                    {label}
                  </span>
                  <span className="text-xs font-semibold text-red-700 shrink-0">{fmt(c.balance_due)}</span>
                </span>
                <span className="block text-xs text-muted-foreground mt-0.5">
                  Case opened {c.created_date ? format(parseISO(c.created_date), "MMM d, yyyy") : "—"}
                  {c.next_follow_up_date && <> · Follow-up {format(parseISO(c.next_follow_up_date), "MMM d")}</>}
                </span>
              </button>
            );
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditFollowUpDialog({ activeCase, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [date, setDate] = useState(activeCase?.next_follow_up_date || "");

  const saveMutation = useMutation({
    mutationFn: () => base44.entities.CollectionCase.update(activeCase.id, { next_follow_up_date: date || null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: "Follow-up date updated" });
      onClose();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-xs">
        <DialogHeader><DialogTitle>Edit Follow-Up Date</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Next Follow-Up Date</Label>
            <Input type="date" className="mt-1 h-8 text-sm" value={date} onChange={e => setDate(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          {date && <Button variant="ghost" size="sm" className="text-red-600" onClick={() => { setDate(""); }}>Clear</Button>}
          <Button size="sm" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ResidentCollectionsTab({ residentId, resident, payerFilter = "all", payerOptions = [], onPayerFilterChange, facilityFilter = "all", facilityOptions = [], onFacilityFilterChange, facilityMap = {}, autoOpenLogActivity, autoOpenPTP, onAutoHandled }) {
  const who = usePersonLabel();
  const { toast } = useToast();
  const qc = useQueryClient();
  // Use shared payerFilter from parent; fall back to local state for standalone usage
  const selectedPayerId = payerFilter;
  const [logActivityOpen, setLogActivityOpen] = useState(false);
  const [ptpDialogOpen, setPtpDialogOpen] = useState(false);
  const [editingPTP, setEditingPTP] = useState(null); // null = create, ptp obj = edit
  const [editFollowUpOpen, setEditFollowUpOpen] = useState(false);
  const [arrangementOpen, setArrangementOpen] = useState(false);
  // The case the arrangement is being recorded against — chosen, not assumed,
  // when the resident holds more than one open case.
  const [arrangementCase, setArrangementCase] = useState(null);
  const [choosePayerOpen, setChoosePayerOpen] = useState(false);
  const [selectedCase, setSelectedCase] = useState(null);

  // Auto-open dialogs when triggered from InvoiceList
  useEffect(() => {
    if (autoOpenLogActivity) { setLogActivityOpen(true); onAutoHandled?.(); }
  }, [autoOpenLogActivity]);

  useEffect(() => {
    if (autoOpenPTP) { setEditingPTP(null); setPtpDialogOpen(true); onAutoHandled?.(); }
  }, [autoOpenPTP]);

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
  });

  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 100),
    enabled: !!residentId,
  });

  const { data: cases = [] } = useQuery({
    queryKey: ["collection-cases", "by-resident", residentId],
    queryFn: () => base44.entities.CollectionCase.filter({ resident_id: residentId }, "-created_date", 50),
    enabled: !!residentId,
  });

  const { data: efforts = [] } = useQuery({
    queryKey: ["resident-collection-efforts", residentId],
    queryFn: () => base44.entities.CollectionEffort.filter({ resident_id: residentId }, "-contact_date", 100),
    enabled: !!residentId,
  });

  const { data: ptps = [] } = useQuery({
    queryKey: ["resident-ptp", residentId],
    queryFn: () => base44.entities.PromiseToPay.filter({ resident_id: residentId }, "-promise_date", 50),
    enabled: !!residentId,
  });

  // Exclude soft-deleted (voided) payments: a phantom payment must not satisfy a
  // promise-to-pay or otherwise make an account look more paid than it is
  // (feeds computePTPStatus → active/broken-PTP + dunning eligibility below).
  const { data: payments = [] } = useQuery({
    queryKey: ["accounting-payments", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingPayment
      .filter({ resident_id: residentId }, "-payment_date", 200)
      .then(rows => (rows || []).filter(p => !p.is_soft_deleted)),
    enabled: !!residentId,
  });

  // Payers with open invoices or cases for this resident
  const relevantPayerIds = useMemo(() => {
    const ids = new Set();
    cases.forEach(c => { if (c.payer_alias_id) ids.add(c.payer_alias_id); });
    return ids;
  }, [cases]);

  const availablePayers = useMemo(() => {
    return payerAliases.filter(a => a.active !== false);
  }, [payerAliases]);

  // Source of truth: collectible open invoices — must match Open Invoices report exactly
  const openInvoices = useMemo(() =>
    invoices.filter(i =>
      isCollectibleInvoice(i) &&
      (facilityFilter === "all" || i.facility_id === facilityFilter)
    ),
    [invoices, facilityFilter]
  );

  // Filter by selected payer
  const filteredCases = useMemo(() =>
    selectedPayerId === "all" ? cases : cases.filter(c => c.payer_alias_id === selectedPayerId),
    [cases, selectedPayerId]
  );

  const filteredEfforts = useMemo(() => {
    if (selectedPayerId === "all") return efforts;
    const caseIds = new Set(filteredCases.map(c => c.id));
    return efforts.filter(e => caseIds.has(e.collection_case_id));
  }, [efforts, filteredCases, selectedPayerId]);

  // Actual promises only. A `recorded` row is a MasterCare remittance line —
  // money already sent — so it belongs to neither the "Promises to Pay" card
  // nor the Active / Broken counts, and its Edit button would have rewritten a
  // payment record into a pending commitment. `isPromise` is the single guard
  // (lib/ptpStatus).
  const realPromises = useMemo(() => ptps.filter(isPromise), [ptps]);

  // Payer-filtered promises. Unattributed promises (no payer_alias_id) are KEPT
  // when a specific payer is selected: they belong to this resident but we
  // genuinely don't know which payer they're against, so dropping them would
  // understate Active / Broken Promises. They render with a "Not attributed"
  // label so it's visible why they're in the list.
  const filteredPTPs = useMemo(() =>
    selectedPayerId === "all"
      ? realPromises
      : realPromises.filter(p => p.payer_alias_id === selectedPayerId || isUnattributedPayer(p)),
    [realPromises, selectedPayerId]
  );

  // Summary stats. PTP status goes through computePTPStatus rather than the
  // stored column: a promise is kept only when a real payment says so. The
  // exceptions it does honor (`recorded`, `kept_late`, `partial`) are states the
  // payment test cannot see, and none of them counts as active or broken here.
  const today = format(new Date(), "yyyy-MM-dd");
  const totalOutstanding = openInvoices.reduce((s, i) => s + (i.balance || 0), 0);
  const overdueInvoices = openInvoices.filter(i => i.due_date && differenceInDays(new Date(), parseISO(i.due_date)) > 0);
  const overdueAmount = overdueInvoices.reduce((s, i) => s + (i.balance || 0), 0);
  const activePTPs = filteredPTPs.filter(p => computePTPStatus(p, payments, today) === "pending");
  const brokenPTPs = filteredPTPs.filter(p => computePTPStatus(p, payments, today) === "broken");
  const openCases = useMemo(() => filteredCases.filter(c => c.status !== "closed"), [filteredCases]);
  const activeCase = openCases[0] || null;
  const nextFollowUp = activeCase?.next_follow_up_date;

  // collection_case carries payer_name, but not always — fall back to the alias.
  const aliasNameById = useMemo(
    () => Object.fromEntries(payerAliases.map(a => [a.id, a.alias])),
    [payerAliases]
  );

  // The resident's payment arrangement, found through their open cases. The
  // period verdict is payment_plan_period_status() — the same function the
  // collections sweep runs — so this card and the daily queue cannot disagree.
  const {
    plan: arrangement,
    status: arrangementStatus,
    isLoading: arrangementLoading,
  } = useResidentArrangement(residentId);
  const { cancel: cancelArrangement } = useArrangementMutations();

  const residentName = resident
    ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim()
    : "";

  /**
   * Open the arrangement form on the right case.
   *
   * A plan attaches to a case and the case is what carries the payer, so one
   * open case goes straight through and several become a question. Never a
   * guess: the residents who most need an arrangement are the ones with two
   * payers pulling at the same balance.
   */
  const startRecordArrangement = () => {
    if (openCases.length === 0) return;
    if (openCases.length === 1) {
      setArrangementCase(openCases[0]);
      setArrangementOpen(true);
      return;
    }
    setChoosePayerOpen(true);
  };

  // The offer to record one is withdrawn while a plan is on file (the card is
  // then the whole story, and the database allows one active plan per case) and
  // while we do not yet know whether there is one.
  const canOfferArrangement = openCases.length > 0 && !arrangement && !arrangementLoading;

  const updatePTPStatus = useMutation({
    mutationFn: ({ id, status }) => base44.entities.PromiseToPay.update(id, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-ptp", residentId] });
      toast({ title: "Promise updated" });
    },
  });

  return (
    <div className="space-y-4">
      {/* Payer + Facility Filter */}
      <BillingFiltersBar
        payerOptions={payerOptions}
        facilityOptions={facilityOptions}
        payerValue={selectedPayerId}
        onPayerChange={onPayerFilterChange || (() => {})}
        facilityValue={facilityFilter}
        onFacilityChange={onFacilityFilterChange || (() => {})}
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: "Total Outstanding", value: fmt(totalOutstanding), color: totalOutstanding > 0 ? "text-red-600" : "text-emerald-600" },
          { label: "Overdue Amount", value: fmt(overdueAmount), color: overdueAmount > 0 ? "text-red-700 font-bold" : "text-muted-foreground" },
          { label: "Open Invoices", value: openInvoices.length, color: "text-foreground" },
          { label: "Next Follow-Up", value: nextFollowUp ? format(parseISO(nextFollowUp), "MMM d") : "—", color: nextFollowUp && isPast(parseISO(nextFollowUp)) ? "text-red-600" : "text-foreground" },
          { label: "Active Promises", value: activePTPs.length, color: activePTPs.length > 0 ? "text-amber-600" : "text-muted-foreground" },
          { label: "Broken Promises", value: brokenPTPs.length, color: brokenPTPs.length > 0 ? "text-red-600" : "text-muted-foreground" },
        ].map(s => (
          <Card key={s.label}>
            <CardContent className="p-3 text-center">
              <p className={`text-lg font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Quick Actions */}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => { setSelectedCase(activeCase); setLogActivityOpen(true); }}>
          <Phone className="w-3.5 h-3.5 mr-1.5" />Log Activity
        </Button>
        <Button size="sm" variant="outline" onClick={() => { setEditingPTP(null); setPtpDialogOpen(true); }}>
          <DollarSign className="w-3.5 h-3.5 mr-1.5" />Add Promise to Pay
        </Button>
        <Button size="sm" variant="outline" onClick={() => { setEditFollowUpOpen(true); }}>
          <Calendar className="w-3.5 h-3.5 mr-1.5" />{nextFollowUp ? "Edit Follow-Up" : "Set Follow-Up"}
        </Button>
        {/* The residents who need an arrangement are usually the ones NOT in
            today's queue, so it cannot only be reachable from the queue. */}
        {canOfferArrangement && (
          <Button size="sm" variant="outline" onClick={startRecordArrangement}>
            <HandCoins className="w-3.5 h-3.5 mr-1.5" />Record arrangement
          </Button>
        )}
        {nextFollowUp && (
          <div className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border ${isPast(parseISO(nextFollowUp)) ? "bg-red-50 border-red-200 text-red-700" : "bg-amber-50 border-amber-200 text-amber-700"}`}>
            <Calendar className="w-3.5 h-3.5" />
            Follow-up: {format(parseISO(nextFollowUp), "MMM d, yyyy")}
          </div>
        )}
      </div>

      {/* Notes typed in the Collections Review meeting (2026-12-16). */}
      <CollectionsMeetingNotesCard residentId={residentId} />

      {/* Usual payment method (TKT-01039): a payer that always pays on its own
          is not chased before the due date or inside grace. */}
      <UsualPaymentMethodCard
        residentId={residentId}
        payerIds={residentPayerIds({ invoices, cases })}
        aliasNameById={aliasNameById}
      />

      {/* Payment arrangement. Above the invoices deliberately: it is the thing
          that explains why this account behaves the way it does, and it used to
          live nowhere but the accountant's memory. */}
      <ArrangementCard
        plan={arrangement}
        status={arrangementStatus}
        isLoading={arrangementLoading}
        onRecord={openCases.length > 0 ? startRecordArrangement : undefined}
        onCancel={() => {
          if (window.confirm("Cancel this arrangement? The account returns to the normal collections ladder.")) {
            cancelArrangement.mutate(
              { planId: arrangement.id },
              {
                onSuccess: () => toast({ title: "Arrangement cancelled" }),
                onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
              }
            );
          }
        }}
      />
      {!arrangement && openCases.length === 0 && (
        <p className="text-xs text-muted-foreground -mt-2">
          An arrangement is recorded against a collection case, and this resident has no open one.
          Log a collections activity above to open one first.
        </p>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        {/* Open Invoices */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <FileText className="w-4 h-4" />Open Invoices
              {openInvoices.length > 0 && <Badge className="bg-red-100 text-red-700 border-0 text-xs">{openInvoices.length}</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {openInvoices.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-4">No open invoices.</p>
            ) : (
              <div className="space-y-2">
                {openInvoices.slice(0, 8).map(inv => {
                  const daysOverdue = inv.due_date ? differenceInDays(new Date(), parseISO(inv.due_date)) : null;
                  return (
                    <div key={inv.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-muted/30 text-xs gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="font-medium">{inv.number || "Draft"}</p>
                          {inv.facility_id && facilityMap[inv.facility_id] && (
                            <span className="inline-flex items-center gap-0.5 text-xs text-slate-500 bg-slate-100 border border-slate-200 px-1 py-0 rounded">
                              <Building2 className="w-2.5 h-2.5" />
                              {facilityMap[inv.facility_id].home_number ? `#${facilityMap[inv.facility_id].home_number}` : facilityMap[inv.facility_id].name.slice(0, 10)}
                            </span>
                          )}
                        </div>
                        <p className="text-muted-foreground">
                          {inv.date ? format(parseISO(inv.date), "MMM d, yyyy") : "—"}
                          {inv.due_date && <span> · Due {format(parseISO(inv.due_date), "MMM d")}</span>}
                        </p>
                      </div>
                      {daysOverdue !== null && daysOverdue > 0 && (
                        <Badge variant="outline" className="text-xs bg-red-50 text-red-700 border-red-200 shrink-0">
                          {daysOverdue}d overdue
                        </Badge>
                      )}
                      <span className="font-semibold text-red-700 shrink-0">{fmt(inv.balance)}</span>
                    </div>
                  );
                })}
                {openInvoices.length > 8 && <p className="text-xs text-muted-foreground text-center">+{openInvoices.length - 8} more</p>}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Promises to Pay */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />Promises to Pay
            </CardTitle>
          </CardHeader>
          <CardContent>
            {filteredPTPs.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-4">No promises recorded.</p>
            ) : (
              <div className="space-y-2">
                {filteredPTPs.map(ptp => {
                  const computedStatus = computePTPStatus(ptp, payments, today);
                  return (
                  <div key={ptp.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-muted/30 text-xs gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge variant="outline" className={`text-xs ${ptpStatusBadgeClass(computedStatus)}`}>
                          {ptpStatusLabel(computedStatus)}
                        </Badge>
                        <span className={isUnattributedPayer(ptp) ? "text-muted-foreground/70 italic" : "text-muted-foreground"}>
                          {payerNameLabel(ptp.payer_name)}
                        </span>
                      </div>
                      {/* A `recorded` row is a remittance line, not a promise:
                          it has a payment date, and nobody said "by". */}
                      <p className="text-muted-foreground mt-0.5">
                        {isPromise(computedStatus) ? "By" : "Recorded"}{" "}
                        {ptp.promise_date ? format(parseISO(ptp.promise_date), "MMM d, yyyy") : "—"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="font-semibold">{fmt(ptp.amount)}</span>
                      {/* Only a pending promise can be edited: a kept or broken
                          one is history, and a new promise gets its own row. */}
                      {computedStatus === "pending" && (
                        <div className="flex gap-1">
                          <Button variant="ghost" size="sm" className="h-6 text-xs px-1.5 text-blue-600 hover:text-blue-700" onClick={() => { setEditingPTP(ptp); setPtpDialogOpen(true); }}>Edit</Button>
                          <Button variant="ghost" size="sm" title="Mark promise broken" className="h-6 text-xs px-1.5 text-red-500 hover:text-red-600" onClick={() => updatePTPStatus.mutate({ id: ptp.id, status: "broken" })}>✗</Button>
                        </div>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Collections Activity Timeline */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Clock className="w-4 h-4" />Collections Activity
            {filteredEfforts.length > 0 && <span className="text-xs text-muted-foreground font-normal">({filteredEfforts.length} entries)</span>}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {filteredEfforts.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">No collections activity logged. Use "Log Activity" above to start tracking.</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {filteredEfforts.map(effort => (
                <div key={effort.id} className="flex items-start gap-2 px-3 py-2 rounded-lg border text-xs">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium">{effort.contact_date ? format(parseISO(effort.contact_date), "MMM d, yyyy") : "—"}</span>
                      <Badge variant="outline" className="text-xs py-0">{METHOD_LABELS[effort.contact_method] || effort.contact_method}</Badge>
                      <span className="text-muted-foreground">{effort.outcome === "note" ? "Collections note" : (OUTCOME_LABELS[effort.outcome] || effort.outcome)}</span>
                      {effort.amount_collected > 0 && <span className="text-emerald-600 font-medium">{fmt(effort.amount_collected)} collected</span>}
                    </div>
                    {effort.notes && <p className="text-muted-foreground mt-0.5 italic">{effort.notes}</p>}
                    {effort.performed_by && <p className="text-muted-foreground/60 mt-0.5">{who(effort.performed_by)}</p>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialogs */}
      {logActivityOpen && (
        <LogActivityDialog
          residentId={residentId}
          collectionCase={selectedCase}
          payerAliases={availablePayers}
          onClose={() => { setLogActivityOpen(false); setSelectedCase(null); }}
        />
      )}
      {ptpDialogOpen && (
        <PTPDialog
          residentId={residentId}
          payerAliases={availablePayers}
          existingPTP={editingPTP}
          onClose={() => { setPtpDialogOpen(false); setEditingPTP(null); }}
        />
      )}
      {editFollowUpOpen && activeCase && (
        <EditFollowUpDialog
          activeCase={activeCase}
          onClose={() => setEditFollowUpOpen(false)}
        />
      )}
      {choosePayerOpen && (
        <ChooseArrangementCaseDialog
          cases={openCases}
          residentName={residentName}
          aliasNameById={aliasNameById}
          onPick={(c) => { setChoosePayerOpen(false); setArrangementCase(c); setArrangementOpen(true); }}
          onClose={() => setChoosePayerOpen(false)}
        />
      )}
      {arrangementCase && (
        <RecordArrangementDialog
          open={arrangementOpen}
          onOpenChange={(next) => { setArrangementOpen(next); if (!next) setArrangementCase(null); }}
          collectionCase={arrangementCase}
          residentName={residentName}
        />
      )}
    </div>
  );
}