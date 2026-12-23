import React, { useState, useMemo, useCallback } from "react";
import { invoiceDisplayBalance } from "@/lib/invoiceDisplayBalance";
import { base44 } from "@/api/base44Client";
import { filterAll } from "@/lib/paginatedFetch";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Plus, FileText, Pencil, Ban, Trash2, CreditCard, MoreHorizontal, AlertTriangle, Paperclip, DollarSign, XCircle, Loader2 } from "lucide-react";
import BillingFiltersBar from "./BillingFiltersBar";
import { Building2, LayoutList, Layers } from "lucide-react";
import { format, differenceInDays, parseISO } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/lib/AuthContext";
import InvoiceFormDialog from "./InvoiceFormDialog";
import CreateLegacyInvoiceDialog from "./CreateLegacyInvoiceDialog";
import CreditMemoDialog from "./CreditMemoDialog";
import PostPaymentSplitDialog from "./PostPaymentSplitDialog";
import ApplyPaymentDialog from "./ApplyPaymentDialog";
import RefundCashDialog from "./RefundCashDialog";
import { canRefundCashOnAccount } from "@/lib/cashRefundApi";
import InvoiceAttachmentsButton from "./InvoiceAttachmentsButton";
import AdjustInvoiceDialog from "./AdjustInvoiceDialog";
import ApplyCreditDialog from "./ApplyCreditDialog";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { invoiceDeleteBlockedMessage } from "@/lib/invoiceDelete";
import { openBalanceOf, isOpenInvoice } from "@/lib/openBalance";
import { Switch } from "@/components/ui/switch";
import { getPaymentStatus, PAYMENT_STATUS_LABELS, PAYMENT_STATUS_COLORS } from "@/lib/reportLogic";
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";
import DeliveryStatusBadge from "@/components/invoice/DeliveryStatusBadge";
import InvoiceDeliveryActions from "@/components/invoice/InvoiceDeliveryActions";
import GetPayLinkButton from "./GetPayLinkButton";

function safeFmt(dateStr, fmt) {
  if (!dateStr) return null;
  try {
    const d = parseISO(dateStr);
    if (isNaN(d.getTime())) return dateStr.substring(0, 10);
    return format(d, fmt);
  } catch {
    return dateStr.substring(0, 10);
  }
}

const TERMS_LABELS = {
  due_on_receipt: "Due on Receipt", net_10: "Net 10", net_15: "Net 15",
  net_30: "Net 30", net_45: "Net 45", net_60: "Net 60", net_90: "Net 90",
};

function getAgingBadge(dueDateStr, status, balance = null, invoiceType = null) {
  // Overdue is derived only for invoices that actually still owe money. Exclude
  // settled / non-collectible states — paid, void, write-off, credit memo — and
  // any invoice with a zero-or-negative balance. Without this, a written-off or
  // fully-paid $0-balance invoice keeps showing "Nd overdue" and pollutes aging.
  if (!dueDateStr) return null;
  if (["paid", "void", "write_off", "credit_memo"].includes(status)) return null;
  if (invoiceType === "write_off" || invoiceType === "credit_memo") return null;
  if (balance !== null && (balance || 0) <= 0) return null;

  // Overdue counts from the invoice's own due_date, with NO grace period — day 1
  // past due is 1d overdue. due_date already encodes the payer's payment terms
  // (net_15 / net_45 / …) as written at invoice time, so it is never re-derived
  // from invoice.date + terms. grace_period_days is a LATE-FEE concept only —
  // applyLateFees is the sole place it applies. Adding it here would disagree
  // with AR aging, the dunning schedule, the Overdue Invoices report, and
  // useFinanceAlerts, all of which count from day 1 past due_date.
  const days = differenceInDays(new Date(), parseISO(dueDateStr));
  if (days <= 0) return null;
  if (days <= 30) return { label: `${days}d overdue`, cls: "bg-yellow-50 text-yellow-700 border-yellow-200" };
  if (days <= 60) return { label: `${days}d overdue`, cls: "bg-orange-50 text-orange-700 border-orange-200" };
  if (days <= 90) return { label: `${days}d overdue`, cls: "bg-orange-100 text-orange-800 border-orange-300" };
  return { label: `${days}d overdue`, cls: "bg-red-100 text-red-800 border-red-300 font-bold" };
}




function FacilityTag({ facilityId, facilityMap }) {
  if (!facilityId || !facilityMap) return null;
  const fac = facilityMap[facilityId];
  if (!fac) return null;
  const label = fac.name;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded font-medium">
      <Building2 className="w-3 h-3 shrink-0" />{label}
    </span>
  );
}

