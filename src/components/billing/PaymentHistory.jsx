import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DollarSign, Trash2, Plus, Paperclip } from "lucide-react";
import PayerFilterBar from "./PayerFilterBar";
import { format, parseISO } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import PostPaymentDialog from "./PostPaymentDialog";
import PostPaymentSplitDialog from "./PostPaymentSplitDialog";

const METHOD_LABELS = {
  check: "Check", ach: "ACH", wire: "Wire", credit_card: "Credit Card", cash: "Cash", other: "Other",
};

const STATUS_COLORS = {
  completed: "bg-emerald-100 text-emerald-700",
  pending: "bg-yellow-100 text-yellow-700",
  failed: "bg-red-100 text-red-600",
  returned: "bg-orange-100 text-orange-700",
  chargeback: "bg-red-100 text-red-700",
  refund: "bg-purple-100 text-purple-700",
};

// Format a stored payment_date WITHOUT any timezone shift. payment_date is a
// plain calendar date (e.g. "2025-08-04"); `new Date("2025-08-04")` parses it as
// UTC midnight, which renders as the previous day in any negative-offset zone
// (Pacific), causing the classic off-by-one. parseISO parses a date-only string
// at LOCAL midnight, so the calendar date is preserved — same approach the
// invoice-date column uses. Falls back to the raw value if parsing fails.
function safeFmtDate(dateStr, fmt) {
  try {
    return format(parseISO(dateStr), fmt);
  } catch {
    return dateStr;
  }
}

