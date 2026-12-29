import { listAll, filterAllColumns } from "@/lib/paginatedFetch";
import { isMissingReceipt, MISSING_RECEIPT_COLUMNS, RECEIPT_DATE_FILTER } from "@/lib/receiptRequired";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck, Receipt, DollarSign, CreditCard } from "lucide-react";
import { differenceInDays, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import HomeCard from "./HomeCard";
import MobileEmptyState from "../MobileEmptyState";

// Accounting / Office Manager home screen.
// Cards:
//   1. Pending Approvals — BankTransaction status="pending_coding".
//      (No dedicated approval entity; this matches AlertCenter / FinanceDashboard usage.)
//   2. Missing Receipts — isMissingReceipt() (from Dec 22, no recurring bills), |amount| >= 25.
//   3. A/R Snapshot — AccountingInvoice with status not in (paid, void) +
//      30/60/90+ aging buckets from invoice.balance.
//   4. Recent Payments — AccountingPayment ordered by payment_date desc.

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export default function AccountingHome() {
  // BankTransactions — drives Approvals + Missing Receipts cards.
  // Both cards show a number only, so nothing reads whole rows any more (this
  // used to download all 12,000+ bank rows on a phone). Pending = a head-only
  // count; missing receipts reads just the amount column of coded rows with no
  // receipt (receipt_url IS NULL — no row stores ""), then applies the $25 floor.
  const { data: pendingCodingCount = 0, isLoading: pcLoading } = useQuery({
    queryKey: ["bank-transactions", "mobile-home-pending-count"],
    queryFn: () => base44.entities.BankTransaction.count({ status: "pending_coding" }),
  });
  const { data: missingReceiptAmounts = [], isLoading: mrLoading } = useQuery({
    queryKey: ["bank-transactions", "mobile-home-missing-receipt-amounts"],
    queryFn: async () => (await filterAllColumns("BankTransaction", MISSING_RECEIPT_COLUMNS, { status: "coded", receipt_url: null, ...RECEIPT_DATE_FILTER })).filter(isMissingReceipt),
  });
  const btLoading = pcLoading || mrLoading;
  const missingReceipts = useMemo(
    () => missingReceiptAmounts.filter(t => Math.abs(Number(t.amount) || 0) >= 25),
    [missingReceiptAmounts],
  );

  // Invoices — drives A/R snapshot.
  const { data: invoices = [], isLoading: invLoading } = useQuery({
    queryKey: ["accounting-invoices"],
    queryFn: () => listAll("AccountingInvoice", "-date"),
  });

  const arSummary = useMemo(() => {
    const today = new Date();
    let total = 0;
    let bucket30 = 0;
    let bucket60 = 0;
    let bucket90 = 0;
    for (const inv of invoices) {
      if (inv.status === "paid" || inv.status === "void") continue;
      const balance = Number(inv.balance) || 0;
      if (balance <= 0) continue;
      total += balance;
      if (!inv.due_date) continue;
      try {
        const days = differenceInDays(today, parseISO(inv.due_date));
        if (days <= 0) continue;
        if (days <= 30) bucket30 += balance;
        else if (days <= 60) bucket60 += balance;
        else bucket90 += balance;
      } catch {
        // skip
      }
    }
    return { total, bucket30, bucket60, bucket90 };
  }, [invoices]);

  // Recent payments. This ["accounting-payments","all"] key is shared with the
  // Transactions register (which intentionally keeps voided rows), so filter
  // soft-deleted out INLINE here rather than mutating the shared query result.
  const { data: payments = [], isLoading: payLoading } = useQuery({
    queryKey: ["accounting-payments", "all"],
    queryFn: () => base44.entities.AccountingPayment.list("-payment_date", 50),
  });
  const recentPayments = useMemo(
    () => payments.filter(p => !p.is_soft_deleted).slice(0, 5),
    [payments]
  );

  return (
    <div className="space-y-3">
      {/* 1. Pending approvals (uncoded charges) */}
      <HomeCard
        title="Pending Approvals"
        subtitle="Uncoded charges"
        icon={ShieldCheck}
        tone={pendingCodingCount > 0 ? "warning" : "default"}
        to="/expense-coding"
        loading={btLoading}
      >
        {pendingCodingCount > 0 ? (
          <p className="text-2xl font-bold text-foreground">{pendingCodingCount}</p>
        ) : (
          <MobileEmptyState title="No pending coding" />
        )}
      </HomeCard>

      {/* 2. Missing receipts */}
      <HomeCard
        title="Missing Receipts"
        subtitle="Coded charges over $25"
        icon={Receipt}
        tone={missingReceipts.length > 0 ? "warning" : "default"}
        to="/expense-coding"
        loading={btLoading}
      >
        {missingReceipts.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{missingReceipts.length}</p>
        ) : (
          <MobileEmptyState title="No missing receipts" />
        )}
      </HomeCard>

      {/* 3. A/R snapshot */}
      <HomeCard
        title="A/R Snapshot"
        subtitle="Outstanding"
        icon={DollarSign}
        to="/finance-revenue"
        loading={invLoading}
      >
        <p className="text-2xl font-bold text-foreground tabular-nums">{USD.format(arSummary.total)}</p>
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="bg-muted/60 rounded-lg p-2">
            <p className="text-[10px] uppercase tracking-wider text-muted-foreground">1–30d</p>
            <p className="text-xs font-semibold text-foreground tabular-nums">{USD.format(arSummary.bucket30)}</p>
          </div>
          <div className="bg-amber-100 rounded-lg p-2">
            <p className="text-[10px] uppercase tracking-wider text-amber-700">31–60d</p>
            <p className="text-xs font-semibold text-amber-900 tabular-nums">{USD.format(arSummary.bucket60)}</p>
          </div>
          <div className="bg-destructive/10 rounded-lg p-2">
            <p className="text-[10px] uppercase tracking-wider text-destructive">60+d</p>
            <p className="text-xs font-semibold text-destructive tabular-nums">{USD.format(arSummary.bucket90)}</p>
          </div>
        </div>
      </HomeCard>

      {/* 4. Recent payments */}
      <HomeCard
        title="Recent Payments"
        subtitle="Last 5 posted"
        icon={CreditCard}
        to="/finance-revenue"
        loading={payLoading}
      >
        {recentPayments.length > 0 ? (
          <ul className="space-y-1.5">
            {recentPayments.map(p => (
              <li key={p.id} className="flex items-center gap-2 text-xs">
                <span className="flex-1 truncate text-foreground">
                  {p.payer_name || p.method || "Payment"}
                </span>
                <span className="text-muted-foreground">{(p.payment_date || "").slice(0, 10)}</span>
                <span className="tabular-nums font-medium text-foreground">{USD.format(Number(p.amount) || 0)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <MobileEmptyState title="No recent payments" />
        )}
      </HomeCard>
    </div>
  );
}
