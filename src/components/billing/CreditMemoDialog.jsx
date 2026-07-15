import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { format } from "date-fns";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";
import { getPrimaryProfile } from "@/lib/payerCanonical";
import { Loader2 } from "lucide-react";

// Bad debt is handled as a dedicated write_off invoice_type (NOT a credit memo)
const CREDIT_REASONS = [
  { value: "billing_adjustment", label: "Billing Adjustment" },
  { value: "courtesy_credit", label: "Courtesy Credit" },
  { value: "overpayment", label: "Overpayment" },
  { value: "other", label: "Other" },
];

// CreditMemoDialog operates in two modes:
//   1. Invoice mode (invoice != null) — the existing per-invoice Credit Memo /
//      Bad Debt Write-Off flow. Behavior is unchanged.
//   2. Standalone / account-credit mode (invoice == null, profiles provided) —
//      issues a resident-level UNAPPLIED credit memo (applied_to_invoice_id =
//      null) for goodwill/PR credits. Payer context (facility_id, customer_id,
//      payer_alias_id) is derived from a chosen active billing profile the same
//      way InvoiceFormDialog resolves it for invoice creation.
export default function CreditMemoDialog({
  open,
  onOpenChange,
  invoice,
  residentId,
  initialMode = "credit_memo",
  profiles = [],
  payerAliases = [],
  resident = null,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Author attribution for auto-notes — sourced the same way ResidentNotesTab does.
  const { actualUser, actualFunctionalRole } = useAuth();
  const noteAuthorUserId = actualUser?.id ?? null;
  const noteAuthorRole = actualFunctionalRole ?? null;
  const standalone = !invoice;
  const [reason, setReason] = useState("");
  // Free-text reason captured when the reason Select === "other" (required).
  const [otherReason, setOtherReason] = useState("");
  const [amount, setAmount] = useState((invoice?.balance || 0).toString());
  const [mode, setMode] = useState(initialMode);
  // applyToInvoice: when true (default), credit is immediately applied to the invoice
  const [applyToInvoice, setApplyToInvoice] = useState(true);
  // Standalone mode: which active billing profile's payer the credit is issued against
  const [selectedProfileId, setSelectedProfileId] = useState("");

  // Customers — needed only in standalone mode to resolve payer_alias -> customer
  // by canonical_key, mirroring InvoiceFormDialog's usePayerResolution.
  const { data: customers = [] } = useQuery({
    queryKey: ["accounting-customers"],
    queryFn: () => base44.entities.AccountingCustomer.list(),
    enabled: open && standalone,
  });

  const activeProfiles = useMemo(
    () => (profiles || []).filter(p => p && p.status === "active"),
    [profiles]
  );

  // Resolve the selected profile's payer / customer / facility (standalone only).
  const selectedProfile = useMemo(
    () => activeProfiles.find(p => p.id === selectedProfileId) || null,
    [activeProfiles, selectedProfileId]
  );
  const resolvedAlias = useMemo(
    () => (selectedProfile?.payer_alias_id
      ? payerAliases.find(a => a.id === selectedProfile.payer_alias_id) || null
      : null),
    [selectedProfile, payerAliases]
  );
  const resolvedCustomer = useMemo(
    () => (resolvedAlias
      ? customers.find(c => c.canonical_key === resolvedAlias.canonical) || null
      : null),
    [resolvedAlias, customers]
  );
  // facility_id derives from the resident's assigned facility — same source of
  // truth InvoiceFormDialog uses; LLC is resolved server-side from facility_id.
  const resolvedFacilityId = resident?.assigned_facility_id || null;

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setOtherReason("");
      if (standalone) {
        setReason("courtesy_credit");
        setAmount("");
        setApplyToInvoice(false);
      } else {
        setReason("");
        setApplyToInvoice(true);
        setAmount((invoice?.balance || 0).toString());
      }
    }
  }, [open, invoice?.balance, initialMode, standalone]);

  // Default the standalone payer to the primary profile once profiles load.
  // Mirrors InvoiceFormDialog's late-loading autofill: never overwrite a pick.
  useEffect(() => {
    if (!open || !standalone) return;
    if (selectedProfileId) return;
    const primary = getPrimaryProfile(profiles, payerAliases);
    const id = primary?.id || activeProfiles[0]?.id || "";
    if (id) setSelectedProfileId(id);
  }, [open, standalone, profiles, payerAliases, activeProfiles, selectedProfileId]);

  const isWriteOff = mode === "write_off";

  // When the reason is "Other", a free-text write-in is required and becomes the
  // human-facing reason used in notes / audit text. The stored credit_reason
  // column keeps the code ("other"); the write-in is preserved in the note body.
  const isOther = reason === "other";
  const otherReasonTrimmed = otherReason.trim();
  const effectiveReasonLabel = isOther
    ? otherReasonTrimmed
    : (CREDIT_REASONS.find(r => r.value === reason)?.label || reason);

  // Auto-note helper — writes a "Billing — General" note on the resident and
  // refreshes the Notes tab. Non-blocking: a note failure never rolls back the
  // credit that was already created.
  const createBillingNote = async (body, llcId) => {
    try {
      await base44.entities.ResidentNote.create({
        resident_id: residentId,
        llc_id: llcId ?? null,
        note_type: "billing_general",
        body,
        author_user_id: noteAuthorUserId,
        author_role: noteAuthorRole,
        pinned: false,
        attachments: [],
        thread: [],
      });
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
    } catch (noteErr) {
      console.warn("[CreditMemoDialog] auto-note failed (non-blocking):", noteErr?.message);
    }
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      // ── Standalone account-credit path (no source invoice) ──────────────
      if (standalone) {
        if (!reason) throw new Error("Please select a reason");
        if (isOther && !otherReasonTrimmed) throw new Error("Please specify the reason");
        if (!amount) throw new Error("Please enter an amount");
        const creditAmount = parseFloat(amount);
        if (isNaN(creditAmount) || creditAmount <= 0) throw new Error("Amount must be greater than 0");
        if (!selectedProfile) throw new Error("Please select a payer");

        const facility_id = resolvedFacilityId;
        if (!facility_id) {
          throw new Error("This resident has no active facility assignment, so a credit cannot be issued. Please assign the resident to a bed first.");
        }
        const payer_alias_id = resolvedAlias?.id || null;
        if (!payer_alias_id) {
          throw new Error("The selected billing profile has no payer alias. Choose a different payer.");
        }
        const customer_id = resolvedCustomer?.id || null;
        if (!customer_id) {
          throw new Error("No customer is linked to the selected payer. Choose a different payer.");
        }

        const user = await resolveCurrentActor(base44);
        const reasonLabel = effectiveReasonLabel;

        // Two-phase create: claim an invoice number (LLC derived server-side
        // from facility_id), then fill in the credit-memo fields. Never pass
        // billing_profile_id — no date-range validation for credit memos.
        const draftResp = await base44.functions.invoke("claimInvoiceNumber", {
          facility_id,
          customer_id,
          date: format(new Date(), "yyyy-MM-dd"),
          resident_id: residentId,
          payer_alias_id,
        });
        const draftId = draftResp.data?.id || draftResp.id;

        await base44.entities.AccountingInvoice.update(draftId, {
          total: -creditAmount,
          subtotal: -creditAmount,
          balance: -creditAmount,
          status: "credit_memo",
          invoice_type: "credit_memo",
          credit_reason: reason,
          payer_alias_id,
          delivery_status: "not_sent",
          scheduled_send_at: null,
          applied_to_invoice_id: null, // ALWAYS unapplied — it's an account credit
          notes: `Account credit — ${reasonLabel}`,
          created_by_email: user?.email,
        });

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: draftId,
          action: "credit_memo",
          notes: `Account credit (${reasonLabel}) for $${creditAmount.toFixed(2)} — unapplied`,
          performed_by: displayActor(user),
        });

        // Auto-note: log the account credit in the resident's Billing — General notes.
        const payerName = selectedProfile?.payer_name || resolvedAlias?.alias || "payer";
        await createBillingNote(
          `Account credit issued: $${creditAmount.toFixed(2)} to ${payerName}. Reason: ${reasonLabel}.`,
          selectedProfile?.llc_id ?? null,
        );
        return;
      }

      // ── Invoice-present path ────────────────────────────────────────────
      if (!isWriteOff && !reason) throw new Error("Please select a reason");
      if (!isWriteOff && isOther && !otherReasonTrimmed) throw new Error("Please specify the reason");
      if (!amount) throw new Error("Please enter an amount");

      const creditAmount = parseFloat(amount);
      if (isNaN(creditAmount) || creditAmount <= 0) throw new Error("Amount must be greater than 0");

      const invoiceBalance = invoice?.balance || 0;
      if (applyToInvoice && creditAmount > invoiceBalance) {
        throw new Error(`Amount ($${creditAmount.toFixed(2)}) exceeds invoice balance ($${invoiceBalance.toFixed(2)}). Reduce the amount or uncheck "Apply to invoice".`);
      }
      if (isWriteOff && creditAmount > invoiceBalance) {
        throw new Error(`Write-off amount ($${creditAmount.toFixed(2)}) exceeds invoice balance ($${invoiceBalance.toFixed(2)}).`);
      }

      const user = await resolveCurrentActor(base44);

      // Claim invoice number — credit memos inherit context from the source invoice.
      // Do NOT pass billing_profile_id: credit memos must never be blocked by profile date validation.
      // facility_id, llc_id, and payer_alias_id are derived from the source invoice (historical integrity).
      const draftResp = await base44.functions.invoke("claimInvoiceNumber", {
        facility_id: invoice.facility_id,
        customer_id: invoice.customer_id,
        date: format(new Date(), "yyyy-MM-dd"),
        resident_id: residentId,
        payer_alias_id: invoice.payer_alias_id,
        // billing_profile_id intentionally omitted — no date-range validation for credit memos
      });

      const draftId = draftResp.data?.id || draftResp.id;
      const correctPayerAliasId = invoice.payer_alias_id;

      if (isWriteOff) {
        // Write-Off (Bad Debt): dedicated invoice_type = "write_off"
        await base44.entities.AccountingInvoice.update(draftId, {
          total: -creditAmount,
          subtotal: -creditAmount,
          balance: -creditAmount,
          status: "write_off",
          invoice_type: "write_off",
          credit_reason: "bad_debt_write_off",
          payer_alias_id: correctPayerAliasId,
          delivery_status: "not_sent",
          scheduled_send_at: null,
          notes: `Bad debt write-off for invoice #${invoice.number}`,
          created_by_email: user?.email,
        });

        // Record the amount written off in write_offs_applied and recompute the
        // balance canonically. A FULL write-off (covers the whole balance) marks the
        // invoice status 'write_off' and the helper forces balance = $0; a PARTIAL
        // write-off leaves the status alone and the canonical formula reduces the
        // balance by the written-off amount without stranding prior payments/credits.
        const newWriteOffsApplied = (invoice.write_offs_applied || 0) + creditAmount;
        const isFullWriteOff = creditAmount >= (invoice.balance || 0) - 0.005;
        const { balance: newBalance, status: newStatus } = recomputeInvoiceBalance({
          ...invoice,
          write_offs_applied: newWriteOffsApplied,
          status: isFullWriteOff ? "write_off" : invoice.status,
        });
        await base44.entities.AccountingInvoice.update(invoice.id, {
          balance: newBalance,
          status: newStatus,
          write_offs_applied: newWriteOffsApplied,
        });

        // Close any associated collection cases
        const cases = await base44.entities.CollectionCase.filter({ resident_id: residentId, invoice_id: invoice.id });
        for (const c of (cases || [])) {
          await base44.entities.CollectionCase.update(c.id, { status: "closed", balance_due: 0 });
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: draftId,
          action: "write_off",
          notes: `Bad debt write-off of $${creditAmount} against invoice #${invoice.number}`,
          performed_by: displayActor(user),
        });
      } else {
        // Standard credit memo — mark whether applied or unapplied
        await base44.entities.AccountingInvoice.update(draftId, {
          total: -creditAmount,
          subtotal: -creditAmount,
          balance: -creditAmount,
          status: "credit_memo",
          invoice_type: "credit_memo",
          credit_reason: reason,
          payer_alias_id: correctPayerAliasId,
          delivery_status: "not_sent",
          scheduled_send_at: null,
          applied_to_invoice_id: applyToInvoice ? invoice.id : null,
          notes: applyToInvoice
            ? `Credit memo applied to invoice #${invoice.number}`
            : `Unapplied credit memo (${effectiveReasonLabel})`,
          created_by_email: user?.email,
        });

        if (applyToInvoice) {
          // Immediately apply the credit: bump credits_applied and recompute the
          // balance canonically (never delta-patched) so prior payments/credits stay intact.
          const newCreditsApplied = (invoice.credits_applied || 0) + creditAmount;
          const { balance: newBalance, status: newStatus } = recomputeInvoiceBalance({
            ...invoice,
            credits_applied: newCreditsApplied,
          });
          await base44.entities.AccountingInvoice.update(invoice.id, {
            balance: newBalance,
            credits_applied: newCreditsApplied,
            status: newStatus,
          });
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: draftId,
          action: "credit_memo",
          notes: `Credit memo (${effectiveReasonLabel}) for $${creditAmount} — ${applyToInvoice ? `applied to invoice #${invoice.number}` : "unapplied"}`,
          performed_by: displayActor(user),
        });

        // Auto-note: log the credit memo in the resident's Billing — General notes.
        await createBillingNote(
          `Credit memo issued: $${creditAmount.toFixed(2)} on invoice #${invoice.number}. Reason: ${effectiveReasonLabel}.`,
          invoice.llc_id ?? null,
        );
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: standalone ? "Account credit issued" : isWriteOff ? "Write-off recorded" : "Credit memo created" });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleClose = (isOpen) => {
    if (!isOpen) { setReason(""); setOtherReason(""); setAmount(""); setMode("credit_memo"); setSelectedProfileId(""); }
    onOpenChange(isOpen);
  };

  // "Other" requires a free-text write-in before submit is allowed (both modes).
  const otherReasonMissing = isOther && !otherReasonTrimmed;
  const standaloneSubmitDisabled =
    !reason || otherReasonMissing || !amount || !selectedProfileId || !resolvedFacilityId || activeProfiles.length === 0;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {standalone ? "Issue Account Credit" : isWriteOff ? "Bad Debt Write-Off" : "Create Credit Memo"}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {!standalone && (
            <p className="text-sm text-muted-foreground">
              Invoice #{invoice?.number} · Balance: ${(invoice?.balance || 0).toFixed(2)}
            </p>
          )}

          {standalone && (
            <p className="text-sm text-muted-foreground">
              Issues a resident-level credit not tied to any invoice (e.g. a goodwill credit toward a future month).
            </p>
          )}

          {/* Mode selector (invoice mode only — write-off needs a source invoice) */}
          {!standalone && (
            <div className="flex gap-2">
              <button
                onClick={() => setMode("credit_memo")}
                className={`flex-1 px-3 py-2 rounded-md border text-sm font-medium transition-colors ${mode === "credit_memo" ? "bg-purple-50 border-purple-300 text-purple-700" : "border-input text-muted-foreground hover:bg-muted"}`}
              >
                Credit Memo
              </button>
              <button
                onClick={() => { setMode("write_off"); setAmount((invoice?.balance || 0).toString()); }}
                className={`flex-1 px-3 py-2 rounded-md border text-sm font-medium transition-colors ${mode === "write_off" ? "bg-red-50 border-red-300 text-red-700" : "border-input text-muted-foreground hover:bg-muted"}`}
              >
                Bad Debt Write-Off
              </button>
            </div>
          )}

          {/* Payer selector (standalone only) */}
          {standalone && (
            <div>
              <Label>Payer *</Label>
              <Select value={selectedProfileId} onValueChange={setSelectedProfileId}>
                <SelectTrigger className="mt-2">
                  <SelectValue placeholder="Select payer..." />
                </SelectTrigger>
                <SelectContent>
                  {activeProfiles.map(p => (
                    <SelectItem key={p.id} value={p.id}>{p.payer_name || "Unnamed payer"}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {activeProfiles.length === 0 && (
                <p className="text-xs text-red-600 mt-1">⚠ This resident has no active billing profile, so a credit cannot be issued.</p>
              )}
              {selectedProfileId && !resolvedFacilityId && (
                <p className="text-xs text-red-600 mt-1">⚠ This resident has no active facility assignment, so a credit cannot be issued. Please assign the resident to a bed first.</p>
              )}
            </div>
          )}

          {/* Apply to invoice toggle (invoice credit-memo only) */}
          {!standalone && !isWriteOff && (
            <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-md border">
              <span className="text-sm font-medium flex-1">Apply credit to this invoice?</span>
              <div className="flex gap-2">
                <button
                  onClick={() => setApplyToInvoice(true)}
                  className={`px-3 py-1 rounded text-xs font-medium border transition-colors ${applyToInvoice ? "bg-emerald-50 border-emerald-300 text-emerald-700" : "border-input text-muted-foreground hover:bg-muted"}`}
                >
                  ● Yes (default)
                </button>
                <button
                  onClick={() => setApplyToInvoice(false)}
                  className={`px-3 py-1 rounded text-xs font-medium border transition-colors ${!applyToInvoice ? "bg-amber-50 border-amber-300 text-amber-700" : "border-input text-muted-foreground hover:bg-muted"}`}
                >
                  ○ No (unapplied)
                </button>
              </div>
            </div>
          )}

          {!standalone && !isWriteOff && !applyToInvoice && (
            <p className="text-xs text-amber-600 bg-amber-50 border border-amber-200 rounded p-2">
              ⚠ This credit will be stored as unapplied and can be applied to an invoice later.
            </p>
          )}

          {standalone && (
            <div className="rounded-md border-2 border-red-400 bg-red-50 p-3 text-red-700">
              <p className="text-base font-bold">⚠ Account-level credit — NOT tied to any invoice</p>
              <p className="text-sm font-semibold mt-1">
                This issues a resident-level credit. It will appear as Available Credit and can be applied to a future invoice — it is NOT applied to any specific invoice.
              </p>
            </div>
          )}

          {isWriteOff ? (
            <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-700">
              This will record a <strong>write-off</strong> against this invoice. The outstanding balance will be zeroed and the invoice will be marked as <strong>Write-Off</strong>. This is not a payment.
            </div>
          ) : (
            <div>
              <Label>Credit Reason *</Label>
              <Select value={reason} onValueChange={setReason}>
                <SelectTrigger className="mt-2">
                  <SelectValue placeholder="Select reason..." />
                </SelectTrigger>
                <SelectContent>
                  {CREDIT_REASONS.map(r => (
                    <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {isOther && (
                <div className="mt-2">
                  <Label>Please specify the reason *</Label>
                  <Textarea
                    value={otherReason}
                    onChange={(e) => setOtherReason(e.target.value)}
                    placeholder="Please specify the reason"
                    className="mt-1 h-20"
                  />
                </div>
              )}
            </div>
          )}

          <div>
            <Label>{isWriteOff ? "Write-Off Amount *" : "Credit Amount *"}</Label>
            <div className="flex items-center gap-2 mt-2">
              <span className="text-sm">$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
            {!standalone && amount && (
              <p className="text-xs text-muted-foreground mt-1">
                {parseFloat(amount) > (invoice?.balance || 0)
                  ? <span className="text-amber-600">⚠ Exceeds balance</span>
                  : <span className="text-emerald-600">✓ Valid</span>}
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => createMutation.mutate()}
            disabled={createMutation.isPending || (standalone ? standaloneSubmitDisabled : (!isWriteOff && (!reason || otherReasonMissing)))}
            className={isWriteOff ? "bg-red-600 hover:bg-red-700 text-white" : standalone ? "bg-purple-600 hover:bg-purple-700 text-white" : ""}
          >
            {createMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
              : standalone ? "Issue Credit" : isWriteOff ? "Write Off Debt" : "Create Credit Memo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