export default function PaymentHistory({ residentId, resident, invoices = [], facilityMap = {}, payerAliases = [], payerFilter = "all", payerOptions = [], onPayerFilterChange }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Single-invoice dialog (quick-select fast path) — kept as-is.
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  // Multi-invoice split dialog (header "Post Payment") — same as the Invoices tab.
  const [splitPaymentOpen, setSplitPaymentOpen] = useState(false);

  const { data: payments = [], isLoading } = useQuery({
    queryKey: ["accounting-payments", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingPayment.filter({ resident_id: residentId }, "-payment_date", 100),
    enabled: !!residentId,
  });

  const { data: openInvoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident-open", residentId],
    queryFn: async () => {
      const all = await base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 100);
      return all.filter(i => (i.status === "open" || i.status === "overdue") && (i.balance || 0) > 0);
    },
    enabled: !!residentId,
  });

  const deleteMutation = useMutation({
    mutationFn: async (payment) => {
      const user = await resolveCurrentActor(base44);

      // Reverse the balance on the invoice if linked
      if (payment.invoice_id) {
        const inv = await base44.entities.AccountingInvoice.filter({ id: payment.invoice_id });
        if (inv && inv.length > 0) {
          const invoice = inv[0];
          const restoredBalance = (invoice.balance || 0) + payment.amount;
          // Only change status if reversal re-opens the invoice.
          // Do NOT touch write_off or void — those are not payment-driven statuses.
          let newStatus = invoice.status;
          if (restoredBalance > 0 && (invoice.status === "paid" || invoice.status === "write_off")) {
            newStatus = "open";
          }
          await base44.entities.AccountingInvoice.update(payment.invoice_id, {
            balance: restoredBalance,
            amount_paid: Math.max(0, (invoice.amount_paid || 0) - payment.amount),
            status: newStatus,
          });
        }
      }

      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Payment",
        entity_id: payment.id,
        action: "payment_deleted",
        notes: `Payment of $${payment.amount?.toFixed(2)} (${payment.method}) deleted. Balance reversed.`,
        performed_by: displayActor(user),
      });

      await base44.entities.AccountingPayment.delete(payment.id);

      // Deposit-match reversal — exact inverse of the reconcile-on-post in
      // PostPaymentSplitDialog. A single bank deposit may have produced several
      // AccountingPayment rows (one per invoice + a cash-on-account remainder),
      // all sharing this bank_transaction_id. Only when the LAST of them is
      // deleted does the deposit become unmatched again, so check for surviving
      // siblings BEFORE un-reconciling. If any remain, leave the deposit
      // reconciled (has_matched_payments stays true).
      if (payment.bank_transaction_id) {
        const siblings = await base44.entities.AccountingPayment.filter({
          bank_transaction_id: payment.bank_transaction_id,
        });
        if (!siblings || siblings.length === 0) {
          await base44.entities.BankTransaction.update(payment.bank_transaction_id, {
            status: "pending_coding",
            reconciled: false,
            reconciled_at: null,
            reconciled_by_user_id: null,
            has_matched_payments: false,
          });
        }
      }
    },
    onSuccess: (_data, payment) => {
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      // Refresh bank-transaction queues if a deposit was (potentially) un-matched.
      if (payment?.bank_transaction_id) qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      toast({ title: "Payment deleted and balance reversed" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const filteredPayments = payerFilter === "all"
    ? payments
    : payments.filter(p => p.payer_alias_id === payerFilter);

  const totalPaid = filteredPayments.filter(p => p.status === "completed").reduce((s, p) => s + (p.amount || 0), 0);

  const handlePostPayment = (invoice = null) => {
    setSelectedInvoice(invoice || openInvoices[0] || null);
    setPaymentDialogOpen(true);
  };

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base">Payment History</CardTitle>
              {totalPaid > 0 && (
                <p className="text-sm text-emerald-600 font-medium mt-0.5">
                  Total received: ${totalPaid.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                </p>
              )}
            </div>
            <Button size="sm" onClick={() => setSplitPaymentOpen(true)} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              <Plus className="w-3.5 h-3.5 mr-1.5" />Post Payment
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {/* Quick-select open invoices */}
          {openInvoices.length > 1 && (
            <div className="mb-4 p-3 bg-muted/40 rounded-lg">
              <p className="text-xs text-muted-foreground mb-2 font-medium">Post payment against a specific invoice:</p>
              <div className="flex flex-wrap gap-2">
                {openInvoices.map(inv => (
                  <Button key={inv.id} size="sm" variant="outline" onClick={() => handlePostPayment(inv)} className="text-xs h-7">
                    #{inv.number} — ${(inv.balance || 0).toFixed(2)}
                  </Button>
                ))}
              </div>
            </div>
          )}

          <PayerFilterBar payerOptions={payerOptions} value={payerFilter} onChange={onPayerFilterChange || (() => {})} />
          {isLoading ? (
            <div className="flex justify-center py-6">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : filteredPayments.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">{payerFilter !== "all" ? "No payments for selected payer." : "No payments recorded yet."}</p>
          ) : (
            <div className="space-y-2">
              {filteredPayments.map(p => (
                <div key={p.id} className="flex items-start gap-3 py-2.5 px-3 rounded-lg border hover:bg-muted/30 transition-colors">
                  <DollarSign className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-emerald-700">
                        ${(p.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                      </span>
                      <Badge className={`text-xs border-0 ${STATUS_COLORS[p.status] || "bg-gray-100"}`}>
                        {p.status}
                      </Badge>
                      <span className="text-xs text-muted-foreground">{METHOD_LABELS[p.method] || p.method}</span>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5 flex-wrap">
                      <span>{p.payment_date ? safeFmtDate(p.payment_date, "MMM d, yyyy") : "—"}</span>
                      {p.reference_number && <span>Ref: {p.reference_number}</span>}
                      {p.posted_by_email && <span>Posted by: {p.posted_by_email}</span>}
                    </div>
                    {p.notes && <p className="text-xs text-muted-foreground mt-0.5 truncate">{p.notes}</p>}
                    {p.attachment_urls?.length > 0 && (
                      <div className="mt-1.5">
                        <p className="text-xs text-muted-foreground font-medium mb-1 flex items-center gap-1">
                          <Paperclip className="w-3 h-3" /> Attachments:
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {p.attachment_urls.map((url, i) => (
                            <a
                              key={i}
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 hover:underline bg-blue-50 border border-blue-200 rounded px-2 py-0.5"
                            >
                              <Paperclip className="w-3 h-3" />
                              {i === 0 ? "Check Image" : i === 1 ? "Receipt" : `File ${i + 1}`}
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    onClick={() => {
                      if (window.confirm("Delete this payment? The invoice balance will be reversed.")) {
                        deleteMutation.mutate(p);
                      }
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {paymentDialogOpen && (
        <PostPaymentDialog
          open={paymentDialogOpen}
          onOpenChange={(open) => {
            setPaymentDialogOpen(open);
            if (!open) setSelectedInvoice(null);
          }}
          invoice={selectedInvoice}
          residentId={residentId}
        />
      )}

      {/* Header "Post Payment" → multi-invoice split dialog (same as Invoices tab). */}
      <PostPaymentSplitDialog
        open={splitPaymentOpen}
        onOpenChange={setSplitPaymentOpen}
        residentId={residentId}
        resident={resident}
        invoices={invoices}
        facilityMap={facilityMap}
        payerAliases={payerAliases}
      />
    </>
  );
}