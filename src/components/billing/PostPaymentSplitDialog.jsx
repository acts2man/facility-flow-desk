import React, { useState, useEffect, useMemo, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { syncCollectionBalanceFromInvoices } from "@/lib/syncCollectionBalanceFromInvoices";
import { applyDepositAcrossInvoices, markDepositReconciled } from "@/lib/applyDepositAcrossInvoices";
import { computeMixedCheckSplit, needsCheckGroupId, genCheckGroupId } from "@/lib/checkGroupPosting";
import { Loader2, DollarSign, AlertTriangle, CheckCircle2, Building2, Paperclip, Camera, X, FileImage, AlertCircle, Wallet } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import CameraCapture from "./CameraCapture";
import { format } from "date-fns";

const METHOD_OPTIONS = [
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / Bank Transfer" },
  { value: "wire", label: "Wire Transfer" },
  { value: "credit_card", label: "Credit Card" },
  { value: "cash", label: "Cash" },
  { value: "cash_check_undeposited", label: "Cash/Check — Undeposited" },
  { value: "other", label: "Other" },
];

const GL_CODE_SUGGESTIONS = {
  "mastercare_recuperative": "600",
  "mastercare_long_term": "610",
  "private_pay": "620",
  "alta": "630",
  "calaim": "630",
  "asc": "630",
  "ils": "640",
  "kaiser": "640",
  "sutter": "640",
};

/**
 * PostPaymentSplitDialog — Smart multi-invoice payment entry.
 *
 * Creates one AccountingPayment row per invoice allocation (same reference_number).
 * Handles overpayment (or the no-open-invoices case) by holding the remainder as
 * an UNAPPLIED PAYMENT (cash on account): an AccountingPayment with
 * invoice_id = null, llc_id + facility_id stamped so it stays visible in
 * facility-filtered statements and LLC-scoped reports. It can be applied to an
 * invoice later via ApplyPaymentDialog. This replaces the old overpayment →
 * credit-memo path; held cash is recorded as a payment, not a credit.
 */
export default function PostPaymentSplitDialog({ open, onOpenChange, residentId, resident, invoices = [], facilityMap = {}, payerAliases = [], bankTransaction = null }) {
  // When a bank deposit (credit) is passed, this dialog becomes the
  // deposit↔invoice matching bridge: the whole deposit amount must be accounted
  // for (allocated to invoices + remainder held as cash on account), every
  // AccountingPayment row it creates is stamped with bank_transaction_id, and on
  // success the deposit is flipped to reconciled. Reversal of the last linked
  // payment un-reconciles the deposit (PaymentHistory.deleteMutation).
  const isDepositMatch = !!bankTransaction;
  const qc = useQueryClient();
  const { toast } = useToast();

  // Step: "entry" | "overpayment_prompt" | "submitting"
  const [step, setStep] = useState("entry");

  // Payment header fields
  const [payerAliasId, setPayerAliasId] = useState("");
  const [paymentDate, setPaymentDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [method, setMethod] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [notes, setNotes] = useState("");

  // Mixed rent + PNI check: an optional portion of THIS check is a PNI deposit
  // carved out of the total (see checkGroupPosting.js for the math direction).
  // Disabled entirely for the bank-deposit match flow, whose full amount must
  // stay allocated to AccountingPayment rows for reconciliation.
  const [pniEnabled, setPniEnabled] = useState(false);
  const [pniAmount, setPniAmount] = useState("");

  // Per-invoice allocation: { [invoiceId]: string (amount) }
  const [allocations, setAllocations] = useState({});

  // New fields
  const [glCode, setGlCode] = useState("");
  const [llcId, setLlcId] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");

  // Fetch resident data for LLC auto-population
  const { data: residentData } = useQuery({
    queryKey: ["residents", "by-id", residentId],
    queryFn: () => residentId ? base44.entities.Resident.filter({ id: residentId }).then(r => r[0]) : null,
    enabled: !!residentId && open,
  });

  // Active assignment → facility is the source of truth for placement/LLC
  // (resident.assigned_facility_id is a denormalized copy that can be stale; CLAUDE.md §3).
  const { data: activeAssignment } = useQuery({
    queryKey: ["active-assignment", residentId],
    queryFn: () => residentId
      ? base44.entities.Assignment.filter({ resident_id: residentId, status: "active" }).then(a => a?.[0] || null)
      : null,
    enabled: !!residentId && open,
  });
  const { data: assignmentFacilityId = null } = useQuery({
    queryKey: ["assignment-facility", activeAssignment?.bed_id],
    queryFn: async () => {
      const beds = await base44.entities.Bed.filter({ id: activeAssignment.bed_id });
      const roomId = beds?.[0]?.room_id;
      if (!roomId) return null;
      const rooms = await base44.entities.Room.filter({ id: roomId });
      return rooms?.[0]?.facility_id || null;
    },
    enabled: !!activeAssignment?.bed_id && open,
  });

  // Fetch bank accounts for selected LLC
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", llcId],
    queryFn: () => llcId ? base44.entities.BankAccount.filter({ llc_id: llcId }) : Promise.resolve([]),
    enabled: !!llcId && method !== "cash_check_undeposited",
  });

  // Fetch Chart of Accounts for GL Code dropdown
  const { data: coaCodes = [] } = useQuery({
    queryKey: ["chart-of-accounts", llcId],
    queryFn: () => llcId ? base44.entities.ChartOfAccounts.filter({ llc_id: llcId, active: true }) : Promise.resolve([]),
    enabled: !!llcId,
  });

  // Reset on open. When matching a bank deposit, prefill the header from the
  // deposit so the amount/date/reference are locked to the transaction being
  // reconciled (full-match policy).
  useEffect(() => {
    if (open) {
      setStep("entry");
      setPayerAliasId("");
      setPaymentDate(isDepositMatch && bankTransaction.transaction_date
        ? bankTransaction.transaction_date
        : format(new Date(), "yyyy-MM-dd"));
      setMethod(isDepositMatch ? "ach" : "");
      setReferenceNumber(isDepositMatch
        ? (bankTransaction.check_number || bankTransaction.external_id || bankTransaction.description || "")
        : "");
      setTotalAmount(isDepositMatch
        ? String(Math.abs(Number(bankTransaction.amount) || 0))
        : "");
      setNotes("");
      setAllocations({});
      setGlCode("");
      setLlcId("");
      setBankAccountId("");
      setPniEnabled(false);
      setPniAmount("");
    }
  }, [open, isDepositMatch, bankTransaction]);

  // Auto-populate LLC from the resident's facility. Source priority:
  //   active assignment → facility (source of truth)  →  assigned_facility_id (copy).
  // Resolve LLC via facilityMap (already loaded) first, else a Facility fetch.
  // Keyed on `open` so reopening repopulates after the reset effect clears it;
  // `!llcId` guard preserves a value the user typed.
  useEffect(() => {
    if (!open || llcId) return;
    const facilityId =
      assignmentFacilityId ||
      residentData?.assigned_facility_id ||
      resident?.assigned_facility_id ||
      null;
    if (!facilityId) return;
    const fromMap = facilityMap[facilityId]?.llc_id;
    if (fromMap) { setLlcId(fromMap); return; }
    base44.entities.Facility.filter({ id: facilityId }).then(facilities => {
      if (facilities?.[0]?.llc_id) setLlcId(facilities[0].llc_id);
    });
  }, [open, assignmentFacilityId, residentData, resident, facilityMap, llcId]);

  // Auto-suggest GL Code based on selected payer alias
  useEffect(() => {
    if (payerAliasId && payerAliases.length > 0) {
      const selectedAlias = payerAliases.find(a => a.id === payerAliasId);
      if (selectedAlias?.canonical) {
        const suggested = GL_CODE_SUGGESTIONS[selectedAlias.canonical];
        if (suggested && coaCodes.some(coa => coa.code === suggested)) {
          setGlCode(suggested);
        }
      }
    }
  }, [payerAliasId, payerAliases, coaCodes]);

  // SELECTABLE invoices: open/overdue with a positive balance, filtered by the
  // selected payer. This is the only set a payment can be allocated against —
  // paid (balance 0), void, credit-memo and write-off invoices are NOT here, so
  // a settled invoice can never be picked and can never trip the overpayment
  // backstop. (Most relevant to the Deposit Matching "Match to Invoice" flow,
  // which passes the resident's FULL invoice history in unfiltered.)
  const eligibleInvoices = useMemo(() => {
    return invoices.filter(inv =>
      (inv.status === "open" || inv.status === "overdue") &&
      (inv.balance || 0) > 0 &&
      (!payerAliasId || inv.payer_alias_id === payerAliasId)
    ).sort((a, b) => new Date(a.date) - new Date(b.date));
  }, [invoices, payerAliasId]);

  // SETTLED invoices: fully-paid (zero balance) real receivables, shown DISABLED
  // behind a "Show paid" toggle so a user hunting for a specific invoice can see
  // it's already settled instead of it silently vanishing. Never selectable.
  // Void / credit-memo / write-off are excluded entirely — they are not payable
  // receivables and showing them would only confuse.
  const settledInvoices = useMemo(() => {
    return invoices.filter(inv =>
      inv.status !== "void" &&
      inv.invoice_type !== "credit_memo" && inv.status !== "credit_memo" &&
      inv.invoice_type !== "write_off" && inv.status !== "write_off" &&
      (inv.balance || 0) <= 0 &&
      (inv.status === "paid" || inv.status === "open" || inv.status === "overdue") &&
      (!payerAliasId || inv.payer_alias_id === payerAliasId)
    ).sort((a, b) => new Date(a.date) - new Date(b.date));
  }, [invoices, payerAliasId]);

  // "Show paid" toggle — default off so the picker stays focused on actionable
  // (open) invoices; a resident can accumulate dozens of paid months.
  const [showPaid, setShowPaid] = useState(false);

  const parsedTotal = parseFloat(totalAmount) || 0;

  const totalAllocated = useMemo(() => {
    return Object.values(allocations).reduce((s, v) => s + (parseFloat(v) || 0), 0);
  }, [allocations]);

  // PNI portion carved OUT of the check total. Forced to 0 in the deposit-match
  // flow (checkbox is hidden there) so that path's full-allocation invariant —
  // and the reconciliation logic we must not touch — stays intact.
  const pniPortion = (pniEnabled && !isDepositMatch) ? (parseFloat(pniAmount) || 0) : 0;

  // Net the PNI portion out of the money available for invoices + cash on account.
  const split = computeMixedCheckSplit({ checkTotal: parsedTotal, pniPortion, allocated: totalAllocated });
  const invoiceBudget = split.invoiceBudget; // parsedTotal - pniPortion
  const remaining = split.remaining;
  const pniValid = split.pniValid;

  // Determine facility for credit memo:
  // If all allocations are to the same facility → use that facility
  // Otherwise → use resident's assigned_facility_id
  const remainderFacilityId = useMemo(() => {
    const allocatedInvoiceIds = Object.keys(allocations).filter(id => parseFloat(allocations[id]) > 0);
    const facilitiesUsed = [...new Set(
      allocatedInvoiceIds.map(id => {
        const inv = invoices.find(i => i.id === id);
        return inv?.facility_id;
      }).filter(Boolean)
    )];
    if (facilitiesUsed.length === 1) return facilitiesUsed[0];
    return resident?.assigned_facility_id || null;
  }, [allocations, invoices, resident]);

  const setAllocation = (invoiceId, value) => {
    setAllocations(prev => ({ ...prev, [invoiceId]: value }));
  };

  // Auto-fill: distribute total across invoices in order (oldest first)
  const handleAutoFill = () => {
    if (!parsedTotal) return;
    let remaining = parsedTotal;
    const newAllocations = {};
    for (const inv of eligibleInvoices) {
      if (remaining <= 0) break;
      const apply = Math.min(remaining, inv.balance || 0);
      newAllocations[inv.id] = apply.toFixed(2);
      remaining -= apply;
    }
    setAllocations(newAllocations);
  };

  // Validation
  const allocationErrors = useMemo(() => {
    const errors = {};
    for (const inv of eligibleInvoices) {
      const val = parseFloat(allocations[inv.id]) || 0;
      if (val > (inv.balance || 0)) {
        errors[inv.id] = `Exceeds balance of $${(inv.balance || 0).toFixed(2)}`;
      }
    }
    return errors;
  }, [allocations, eligibleInvoices]);

  const hasAllocationErrors = Object.keys(allocationErrors).length > 0;
  const hasAnyAllocation = totalAllocated > 0;
  const isOverpayment = split.isOverpayment; // remaining > cents tolerance
  const isUnderallocated = split.isUnderallocated;

  const fileInputRef = useRef(null);
  const [attachments, setAttachments] = useState([]);
  const [cameraOpen, setCameraOpen] = useState(false);

  const addFiles = (files) => {
    if (!files || files.length === 0) return;
    const newItems = Array.from(files).map(file => ({
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      url: null,
    }));
    setAttachments(prev => [...prev, ...newItems]);
  };

  const removeAttachment = (idx) => {
    setAttachments(prev => {
      const next = [...prev];
      if (next[idx].preview) URL.revokeObjectURL(next[idx].preview);
      next.splice(idx, 1);
      return next;
    });
  };

  const uploadAttachments = async () => {
    const results = [];
    for (let i = 0; i < attachments.length; i++) {
      const item = attachments[i];
      if (item.url) { results.push(item.url); continue; }
      const ext = (item.file?.name || "file").split(".").pop();
      const path = `payment-proofs/${residentId}/${Date.now()}-${i}.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, item.file, { upsert: false });
      if (error) throw new Error(error.message);
      results.push(supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl);
    }
    return results;
  };

  const canSubmit =
    parsedTotal > 0 &&
    method &&
    paymentDate &&
    !hasAllocationErrors &&
    !isUnderallocated &&
    // When a PNI portion is enabled it must be a strict slice: > $0 and < the
    // whole check (otherwise there is nothing to apply to invoices).
    (!pniEnabled || pniValid) &&
    // Either some cash is allocated to invoices, OR there's a positive remainder
    // we can hold as cash on account (covers the "no open invoices" case).
    (hasAnyAllocation || isOverpayment);

  const handleSubmitClick = () => {
    if (!canSubmit) return;
    if (isOverpayment) {
      setStep("overpayment_prompt");
    } else {
      submitMutation.mutate({ holdRemainder: false });
    }
  };

  const submitMutation = useMutation({
    mutationFn: async ({ holdRemainder }) => {
      const user = await resolveCurrentActor(base44);

      // Upload attachments
      const attachmentUrls = attachments.length > 0 ? await uploadAttachments() : [];

      const activeAllocations = eligibleInvoices
        .filter(inv => parseFloat(allocations[inv.id]) > 0)
        .map(inv => ({ invoice: inv, amount: parseFloat(allocations[inv.id]) }));

      // A shared check_group_id links every row this ONE check produces — the
      // split invoice payment rows, any cash-on-account remainder, and any
      // carved-out PNI deposit — so bank reconciliation can exact-sum match the
      // whole physical check. Minted when >1 payment row is created OR a PNI
      // portion exists; a lone single-invoice payment with no PNI needs none.
      const willHoldRemainder = holdRemainder && remaining > 0.005;
      const paymentRowCount = activeAllocations.length + (willHoldRemainder ? 1 : 0);
      const checkGroupId = needsCheckGroupId({ pniPortion, paymentRowCount })
        ? genCheckGroupId()
        : null;
      const pniGroupNote = pniPortion > 0
        ? `Includes $${pniPortion.toFixed(2)} PNI deposit (group ${checkGroupId}).`
        : "";

      // ── ATOMICITY ───────────────────────────────────────────────────────────
      // When a PNI portion exists, write the pni_transaction FIRST. If it fails,
      // nothing else has been posted yet — we simply throw, leaving no half-state.
      // If a LATER write (payment rows / remainder) fails, we delete this PNI row
      // in the catch so the check never lands half-posted. (There is no DB
      // transaction across these entity writes; this compensating cleanup is the
      // same atomicity mechanism the codebase uses for multi-entity saves.)
      let pniTxn = null;
      if (pniPortion > 0) {
        const payerAlias = payerAliases.find(a => a.id === payerAliasId) || null;
        pniTxn = await base44.entities.PniTransaction.create({
          resident_id: residentId,
          llc_id: null,
          txn_type: "deposit", // same enum value the PNI tab's deposit uses
          amount: pniPortion,
          transaction_date: paymentDate,
          description: `PNI portion of check${referenceNumber ? ` #${referenceNumber}` : ""}`,
          source_name: payerAlias?.alias || undefined,
          reference_number: referenceNumber || undefined,
          payment_method: method,
          check_group_id: checkGroupId,
          created_by_email: user?.email ?? null,
        });
      }

      try {
      // Post one AccountingPayment per allocation via the shared helper — same
      // writes as before (bank_transaction_id + shared reference on every row,
      // invoice balance/status flip, billing audit). reconcileDeposit:false: this
      // dialog owns the final flip below, AFTER any cash-on-account remainder, so
      // the "all remainder, no invoice lines" case still reconciles the deposit.
      // checkGroupId stamps every row; pniGroupNote extends each payment's audit.
      const { payments: createdRows } = await applyDepositAcrossInvoices({
        deposit: bankTransaction,
        lines: activeAllocations,
        method,
        reference: referenceNumber,
        paymentDate,
        user,
        notes,
        attachmentUrls,
        reconcileDeposit: false,
        checkGroupId,
        groupAuditNote: pniGroupNote,
      });

      // Trigger undeposited funds alert for cash/check undeposited payments.
      if (method === "cash_check_undeposited") {
        for (const r of createdRows) {
          try {
            await base44.functions.invoke("triggerUnpositedFundsAlert", {
              payment_id: r.id,
              llc_id: r.invoice.llc_id,
              resident_id: r.resident_id,
              amount: r.amount,
              invoice_id: r.invoice.id,
              facility_id: r.invoice.facility_id,
            });
          } catch (alertErr) {
            console.warn("[PostPaymentSplitDialog] Undeposited funds alert failed (non-blocking):", alertErr.message);
          }
        }
      }

      // Overpayment / no-allocation remainder → hold as an UNAPPLIED PAYMENT
      // (cash on account). Recorded as a real AccountingPayment with
      // invoice_id = null — NOT a credit memo. Can be applied to an invoice
      // later via ApplyPaymentDialog.
      if (holdRemainder && remaining > 0.005) {
        // Facility context is best-effort. When none is derivable (resident has
        // no allocations to a facility-bearing invoice AND no assigned facility),
        // fall back to a null facility rather than hard-erroring — matching the
        // single PostPaymentDialog's permissive behavior. The cash-on-account
        // row still posts; it just isn't facility-attributed (edge case only).
        const facilityId = remainderFacilityId || null;

        const firstInvoice = activeAllocations[0]?.invoice;
        // CRITICAL: stamp llc_id + facility_id so the held payment stays visible
        // in facility-filtered statements and LLC-scoped finance reports.
        const heldLlcId = firstInvoice?.llc_id || llcId || (facilityId ? facilityMap[facilityId]?.llc_id : null) || null;

        const heldPayment = await base44.entities.AccountingPayment.create({
          invoice_id: null,
          status: "completed",
          resident_id: residentId,
          // Stamp the same deposit link on the cash-on-account remainder so the
          // ENTIRE deposit (invoice rows + credit) is traceable and reversible.
          bank_transaction_id: bankTransaction?.id || undefined,
          // Same check_group_id as the sibling rows so the whole physical check
          // (invoice rows + cash on account + PNI) sums as one deposit.
          check_group_id: checkGroupId || undefined,
          amount: Math.abs(remaining),
          payment_date: paymentDate,
          method,
          reference_number: referenceNumber || undefined,
          notes: `Unapplied payment (cash on account)${referenceNumber ? ` — Ref ${referenceNumber}` : ""}${
            activeAllocations.length ? `. Remainder after applying $${totalAllocated.toFixed(2)} to invoice(s).` : "."
          }${notes ? ` ${notes}` : ""}`,
          posted_by_email: user?.email,
          attachment_urls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
          customer_id: firstInvoice?.customer_id,
          payer_alias_id: payerAliasId || firstInvoice?.payer_alias_id,
          llc_id: heldLlcId,
          facility_id: facilityId,
        });

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Payment",
          entity_id: heldPayment.id,
          action: "payment_unapplied",
          notes: `Unapplied payment of $${Math.abs(remaining).toFixed(2)} held as cash on account${referenceNumber ? ` (Ref: ${referenceNumber})` : ""}. Facility: ${facilityMap[facilityId]?.name || facilityId}.${pniGroupNote ? ` ${pniGroupNote}` : ""}`,
          performed_by: displayActor(user),
        });
      }

      // Deposit match: now that every AccountingPayment row (invoice rows +
      // cash-on-account remainder) is posted and stamped with bank_transaction_id,
      // flip the originating deposit to reconciled. Field names mirror
      // TransactionReconciliation.jsx exactly; status off 'pending_coding' removes
      // it from the expense-coding queue (intended). has_matched_payments is the
      // queue-filter flag the reverse path (PaymentHistory) clears on un-match.
      if (isDepositMatch) {
        await markDepositReconciled(bankTransaction.id, user);
      }

      // Sync the denormalized CollectionCase.balance_due so the Collections
      // Workspace reflects the new state instantly. The run_collections_automation
      // RPC refreshes balance_due, but only on its daily/on-demand run — so without
      // this call the worklist would stay stale until the next sweep. Auto-closes
      // the case when balance hits zero (the sweep does not). Wrapped: a sync
      // failure never rolls back the payment.
      let collectionSync = null;
      try {
        collectionSync = await syncCollectionBalanceFromInvoices(residentId);
      } catch (syncErr) {
        console.warn("[PostPaymentSplitDialog] collection balance sync failed:", syncErr?.message);
      }
      return { holdRemainder, collectionSync, pniPortion };
      } catch (postErr) {
        // A payment/remainder write failed AFTER the PNI deposit was created —
        // delete the orphan PNI row so the check is never left half-posted, then
        // surface the original error. (Cleanup failure is swallowed so the real
        // cause still reaches the user.)
        if (pniTxn?.id) {
          try {
            await base44.entities.PniTransaction.delete(pniTxn.id);
          } catch (cleanupErr) {
            console.warn("[PostPaymentSplitDialog] PNI cleanup after failed post failed:", cleanupErr?.message);
          }
        }
        throw postErr;
      }
    },
    onSuccess: ({ holdRemainder, collectionSync, pniPortion: postedPni } = {}) => {
      // Invoice + payment caches (existing — keep)
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      // Deposit match: refresh bank-transaction queues so the now-reconciled
      // deposit drops out of the coding/reconciliation lists.
      if (isDepositMatch) qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      // Collections caches — refresh worklist, may satisfy PTPs, may surface
      // a payment_received timeline entry.
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-efforts"] });
      // PNI ledger — refresh so the carved-out deposit shows on the resident's
      // PNI tab / Balance card immediately.
      if (postedPni > 0) qc.invalidateQueries({ queryKey: ["pni-transactions", residentId] });
      const closedNote = collectionSync?.closedCount > 0
        ? ` · ${collectionSync.closedCount} collection case${collectionSync.closedCount === 1 ? "" : "s"} auto-closed`
        : "";
      const pniNote = postedPni > 0 ? ` · $${postedPni.toFixed(2)} to PNI deposit` : "";
      const allocCount = Object.values(allocations).filter(v => parseFloat(v) > 0).length;
      toast({
        title: "Payment posted",
        description: `${allocCount > 0 ? `$${totalAllocated.toFixed(2)} applied across ${allocCount} invoice(s).` : ""}${isOverpayment && holdRemainder ? ` $${remaining.toFixed(2)} held as cash on account (unapplied).` : ""}${pniNote}${closedNote}`.trim() || "Payment recorded.",
      });
      onOpenChange(false);
    },
    onError: (err) => {
      setStep("entry");
      toast({ title: "Error posting payment", description: err.message, variant: "destructive" });
    },
  });

  const facilityLabel = (facilityId) => {
    const fac = facilityMap[facilityId];
    if (!fac) return null;
    return fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-emerald-600" />
            Post Payment — Multiple Invoices
          </DialogTitle>
        </DialogHeader>

        {/* ── OVERPAYMENT PROMPT ────────────────────────────────────── */}
        {step === "overpayment_prompt" && (
          <div className="space-y-4 py-2">
            <div className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-800">Overpayment Detected</p>
                <p className="text-sm text-amber-700 mt-1">
                  Check total: <strong>${parsedTotal.toFixed(2)}</strong>{pniPortion > 0 && <> · PNI deposit: <strong>${pniPortion.toFixed(2)}</strong></>} · Total allocated: <strong>${totalAllocated.toFixed(2)}</strong> · Remaining: <strong>${remaining.toFixed(2)}</strong>
                </p>
              </div>
            </div>

            <p className="text-sm text-foreground font-medium">
              Hold the remaining <strong>${remaining.toFixed(2)}</strong> as an unapplied payment (cash on account) you can apply to an invoice later?
            </p>

            {remainderFacilityId && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span>Cash on account will be attributed to: <strong>{facilityLabel(remainderFacilityId) || remainderFacilityId}</strong></span>
              </div>
            )}

            {!remainderFacilityId && (
              <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-700">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>No facility context could be derived. The cash on account will be held without facility attribution. To attribute it, go back and allocate to an invoice or ensure the resident has an assigned facility.</span>
              </div>
            )}

            <DialogFooter className="flex-col sm:flex-row gap-2 pt-2">
              <Button variant="outline" onClick={() => setStep("entry")}>← Go Back</Button>
              <Button
                variant="outline"
                className="border-red-200 text-red-700 hover:bg-red-50"
                onClick={() => setStep("entry")}
              >
                No — Require Full Allocation
              </Button>
              <Button
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                disabled={submitMutation.isPending}
                onClick={() => submitMutation.mutate({ holdRemainder: true })}
              >
                {submitMutation.isPending
                  ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
                  : `Post Payment + Hold $${remaining.toFixed(2)} as Cash`}
              </Button>
            </DialogFooter>
          </div>
        )}

        {/* ── MAIN ENTRY FORM ───────────────────────────────────────── */}
        {step === "entry" && (
          <div className="space-y-5">
            {/* Payment header */}
            <div className="grid grid-cols-2 gap-3">
              {/* Payer */}
              <div className="col-span-2">
                <Label>Payer</Label>
                <Select value={payerAliasId} onValueChange={setPayerAliasId}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Filter by payer (optional)..." />
                  </SelectTrigger>
                  <SelectContent>
                    {payerAliases.map(a => (
                      <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Total amount */}
              <div>
                <Label>{isDepositMatch ? "Deposit Amount (locked) *" : "Total Payment Amount *"}</Label>
                <div className="flex items-center gap-2 mt-1.5">
                  <span className="text-sm text-muted-foreground">$</span>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={totalAmount}
                    onChange={e => setTotalAmount(e.target.value)}
                    placeholder="0.00"
                    readOnly={isDepositMatch}
                    className={isDepositMatch ? "bg-muted/50 cursor-not-allowed" : ""}
                  />
                </div>
                {isDepositMatch && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Matched to bank deposit — full amount must be accounted for (invoices + cash on account).
                  </p>
                )}
              </div>

              {/* Payment date */}
              <div>
                <Label>Payment Date *</Label>
                <Input
                  type="date"
                  value={paymentDate}
                  onChange={e => setPaymentDate(e.target.value)}
                  className="mt-1.5"
                />
              </div>

              {/* Method */}
              <div>
                <Label>Payment Method *</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select method..." />
                  </SelectTrigger>
                  <SelectContent>
                    {METHOD_OPTIONS.map(m => (
                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Cash/Check Undeposited Warning */}
              {method === "cash_check_undeposited" && (
                <div className="col-span-2 flex gap-2.5 p-3 bg-amber-50 border border-amber-200 rounded-md">
                  <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-amber-800">
                    This payment will not appear on bank statement. A consulting fee transaction will need to be recorded in Finance.
                  </p>
                </div>
              )}

              {/* GL Code */}
              <div>
                <Label>GL Code</Label>
                <Select value={glCode} onValueChange={setGlCode}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select GL code..." />
                  </SelectTrigger>
                  <SelectContent>
                    {coaCodes.map(coa => (
                      <SelectItem key={coa.id} value={coa.code}>
                        {coa.code} — {coa.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* LLC */}
              <div>
                <Label>LLC</Label>
                <Input
                  value={llcId}
                  onChange={e => setLlcId(e.target.value)}
                  placeholder="Auto-populated from resident assignment..."
                  className="mt-1.5"
                />
              </div>

              {/* Bank Account */}
              {method !== "cash_check_undeposited" && (
                <div>
                  <Label>Bank Account</Label>
                  <Select value={bankAccountId} onValueChange={setBankAccountId} disabled={bankAccounts.length === 0}>
                    <SelectTrigger className="mt-1.5">
                      <SelectValue placeholder={bankAccounts.length === 0 ? "No bank accounts found for this LLC" : "Select bank account..."} />
                    </SelectTrigger>
                    <SelectContent>
                      {bankAccounts.map(ba => (
                        <SelectItem key={ba.id} value={ba.id}>
                          {ba.account_name || ba.account_number || "Unknown"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Reference number */}
              <div>
                <Label>Reference / Check Number</Label>
                <Input
                  value={referenceNumber}
                  onChange={e => setReferenceNumber(e.target.value)}
                  placeholder="e.g. Check #1042..."
                  className="mt-1.5"
                />
              </div>

              {/* Notes */}
              <div className="col-span-2">
                <Label>Notes</Label>
                <Textarea
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Optional notes..."
                  className="mt-1.5 h-16"
                />
              </div>

              {/* ── PNI portion (mixed rent + PNI check) ────────────────────────
                  A payer sometimes mails ONE check covering invoice payment(s)
                  AND a PNI deposit. Carve the PNI portion OUT of the check total
                  here so it lands on the PNI ledger AND stays linked to the
                  payment rows via a shared check_group_id. Hidden for the
                  bank-deposit match flow (its full amount must go to payments). */}
              {!isDepositMatch && (
                <div className="col-span-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <Checkbox
                      checked={pniEnabled}
                      onCheckedChange={(v) => { setPniEnabled(!!v); if (!v) setPniAmount(""); }}
                      className="mt-0.5"
                    />
                    <span className="text-sm">
                      <span className="font-medium flex items-center gap-1.5">
                        <Wallet className="w-3.5 h-3.5 text-indigo-600" />
                        This check includes a PNI deposit
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Carve a Personal &amp; Incidental deposit out of this check. It posts to the resident's PNI ledger and stays linked to the invoice payment(s).
                      </span>
                    </span>
                  </label>

                  {pniEnabled && (
                    <div className="mt-3 space-y-2">
                      <div>
                        <Label className="text-xs">PNI portion (carved out of the check) *</Label>
                        <div className="flex items-center gap-2 mt-1.5">
                          <span className="text-sm text-muted-foreground">$</span>
                          <Input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={pniAmount}
                            onChange={e => setPniAmount(e.target.value)}
                            placeholder="0.00"
                            className="flex-1"
                          />
                        </div>
                      </div>

                      {/* Breakdown — makes the math direction unmistakable:
                          check total = to invoices + to PNI. */}
                      {pniPortion > 0 && (
                        pniValid ? (
                          <div className="text-xs bg-white border border-indigo-200 rounded px-3 py-2">
                            <span className="text-muted-foreground">Check total: </span>
                            <span className="font-semibold">${parsedTotal.toFixed(2)}</span>
                            <span className="text-muted-foreground"> = </span>
                            <span className="font-semibold text-emerald-700">${invoiceBudget.toFixed(2)}</span>
                            <span className="text-muted-foreground"> to invoices + </span>
                            <span className="font-semibold text-indigo-700">${pniPortion.toFixed(2)}</span>
                            <span className="text-muted-foreground"> to PNI</span>
                          </div>
                        ) : (
                          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                            ✗ PNI portion must be more than $0 and less than the check total (${parsedTotal.toFixed(2)}).
                          </p>
                        )
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Proof of Payment Attachments */}
              <div className="col-span-2">
                <Label>Proof of Payment</Label>
                <div className="flex gap-2 mt-1.5">
                  <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} className="flex-1 text-xs">
                    <Paperclip className="w-3.5 h-3.5 mr-1.5" />Attach File
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setCameraOpen(true)} className="flex-1 text-xs">
                    <Camera className="w-3.5 h-3.5 mr-1.5" />Take Photo
                  </Button>
                  <input ref={fileInputRef} type="file" accept="image/*,.pdf" multiple className="hidden" onChange={e => addFiles(e.target.files)} />
                </div>
                {attachments.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {attachments.map((item, idx) => (
                      <div key={idx} className="flex items-center gap-2 p-2 bg-muted/40 rounded-md border text-xs">
                        {item.preview
                          ? <img src={item.preview} alt="preview" className="w-8 h-8 object-cover rounded border" />
                          : <FileImage className="w-6 h-6 text-muted-foreground" />
                        }
                        <span className="flex-1 truncate text-xs">{item.file.name}</span>
                        <Button type="button" variant="ghost" size="icon" className="h-5 w-5" onClick={() => removeAttachment(idx)}>
                          <X className="w-2.5 h-2.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Invoice allocation table */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <Label className="text-sm font-semibold">Allocate to Invoices</Label>
                <div className="flex items-center gap-2">
                  {settledInvoices.length > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-xs h-7 text-muted-foreground"
                      onClick={() => setShowPaid(v => !v)}
                    >
                      {showPaid ? "Hide paid" : `Show paid (${settledInvoices.length})`}
                    </Button>
                  )}
                  {parsedTotal > 0 && eligibleInvoices.length > 0 && (
                    <Button variant="outline" size="sm" className="text-xs h-7" onClick={handleAutoFill}>
                      Auto-fill (oldest first)
                    </Button>
                  )}
                </div>
              </div>

              {eligibleInvoices.length === 0 && !showPaid ? (
                <div className="text-sm text-muted-foreground text-center py-6 border rounded-md bg-muted/20">
                  {payerAliasId
                    ? "No open invoices for selected payer."
                    : "No open invoices for this resident."}
                  {settledInvoices.length > 0 && " Use “Show paid” to view settled invoices."}
                </div>
              ) : (
                <div className="border rounded-md divide-y">
                  {eligibleInvoices.length === 0 && (
                    <div className="px-3 py-2.5 text-xs text-muted-foreground bg-muted/20">
                      {payerAliasId ? "No open invoices for selected payer." : "No open invoices for this resident."}
                    </div>
                  )}
                  {eligibleInvoices.map(inv => {
                    const facLabel = facilityLabel(inv.facility_id);
                    const allocated = parseFloat(allocations[inv.id]) || 0;
                    const error = allocationErrors[inv.id];
                    return (
                      <div key={inv.id} className={`px-3 py-2.5 ${error ? "bg-red-50" : allocated > 0 ? "bg-emerald-50/50" : ""}`}>
                        <div className="flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-medium">{inv.number || "—"}</span>
                              <Badge variant="outline" className="text-xs bg-orange-50 text-orange-700 border-orange-200">
                                ${(inv.balance || 0).toFixed(2)} due
                              </Badge>
                              {facLabel && (
                                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                                  <Building2 className="w-3 h-3 shrink-0" />{facLabel}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {inv.date ? format(new Date(inv.date), "MMM d, yyyy") : "—"}
                              {inv.period_start && inv.period_end && ` · Period: ${format(new Date(inv.period_start), "MMM d")} – ${format(new Date(inv.period_end), "MMM d")}`}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-sm text-muted-foreground">$</span>
                            <Input
                              type="number"
                              step="0.01"
                              min="0"
                              max={inv.balance || 0}
                              value={allocations[inv.id] || ""}
                              onChange={e => setAllocation(inv.id, e.target.value)}
                              placeholder="0.00"
                              className={`w-28 text-right ${error ? "border-red-400" : allocated > 0 ? "border-emerald-400" : ""}`}
                            />
                          </div>
                        </div>
                        {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
                      </div>
                    );
                  })}

                  {/* Settled invoices — shown only when "Show paid" is on.
                      DISABLED (no amount input): a paid invoice cannot receive a
                      payment, so it is never selectable. Purely informational so
                      a user can confirm a specific invoice is already settled. */}
                  {showPaid && settledInvoices.map(inv => {
                    const facLabel = facilityLabel(inv.facility_id);
                    return (
                      <div key={inv.id} className="px-3 py-2.5 bg-muted/30 opacity-70">
                        <div className="flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-medium text-muted-foreground line-through">{inv.number || "—"}</span>
                              <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">
                                <CheckCircle2 className="w-3 h-3 mr-1" />Paid — $0 balance
                              </Badge>
                              {facLabel && (
                                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                                  <Building2 className="w-3 h-3 shrink-0" />{facLabel}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {inv.date ? format(new Date(inv.date), "MMM d, yyyy") : "—"}
                              {inv.period_start && inv.period_end && ` · Period: ${format(new Date(inv.period_start), "MMM d")} – ${format(new Date(inv.period_end), "MMM d")}`}
                              {` · Total $${(inv.total || 0).toFixed(2)}`}
                            </p>
                          </div>
                          <div className="shrink-0">
                            <span className="text-xs text-muted-foreground italic">Settled</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Running totals */}
            {parsedTotal > 0 && (
              <div className="border rounded-md divide-y text-sm">
                <div className="flex justify-between px-3 py-2 text-muted-foreground">
                  <span>Check total{pniPortion > 0 ? "" : " entered"}</span>
                  <span className="font-medium text-foreground">${parsedTotal.toFixed(2)}</span>
                </div>
                {pniPortion > 0 && (
                  <div className="flex justify-between px-3 py-2 text-muted-foreground">
                    <span>Less PNI deposit</span>
                    <span className="font-medium text-indigo-700">−${pniPortion.toFixed(2)}</span>
                  </div>
                )}
                {pniPortion > 0 && (
                  <div className="flex justify-between px-3 py-2 text-muted-foreground">
                    <span>Available for invoices</span>
                    <span className="font-medium text-foreground">${invoiceBudget.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex justify-between px-3 py-2 text-muted-foreground">
                  <span>Total allocated</span>
                  <span className={`font-medium ${totalAllocated > 0 ? "text-emerald-700" : "text-foreground"}`}>${totalAllocated.toFixed(2)}</span>
                </div>
                <div className={`flex justify-between px-3 py-2 font-semibold rounded-b-md
                  ${isOverpayment ? "bg-amber-50 text-amber-700" :
                    isUnderallocated ? "bg-red-50 text-red-700" :
                    remaining === 0 && totalAllocated > 0 ? "bg-emerald-50 text-emerald-700" : "text-foreground"}`}>
                  <span className="flex items-center gap-1.5">
                    {isOverpayment && <AlertTriangle className="w-3.5 h-3.5" />}
                    {!isOverpayment && !isUnderallocated && totalAllocated > 0 && <CheckCircle2 className="w-3.5 h-3.5" />}
                    {isOverpayment ? "Remaining (overpayment)" : isUnderallocated ? "Over-allocated" : "Remaining"}
                  </span>
                  <span>${Math.abs(remaining).toFixed(2)}</span>
                </div>
              </div>
            )}

            {isOverpayment && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-1.5">
                ⚠ The remaining ${remaining.toFixed(2)} will be held as an unapplied payment (cash on account) you can apply to an invoice later.
              </p>
            )}

            {isUnderallocated && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                ✗ Allocated amount exceeds total entered. Reduce allocations.
              </p>
            )}

            <CameraCapture
              open={cameraOpen}
              onOpenChange={setCameraOpen}
              onCapture={(file) => addFiles([file])}
            />

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button
                onClick={handleSubmitClick}
                disabled={!canSubmit || submitMutation.isPending}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {submitMutation.isPending
                  ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
                  : isOverpayment
                    ? `Review Overpayment →`
                    : `Post Payment — $${totalAllocated.toFixed(2)}`}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}