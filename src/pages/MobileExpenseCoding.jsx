import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, Receipt, X, Camera } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import MobileListSkeleton from "@/components/mobile/MobileListSkeleton";
import PullToRefresh from "@/components/mobile/PullToRefresh";
import CodeTransactionSheet from "@/components/mobile/finance/CodeTransactionSheet";
import { isDepositTransaction } from "@/lib/financeUtils";
import { PENDING_CODING_STATUS } from "@/lib/codingQueue";
import { isMissingReceipt, RECEIPT_DATE_FILTER } from "@/lib/receiptRequired";

// Mobile expense coding — "My Charges".
//
// Lists the newest BankTransactions in `status: "pending_coding"` (capped,
// see MOBILE_SECTION_LIMIT). Each card shows the
// vendor / merchant, amount, date, and a missing-receipt flag. Tap → opens
// CodeTransactionSheet to assign a single facility / expense-category
// allocation and (optionally) attach a receipt photo via the existing
// CameraCapture component. The desktop /expense-coding page supports
// multi-line splits; mobile keeps to a single allocation per coding event,
// with a hint pointing power users to the desktop for splits.

// Newest rows read per section. A phone can't parse and draw thousands of
// cards (this page used to read all 12,000+ bank rows); the full queue is on
// desktop /expense-coding, filtered by LLC and month.
const MOBILE_SECTION_LIMIT = 300;

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export default function MobileExpenseCoding() {
  useMobileTitle("My Charges");
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [activeTx, setActiveTx] = useState(null);

  // Both lists are filtered in the database and capped at the newest
  // MOBILE_SECTION_LIMIT rows each (well under the 1,000-row request cap).
  // Keys stay under the "bank-transactions" prefix so every existing
  // invalidateQueries(["bank-transactions"]) still refreshes them.
  const { data: pendingRows = [], isLoading: pendingLoading } = useQuery({
    queryKey: ["bank-transactions", "mobile-pending"],
    queryFn: () => base44.entities.BankTransaction.filter(
      { status: PENDING_CODING_STATUS, direction: { $ne: "credit" } },
      "-transaction_date",
      MOBILE_SECTION_LIMIT,
    ),
  });
  const { data: missingRows = [], isLoading: missingLoading } = useQuery({
    queryKey: ["bank-transactions", "mobile-missing-receipt"],
    queryFn: () => base44.entities.BankTransaction.filter(
      { status: "coded", receipt_url: null, ...RECEIPT_DATE_FILTER },
      "-transaction_date",
      MOBILE_SECTION_LIMIT,
    ),
  });
  const isLoading = pendingLoading || missingLoading;

  const handleRefresh = useCallback(
    () => qc.invalidateQueries({ queryKey: ["bank-transactions"] }),
    [qc],
  );

  // Pending + recently coded (so users see "what I just did") — split into two sections.
  // Expense coding handles DEBITS (money out) only; incoming deposits (credits) are
  // matched to AR invoices on /deposit-matching, not coded here. Mirror the desktop
  // ExpenseCoding fix and exclude deposits via the shared isDepositTransaction helper.
  const pending = useMemo(
    () => pendingRows.filter(t => t.status === PENDING_CODING_STATUS && !isDepositTransaction(t)),
    [pendingRows],
  );
  const codedMissingReceipt = useMemo(
    () => missingRows.filter(t => isMissingReceipt(t) && Math.abs(Number(t.amount) || 0) >= 25),
    [missingRows],
  );
  const pendingCapped = pendingRows.length >= MOBILE_SECTION_LIMIT;
  const missingCapped = missingRows.length >= MOBILE_SECTION_LIMIT;

  const filterByQuery = (list) => {
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(t => {
      const text = `${t.vendor_name || ""} ${t.description || ""}`.toLowerCase();
      return text.includes(q);
    });
  };
  const filteredPending = filterByQuery(pending);
  const filteredMissing = filterByQuery(codedMissingReceipt);

  if (isLoading) {
    return <MobileListSkeleton rows={4} />;
  }

  const Section = ({ title, items, missingReceipt, capped }) => (
    <div className="space-y-2">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">
        {title} <span className="text-muted-foreground/70">({items.length}{capped ? "+" : ""})</span>
      </p>
      {capped ? (
        <p className="text-[11px] text-muted-foreground px-1">
          Showing the newest {MOBILE_SECTION_LIMIT}. Open /expense-coding on desktop for older charges.
        </p>
      ) : null}
      {items.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-5">
          <MobileEmptyState
            icon={Receipt}
            title={missingReceipt ? "No missing receipts" : "Nothing pending"}
            subtitle={missingReceipt
              ? "Coded charges over $25 with a receipt attached don't show here."
              : "When new card charges land, they'll appear here for you to code."}
          />
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map(t => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => setActiveTx(t)}
                className="w-full text-left bg-card border border-border rounded-xl p-3 hover:bg-accent/40 transition-colors min-h-[44px]"
              >
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">
                      {t.vendor_name || t.description || "Unknown vendor"}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      {t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}
                      {t.card_last_four ? ` · •• ${t.card_last_four}` : ""}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold text-foreground tabular-nums">
                      {USD.format(Math.abs(Number(t.amount) || 0))}
                    </p>
                    {missingReceipt ? (
                      <span className="text-[10px] uppercase tracking-wider bg-amber-50 text-amber-700 border border-amber-200 rounded px-1.5 py-0.5 mt-1 inline-flex items-center gap-1">
                        <Camera className="w-3 h-3" />
                        Receipt
                      </span>
                    ) : null}
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <PullToRefresh onRefresh={handleRefresh}>
    <div className="space-y-4 pb-2">
      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search by vendor…"
          className="w-full h-11 pl-9 pr-9 rounded-lg bg-muted/60 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
        />
        {search ? (
          <button
            type="button"
            onClick={() => setSearch("")}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      <Section title="Pending coding" items={filteredPending} missingReceipt={false} capped={pendingCapped} />
      <Section title="Needs a receipt" items={filteredMissing} missingReceipt={true} capped={missingCapped} />

      <p className="text-[11px] text-muted-foreground px-1 leading-relaxed">
        Splitting a single charge across multiple facilities or categories is a
        desktop-only flow today. Open `/expense-coding` on desktop to split.
      </p>

      <CodeTransactionSheet
        transaction={activeTx}
        open={!!activeTx}
        onOpenChange={(v) => { if (!v) setActiveTx(null); }}
      />
    </div>
    </PullToRefresh>
  );
}
