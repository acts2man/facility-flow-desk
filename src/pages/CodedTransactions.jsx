import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { listAll, filterAll, monthDateRange } from "@/lib/paginatedFetch";
import { todayLA } from "@/lib/dateLA";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Search, Eye, Pencil, Wand2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
// Dialog used only for TransactionDetailsDialog above
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
// toast kept for future use
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import EditCodingModal from "@/components/transactions/EditCodingModal";
import ReceiptLink from "@/components/billing/ReceiptLink";
import { accountTypeOf, isDepositTransaction } from "@/lib/financeUtils";
import { autoCodedRulePattern, autoCodedTransactionIds, isAutoCodedAllocation } from "@/lib/vendorRules";

// Machine coding vs hand coding. apply_vendor_rules is the only writer that
// stamps an allocation's notes with "Auto-coded by vendor rule: <pattern>" —
// transaction_allocation has no origin column — so that prefix is the signal.
// Titled with the rule pattern where we have it, so a bookkeeper can tell WHICH
// rule fired without opening the row.
function AutoCodedBadge({ pattern, className = "" }) {
  return (
    <Badge
      variant="outline"
      className={`text-[10px] bg-violet-50 text-violet-700 border-violet-200 gap-1 ${className}`}
      title={pattern ? `Auto-coded by vendor rule: ${pattern}` : "Auto-coded by a vendor rule"}
    >
      <Wand2 className="w-2.5 h-2.5" />
      Auto
    </Badge>
  );
}

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Money-flow magnitude signed by DIRECTION, not by category type. A credit
// (deposit / money in) is an inflow (+); a debit (payment / money out) is an
// outflow (−). This is the same convention the Profitability report uses via
// isDepositTransaction, so the two screens agree. Display only — never written
// back; the stored amount is untouched.
function signedAmount(t) {
  const mag = Math.abs(t?.amount || 0);
  return isDepositTransaction(t) ? mag : -mag;
}

// Signed currency string, e.g. "+$455.52" / "-$455.52".
function fmtSigned(n) {
  return (n < 0 ? "-" : "+") + fmt(n);
}

// Generate list of months from past 24 months
// Rows drawn before a "Show more" button (all rows stay loaded, filtered and
// totalled — only the DOM is windowed).
const ROW_RENDER_STEP = 300;

function getMonthOptions() {
  const months = [];
  const now = new Date();
  for (let i = 0; i < 24; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({ value: format(d, "yyyy-MM"), label: format(d, "MMM yyyy") });
  }
  return months;
}

