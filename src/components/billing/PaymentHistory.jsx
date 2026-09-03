import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DollarSign, Trash2, Plus, Paperclip, Pencil, Receipt, Loader2, FileText, ChevronDown, Eye, Mail } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import PayerFilterBar from "./PayerFilterBar";
import { format, parseISO } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { generatePaymentReceipt } from "@/lib/paymentReceipt";
import EmailReceiptDialog from "./EmailReceiptDialog";
import {
  displayReference,
  groupResidentPayments,
  distinctPosterEmails,
  buildPosterNameMap,
  resolvePosterName,
  groupAttachmentUrls,
} from "@/lib/paymentDisplay";
import { paymentAttachmentLabel } from "@/lib/paymentAttachmentLabel";
import PostPaymentSplitDialog from "./PostPaymentSplitDialog";
import EditPaymentDialog from "./EditPaymentDialog";
import VoidPaymentDialog from "./VoidPaymentDialog";
import { isCarePayment } from "@/lib/paymentKind";
import { usePaymentCascade } from "@/hooks/usePaymentCascade";
import {
  CASCADE_SAME_MONEY_NOTE,
  cascadeFromLabel,
  cascadeToSummary,
  isCascadedRow,
  paymentAnchorId,
} from "@/lib/paymentCascade";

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
  // Multi-invoice / multi-resident split dialog (header "Post Payment" and the
  // per-invoice quick-select fast path, which opens it PRE-FILLED to that invoice).
  const [splitPaymentOpen, setSplitPaymentOpen] = useState(false);
  const [splitPrefillInvoice, setSplitPrefillInvoice] = useState(null);
  // Slice 1: per-row edit (non-amount fields) and soft-void dialogs.
  const [editPayment, setEditPayment] = useState(null);
  const [voidPayment, setVoidPayment] = useState(null);
  // Per-row "Receipt" action — tracks which payment id is currently rendering.
  const [receiptLoading, setReceiptLoading] = useState(null);
  // "Email Receipt" dialog target — { payment, groupByReference } or null.
  const [emailTarget, setEmailTarget] = useState(null);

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

  // Poster-name resolution (display only). Batch-resolve the distinct poster
  // emails present in this resident's payments to user display names in ONE
  // query ($in over the emails), so rows can show "Posted by <Name>" instead of
  // the raw email. Falls back to the email when no matching user / name exists.
  const posterEmails = useMemo(() => distinctPosterEmails(payments), [payments]);
  const { data: posterUsers = [] } = useQuery({
    queryKey: ["payment-poster-users", [...posterEmails].sort().join(",")],
    queryFn: () => base44.entities.User.filter({ email: { $in: posterEmails } }),
    enabled: posterEmails.length > 0,
    staleTime: 300000,
  });
  const posterNameByEmail = useMemo(() => buildPosterNameMap(posterUsers), [posterUsers]);

  // invoice_id -> invoice, for the applied-invoice chip on each row.
  const invoiceById = useMemo(() => {
    const m = {};
    for (const inv of invoices) m[inv.id] = inv;
    return m;
  }, [invoices]);

  // Soft-void (Slice 1, Part B). This REPLACES the old hard-delete: instead of
  // DELETEing the row we flip is_soft_deleted = true. Everything downstream —
  // the invoice balance reversal AND the bank-deposit sibling handling — is the
  // SAME logic the hard-delete used; the row is just retained for audit.
  const voidMutation = useMutation({
    mutationFn: async ({ payment, reason }) => {
      const user = await resolveCurrentActor(base44);

      // ── Bank-matched guard (NEW for the void path) ──────────────────────────
      // If this payment is linked to a bank deposit that is still reconciled,
      // REFUSE the void — do NOT auto-unreconcile. The operator must un-reconcile
      // the deposit first (which clears bank_transaction_id on the payment), then
      // void. A deposit is "reconciled" per reconcile_deposit_to_payment:
      // status === 'reconciled' OR has_matched_payments === true.
      if (payment.bank_transaction_id) {
        const txns = await base44.entities.BankTransaction.filter({ id: payment.bank_transaction_id });
        const txn = txns?.[0];
        if (txn && (txn.has_matched_payments === true || txn.status === "reconciled")) {
          throw new Error("This payment is matched to a bank deposit. Un-reconcile the deposit first, then void this payment.");
        }
      }

      // Reverse the balance on the invoice if linked (UNCHANGED from the
      // hard-delete path — do not alter this math).
      //
      // PR2: a surcharge / processing-fee row carries an invoice_id but was
      // NEVER subtracted from that invoice's balance (stripe-webhook applies
      // only the care amount). Running the reversal for it would ADD the fee to
      // the balance and invent a debt out of nothing — the mirror image of the
      // exclusion everywhere else. Voiding a fee row must leave the invoice
      // completely alone; only the 550 coding goes away.
      if (payment.invoice_id && isCarePayment(payment)) {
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
        action: "payment_voided",
        notes: `Payment of $${payment.amount?.toFixed(2)} (${payment.method}) voided. Balance reversed.${reason ? ` Reason: ${reason}` : ""}`,
        performed_by: displayActor(user),
      });

      // Soft-void instead of hard delete. Only is_soft_deleted exists as a
      // column on accounting_payment today (soft_deleted_at/by/reason do NOT
      // exist — they appear nowhere in the schema/migrations/code), so the void
      // metadata (timestamp, actor, reason) is appended into `notes` for audit.
      const stamp = new Date().toISOString();
      const voidNote = `[VOIDED ${stamp} by ${displayActor(user)}${reason ? `: ${reason}` : ""}]`;
      const newNotes = payment.notes ? `${payment.notes}\n${voidNote}` : voidNote;
      await base44.entities.AccountingPayment.update(payment.id, {
        is_soft_deleted: true,
        notes: newNotes,
      });

      // Deposit-match reversal — exact inverse of the reconcile-on-post in
      // PostPaymentSplitDialog. A single bank deposit may have produced several
      // AccountingPayment rows (one per invoice + a cash-on-account remainder),
      // all sharing this bank_transaction_id. Only when the LAST live one is
      // voided does the deposit become unmatched again, so check for surviving
      // (non-voided) siblings BEFORE un-reconciling. Under soft-void the row is
      // retained, so "surviving" means a sibling that is NOT this payment and is
      // NOT itself soft-deleted — same intent as the hard-delete's row check.
      if (payment.bank_transaction_id) {
        const siblings = await base44.entities.AccountingPayment.filter({
          bank_transaction_id: payment.bank_transaction_id,
        });
        const liveSiblings = (siblings || []).filter(s => s.id !== payment.id && !s.is_soft_deleted);
        if (liveSiblings.length === 0) {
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
    onSuccess: (_data, { payment }) => {
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      // Refresh bank-transaction queues if a deposit was (potentially) un-matched.
      if (payment?.bank_transaction_id) qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      setVoidPayment(null);
      toast({ title: "Payment voided and balance reversed" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Soft-voided payments are retained in the DB for audit but must NOT show in
  // the normal list. The entity adapter's filter() does NOT auto-exclude them
  // (other reads filter client-side too — DepositMatching, useGlobalSearch), so
  // drop them here before the payer filter.
  const visiblePayments = payments.filter(p => !p.is_soft_deleted);
  const filteredPayments = payerFilter === "all"
    ? visiblePayments
    : visiblePayments.filter(p => p.payer_alias_id === payerFilter);

  // PR2: fee rows are shown in the list (they ARE money that moved on this
  // account) but excluded from the total — a surcharge is not care the resident
  // paid for, and rolling it in would overstate what they have paid.
  const totalPaid = filteredPayments
    .filter(p => p.status === "completed" && isCarePayment(p))
    .reduce((s, p) => s + (p.amount || 0), 0);

  // Split-check grouping (display only): rows sharing a meaningful
  // reference_number + payment_date + resident collapse into one visual group;
  // everything else stays a single row. Each row is still its own record.
  //
  // A CASCADE GROUPS ITSELF, WHICH IS EXACTLY RIGHT. `cascade_payment_to_oldest`
  // copies the parent's reference_number and payment_date onto every row it
  // creates, so a $650 cheque that cleared a $600 invoice and put $50 against an
  // older one renders as ONE $650 group over two rows — which is what the bank
  // deposit reconciles to. Where the payment has no usable reference (cash), the
  // rows stand alone and each one says on its face where it came from.
  const groupedItems = useMemo(() => groupResidentPayments(filteredPayments), [filteredPayments]);

  // Both ends of any cascade among these rows. Read-only: the cascade itself is
  // the database's, and nothing here may write cascaded_from_payment_id.
  const { parentById, childrenByParentId } = usePaymentCascade(visiblePayments);

  const handlePostPayment = (invoice = null) => {
    setSplitPrefillInvoice(invoice || openInvoices[0] || null);
    setSplitPaymentOpen(true);
  };

  // Generate a receipt. `groupByReference` is passed explicitly so a group
  // header renders ONE combined receipt (group_by_reference: true) while a single
  // row renders just that payment (false) — matching what's shown on screen.
  const handleReceipt = async (anchorPayment, groupByReference) => {
    setReceiptLoading(anchorPayment.id);
    try {
      const res = await generatePaymentReceipt(anchorPayment, { groupByReference });
      if (!res.ok) {
        toast({ title: "Error", description: res.error || "Failed to generate receipt", variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Error", description: err.message || "Failed to generate receipt", variant: "destructive" });
    } finally {
      setReceiptLoading(null);
    }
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
            <Button size="sm" onClick={() => { setSplitPrefillInvoice(null); setSplitPaymentOpen(true); }} className="bg-emerald-600 hover:bg-emerald-700 text-white">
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
              {groupedItems.map(item => item.type === "group" ? (
                <div key={item.key} className="rounded-lg border overflow-hidden">
                  {/* Group header — one Receipt for the whole split check. */}
                  <div className="flex items-start gap-3 py-2.5 px-3 bg-muted/40">
                    <DollarSign className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-emerald-700">
                          Check #{item.reference_number}: ${item.total.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                        </span>
                        {item.status && (
                          <Badge className={`text-xs border-0 ${STATUS_COLORS[item.status] || "bg-gray-100"}`}>{item.status}</Badge>
                        )}
                        <span className="text-xs text-muted-foreground">{METHOD_LABELS[item.method] || item.method}</span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5 flex-wrap">
                        <span>{item.payment_date ? safeFmtDate(item.payment_date, "MMM d, yyyy") : "—"}</span>
                        {item.posted_by_email && <span>Posted by {resolvePosterName(item.posted_by_email, posterNameByEmail)}</span>}
                        <span>Split across {item.payments.length} invoices</span>
                        {/* A group whose rows the CASCADE produced was not split
                            by hand. The header total is still the one figure the
                            deposit reconciles to. */}
                        {item.payments.some(isCascadedRow) && (
                          <span className="text-blue-700">Remainder applied automatically to older invoices</span>
                        )}
                      </div>
                      {(() => {
                        // One physical check, one set of images: the posting flow
                        // stamps the same attachment on every child row, so dedupe
                        // and show the check's proof of payment once, here.
                        const attachmentUrls = groupAttachmentUrls(item.payments);
                        return attachmentUrls.length > 0 && (
                          <div className="mt-1.5">
                            <p className="text-xs text-muted-foreground font-medium mb-1 flex items-center gap-1">
                              <Paperclip className="w-3 h-3" /> Attachments:
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {attachmentUrls.map((url, i) => (
                                <a
                                  key={i}
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 hover:underline bg-blue-50 border border-blue-200 rounded px-2 py-0.5"
                                >
                                  <Paperclip className="w-3 h-3" />
                                  {paymentAttachmentLabel(i, attachmentUrls.length)}
                                </a>
                              ))}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                    <div className="shrink-0">
                      <ReceiptButton
                        loading={receiptLoading === item.payments[0].id}
                        onView={() => handleReceipt(item.payments[0], true)}
                        onEmail={() => setEmailTarget({ payment: item.payments[0], groupByReference: true })}
                      />
                    </div>
                  </div>
                  {/* Child rows — each still its own editable/voidable record. */}
                  <div className="divide-y">
                    {item.payments.map(p => (
                      <div key={p.id} id={paymentAnchorId(p.id)} className="flex items-center gap-3 py-2 pl-9 pr-3 hover:bg-muted/20 transition-colors">
                        <span className="text-sm font-semibold text-emerald-700 shrink-0">
                          ${(p.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                        </span>
                        <div className="flex-1 min-w-0 flex items-center gap-1.5 flex-wrap">
                          <InvoiceChip invoiceNumber={invoiceById[p.invoice_id]?.number} />
                          {/* A row the cascade created, not one anybody posted.
                              Same money as the header total — the group already
                              shows it once. */}
                          {isCascadedRow(p) && (
                            <Badge variant="outline" className="text-[10px] bg-blue-50 text-blue-700 border-blue-200">
                              Applied to the oldest open invoice
                            </Badge>
                          )}
                        </div>
                        <EditVoidActions payment={p} onEdit={setEditPayment} onVoid={setVoidPayment} />
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                (() => {
                  const p = item.payment;
                  const ref = displayReference(p.reference_number);
                  // Where this row came from, or where its remainder went. Only
                  // one of the two can apply: a cascaded row never cascades again
                  // (cascade_payment_to_oldest refuses to re-enter on a child).
                  const cascadedFrom = isCascadedRow(p) ? parentById[p.cascaded_from_payment_id] || null : null;
                  const cascadedTo = isCascadedRow(p) ? null : cascadeToSummary(childrenByParentId[p.id]);
                  return (
                    <div key={item.key} id={paymentAnchorId(p.id)} className="flex items-start gap-3 py-2.5 px-3 rounded-lg border hover:bg-muted/30 transition-colors">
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
                          <InvoiceChip invoiceNumber={invoiceById[p.invoice_id]?.number} />
                        </div>
                        <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5 flex-wrap">
                          <span>{p.payment_date ? safeFmtDate(p.payment_date, "MMM d, yyyy") : "—"}</span>
                          {ref && <span>Ref: {ref}</span>}
                          {p.posted_by_email && <span>Posted by {resolvePosterName(p.posted_by_email, posterNameByEmail)}</span>}
                        </div>
                        {/* A cascaded row is the REMAINDER of another payment, not
                            a second one the payer made. Saying so is the whole
                            point: the deposit still reconciles to one figure. */}
                        {isCascadedRow(p) && (
                          <p className="text-xs text-blue-700 mt-0.5">
                            {cascadeFromLabel(cascadedFrom)}
                            {cascadedFrom?.id && (
                              <a href={`#${paymentAnchorId(cascadedFrom.id)}`} className="ml-1.5 underline hover:no-underline">
                                see that payment
                              </a>
                            )}
                            <span className="block text-muted-foreground">{CASCADE_SAME_MONEY_NOTE}</span>
                          </p>
                        )}
                        {cascadedTo && (
                          <p className="text-xs text-blue-700 mt-0.5">
                            {cascadedTo.text}
                            {(childrenByParentId[p.id] || []).map((c) => (
                              <a
                                key={c.id}
                                href={`#${paymentAnchorId(c.id)}`}
                                className="ml-1.5 underline hover:no-underline"
                              >
                                {invoiceById[c.invoice_id]?.number || "older invoice"}
                              </a>
                            ))}
                            <span className="block text-muted-foreground">{CASCADE_SAME_MONEY_NOTE}</span>
                          </p>
                        )}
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
                                  {paymentAttachmentLabel(i, p.attachment_urls.length)}
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {/* Labeled Receipt — soft-voided payments are already
                            filtered out of this list, so it shows for live rows only. */}
                        <ReceiptButton
                          loading={receiptLoading === p.id}
                          onView={() => handleReceipt(p, false)}
                          onEmail={() => setEmailTarget({ payment: p, groupByReference: false })}
                        />
                        <EditVoidActions payment={p} onEdit={setEditPayment} onVoid={setVoidPayment} />
                      </div>
                    </div>
                  );
                })()
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* "Post Payment" → multi-invoice / multi-resident split dialog. The header
          button opens it fresh; per-invoice quick-select opens it pre-filled. */}
      <PostPaymentSplitDialog
        open={splitPaymentOpen}
        onOpenChange={(o) => { setSplitPaymentOpen(o); if (!o) setSplitPrefillInvoice(null); }}
        residentId={residentId}
        resident={resident}
        invoices={invoices}
        facilityMap={facilityMap}
        payerAliases={payerAliases}
        prefillInvoice={splitPrefillInvoice}
      />

      {/* Slice 1, Part A — edit non-amount fields. */}
      {editPayment && (
        <EditPaymentDialog
          open={!!editPayment}
          onOpenChange={(open) => { if (!open) setEditPayment(null); }}
          payment={editPayment}
          residentId={residentId}
        />
      )}

      {/* Slice 1, Part B — soft-void with optional reason. */}
      {voidPayment && (
        <VoidPaymentDialog
          open={!!voidPayment}
          onOpenChange={(open) => { if (!open) setVoidPayment(null); }}
          payment={voidPayment}
          isPending={voidMutation.isPending}
          onConfirm={(reason) => voidMutation.mutate({ payment: voidPayment, reason })}
        />
      )}

      {/* "Email Receipt" — sends the same receipt PDF via Resend. Pre-fills with
          the resident's responsible-party email; group headers email the combined
          split-check receipt (group_by_reference: true). */}
      {emailTarget && (
        <EmailReceiptDialog
          open={!!emailTarget}
          onOpenChange={(open) => { if (!open) setEmailTarget(null); }}
          payment={emailTarget.payment}
          groupByReference={emailTarget.groupByReference}
          defaultEmail={resident?.responsible_party_email || ""}
        />
      )}
    </>
  );
}

// ── Presentational bits ───────────────────────────────────────────────────────

// Outlined, labeled Receipt control — a dropdown offering View (open the PDF) and
// Email (send it via Resend). Mirrors the "Resend" button style in
// InvoiceDeliveryActions (size sm, variant outline, icon + label); the caret is
// the only visual add so the row stays uncluttered.
function ReceiptButton({ loading, onView, onEmail }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" disabled={loading} title="Receipt">
          {loading
            ? <Loader2 className="w-3 h-3 mr-1 animate-spin" />
            : <Receipt className="w-3 h-3 mr-1" />}
          Receipt
          <ChevronDown className="w-3 h-3 ml-1" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="text-xs">
        <DropdownMenuItem onClick={onView}>
          <Eye className="w-3.5 h-3.5 mr-2" /> View Receipt
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onEmail}>
          <Mail className="w-3.5 h-3.5 mr-2" /> Email Receipt
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Applied-invoice chip. Non-clickable: InvoiceDrawer is a table-row component
// used only inside FinanceReports' invoice table, and PaymentHistory is a
// card-based surface with no drawer plumbing — so we surface the invoice number
// without wiring up new navigation (kept in scope: display only).
function InvoiceChip({ invoiceNumber }) {
  if (!invoiceNumber) return null;
  return (
    <Badge variant="outline" className="text-[11px] gap-1 text-slate-700 bg-slate-50" title="Applied to invoice">
      <FileText className="w-3 h-3" />#{invoiceNumber}
    </Badge>
  );
}

// Edit + Void icon cluster, with a small divider so the destructive Void action
// sits apart from the routine Edit action.
function EditVoidActions({ payment, onEdit, onVoid }) {
  return (
    <div className="flex items-center shrink-0">
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground hover:text-foreground"
        title="Edit payment details"
        onClick={() => onEdit(payment)}
      >
        <Pencil className="w-3.5 h-3.5" />
      </Button>
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground hover:text-destructive"
        title="Void payment"
        onClick={() => onVoid(payment)}
      >
        <Trash2 className="w-3.5 h-3.5" />
      </Button>
    </div>
  );
}