export default function InvoiceList({ residentId, resident, profiles, payerFilter = "all", payerOptions = [], onPayerFilterChange, facilityFilter = "all", facilityOptions = [], onFacilityFilterChange, facilityMap = {}, onLogActivity, onAddPTP }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Author attribution for auto-notes — sourced the same way ResidentNotesTab does.
  const { actualUser, actualFunctionalRole } = useAuth();
  const noteAuthorUserId = actualUser?.id ?? null;
  const noteAuthorRole = actualFunctionalRole ?? null;
  const [invoiceDialogOpen, setInvoiceDialogOpen] = useState(false);
  const [legacyInvoiceOpen, setLegacyInvoiceOpen] = useState(false);
  const [showLegacy, setShowLegacy] = useState(true);
  const [openOnly, setOpenOnly] = useState(false); // "Open only" — off by default, unchanged behavior
  const [editingInvoice, setEditingInvoice] = useState(null);
  const [creditMemoOpen, setCreditMemoOpen] = useState(false);
  const [creditMemoInvoice, setCreditMemoInvoice] = useState(null);
  const [creditMemoInitialMode, setCreditMemoInitialMode] = useState("credit_memo");
  const [issueCreditOpen, setIssueCreditOpen] = useState(false);
  // Void-reason modal: holds the invoice being voided and the typed reason.
  const [voidTarget, setVoidTarget] = useState(null);
  const [voidReason, setVoidReason] = useState("");
  const [adjustDialogOpen, setAdjustDialogOpen] = useState(false);
  const [adjustInvoice, setAdjustInvoice] = useState(null);
  const [applyCreditOpen, setApplyCreditOpen] = useState(false);
  const [applyCreditInvoice, setApplyCreditInvoice] = useState(null);
  const [pdfLoading, setPdfLoading] = useState(null);
  const [groupByFacility, setGroupByFacility] = useState(true);
  const [splitPaymentOpen, setSplitPaymentOpen] = useState(false);
  // Row-level "Post Payment" (3-dot menu) reuses the split dialog PRE-FILLED to
  // that invoice; the header button opens it with no prefill. null = no prefill.
  const [splitPrefillInvoice, setSplitPrefillInvoice] = useState(null);
  const [applyPaymentOpen, setApplyPaymentOpen] = useState(false);
  const [refundCashOpen, setRefundCashOpen] = useState(false);
  // Refund Cash on Account (TKT-01057): shown only to logins the database lets refund (has_finance_access()).
  const { data: canRefundCash = false } = useQuery({
    queryKey: ["can-refund-cash-on-account"],
    queryFn: canRefundCashOnAccount,
    staleTime: 5 * 60 * 1000,
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    staleTime: 60000,
  });

  const { data: invoices = [], isLoading } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => filterAll("AccountingInvoice", { resident_id: residentId }, "-date"),
    enabled: !!residentId,
    staleTime: 30000,
  });

  // Payments for this resident — used to surface unapplied "cash on account".
  // Exclude soft-deleted (voided) payments at the source. This key is shared
  // with BillingActivityTab / ResidentCollectionsTab, so all three filter
  // identically to keep the single cached result consistent across tabs.
  // Loads the full history (paginated past the 1,000-row PostgREST cap) — a
  // hardcoded limit here would silently drop a resident's oldest (e.g.
  // legacy-import) rows once history grows past it.
  const { data: payments = [] } = useQuery({
    queryKey: ["accounting-payments", "by-resident", residentId],
    queryFn: () => filterAll("AccountingPayment", { resident_id: residentId }, "-payment_date")
      .then(rows => (rows || []).filter(p => !p.is_soft_deleted)),
    enabled: !!residentId,
    staleTime: 30000,
  });

  // Unapplied payments (invoice_id null) = cash on account, applicable later.
  // Soft-deleted (voided) payments are not real cash — exclude them so the
  // "cash on account" figure reflects only live unapplied money.
  const heldPayments = useMemo(
    () => payments.filter(p => !p.invoice_id && p.status !== "reversed" && !p.is_soft_deleted),
    [payments]
  );
  const availablePayments = useMemo(
    () => heldPayments.reduce((s, p) => s + Math.abs(p.amount || 0), 0),
    [heldPayments]
  );
  // Open/overdue invoices with a positive balance — apply-payment targets.
  const openInvoicesForApply = useMemo(
    () => invoices.filter(i => (i.status === "open" || i.status === "overdue") && (i.balance || 0) > 0),
    [invoices]
  );

  // Unapplied credit memos = account-level available credit
  const availableCredit = useMemo(() => {
    return invoices
      .filter(i =>
        (i.invoice_type === "credit_memo" || i.status === "credit_memo") &&
        !i.applied_to_invoice_id &&
        i.invoice_type !== "write_off" &&
        i.status !== "write_off"
      )
      .reduce((s, i) => s + Math.abs(i.total || 0), 0);
  }, [invoices]);

  const voidMutation = useMutation({
    mutationFn: async ({ invoice, reason }) => {
      const user = await resolveCurrentActor(base44);
      // A voided invoice owes nothing — force balance to $0 (via the shared
      // recompute helper's terminal-state rule) so it can never re-enter aging,
      // outstanding-AR, or collections.
      const { balance: voidBalance, status: voidStatus } =
        recomputeInvoiceBalance({ ...invoice, status: "void" });
      await base44.entities.AccountingInvoice.update(invoice.id, {
        status: voidStatus,
        balance: voidBalance,
        void_reason: reason,
        voided_by_email: user?.email,
        voided_at: new Date().toISOString(),
      });
      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Invoice",
        entity_id: invoice.id,
        action: "voided",
        notes: reason,
        performed_by: displayActor(user),
      });

      // Auto-note: log the void in the resident's Billing — General notes.
      // Non-blocking: a note failure never undoes the void already written.
      try {
        await base44.entities.ResidentNote.create({
          resident_id: residentId,
          llc_id: invoice.llc_id ?? null,
          note_type: "billing_general",
          body: `Invoice #${invoice.number} voided. Reason: ${reason}.`,
          author_user_id: noteAuthorUserId,
          author_role: noteAuthorRole,
          pinned: false,
          attachments: [],
          thread: [],
        });
      } catch (noteErr) {
        console.warn("[InvoiceList] void auto-note failed (non-blocking):", noteErr?.message);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      setVoidTarget(null);
      setVoidReason("");
      toast({ title: "Invoice voided" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (invoice) => {
      // An invoice with a payment row (voided ones included) cannot be deleted:
      // the database refuses it (accounting_payment_invoice_id_fkey). Say so in
      // plain words before trying, and write the audit row only once the delete
      // has actually happened.
      const linkedPayments = (await base44.entities.AccountingPayment.filter({ invoice_id: invoice.id })) || [];
      if (linkedPayments.length > 0) {
        throw new Error(invoiceDeleteBlockedMessage(invoice, linkedPayments.length));
      }
      const user = await resolveCurrentActor(base44);
      try {
        await base44.entities.AccountingInvoice.delete(invoice.id);
      } catch (err) {
        if (/accounting_payment_invoice_id_fkey/.test(err?.message || "")) {
          throw new Error(invoiceDeleteBlockedMessage(invoice, 1));
        }
        throw err;
      }
      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Invoice",
        entity_id: invoice.id,
        action: "deleted",
        notes: `Invoice #${invoice.number || "Draft"} deleted`,
        performed_by: displayActor(user),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      toast({ title: "Invoice deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const discardDraftMutation = useMutation({
    mutationFn: async (invoice) => {
      const user = await resolveCurrentActor(base44);
      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Invoice",
        entity_id: invoice.id,
        action: "deleted",
        notes: `Draft invoice ${invoice.number} discarded (abandoned)`,
        performed_by: displayActor(user),
      });
      await base44.entities.AccountingInvoice.delete(invoice.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      toast({ title: "Draft discarded" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleViewInvoicePDF = async (invoice) => {
    setPdfLoading(invoice.id);
    try {
      const response = await base44.functions.invoke("generateInvoiceDocument", {
        invoice_id: invoice.id,
      });
      // Response contains pdf_base64 (canonical generator)
      const pdfBase64 = response.data?.pdf_base64;
      if (!pdfBase64) {
        throw new Error('No PDF generated');
      }
      // Convert base64 to blob and open
      const byteCharacters = atob(pdfBase64);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      // Do NOT revoke synchronously (or near-instantly) after window.open. The
      // viewer tab renders/prints from bytes it already loaded, but Chrome's
      // native "download" button in the PDF viewer issues a FRESH fetch against
      // this blob URL — if it's already revoked that fetch fails with
      // "Couldn't download – Network issue". Defer the revoke well past any
      // realistic user download so the object URL stays valid for the re-fetch.
      setTimeout(() => URL.revokeObjectURL(url), 600000);
    } catch (err) {
      toast({ title: "Error", description: err.message || "Failed to generate PDF", variant: "destructive" });
    } finally {
      setPdfLoading(null);
    }
  };



  const allSorted = [...invoices].sort((a, b) => {
    const dateDiff = new Date(b.date) - new Date(a.date);
    if (dateDiff !== 0) return dateDiff;
    return new Date(b.created_date) - new Date(a.created_date);
  });
  // Payer / Facility / "Show legacy invoices" — everything except "Open only",
  // so the open count/total next to the toggle reflects those filters
  // regardless of the toggle's own state.
  const preOpenSorted = allSorted.filter(inv => {
    if (payerFilter !== "all" && inv.payer_alias_id !== payerFilter) return false;
    if (facilityFilter !== "all" && inv.facility_id !== facilityFilter) return false;
    if (!showLegacy && inv.is_legacy_import) return false;
    return true;
  });

  const openStats = preOpenSorted.reduce(
    (acc, inv) => isOpenInvoice(inv) ? { count: acc.count + 1, sum: acc.sum + openBalanceOf(inv) } : acc,
    { count: 0, sum: 0 },
  );

  const sorted = openOnly ? preOpenSorted.filter(isOpenInvoice) : preOpenSorted;

  // Outstanding A/R = SUM(invoice.balance WHERE status IN open/overdue AND balance > 0)
  const totalBalance = sorted
    .filter(i => (i.status === "open" || i.status === "overdue") && (i.balance || 0) > 0)
    .reduce((s, i) => s + (i.balance || 0), 0);
  const overdueCount = sorted.filter(i => (i.status === "open" || i.status === "overdue") && i.due_date && differenceInDays(new Date(), parseISO(i.due_date)) > 0).length;

  // Stage 3: Outstanding by facility (uses filtered invoices)
  const outstandingByFacility = useMemo(() => {
    const map = {};
    for (const inv of sorted) {
      if ((inv.status === "open" || inv.status === "overdue") && (inv.balance || 0) > 0 && inv.facility_id) {
        map[inv.facility_id] = (map[inv.facility_id] || 0) + inv.balance;
      }
    }
    return Object.entries(map).map(([fid, bal]) => {
      const fac = facilityMap[fid];
      const label = fac ? fac.name : fid;
      return { facility_id: fid, label, balance: bal };
    }).sort((a, b) => b.balance - a.balance);
  }, [sorted, facilityMap]);

  // Stage 4: grouped by facility
  const groupedByFacility = useMemo(() => {
    if (!groupByFacility) return null;
    const groups = {};
    for (const inv of sorted) {
      const key = inv.facility_id || "__none__";
      if (!groups[key]) groups[key] = [];
      groups[key].push(inv);
    }
    return Object.entries(groups).map(([fid, invs]) => {
      const fac = facilityMap[fid];
      const label = fac ? fac.name : "No Facility";
      // Voided / soft-deleted invoices are dead — never count toward the facility
      // subtotal (they contribute no real revenue). Excluded from the sum only;
      // the rows themselves still render (struck through) below.
      const subtotal = invs.reduce(
        (s, i) => (i.status === "void" || i.is_soft_deleted === true) ? s : s + (i.total || 0),
        0,
      );
      // Sort invoices within facility: date DESC, then created_at DESC
      const sortedInvs = [...invs].sort((a, b) => {
        const dateDiff = new Date(b.date) - new Date(a.date);
        if (dateDiff !== 0) return dateDiff;
        return new Date(b.created_date) - new Date(a.created_date);
      });
      // Most recent invoice date in this group (sortedInvs is newest-first)
      const maxDate = sortedInvs.length ? new Date(sortedInvs[0].date).getTime() : 0;
      return { facility_id: fid, label, invoices: sortedInvs, subtotal, maxDate };
    }).sort((a, b) => {
      // Facility groups ordered by most recent invoice activity, DESC.
      // Tie-break equal max dates by facility name ASC.
      const dateDiff = b.maxDate - a.maxDate;
      if (dateDiff !== 0) return dateDiff;
      return a.label.localeCompare(b.label);
    });
  }, [groupByFacility, sorted, facilityMap]);

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base">Invoices</CardTitle>
              {totalBalance > 0 && (
                <p className="text-sm text-orange-600 font-medium mt-0.5">
                  Outstanding: ${totalBalance.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  {overdueCount > 0 && <span className="ml-2 text-red-600 font-bold">· {overdueCount} overdue</span>}
                </p>
              )}
              {availableCredit > 0 && (
                <p className="text-sm text-purple-600 font-medium mt-0.5">
                  Available Credit: ${availableCredit.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  <span className="ml-1 text-xs text-muted-foreground font-normal">(unapplied)</span>
                </p>
              )}
              {availablePayments > 0 && (
                <p className="text-sm text-emerald-700 font-medium mt-0.5">
                  Cash on account: ${availablePayments.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  <span className="ml-1 text-xs text-muted-foreground font-normal">(unapplied)</span>
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => { setSplitPrefillInvoice(null); setSplitPaymentOpen(true); }} className="text-emerald-700 border-emerald-200 hover:bg-emerald-50">
                <DollarSign className="w-3.5 h-3.5 mr-1.5" />Post Payment
              </Button>
              {availablePayments > 0 && (
                <Button size="sm" variant="outline" onClick={() => setApplyPaymentOpen(true)} className="text-emerald-700 border-emerald-200 hover:bg-emerald-50">
                  <DollarSign className="w-3.5 h-3.5 mr-1.5" />Apply Payment
                </Button>
              )}
              {availablePayments > 0 && canRefundCash && (
                <Button size="sm" variant="outline" onClick={() => setRefundCashOpen(true)} className="text-amber-700 border-amber-200 hover:bg-amber-50">
                  <DollarSign className="w-3.5 h-3.5 mr-1.5" />Refund Cash
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setIssueCreditOpen(true)} className="text-purple-700 border-purple-200 hover:bg-purple-50">
                <CreditCard className="w-3.5 h-3.5 mr-1.5" />Issue Credit
              </Button>
              <Button size="sm" variant="outline" onClick={() => setLegacyInvoiceOpen(true)} className="text-blue-700 border-blue-200 hover:bg-blue-50">
                <FileText className="w-3.5 h-3.5 mr-1.5" />Create Legacy Invoice
              </Button>
              <Button size="sm" onClick={() => { setEditingInvoice(null); setInvoiceDialogOpen(true); }}>
                <FileText className="w-3.5 h-3.5 mr-1.5" />Generate Invoice
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <BillingFiltersBar
            payerOptions={payerOptions}
            payerValue={payerFilter}
            onPayerChange={onPayerFilterChange || (() => {})}
            facilityOptions={facilityOptions}
            facilityValue={facilityFilter}
            onFacilityChange={onFacilityFilterChange || (() => {})}
          />

          <div className="flex items-center justify-end gap-4 mb-2 text-xs">
            <div className="flex items-center gap-2">
              <Switch id="open-only" checked={openOnly} onCheckedChange={setOpenOnly} className="h-4 w-7" />
              <label htmlFor="open-only" className="text-muted-foreground cursor-pointer">Open only</label>
              <span className="text-muted-foreground">
                {openStats.count} open · ${openStats.sum.toLocaleString("en-US", { minimumFractionDigits: 2 })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">Show legacy invoices</span>
              <button
                type="button"
                onClick={() => setShowLegacy(v => !v)}
                className={`inline-flex items-center px-2 py-1 rounded border font-medium transition-colors ${showLegacy ? "bg-amber-50 text-amber-800 border-amber-300" : "bg-background text-muted-foreground border-border hover:bg-muted"}`}
                title={showLegacy ? "Showing legacy invoices" : "Hiding legacy invoices"}
              >
                {showLegacy ? "ON" : "OFF"}
              </button>
            </div>
          </div>

          {/* Stage 3: Outstanding by Facility summary */}
          {outstandingByFacility.length > 1 && (
            <div className="mb-3 p-3 bg-slate-50 border rounded-lg">
              <p className="text-xs font-semibold text-muted-foreground mb-2">Outstanding by Facility</p>
              <div className="space-y-1">
                {outstandingByFacility.map(({ facility_id, label, balance }) => (
                  <div key={facility_id} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-1 text-muted-foreground"><Building2 className="w-3 h-3" />{label}</span>
                    <span className="font-semibold text-orange-700">${balance.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Stage 4: View toggle */}
          <div className="flex items-center gap-2 mb-3">
            <button
              onClick={() => setGroupByFacility(false)}
              className={`inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded border transition-colors ${!groupByFacility ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:bg-muted"}`}
            >
              <LayoutList className="w-3 h-3" />Chronological
            </button>
            <button
              onClick={() => setGroupByFacility(true)}
              className={`inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded border transition-colors ${groupByFacility ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:bg-muted"}`}
            >
              <Layers className="w-3 h-3" />Grouped by Facility
            </button>
          </div>

          {isLoading ? (
            <div className="flex justify-center py-6"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : sorted.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No invoices yet.</p>
          ) : groupByFacility && groupedByFacility ? (
            <div className="space-y-4">
              {groupedByFacility.map(group => (
                <div key={group.facility_id}>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground bg-slate-100 border px-2 py-1 rounded">
                      <Building2 className="w-3 h-3" />{group.label}
                    </span>
                    <span className="text-xs text-muted-foreground font-medium">Subtotal: ${group.subtotal.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                  </div>
                  <div className="space-y-1.5 pl-1">
                    {group.invoices.map(inv => <InvoiceRow key={inv.id} inv={inv} facilityMap={facilityMap} pdfLoading={pdfLoading} onViewPDF={handleViewInvoicePDF} availableCredit={availableCredit} residentId={residentId} onEdit={(inv) => { setEditingInvoice(inv); setInvoiceDialogOpen(true); }} onApplyCredit={(inv) => { setApplyCreditInvoice(inv); setApplyCreditOpen(true); }} onAdjust={(inv) => { setAdjustInvoice(inv); setAdjustDialogOpen(true); }} onLogActivity={onLogActivity} onAddPTP={onAddPTP} onPostPayment={(inv) => { setSplitPrefillInvoice(inv); setSplitPaymentOpen(true); }} onWriteOff={(inv) => { setCreditMemoInvoice(inv); setCreditMemoInitialMode("write_off"); setCreditMemoOpen(true); }} onCreditMemo={(inv) => { setCreditMemoInvoice(inv); setCreditMemoInitialMode("credit_memo"); setCreditMemoOpen(true); }} onVoid={(inv) => { setVoidTarget(inv); setVoidReason(""); }} onDelete={(inv) => { if (window.confirm("Delete this invoice?")) deleteMutation.mutate(inv); }} onDiscardDraft={(inv) => { if (window.confirm(`Discard draft invoice ${inv.number}? This cannot be undone.`)) discardDraftMutation.mutate(inv); }} qc={qc} payerAliases={payerAliases} />)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              {sorted.map(inv => <InvoiceRow key={inv.id} inv={inv} facilityMap={facilityMap} pdfLoading={pdfLoading} onViewPDF={handleViewInvoicePDF} availableCredit={availableCredit} residentId={residentId} onEdit={(inv) => { setEditingInvoice(inv); setInvoiceDialogOpen(true); }} onApplyCredit={(inv) => { setApplyCreditInvoice(inv); setApplyCreditOpen(true); }} onAdjust={(inv) => { setAdjustInvoice(inv); setAdjustDialogOpen(true); }} onLogActivity={onLogActivity} onAddPTP={onAddPTP} onPostPayment={(inv) => { setSplitPrefillInvoice(inv); setSplitPaymentOpen(true); }} onWriteOff={(inv) => { setCreditMemoInvoice(inv); setCreditMemoInitialMode("write_off"); setCreditMemoOpen(true); }} onCreditMemo={(inv) => { setCreditMemoInvoice(inv); setCreditMemoInitialMode("credit_memo"); setCreditMemoOpen(true); }} onVoid={(inv) => { setVoidTarget(inv); setVoidReason(""); }} onDelete={(inv) => { if (window.confirm("Delete this invoice?")) deleteMutation.mutate(inv); }} onDiscardDraft={(inv) => { if (window.confirm(`Discard draft invoice ${inv.number}? This cannot be undone.`)) discardDraftMutation.mutate(inv); }} qc={qc} payerAliases={payerAliases} />)}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Dialogs ─────────────────────────────────────────────────────────── */}
      <InvoiceFormDialog open={invoiceDialogOpen} onOpenChange={setInvoiceDialogOpen} residentId={residentId} resident={resident} profiles={profiles} editingInvoice={editingInvoice} />
      <CreateLegacyInvoiceDialog open={legacyInvoiceOpen} onOpenChange={setLegacyInvoiceOpen} residentId={residentId} resident={resident} profiles={profiles} facilityMap={facilityMap} />
      {creditMemoInvoice && <CreditMemoDialog open={creditMemoOpen} onOpenChange={setCreditMemoOpen} invoice={creditMemoInvoice} residentId={residentId} initialMode={creditMemoInitialMode} />}
      <CreditMemoDialog open={issueCreditOpen} onOpenChange={setIssueCreditOpen} invoice={null} residentId={residentId} resident={resident} profiles={profiles} payerAliases={payerAliases} />
      <Dialog open={!!voidTarget} onOpenChange={(isOpen) => { if (!isOpen) { setVoidTarget(null); setVoidReason(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reason for voiding this invoice</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {voidTarget && (
              <p className="text-sm text-muted-foreground">
                Invoice #{voidTarget.number} · Balance: ${(voidTarget.balance || 0).toFixed(2)}
              </p>
            )}
            <div>
              <Label>Reason *</Label>
              <Textarea
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="Why is this invoice being voided?"
                className="mt-1 h-24"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setVoidTarget(null); setVoidReason(""); }}>Cancel</Button>
            <Button
              className="bg-orange-600 hover:bg-orange-700 text-white"
              disabled={!voidReason.trim() || voidMutation.isPending}
              onClick={() => voidMutation.mutate({ invoice: voidTarget, reason: voidReason.trim() })}
            >
              {voidMutation.isPending
                ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Voiding...</>
                : "Void Invoice"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {adjustInvoice && <AdjustInvoiceDialog open={adjustDialogOpen} onOpenChange={setAdjustDialogOpen} invoice={adjustInvoice} residentId={residentId} />}
      {applyCreditInvoice && <ApplyCreditDialog open={applyCreditOpen} onOpenChange={setApplyCreditOpen} invoice={applyCreditInvoice} unappliedCredits={invoices.filter(i => (i.invoice_type === "credit_memo" || i.status === "credit_memo") && !i.applied_to_invoice_id && i.invoice_type !== "write_off" && i.status !== "write_off")} residentId={residentId} />}
      <PostPaymentSplitDialog open={splitPaymentOpen} onOpenChange={(o) => { setSplitPaymentOpen(o); if (!o) setSplitPrefillInvoice(null); }} residentId={residentId} resident={resident} invoices={invoices} facilityMap={facilityMap} payerAliases={payerAliases} prefillInvoice={splitPrefillInvoice} />
      <ApplyPaymentDialog open={applyPaymentOpen} onOpenChange={setApplyPaymentOpen} openInvoices={openInvoicesForApply} heldPayments={heldPayments} residentId={residentId} />
      <RefundCashDialog open={refundCashOpen} onOpenChange={setRefundCashOpen} heldPayments={heldPayments} residentId={residentId} />
    </>
  );
}

// ── Extracted invoice row for reuse in grouped + chronological views ──────────
function InvoiceRow({ inv, facilityMap, pdfLoading, onViewPDF, availableCredit, residentId, onEdit, onApplyCredit, onAdjust, onLogActivity, onAddPTP, onPostPayment, onWriteOff, onCreditMemo, onVoid, onDelete, onDiscardDraft, qc, payerAliases = [] }) {
  // No payer-alias lookup needed: aging counts from inv.due_date with no grace.
  const aging = getAgingBadge(inv.due_date, inv.status, inv.balance, inv.invoice_type);
  const isCreditMemoItself = inv.invoice_type === "credit_memo" || inv.status === "credit_memo";
  const isWriteOffItself = inv.invoice_type === "write_off" || inv.status === "write_off";
  // Voided invoices are dead: struck through + muted so they read as inert at a
  // glance. The grey "Void" badge (via getPaymentStatus) still renders alongside.
  const isVoid = inv.status === "void";

  // Payment-status badge — write-offs are handled by the dedicated Write-Off /
  // Bad Debt Write-Off badge below, so we suppress this badge for them. For
  // everyone else, derive from getPaymentStatus() so partial-paid invoices
  // (amount_paid > 0 && balance > 0) render "Partially Paid" instead of "Open".
  const paymentStatus = isWriteOffItself ? null : getPaymentStatus(inv);
  const paymentBadgeLabel = paymentStatus === "partial"
    ? "Partially Paid"
    : (paymentStatus ? PAYMENT_STATUS_LABELS[paymentStatus] : null);
  const paymentBadgeColor = paymentStatus
    ? (PAYMENT_STATUS_COLORS[paymentStatus] || "bg-gray-100")
    : "bg-gray-100";

  // Resolve payer label: profile.payer_name → alias.alias → "Unknown Payer"
  const payerLabel = inv.payer_name ||
    (inv.payer_alias_id && payerAliases.find(a => a.id === inv.payer_alias_id)?.alias) ||
    "Unknown Payer";
  return (
    <div className={`flex items-start gap-3 py-2.5 px-3 rounded-lg border hover:bg-muted/30 transition-colors ${aging ? "border-orange-200" : ""} ${isWriteOffItself ? "border-red-200 bg-red-50/30" : ""}`}>
      <FileText className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
           <button onClick={() => onViewPDF(inv)} disabled={pdfLoading === inv.id} className={`text-sm font-medium text-primary hover:underline disabled:opacity-50 cursor-pointer ${isVoid ? "line-through text-muted-foreground" : ""}`} title="Click to view PDF">
             {pdfLoading === inv.id ? "Loading..." : inv.number || "Draft"}
           </button>
           {inv.is_legacy_import && (
             <Badge className="text-[10px] border-0 bg-amber-100 text-amber-900 font-semibold tracking-wide">QB LEGACY IMPORT</Badge>
           )}
           {paymentBadgeLabel && (
             <button onClick={() => onViewPDF(inv)} disabled={pdfLoading === inv.id} className="cursor-pointer">
               <Badge className={`text-xs border-0 ${paymentBadgeColor}`}>
                 {paymentBadgeLabel}
               </Badge>
             </button>
           )}
           <Badge variant="outline" className="text-xs text-slate-700 bg-slate-50">{payerLabel}</Badge>
          {isWriteOffItself && inv.credit_reason === "bad_debt_write_off" && <Badge variant="outline" className="text-xs bg-red-100 text-red-800 border-red-300">Bad Debt Write-Off</Badge>}
          {isWriteOffItself && inv.credit_reason !== "bad_debt_write_off" && <Badge variant="outline" className="text-xs bg-red-100 text-red-700 border-red-200">Write-Off</Badge>}
          {inv.invoice_type === "manual_charge" && <Badge variant="outline" className="text-xs">Manual</Badge>}
          {inv.invoice_type === "late_fee" && <Badge variant="outline" className="text-xs bg-red-50 text-red-700">Late Fee</Badge>}
          <DeliveryStatusBadge status={inv.delivery_status} errorMessage={inv.delivery_status === 'failed' ? inv.notes : undefined} />
          {aging && <Badge variant="outline" className={`text-xs ${aging.cls}`}><AlertTriangle className="w-3 h-3 mr-1" />{aging.label}</Badge>}
          {/* Stage 1 + 6: Facility tag */}
          <FacilityTag facilityId={inv.facility_id} facilityMap={facilityMap} />
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5 flex-wrap">
          <span>{inv.date ? safeFmt(inv.date, "MMM d, yyyy") : "—"}</span>
          {inv.due_date && <span className={aging ? "text-red-600 font-medium" : ""}>Due: {safeFmt(inv.due_date, "MMM d, yyyy")}</span>}
          {inv.due_date && inv.date ? (
            (() => { try { return <span>Net {differenceInDays(parseISO(inv.due_date), parseISO(inv.date))}</span>; } catch { return null; } })()
          ) : inv.terms ? (
            <span>{TERMS_LABELS[inv.terms] || inv.terms}</span>
          ) : null}
          {inv.period_start && inv.period_end && <span>Period: {safeFmt(inv.period_start, "MMM d")} – {safeFmt(inv.period_end, "MMM d")}</span>}
          {inv.delivery_status === "sent" && inv.scheduled_send_at && (
            <span className="text-emerald-600">Sent {format(new Date(inv.scheduled_send_at), "MMM d, h:mm a")}{inv.delivery_email ? ` → ${inv.delivery_email}` : ""}</span>
          )}
          {inv.delivery_status === "failed" && <span className="text-red-600 font-medium">Delivery failed</span>}
          {inv.delivery_status === "queued" && <span className="text-blue-600">Delivery queued…</span>}
          {inv.delivery_status === "portal_uploaded" && <span className="text-purple-600">Uploaded to portal</span>}
          {inv.delivery_status === "portal_required" && <span className="text-amber-600">Awaiting portal upload</span>}
        </div>
        {inv.notes && <p className="text-xs text-muted-foreground mt-0.5 truncate">{inv.notes}</p>}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <InvoiceAttachmentsButton invoice={inv} residentId={residentId} />
        {/* Copy-only: hands back the /pay/<token> URL, sends nothing. Renders
            null for anyone outside the billing-office roles, and disables
            itself with a reason for a paid/void/zero-balance invoice or an LLC
            that is not on hosted checkout. */}
        <GetPayLinkButton invoice={inv} variant="row" />
        <InvoiceDeliveryActions invoice={inv} onActionComplete={() => qc.invalidateQueries({ queryKey: ["accounting-invoices"] })} />
        <div className="text-right">
          <p className={`text-sm font-semibold ${isVoid ? "line-through text-muted-foreground" : ""}`}>${(inv.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>
          {isCreditMemoItself && <p className="text-xs text-purple-700">{invoiceDisplayBalance(inv).label}</p>}
          {!isCreditMemoItself && inv.balance !== undefined && inv.balance !== inv.total && <p className={`text-xs ${paymentStatus === "partial" ? "text-blue-700 font-medium" : paymentStatus === "overdue" ? "text-red-600 font-medium" : "text-muted-foreground"}`}>Bal: ${(inv.balance || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>}
          {(inv.credits_applied || 0) > 0 && <p className="text-xs text-purple-600">Credits: -${(inv.credits_applied).toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>}
          {(inv.write_offs_applied || 0) > 0 && <p className="text-xs text-red-600">Write-Off: -${(inv.write_offs_applied).toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-7 w-7"><MoreHorizontal className="w-4 h-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {inv.status === "draft" && <DropdownMenuItem className="text-orange-600" onClick={() => onDiscardDraft(inv)}><Trash2 className="w-3.5 h-3.5 mr-2" />Discard Draft</DropdownMenuItem>}
            {/* Paid invoices are editable: with the delta-based balance recompute in
                InvoiceFormDialog, a date/period-only edit leaves balance/status untouched,
                and changing the total reopens the invoice with the correct residual balance.
                Still hidden for void and draft (draft has its own Discard flow). */}
            {inv.status !== "void" && inv.status !== "draft" && <DropdownMenuItem onClick={() => onEdit(inv)}><Pencil className="w-3.5 h-3.5 mr-2" />Edit Invoice</DropdownMenuItem>}
            {(inv.status === "open" || inv.status === "overdue") && (inv.balance || 0) > 0 && availableCredit > 0 && <DropdownMenuItem className="text-purple-700 font-medium" onClick={() => onApplyCredit(inv)}><CreditCard className="w-3.5 h-3.5 mr-2" />Apply Available Credit</DropdownMenuItem>}
            {(inv.status === "open" || inv.status === "overdue") && (inv.balance || 0) > 0 && <DropdownMenuItem className="text-blue-700 font-medium" onClick={() => onAdjust(inv)}><Pencil className="w-3.5 h-3.5 mr-2" />Adjust Invoice</DropdownMenuItem>}
            {onLogActivity && <DropdownMenuItem onClick={() => onLogActivity(inv)}><FileText className="w-3.5 h-3.5 mr-2" />Log Activity</DropdownMenuItem>}
            {onAddPTP && <DropdownMenuItem onClick={() => onAddPTP(inv)}><CreditCard className="w-3.5 h-3.5 mr-2" />Add Promise to Pay</DropdownMenuItem>}
            {(inv.status === "open" || inv.status === "overdue") && (inv.balance || 0) > 0 && <DropdownMenuItem className="text-emerald-700 font-medium" onClick={() => onPostPayment(inv)}><DollarSign className="w-3.5 h-3.5 mr-2" />Post Payment</DropdownMenuItem>}
            {(inv.status === "open" || inv.status === "overdue") && (inv.balance || 0) > 0 && <DropdownMenuItem className="text-red-700 font-medium" onClick={() => onWriteOff(inv)}><XCircle className="w-3.5 h-3.5 mr-2" />Write-Off (Bad Debt)</DropdownMenuItem>}
            {inv.status !== "void" && inv.status !== "write_off" && <DropdownMenuItem onClick={() => onCreditMemo(inv)}><CreditCard className="w-3.5 h-3.5 mr-2" />Credit Memo (Adjustment)</DropdownMenuItem>}
            {inv.status !== "void" && <DropdownMenuItem className="text-orange-600" onClick={() => onVoid(inv)}><Ban className="w-3.5 h-3.5 mr-2" />Void Invoice</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive" onClick={() => onDelete(inv)}><Trash2 className="w-3.5 h-3.5 mr-2" />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}