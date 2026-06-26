import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { syncCollectionBalanceFromInvoices } from "@/lib/syncCollectionBalanceFromInvoices";
import { Loader2, DollarSign, Paperclip, Camera, X, FileImage, AlertCircle } from "lucide-react";
import { format } from "date-fns";
import CameraCapture from "./CameraCapture";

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
 * PostPaymentDialog — records cash received against an invoice.
 * This is NOT a credit memo. Payment = cash in hand.
 *
 * Props:
 *   open, onOpenChange
 *   invoice   — the AccountingInvoice being paid (required)
 *   residentId
 */
export default function PostPaymentDialog({ open, onOpenChange, invoice, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [method, setMethod] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [attachments, setAttachments] = useState([]); // [{file, preview, uploading, url}]
  const [cameraOpen, setCameraOpen] = useState(false);
  const [glCode, setGlCode] = useState("");
  const [llcId, setLlcId] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const fileInputRef = useRef(null);

  // Fetch resident data to auto-populate LLC
  const { data: resident } = useQuery({
    queryKey: ["residents", "by-id", residentId],
    queryFn: () => residentId ? base44.entities.Resident.filter({ id: residentId }).then(r => r[0]) : null,
    enabled: !!residentId && open,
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

  // Pre-fill amount, LLC, and suggest GL code when dialog opens
  useEffect(() => {
    if (open && invoice) {
      setAmount((invoice.balance ?? invoice.total ?? 0).toString());
      setDate(format(new Date(), "yyyy-MM-dd"));
      setMethod("");
      setReferenceNumber("");
      setNotes("");
      setAttachments([]);
      setCameraOpen(false);
      setBankAccountId("");
      
      // Auto-populate LLC from invoice or resident
      if (invoice.llc_id) {
        setLlcId(invoice.llc_id);
      } else if (resident?.assigned_facility_id) {
        // Will be set when resident data loads
      }

      // Suggest GL code based on payer alias
      if (invoice.payer_alias_id) {
        base44.entities.PayerAlias.filter({ id: invoice.payer_alias_id }).then(aliases => {
          if (aliases?.[0]?.canonical) {
            const suggested = GL_CODE_SUGGESTIONS[aliases[0].canonical];
            if (suggested) setGlCode(suggested);
          }
        });
      }
    }
  }, [open, invoice, resident]);

  // Update LLC when resident data loads
  useEffect(() => {
    if (resident?.assigned_facility_id && !llcId) {
      base44.entities.Facility.filter({ id: resident.assigned_facility_id }).then(facilities => {
        if (facilities?.[0]?.llc_id) {
          setLlcId(facilities[0].llc_id);
        }
      });
    }
  }, [resident, llcId]);

  // Auto-suggest GL Code based on payer alias (with COA validation)
  useEffect(() => {
    if (invoice?.payer_alias_id && coaCodes.length > 0) {
      base44.entities.PayerAlias.filter({ id: invoice.payer_alias_id }).then(aliases => {
        if (aliases?.[0]?.canonical) {
          const suggested = GL_CODE_SUGGESTIONS[aliases[0].canonical];
          if (suggested && coaCodes.some(coa => coa.code === suggested)) {
            setGlCode(suggested);
          }
        }
      });
    }
  }, [invoice?.payer_alias_id, coaCodes]);

  const addFiles = (files) => {
    if (!files || files.length === 0) return;
    const newItems = Array.from(files).map(file => ({
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      uploading: false,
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
      const path = `payment-proofs/${invoice?.id || residentId || "cash-on-account"}/${Date.now()}-${i}.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, item.file, { upsert: false });
      if (error) throw new Error(error.message);
      results.push(supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl);
    }
    return results;
  };

  const postMutation = useMutation({
    mutationFn: async () => {
      if (!method) throw new Error("Please select a payment method");
      const paymentAmount = parseFloat(amount);
      if (isNaN(paymentAmount) || paymentAmount <= 0) throw new Error("Amount must be greater than $0");

      const user = await resolveCurrentActor(base44);

      // 1. Upload any attachments
      const attachmentUrls = attachments.length > 0 ? await uploadAttachments() : [];

      // Null-safe LLC/facility so an overpayment / no-invoice payment posts as
      // cash on account. `llcId` is the dialog-selected LLC (already derived from
      // invoice → resident.assigned_facility_id → Facility.llc_id).
      const resolvedLlcId = invoice?.llc_id || llcId || null;
      const resolvedFacilityId = invoice?.facility_id || resident?.assigned_facility_id || null;

      // 2. Create the AccountingPayment record
      const payment = await base44.entities.AccountingPayment.create({
        llc_id: resolvedLlcId,
        facility_id: resolvedFacilityId,
        invoice_id: invoice?.id ?? null,
        resident_id: residentId,
        customer_id: invoice?.customer_id,
        payer_alias_id: invoice?.payer_alias_id,
        amount: paymentAmount,
        payment_date: date,
        method,
        reference_number: referenceNumber || undefined,
        status: "completed",
        notes: notes || undefined,
        posted_by_email: user?.email,
        attachment_urls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
      });

      // 1.5. Trigger undeposited funds alert for cash/check undeposited payments
      if (method === "cash_check_undeposited") {
        try {
          await base44.functions.invoke("triggerUnpositedFundsAlert", {
            payment_id: payment.id,
            llc_id: resolvedLlcId,
            resident_id: residentId,
            amount: paymentAmount,
            invoice_id: invoice?.id ?? null,
            facility_id: resolvedFacilityId,
          });
        } catch (alertErr) {
          console.warn("[PostPaymentDialog] Undeposited funds alert failed (non-blocking):", alertErr.message);
        }
      }

      // 2. Update invoice balance and status (only when applied to an invoice)
      let newBalance = null;
      if (invoice?.id) {
        const currentBalance = invoice.balance ?? invoice.total ?? 0;
        newBalance = Math.max(0, currentBalance - paymentAmount);
        const newStatus = newBalance === 0 ? "paid" : "open";

        await base44.entities.AccountingInvoice.update(invoice.id, {
          balance: newBalance,
          amount_paid: (invoice.amount_paid || 0) + paymentAmount,
          status: newStatus,
        });
      }

      // 3. Log to audit trail
      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Payment",
        entity_id: payment.id,
        action: "payment_posted",
        notes: invoice?.id
          ? `Payment of $${paymentAmount.toFixed(2)} via ${method}${referenceNumber ? ` (Ref: ${referenceNumber})` : ""} applied to invoice #${invoice.number}. New balance: $${newBalance.toFixed(2)}.`
          : `Payment of $${paymentAmount.toFixed(2)} via ${method}${referenceNumber ? ` (Ref: ${referenceNumber})` : ""} held as cash on account (no invoice).`,
        performed_by: displayActor(user),
      });

      // 4. Sync the denormalized CollectionCase.balance_due so the Collections
      // Workspace reflects the new state instantly. The run_collections_automation
      // RPC refreshes balance_due, but only on its daily/on-demand run — so without
      // this call the worklist would show the old number until the next sweep.
      // Auto-closes the case when balance hits zero (the sweep does not). Wrapped:
      // a sync failure never rolls back the payment.
      let collectionSync = null;
      try {
        collectionSync = await syncCollectionBalanceFromInvoices(residentId);
      } catch (syncErr) {
        console.warn("[PostPaymentDialog] collection balance sync failed:", syncErr?.message);
      }
      return { collectionSync };
    },
    onSuccess: (result) => {
      // Invoice + payment caches (existing — keep)
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      // Collections caches — a payment can refresh case balance / satisfy a
      // PTP / be visible as a payment_received timeline entry.
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-efforts"] });
      const closedNote = result?.collectionSync?.closedCount > 0
        ? ` · ${result.collectionSync.closedCount} collection case${result.collectionSync.closedCount === 1 ? "" : "s"} auto-closed`
        : "";
      toast({ title: "Payment posted", description: `$${parseFloat(amount).toFixed(2)} applied to invoice #${invoice?.number}${closedNote}` });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error posting payment", description: err.message, variant: "destructive" }),
  });

  const balance = invoice?.balance ?? invoice?.total ?? 0;
  const parsedAmount = parseFloat(amount) || 0;
  const isOverpayment = parsedAmount > balance;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-emerald-600" />
            Post Payment
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Invoice context */}
          <div className="bg-muted/40 rounded-lg px-4 py-3 text-sm">
            <p className="font-medium">Invoice #{invoice?.number}</p>
            <p className="text-muted-foreground text-xs mt-0.5">
              Total: ${(invoice?.total || 0).toFixed(2)} · Balance due: <span className="font-semibold text-foreground">${balance.toFixed(2)}</span>
            </p>
          </div>

          {/* Amount */}
          <div>
            <Label>Payment Amount *</Label>
            <div className="flex items-center gap-2 mt-1.5">
              <span className="text-sm text-muted-foreground">$</span>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                placeholder="0.00"
                className="flex-1"
              />
            </div>
            {amount && (
              <p className={`text-xs mt-1 ${isOverpayment ? "text-amber-600" : "text-emerald-600"}`}>
                {isOverpayment
                  ? `⚠ Exceeds balance by $${(parsedAmount - balance).toFixed(2)}`
                  : parsedAmount === balance
                    ? "✓ Full payment — invoice will be marked Paid"
                    : `Partial payment — $${(balance - parsedAmount).toFixed(2)} will remain`}
              </p>
            )}
          </div>

          {/* Date */}
          <div>
            <Label>Payment Date *</Label>
            <Input
              type="date"
              value={date}
              onChange={e => setDate(e.target.value)}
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
            <div className="flex gap-2.5 p-3 bg-amber-50 border border-amber-200 rounded-md">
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

          {/* Reference Number */}
          <div>
            <Label>Reference / Check Number</Label>
            <Input
              value={referenceNumber}
              onChange={e => setReferenceNumber(e.target.value)}
              placeholder="e.g. Check #1042, ACH trace 123456..."
              className="mt-1.5"
            />
          </div>

          {/* Notes */}
          <div>
            <Label>Notes</Label>
            <Textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Optional notes..."
              className="mt-1.5 h-20"
            />
          </div>

          {/* Proof of Payment Attachments */}
          <div>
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
                      ? <img src={item.preview} alt="preview" className="w-10 h-10 object-cover rounded border" />
                      : <FileImage className="w-8 h-8 text-muted-foreground" />
                    }
                    <span className="flex-1 truncate">{item.file.name}</span>
                    <Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={() => removeAttachment(idx)}>
                      <X className="w-3 h-3" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <CameraCapture
          open={cameraOpen}
          onOpenChange={setCameraOpen}
          onCapture={(file) => addFiles([file])}
        />

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => postMutation.mutate()}
            disabled={!amount || !date || !method || postMutation.isPending}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {postMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Posting...</>
              : "Post Payment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}