/**
 * InvoiceDrawer
 * Inline expandable row drawer — shows line items, payment history,
 * and collection activity for a single invoice / resident.
 * Rendered as a full-width table row below the parent row.
 *
 * CASCADED PAYMENTS SAY WHERE THEY CAME FROM.
 * `cascade_payment_to_oldest()` writes a row against an older invoice when a
 * payment exceeded the one it was posted to. Unlabelled, that row reads as a
 * second payment somebody made — so it says "Applied from the payment received
 * on Oct 3" and links to the payment it came out of, and a parent row says how
 * much of it went elsewhere. Both carry the same warning: it is one deposit
 * seen twice, not extra money received.
 */
import React, { useState } from "react";
import { invoiceDisplayBalance } from "@/lib/invoiceDisplayBalance";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { X, CreditCard, FileText, Phone, AlertCircle, Receipt, Loader2, ChevronDown, Eye, Mail } from "lucide-react";
import { isMasterCareRecuperative, isMasterCareLongTerm } from "@/lib/holdLogic";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import { useToast } from "@/components/ui/use-toast";
import { generatePaymentReceipt } from "@/lib/paymentReceipt";
import { useCanGetPaymentReceipts } from "@/hooks/useCanGetPaymentReceipts";
import EmailReceiptDialog from "@/components/billing/EmailReceiptDialog";
import GetPayLinkButton from "@/components/billing/GetPayLinkButton";
import { displayReference } from "@/lib/paymentDisplay";
import { isCarePayment } from "@/lib/paymentKind";
import { sumPendingCareCents, PENDING_CLEARING_NOTE } from "@/lib/pendingPayments";
import { laDateOf } from "@/lib/dateLA";
import { usePaymentCascade } from "@/hooks/usePaymentCascade";
import {
  CASCADE_SAME_MONEY_NOTE,
  cascadeFromLabel,
  cascadeToSummary,
  isCascadedRow,
  paymentAnchorHref,
  paymentAnchorId,
} from "@/lib/paymentCascade";

const METHOD_LABELS = {
  phone: "Phone", text: "Text", email: "Email",
  in_person: "In Person", mail: "Mail", other: "Other",
};

const OUTCOME_LABELS = {
  no_answer: "No Answer", left_voicemail: "Voicemail", spoke_to_rp: "Spoke to RP",
  payment_promised: "Promised", payment_received: "Received",
  disputed: "Disputed", other: "Other",
};