function TransactionDetailsDialog({ transaction, allocations, categories, facilities, isOpen, onClose }) {
  const transactionAllocations = allocations.filter(a => a.bank_transaction_id === transaction.id);

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Transaction Details</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="p-3 bg-muted/30 rounded-md text-sm">
            <p className="font-medium">{transaction.description}</p>
            <p className="text-muted-foreground text-xs mt-1">
              {transaction.transaction_date ? format(parseISO(transaction.transaction_date), "MMM d, yyyy") : ""} · {fmt(transaction.amount)}
            </p>
            {transaction.vendor_name && <p className="text-xs mt-1"><span className="font-semibold">Vendor:</span> {transaction.vendor_name}</p>}
            {transaction.receipt_url && (
              <p className="text-xs mt-1">
                <ReceiptLink url={transaction.receipt_url} className="text-primary underline" fallback={<span className="text-muted-foreground">Receipt on file</span>}>
                  View Receipt
                </ReceiptLink>
              </p>
            )}
          </div>

          <div>
            <h4 className="text-xs font-semibold mb-2">Allocations</h4>
            <div className="space-y-2">
              {transactionAllocations.map((alloc, idx) => {
                const facility = facilities.find(f => f.id === alloc.facility_id);
                const category = categories.find(c => c.id === alloc.expense_category_id);
                return (
                  <div key={idx} className="p-2 border border-border rounded text-xs bg-muted/20">
                    <div className="flex justify-between items-start gap-2">
                      <span><span className="font-semibold">Facility:</span> {facility?.name || "—"}</span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {isAutoCodedAllocation(alloc) && (
                          <AutoCodedBadge pattern={autoCodedRulePattern(alloc)} />
                        )}
                        <span className="font-semibold">{fmt(alloc.amount)}</span>
                      </span>
                    </div>
                    <div><span className="font-semibold">Category:</span> {category?.name || "—"}</div>
                    {alloc.notes && <div className="mt-1"><span className="font-semibold">Notes:</span> {alloc.notes}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}


export default function CodedTransactions() {
  const { toast } = useToast();

  const [facilityFilter, setFacilityFilter] = useState("all");
  // Defaults to the current month (Pacific) and is applied in the database, so
  // the page never pulls every coded row. "All months" is still offered; the
  // table then draws ROW_RENDER_STEP rows at a time.
  const [monthFilter, setMonthFilter] = useState(() => todayLA().slice(0, 7));
  const [shownRows, setShownRows] = useState(ROW_RENDER_STEP);
  const [vendorSearch, setVendorSearch] = useState("");
  const [detailsTransaction, setDetailsTransaction] = useState(null);
  const [editTransaction, setEditTransaction] = useState(null);

  // Deep-link support (used by the Profitability Report's expense breakdown
  // drill-down): ?month=yyyy-MM seeds the month filter, ?highlight=<tx id>
  // scrolls to and highlights that row once it's on screen. No new fetches —
  // this only seeds existing local filter state from the URL, once, on mount.
  const [searchParams] = useSearchParams();
  const [highlightTxId, setHighlightTxId] = useState(null);
  useEffect(() => {
    const monthParam = searchParams.get("month");
    if (monthParam) setMonthFilter(monthParam);
    const highlight = searchParams.get("highlight");
    if (highlight) setHighlightTxId(highlight);
  }, [searchParams]);
  useEffect(() => {
    if (!highlightTxId) return;
    const el = document.getElementById(`tx-${highlightTxId}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    const timer = window.setTimeout(() => setHighlightTxId(null), 3000);
    return () => window.clearTimeout(timer);
  }, [highlightTxId]);

  const monthOptions = useMemo(() => getMonthOptions(), []);

  // Was an unpaginated filter(): Supabase silently capped it at 1,000 rows, so
  // with 3,600+ coded rows everything older than the newest 1,000 never showed.
  // Now paginated (filterAll) AND narrowed to the chosen month in the database.
  const monthRange = monthFilter === "all" ? null : monthDateRange(monthFilter);
  const { data: transactions = [], isLoading } = useQuery({
    queryKey: ["bank-transactions", "coded", monthRange?.start || "all"],
    queryFn: () => filterAll(
      "BankTransaction",
      {
        status: "coded",
        transaction_date: monthRange ? { $gte: monthRange.start, $lte: monthRange.end } : undefined,
      },
      "-transaction_date",
    ),
  });

  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => listAll("TransactionAllocation", ""),
  });

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: categories = [] } = useQuery({ queryKey: ["expense-categories"], queryFn: () => filterAll("ExpenseCategory", { active: true }, "code") });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: staff = [] } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });

  // Allocations grouped by their parent transaction. Coded transactions carry
  // their facility, category and split amounts here — bank_transaction.facility_id
  // is NULL once a transaction is coded, because a single transaction can be
  // split across several homes. Built once and reused by every derivation below.
  const allocationsByTx = useMemo(() => {
    const map = new Map();
    allocations.forEach(a => {
      if (!a.bank_transaction_id) return;
      if (!map.has(a.bank_transaction_id)) map.set(a.bank_transaction_id, []);
      map.get(a.bank_transaction_id).push(a);
    });
    return map;
  }, [allocations]);

  // Per-facility portion of each transaction, for the facility filter.
  // null when "All Facilities" is selected (no facility filtering at all).
  //
  // A transaction belongs to the selected facility if ANY of its allocations
  // point at it, and the amount shown is that facility's PORTION (the sum of the
  // matching allocations) — not the whole transaction. That is what makes the
  // facility total here tie out to the Profitability report, which also sums
  // allocation amounts per facility. Facility resolution mirrors Profitability
  // exactly: `allocation.facility_id` first, falling back to the parent
  // transaction's facility_id for legacy rows that still carry one.
  const facilityPortionByTx = useMemo(() => {
    if (facilityFilter === "all") return null;
    const map = new Map();
    transactions.forEach(t => {
      const allocs = allocationsByTx.get(t.id) || [];
      let portion = 0;
      let matched = false;
      let isSplit = false;
      allocs.forEach(a => {
        const fid = a.facility_id || t.facility_id;
        if (fid === facilityFilter) {
          matched = true;
          portion += Math.abs(a.amount || 0);
        } else {
          isSplit = true;
        }
      });
      if (matched) map.set(t.id, { amount: portion, isSplit });
    });
    return map;
  }, [transactions, allocationsByTx, facilityFilter]);

  // Amount to display/total for a row: the facility's portion when a specific
  // facility is selected, otherwise the whole transaction. Signed by direction
  // either way — deposits in (+), debits out (−).
  const rowSignedAmount = (t) => {
    if (!facilityPortionByTx) return signedAmount(t);
    const mag = facilityPortionByTx.get(t.id)?.amount || 0;
    return isDepositTransaction(t) ? mag : -mag;
  };

  // Searchable category text per transaction. A coded transaction has NO
  // category on the BankTransaction row itself — the category lives on its
  // TransactionAllocation split(s), and a transaction can have several. Join the
  // allocations to their ExpenseCategory (code + name) and flatten to one
  // lowercased string per tx so the search box can match on category code
  // (e.g. "520") or name (e.g. "bank"). Reuses the already-fetched allocations
  // and categories — no extra data load.
  const categorySearchTextByTx = useMemo(() => {
    const catById = new Map();
    categories.forEach(c => catById.set(c.id, c));

    const textByTx = new Map();
    allocations.forEach(a => {
      if (!a.bank_transaction_id) return;
      const cat = catById.get(a.expense_category_id);
      if (!cat) return;
      const piece = `${cat.code || ""} ${cat.name || ""}`.toLowerCase();
      const existing = textByTx.get(a.bank_transaction_id);
      textByTx.set(a.bank_transaction_id, existing ? `${existing} ${piece}` : piece);
    });
    return textByTx;
  }, [allocations, categories]);

  const filtered = useMemo(() => transactions.filter(t => {
    // Facility comes from the allocations, never from t.facility_id (NULL on
    // coded rows — filtering on it returned nothing for every specific home).
    if (facilityPortionByTx && !facilityPortionByTx.has(t.id)) return false;
    if (monthFilter !== "all") {
      const txMonth = t.transaction_date?.substring(0, 7);
      if (txMonth !== monthFilter) return false;
    }
    if (vendorSearch) {
      const q = vendorSearch.trim().toLowerCase();
      if (!q) return true;
      const categoryText = categorySearchTextByTx.get(t.id) || "";
      return (t.vendor_name || "").toLowerCase().includes(q)
        || (t.description || "").toLowerCase().includes(q)
        || categoryText.includes(q);
    }
    return true;
  }), [transactions, facilityPortionByTx, monthFilter, vendorSearch, categorySearchTextByTx]);

  // Net signed total: outflows (debits) subtract, inflows (deposits/credits)
  // add, so a refund coded to a contra-revenue account reduces the total rather
  // than inflating it. Mirrors the per-row sign. Under a facility filter this
  // sums only that facility's allocation portions, so it ties out to the
  // Profitability report's total for the same home.
  // A deep-linked highlight row must be drawn even if it sits past the window.
  const highlightIndex = highlightTxId ? filtered.findIndex(t => t.id === highlightTxId) : -1;
  const renderLimit = Math.max(shownRows, highlightIndex + 1);
  const hiddenRows = Math.max(0, filtered.length - renderLimit);

  const totalFiltered = useMemo(() =>
    filtered.reduce((sum, t) => sum + rowSignedAmount(t), 0),
    [filtered, facilityPortionByTx]
  );

  // Coded transactions carry their facility on their TransactionAllocation rows,
  // not on the BankTransaction itself (bank_transaction.facility_id is null once
  // coded). Build a per-transaction lookup so the Facility column reflects the
  // allocation(s). A transaction may be split across multiple homes.
  const facilityById = useMemo(() => {
    const map = new Map();
    facilities.forEach(f => map.set(f.id, f));
    return map;
  }, [facilities]);

  const facilityLabelByTx = useMemo(() => {
    const labels = new Map();
    allocationsByTx.forEach((allocs, txId) => {
      const names = new Set();
      allocs.forEach(a => {
        const f = facilityById.get(a.facility_id);
        if (f?.name) names.add(f.name);
      });
      if (names.size === 0) labels.set(txId, null);
      else if (names.size === 1) labels.set(txId, [...names][0]);
      else labels.set(txId, "Multiple");
    });
    return labels;
  }, [allocationsByTx, facilityById]);

  // Account-type per transaction, derived from its allocation categories. Lets
  // coded income (6xx) read as positive revenue rather than masquerading as an
  // expense. Display only — does not change any stored amount. Amounts on this
  // page are always shown as absolute magnitude.
  const categoryById = useMemo(() => {
    const map = new Map();
    categories.forEach(c => map.set(c.id, c));
    return map;
  }, [categories]);

  // O(1) "was this row machine-coded?" lookup for the table.
  const autoCodedIds = useMemo(() => autoCodedTransactionIds(allocations), [allocations]);

  // The rule pattern behind each auto-coded row, for the badge tooltip. A split
  // could in principle carry more than one; first one wins for the tooltip.
  const autoRulePatternByTx = useMemo(() => {
    const map = new Map();
    allocations.forEach(a => {
      if (!a?.bank_transaction_id || map.has(a.bank_transaction_id)) return;
      const pattern = autoCodedRulePattern(a);
      if (pattern) map.set(a.bank_transaction_id, pattern);
    });
    return map;
  }, [allocations]);

  const accountTypeByTx = useMemo(() => {
    const types = new Map();
    allocationsByTx.forEach((allocs, txId) => {
      const set = new Set(allocs.map(a => accountTypeOf(categoryById.get(a.expense_category_id))));
      if (set.size === 1) types.set(txId, [...set][0]);
      else if (set.size > 1) types.set(txId, "mixed");
    });
    return types;
  }, [allocationsByTx, categoryById]);

  return (
    <div>
      <PageHeader
        title="Coded Transactions"
        description={`${filtered.length} transactions · Net Total: ${fmtSigned(totalFiltered)}`}
      />

      <div className="flex flex-wrap gap-3 mb-4">
        <Select value={facilityFilter} onValueChange={setFacilityFilter}>
          <SelectTrigger className="w-44 h-8 text-xs"><SelectValue placeholder="All Facilities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {[...facilities].sort((a,b) => a.name.localeCompare(b.name)).map(f => (
              <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={monthFilter} onValueChange={setMonthFilter}>
          <SelectTrigger className="w-36 h-8 text-xs"><SelectValue placeholder="All Months" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Months</SelectItem>
            {monthOptions.map(m => (
              <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            placeholder="Search vendor, description, or category..."
            value={vendorSearch}
            onChange={e => setVendorSearch(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState icon={Eye} title="No coded transactions" description="Transactions you code will appear here." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Facility</TableHead>
                  <TableHead className="w-28">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.slice(0, renderLimit).map(t => {
                  const facilityLabel = facilityLabelByTx.get(t.id) || null;
                  const acctType = accountTypeByTx.get(t.id) || null;
                  // Sign strictly by direction: a deposit (credit) is money in,
                  // a debit is money out — regardless of the coded category type.
                  const isInflow = isDepositTransaction(t);
                  // Under a facility filter this is that facility's allocation
                  // portion, not the full transaction amount.
                  const portion = facilityPortionByTx?.get(t.id) || null;
                  const signed = rowSignedAmount(t);
                  // A money-OUT (debit) coded to a contra-revenue/refund account
                  // (income category — only reachable when allow_refund_coding is
                  // set, e.g. 970) is a REFUND we paid out, not incoming revenue.
                  const isRefund = !isInflow && acctType === "income";
                  return (
                    <TableRow key={t.id} id={`tx-${t.id}`} className={highlightTxId === t.id ? "bg-amber-100" : undefined}>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-sm max-w-xs truncate">{t.description}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {t.vendor_name
                            ? <Badge variant="outline" className="text-xs">{t.vendor_name}</Badge>
                            : <span className="text-xs text-muted-foreground italic">Not set</span>
                          }
                          {autoCodedIds.has(t.id) && (
                            <AutoCodedBadge pattern={autoRulePatternByTx.get(t.id)} />
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={`text-right font-semibold text-sm ${isInflow ? "text-emerald-600" : "text-red-600"}`}>
                        {fmtSigned(signed)}
                        {portion?.isSplit && (
                          <div
                            className="text-[10px] font-normal text-muted-foreground"
                            title="This transaction is split across facilities — showing this facility's portion"
                          >
                            of {fmt(t.amount)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {isRefund ? (
                          <Badge className="bg-amber-100 text-amber-700 text-xs">Refund</Badge>
                        ) : acctType === "income" ? (
                          <Badge className="bg-emerald-100 text-emerald-700 text-xs">Income</Badge>
                        ) : acctType === "non_expense" ? (
                          <Badge className="bg-gray-100 text-gray-600 text-xs">Non-Expense</Badge>
                        ) : acctType === "mixed" ? (
                          <Badge className="bg-blue-100 text-blue-700 text-xs">Mixed</Badge>
                        ) : acctType === "expense" ? (
                          <Badge variant="outline" className="text-xs text-muted-foreground">Expense</Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {portion ? (
                          <span className="flex items-center gap-1.5 flex-wrap">
                            {facilityById.get(facilityFilter)?.name || facilityLabel || "—"}
                            {portion.isSplit && (
                              <Badge variant="outline" className="text-[10px] text-muted-foreground">Split</Badge>
                            )}
                          </span>
                        ) : (
                          facilityLabel || "—"
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setDetailsTransaction(t)}>
                            View
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => setEditTransaction(t)}
                            title="Edit coding"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {hiddenRows > 0 && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={7} className="py-2 text-center">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setShownRows(renderLimit + ROW_RENDER_STEP)}
                      >
                        Show {Math.min(ROW_RENDER_STEP, hiddenRows).toLocaleString()} more ({hiddenRows.toLocaleString()} not shown)
                      </Button>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {detailsTransaction && (
        <TransactionDetailsDialog
          transaction={detailsTransaction}
          allocations={allocations}
          categories={categories}
          facilities={facilities}
          isOpen={!!detailsTransaction}
          onClose={() => setDetailsTransaction(null)}
        />
      )}

      {editTransaction && (
        <EditCodingModal
          transaction={editTransaction}
          categories={categories}
          facilities={facilities}
          residents={residents}
          staff={staff}
          existingAllocations={allocations.filter(a => a.bank_transaction_id === editTransaction.id)}
          onClose={() => setEditTransaction(null)}
          onSaved={() => setEditTransaction(null)}
        />
      )}
    </div>
  );
}