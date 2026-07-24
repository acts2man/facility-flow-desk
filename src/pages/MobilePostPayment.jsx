import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, X, Search, User } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useAuth } from "@/lib/AuthContext";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor } from "@/lib/billingAudit";
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";
import CameraCapture from "@/components/billing/CameraCapture";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";

// Mobile post-payment full-screen page. Mirrors the desktop
// `PostPaymentDialog` field-for-field — same AccountingPayment write, same
// invoice balance/status update, same billing audit. No backend behavior
// changes; just a mobile-friendly form.
//
// Routing:
//   /post-payment                 → resident picker → invoice picker → form
//   /post-payment?resident=<id>   → invoice picker for that resident → form
//   /post-payment?invoice=<id>    → pre-fill the form against that invoice
//
// Per CLAUDE.md: 1 AccountingPayment row = 1 invoice. Multi-invoice payments
// are a Phase 6+ follow-up (the split dialog stays desktop-only for now).

const METHODS = [
  { value: "check",                    label: "Check" },
  { value: "ach",                      label: "ACH" },
  { value: "wire_transfer",            label: "Wire transfer" },
  { value: "credit_card",              label: "Credit card" },
  { value: "cash",                     label: "Cash (deposited)" },
  { value: "cash_check_undeposited",   label: "Cash / check (undeposited)" },
  { value: "other",                    label: "Other" },
];

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export default function MobilePostPayment() {
  useMobileTitle("Post payment");
  const navigate = useNavigate();
  const { user } = useAuth();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const residentParam = params.get("resident");
  const invoiceParam = params.get("invoice");

  // Resident picker state (only used when no `resident`/`invoice` param).
  const [residentSearch, setResidentSearch] = useState("");

  // Form state
  const [amount, setAmount] = useState("");
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [receiptFile, setReceiptFile] = useState(null);
  const [receiptPreview, setReceiptPreview] = useState(null);
  const [cameraOpen, setCameraOpen] = useState(false);

  // ── Data
  const { data: residents = [] } = useQuery({
    queryKey: ["residents"],
    queryFn: () => base44.entities.Resident.list("-created_date"),
  });
  const { data: invoiceList = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentParam],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentParam }, "-date", 200),
    enabled: !!residentParam && !invoiceParam,
  });
  const { data: invoiceFromParam } = useQuery({
    queryKey: ["accounting-invoice", invoiceParam],
    queryFn: () => base44.entities.AccountingInvoice.get(invoiceParam),
    enabled: !!invoiceParam,
  });

  // Pick the resident/invoice from URL params, falling back to resident search.
  const resident = useMemo(() => {
    if (invoiceFromParam) return residents.find(r => r.id === invoiceFromParam.resident_id) || null;
    if (residentParam) return residents.find(r => r.id === residentParam) || null;
    return null;
  }, [residents, invoiceFromParam, residentParam]);

  const invoice = invoiceFromParam;

  const openInvoices = useMemo(
    () => invoiceList.filter(i => i.status !== "paid" && i.status !== "void"),
    [invoiceList],
  );

  // Pre-fill amount from invoice balance when first loaded.
  useEffect(() => {
    if (invoice && !amount) {
      const bal = Number(invoice.balance) || 0;
      if (bal > 0) setAmount(bal.toFixed(2));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice?.id]);

  const residentSearchResults = useMemo(() => {
    const q = residentSearch.trim().toLowerCase();
    if (!q) return [];
    return residents
      .filter(r => `${r.first_name || ""} ${r.last_name || ""} ${r.full_name || ""}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [residents, residentSearch]);

  // ── Mutation (mirrors PostPaymentDialog.jsx)
  const postMutation = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("Select an invoice");
      if (!method) throw new Error("Pick a payment method");
      const paymentAmount = parseFloat(amount);
      if (Number.isNaN(paymentAmount) || paymentAmount <= 0) {
        throw new Error("Amount must be greater than $0");
      }

      // Upload receipt if present.
      let attachmentUrls;
      if (receiptFile) {
        const ext = (receiptFile.name || "file").split(".").pop();
        const path = `payment-proofs/${invoice.id}/${Date.now()}-0.${ext}`;
        const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, receiptFile, { upsert: false });
        if (error) throw new Error(error.message);
        attachmentUrls = [supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl];
      }

      const payment = await base44.entities.AccountingPayment.create({
        llc_id: invoice.llc_id,
        facility_id: invoice.facility_id,
        invoice_id: invoice.id,
        resident_id: invoice.resident_id,
        customer_id: invoice.customer_id,
        payer_alias_id: invoice.payer_alias_id,
        amount: paymentAmount,
        payment_date: date,
        method,
        reference_number: referenceNumber || undefined,
        status: "completed",
        notes: notes || undefined,
        posted_by_email: user?.email,
        attachment_urls: attachmentUrls,
      });

      // Non-blocking undeposited-funds alert.
      if (method === "cash_check_undeposited") {
        try {
          await base44.functions.invoke("triggerUnpositedFundsAlert", {
            payment_id: payment.id,
            llc_id: invoice.llc_id,
            resident_id: invoice.resident_id,
            amount: paymentAmount,
            invoice_id: invoice.id,
            facility_id: invoice.facility_id,
          });
        } catch (err) {
          console.warn("[MobilePostPayment] Undeposited funds alert failed (non-blocking):", err.message);
        }
      }

      // Update invoice balance + status (CLAUDE.md: payments reduce balance).
      // Bump amount_paid and recompute the balance canonically via the shared
      // helper (never delta-patched), identical to the desktop payment paths.
      const newAmountPaid = (invoice.amount_paid || 0) + paymentAmount;
      const { balance: newBalance, status: newStatus } = recomputeInvoiceBalance({
        ...invoice,
        amount_paid: newAmountPaid,
      });
      await base44.entities.AccountingInvoice.update(invoice.id, {
        balance: newBalance,
        amount_paid: newAmountPaid,
        status: newStatus,
      });

      // Audit log.
      await logBillingAudit({
        resident_id: invoice.resident_id,
        entity_type: "Payment",
        entity_id: payment.id,
        action: "payment_posted",
        notes: `Mobile: Payment of $${paymentAmount.toFixed(2)} via ${method}${
          referenceNumber ? ` (Ref: ${referenceNumber})` : ""
        } applied to invoice #${invoice.number || invoice.invoice_number || invoice.id?.slice(0, 8)}. New balance: $${newBalance.toFixed(2)}.`,
        performed_by: displayActor(user),
        field_changes: undefined,
      });

      return payment;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      toast({ title: "Payment posted" });
      navigate(-1);
    },
    onError: (err) => toast({ title: "Could not post", description: err.message, variant: "destructive" }),
  });

  // Header with back arrow.
  const Header = (
    <div className="bg-card border border-border rounded-xl p-4 mb-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Back"
          className="h-11 w-11 -ml-2 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-foreground truncate">Post payment</h1>
          {resident ? (
            <p className="text-xs text-muted-foreground truncate">
              For {resident.full_name || `${resident.first_name || ""} ${resident.last_name || ""}`.trim()}
              {invoice ? ` · Invoice ${invoice.invoice_number || invoice.id?.slice(0, 8)}` : ""}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );

  // ── Stage 1: pick a resident if neither param is set
  if (!residentParam && !invoiceParam) {
    return (
      <>
        {Header}
        <div className="space-y-3">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">Choose a resident</p>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="search"
              value={residentSearch}
              onChange={e => setResidentSearch(e.target.value)}
              placeholder="Search by name…"
              className="w-full h-11 pl-9 pr-3 rounded-lg bg-muted/60 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <ul className="space-y-2">
            {residentSearchResults.map(r => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setParams({ resident: r.id })}
                  className="w-full flex items-center gap-3 bg-card border border-border rounded-xl p-3 hover:bg-accent/40 min-h-[44px]"
                >
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0">
                    <User className="w-4 h-4" />
                  </div>
                  <span className="text-sm font-medium text-foreground truncate">
                    {r.full_name || `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unnamed"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </>
    );
  }

  // ── Stage 2: pick an invoice if resident is set but invoice isn't
  if (residentParam && !invoiceParam) {
    return (
      <>
        {Header}
        <div className="space-y-3">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">Choose an invoice</p>
          {openInvoices.length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-6">
              <MobileEmptyState title="No open invoices" subtitle="There are no open or overdue invoices to pay." />
            </div>
          ) : (
            <ul className="space-y-2">
              {openInvoices.map(inv => (
                <li key={inv.id}>
                  <button
                    type="button"
                    onClick={() => setParams({ resident: residentParam, invoice: inv.id })}
                    className="w-full flex items-start gap-2 bg-card border border-border rounded-xl p-3 hover:bg-accent/40 min-h-[44px] text-left"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {inv.invoice_number || `Invoice ${inv.id?.slice(0, 8)}`}
                      </p>
                      <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                        {inv.date ? format(parseISO(inv.date), "MMM d, yyyy") : "—"}
                        {inv.due_date ? ` · due ${format(parseISO(inv.due_date), "MMM d")}` : ""}
                      </p>
                    </div>
                    <p className="text-sm font-semibold text-foreground tabular-nums shrink-0">
                      {USD.format(Number(inv.balance) || 0)}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </>
    );
  }

  // ── Stage 3: full payment form, gated on invoice
  if (!invoice) {
    return (
      <>
        {Header}
        <div className="bg-card border border-border rounded-xl p-6 animate-pulse h-32" />
      </>
    );
  }

  const handlePhoto = (file) => {
    if (receiptPreview && receiptFile) URL.revokeObjectURL(receiptPreview);
    setReceiptFile(file);
    setReceiptPreview(URL.createObjectURL(file));
    setCameraOpen(false);
  };

  return (
    <>
      {Header}

      <div className="space-y-4">
        {/* Invoice summary */}
        <div className="bg-muted/40 border border-border rounded-xl p-3">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Apply to invoice</p>
          <p className="text-sm font-semibold text-foreground mt-0.5">
            {invoice.invoice_number || `Invoice ${invoice.id?.slice(0, 8)}`}
          </p>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Balance {USD.format(Number(invoice.balance) || 0)}
          </p>
        </div>

        {/* Amount */}
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Amount *</p>
          <input
            type="number"
            step="0.01"
            inputMode="decimal"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            placeholder="0.00"
            className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring tabular-nums"
          />
        </div>

        {/* Date */}
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Payment date *</p>
          <input
            type="date"
            value={date}
            onChange={e => setDate(e.target.value)}
            className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm"
          />
        </div>

        {/* Method */}
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Method *</p>
          <select
            value={method}
            onChange={e => setMethod(e.target.value)}
            className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm"
          >
            <option value="">— pick a method —</option>
            {METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </div>

        {/* Reference number */}
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Reference number</p>
          <input
            value={referenceNumber}
            onChange={e => setReferenceNumber(e.target.value)}
            placeholder="Check #, transaction ID, etc."
            className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm"
          />
        </div>

        {/* Notes */}
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Notes</p>
          <textarea
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="Optional"
            className="w-full min-h-[64px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-y"
          />
        </div>

        {/* Receipt */}
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Receipt / attachment</p>
          {receiptPreview ? (
            <div className="relative">
              <img
                src={receiptPreview}
                alt="Receipt preview"
                className="w-full max-h-64 object-contain rounded-md border border-border bg-muted"
              />
              <button
                type="button"
                onClick={() => {
                  if (receiptFile) URL.revokeObjectURL(receiptPreview);
                  setReceiptFile(null);
                  setReceiptPreview(null);
                }}
                aria-label="Remove receipt"
                className="absolute top-2 right-2 h-8 w-8 inline-flex items-center justify-center rounded-md bg-card/90 border border-border text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              className="w-full min-h-[64px] rounded-md border border-dashed border-border bg-muted/40 inline-flex items-center justify-center gap-2 text-sm text-muted-foreground hover:bg-muted/70"
            >
              <Camera className="w-4 h-4" />
              Capture receipt
            </button>
          )}
        </div>

        {/* Submit */}
        <div className="flex items-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="flex-1 min-h-[44px] rounded-md border border-border bg-card text-sm font-medium text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => postMutation.mutate()}
            disabled={!method || !amount || postMutation.isPending}
            className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
          >
            {postMutation.isPending ? "Posting…" : "Post payment"}
          </button>
        </div>
      </div>

      <CameraCapture open={cameraOpen} onOpenChange={setCameraOpen} onCapture={handlePhoto} />
    </>
  );
}