export default function InvoiceDrawer({ invoice, residentId, collectionCase, onClose, colSpan = 14 }) {
  const { toast } = useToast();
  // Per-row "Receipt" action — tracks which payment id is currently rendering.
  const [receiptLoading, setReceiptLoading] = useState(null);
  // "Email Receipt" dialog target — the payment to email, or null.
  const [emailTarget, setEmailTarget] = useState(null);
  // Receipts are for finance seats only (the function refuses everyone else), so the
  // control is not offered to anyone else.
  const canGetReceipts = useCanGetPaymentReceipts();

  // Resident (email pre-fill only). The drawer receives residentId but not the
  // resident row, so fetch just enough for the recipient default.
  const { data: residentRow } = useQuery({
    queryKey: ["resident-receipt-email", residentId],
    queryFn: () => base44.entities.Resident.filter({ id: residentId }).then(r => r?.[0] || null),
    enabled: !!residentId,
  });
  // Best email on file: the invoice's stored delivery email, else the resident's
  // responsible-party email.
  const defaultReceiptEmail = invoice.delivery_email || residentRow?.responsible_party_email || "";

  // Line items for this invoice
  const { data: lineItems = [] } = useQuery({
    queryKey: ["invoice-line-items", invoice.id],
    queryFn: () => base44.entities.InvoiceLineItem.filter({ invoice_id: invoice.id }),
    enabled: !!invoice.id,
  });

  // Hold events for billing evaluation
  const { data: holdEvents = [] } = useQuery({
    queryKey: ["hold-events-invoice", invoice.billing_profile_id],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({
      resident_id: residentId,
      status: { $in: ["active", "returned"] }
    }),
    enabled: !!residentId,
  });

  // Payer alias for payer type
  const { data: payerAlias } = useQuery({
    queryKey: ["payer-alias", invoice.payer_alias_id],
    queryFn: () => base44.entities.PayerAlias.filter({ id: invoice.payer_alias_id }),
    enabled: !!invoice.payer_alias_id,
  });

  // All payments for this resident — exclude soft-deleted (voided) rows so the
  // drawer's payment list doesn't show phantom payments.
  const { data: payments = [] } = useQuery({
    queryKey: ["accounting-payments", "by-resident-drawer", residentId],
    queryFn: () => base44.entities.AccountingPayment
      .filter({ resident_id: residentId }, "-payment_date", 20)
      // PR2: fee rows excluded too. This drawer presents its list as payments
      // made against the invoice being collected on; a surcharge is not one, and
      // showing it here would read as the resident having paid more than they
      // did — in the one screen where that judgement drives collections action.
      .then(rows => (rows || []).filter(p => !p.is_soft_deleted && isCarePayment(p))),
    enabled: !!residentId,
  });

  // ── Bank (ACH) payments still clearing ──────────────────────────────────
  // v_invoice_pending_payment is the ONE definition of "currently pending":
  // a payment Stripe accepted but has not settled, with no accounting_payment
  // row yet and inside the staleness window. The family's pay page reads the
  // same view through pay-portal, so the two screens cannot disagree.
  //
  // Nothing here is accounting. invoice.balance below is untouched — an ACH
  // debit can still bounce, and it stays owed until the money lands. This line
  // exists so nobody chases a resident who has already paid.
  const { data: pendingPayments = [] } = useQuery({
    queryKey: ["invoice-pending-payments", invoice.id],
    queryFn: () => base44.entities.VInvoicePendingPayment.filter({ invoice_id: invoice.id }),
    enabled: !!invoice.id,
  });

  // Both ends of any cascade in that list: the payment a cascaded row came from,
  // and the rows a parent payment produced. Read-only — nothing here cascades.
  const { parentById, childrenByParentId, invoiceById } = usePaymentCascade(payments);

  // Collection efforts for this case
  const { data: efforts = [] } = useQuery({
    queryKey: ["collection-efforts-drawer", collectionCase?.id],
    queryFn: () => base44.entities.CollectionEffort.filter({ collection_case_id: collectionCase.id }, "-contact_date", 10),
    enabled: !!collectionCase?.id,
  });

  const handleReceipt = async (payment) => {
    setReceiptLoading(payment.id);
    try {
      // Pass the resident's payment set (helper ignores voided rows) so a split
      // check — same reference_number + payment_date — renders one combined receipt.
      const res = await generatePaymentReceipt(payment, { allPayments: payments });
      if (!res.ok) {
        toast({ title: "Error", description: res.error || "Failed to generate receipt", variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Error", description: err.message || "Failed to generate receipt", variant: "destructive" });
    } finally {
      setReceiptLoading(null);
    }
  };

  // Care cents in flight, and the day the earliest one was submitted — the two
  // facts a collector needs before picking up the phone.
  const pendingCents = sumPendingCareCents(pendingPayments);
  const pendingSubmitted = pendingPayments.length > 0
    ? laDateOf(pendingPayments.map(r => r.created_at).sort()[0])
    : null;

  // Determine hold and billing adjustment info
  const holdDetected = holdEvents.length > 0;
  const payer = payerAlias?.[0];
  const payerCanonical = payer?.canonical?.toLowerCase() || "";
  const isMasterCare = isMasterCareRecuperative(payerCanonical, payer?.pause_logic_type) || isMasterCareLongTerm(payerCanonical);
  const wasAdjusted = invoice.notes?.includes("adjusted") || invoice.notes?.includes("Adjusted") || false;
  const adjustmentStatus = wasAdjusted ? "Adjusted" : "Not Adjusted";
  const adjustmentReason = !wasAdjusted && holdDetected && !isMasterCare
    ? "Hold present but payer does not support billing adjustments"
    : null;
  
  // Format hold period
  const holdPeriod = holdDetected && holdEvents.length > 0
    ? `${new Date(holdEvents[0].hold_start).toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${holdEvents[0].hold_end ? new Date(holdEvents[0].hold_end).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "Present"}`
    : null;

  return (
    <tr>
      <td colSpan={colSpan} className="p-0 bg-muted/5 border-b">
        <div className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Invoice {invoice.number || "Draft"} — Detail
            </p>
            <div className="flex items-center gap-2">
              {/* Copy-only: hands back the /pay/<token> URL, sends nothing.
                  Same component, same rules, as the invoice list row. */}
              <GetPayLinkButton invoice={invoice} variant="detail" />
              <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onClose}>
                <X className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>

          {/* Billing Evaluation (Internal Only) — Show only when hold exists */}
          {holdDetected && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 mb-2">
              <p className="text-xs font-semibold flex items-center gap-1.5 mb-2 text-blue-900">
                <AlertCircle className="w-3.5 h-3.5" /> Billing Evaluation <span className="text-blue-700 font-normal text-[10px]">(Internal)</span>
              </p>
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-blue-900 font-medium">Hold Detected:</span>
                  <span className="text-blue-800 font-semibold">Yes</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-blue-900 font-medium">Payer Type:</span>
                  <span className="text-blue-800 font-semibold">{payer?.alias || invoice.payer_alias_canonical || "—"}</span>
                </div>
                {holdPeriod && (
                  <div className="flex items-center justify-between">
                    <span className="text-blue-900 font-medium">Hold Period:</span>
                    <span className="text-blue-800 font-semibold">{holdPeriod}</span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-blue-900 font-medium">Billing Adjustment:</span>
                  <span className={`font-semibold ${adjustmentStatus === "Adjusted" ? "text-emerald-700" : "text-orange-700"}`}>
                    {adjustmentStatus}
                  </span>
                </div>
                {adjustmentReason && (
                  <p className="text-blue-700 italic pt-1 border-t border-blue-200">{adjustmentReason}</p>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Line Items */}
            <div>
              <p className="text-xs font-semibold flex items-center gap-1.5 mb-2 text-muted-foreground">
                <FileText className="w-3.5 h-3.5" /> Line Items
              </p>
              {lineItems.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No line items on record.</p>
              ) : (
                <div className="space-y-1">
                  {lineItems.map(li => (
                    <div key={li.id} className="flex items-center justify-between text-xs py-1 border-b last:border-0">
                      <span className="text-foreground">{li.description || li.service_type || "Charge"}</span>
                      <span className="font-mono font-semibold">{formatCurrency(li.amount || 0)}</span>
                    </div>
                  ))}
                  <div className="flex items-center justify-between text-xs pt-1 font-semibold">
                    <span>Total</span>
                    <span className="font-mono">{formatCurrency(invoice.total || 0)}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Remaining</span>
                    <span className={`font-mono font-semibold ${invoiceDisplayBalance(invoice).balance > 0 ? "text-red-600" : "text-emerald-600"}`}>
                      {formatCurrency(invoiceDisplayBalance(invoice).balance)}
                      {invoiceDisplayBalance(invoice).label && <span className="ml-1 font-sans font-normal text-purple-700">({invoiceDisplayBalance(invoice).label})</span>}
                    </span>
                  </div>
                </div>
              )}
              {/* Sits directly under the balance, in both branches, because an
                  invoice with no line items still gets ACH payments. Rendered
                  only when something is actually in flight — nothing pending,
                  nothing here. */}
              {pendingCents > 0 && (
                <div className="mt-2 rounded border border-blue-200 bg-blue-50 px-2 py-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-blue-900">Pending bank payment</span>
                    <span className="font-mono font-semibold text-blue-900">{formatCurrency(pendingCents / 100)}</span>
                  </div>
                  <p className="text-[11px] text-blue-700 mt-0.5">
                    {pendingSubmitted ? `Submitted ${safeFormat(pendingSubmitted)}, ` : ""}{PENDING_CLEARING_NOTE}. Not yet applied to the balance.
                  </p>
                </div>
              )}
            </div>

            {/* Payment History */}
            <div>
              <p className="text-xs font-semibold flex items-center gap-1.5 mb-2 text-muted-foreground">
                <CreditCard className="w-3.5 h-3.5" /> Payment History
              </p>
              {payments.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No payments on record.</p>
              ) : (
                <div className="space-y-1">
                  {payments.map(p => {
                    // Suppress junk/method reference values (e.g. "cash", "check")
                    // — display filtering only; the stored value is untouched.
                    const ref = displayReference(p.reference_number);
                    const cascadedFrom = isCascadedRow(p) ? parentById[p.cascaded_from_payment_id] || null : null;
                    const cascadedTo = isCascadedRow(p) ? null : cascadeToSummary(childrenByParentId[p.id]);
                    const parentHref = isCascadedRow(p)
                      ? paymentAnchorHref(residentId, p.cascaded_from_payment_id)
                      : null;
                    return (
                      <div key={p.id} id={paymentAnchorId(p.id)} className="flex items-start justify-between gap-2 text-xs py-1 border-b last:border-0">
                        <div>
                          <span className="font-medium">{safeFormat(p.payment_date)}</span>
                          <span className="text-muted-foreground ml-1.5">{p.method || "—"}</span>
                          {ref && <span className="text-muted-foreground ml-1">#{ref}</span>}
                          {/* Where this row came from — it is not a payment the
                              payer made on this date, it is the remainder of one. */}
                          {isCascadedRow(p) && (
                            <p className="text-[11px] text-blue-700 mt-0.5">
                              {parentHref ? (
                                <Link to={parentHref} className="hover:underline">{cascadeFromLabel(cascadedFrom)}</Link>
                              ) : (
                                cascadeFromLabel(cascadedFrom)
                              )}
                              <span className="block text-muted-foreground">{CASCADE_SAME_MONEY_NOTE}</span>
                            </p>
                          )}
                          {/* Where this payment's remainder went. */}
                          {cascadedTo && (
                            <p className="text-[11px] text-blue-700 mt-0.5">
                              {cascadedTo.text}
                              {": "}
                              {(childrenByParentId[p.id] || [])
                                .map((c) => invoiceById[c.invoice_id]?.number || "an older invoice")
                                .join(", ")}
                              <span className="block text-muted-foreground">{CASCADE_SAME_MONEY_NOTE}</span>
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`font-mono font-semibold ${p.status === "completed" ? "text-emerald-600" : "text-muted-foreground"}`}>
                            {formatCurrency(p.amount || 0)}
                          </span>
                          {/* Receipt dropdown (View / Email) — outlined, like the
                              invoice "Resend" button. Soft-voided payments are
                              already excluded from this list, so it shows for live
                              rows only. The applied-invoice chip is intentionally
                              omitted here: every row belongs to this one invoice. */}
                          {canGetReceipts && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-6 px-2 text-xs"
                                title="Receipt"
                                disabled={receiptLoading === p.id}
                              >
                                {receiptLoading === p.id
                                  ? <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                                  : <Receipt className="w-3 h-3 mr-1" />}
                                Receipt
                                <ChevronDown className="w-3 h-3 ml-1" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="text-xs">
                              <DropdownMenuItem onClick={() => handleReceipt(p)}>
                                <Eye className="w-3.5 h-3.5 mr-2" /> View Receipt
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => setEmailTarget(p)}>
                                <Mail className="w-3.5 h-3.5 mr-2" /> Email Receipt
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Collection Activity */}
            <div>
              <p className="text-xs font-semibold flex items-center gap-1.5 mb-2 text-muted-foreground">
                <Phone className="w-3.5 h-3.5" /> Collection Activity
              </p>
              {!collectionCase ? (
                <p className="text-xs text-muted-foreground italic">No collection case linked.</p>
              ) : efforts.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No activity logged yet.</p>
              ) : (
                <div className="space-y-1">
                  {efforts.map(e => (
                    <div key={e.id} className="text-xs py-1 border-b last:border-0">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{safeFormat(e.contact_date)}</span>
                        <div className="flex gap-1">
                          <Badge variant="outline" className="text-xs h-4 px-1">{METHOD_LABELS[e.contact_method] || e.contact_method}</Badge>
                          <Badge variant="outline" className="text-xs h-4 px-1">{e.outcome === "note" ? "Collections note" : (OUTCOME_LABELS[e.outcome] || e.outcome)}</Badge>
                        </div>
                      </div>
                      {e.notes && <p className="text-muted-foreground mt-0.5 truncate">{e.notes}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* "Email Receipt" — sends the same receipt PDF via Resend. Pre-fills
              with the invoice's delivery email, else the resident's responsible-
              party email. Passing allPayments lets a split check email as one
              combined receipt. */}
          {emailTarget && (
            <EmailReceiptDialog
              open={!!emailTarget}
              onOpenChange={(open) => { if (!open) setEmailTarget(null); }}
              payment={emailTarget}
              allPayments={payments}
              defaultEmail={defaultReceiptEmail}
            />
          )}
        </div>
      </td>
    </tr>
  );
}