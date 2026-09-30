import { listAll, filterAll } from "@/lib/paginatedFetch";
import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { isDepositTransaction } from "@/lib/financeUtils";
import { llcShortName } from "@/lib/llcLabel";
import { fetchLinkedDepositIds, isDepositMatched } from "@/lib/depositMatchLinks";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Upload, DollarSign, ArrowDownToLine, FileText, Receipt, ScrollText,
  ArrowLeftRight, CheckCircle, ArrowRight, Filter,
} from "lucide-react";

/**
 * Bank Activity — command-center hub (NAV Phase 1B).
 *
 * One landing tile per stage of the bank-activity pipeline. Each tile links to
 * its destination page; the four ACTION tiles (Expense Coding, Deposit Matching,
 * Receipts Review, Intercompany Transfers) show a colored "needs attention"
 * count that mirrors the destination page's EXACT filter + fetch limit so the
 * hub and the page never disagree. Two tiles (Check Register, Coded
 * Transactions) show a MUTED, clearly-labeled informational total — NOT a
 * needs-attention badge. The rest are plain navigation tiles with no number.
 *
 * Count fidelity (each action count is byte-for-byte the destination's set):
 *   • Expense Coding   — BankTransaction status==='pending_coding' AND !isDeposit
 *                        (ExpenseCoding.jsx)
 *   • Deposit Matching — open deposits via depositState() over the
 *                        {pending_coding,coded,reconciled} batch, limit 2000
 *                        (DepositMatching.jsx)
 *   • Receipts Review  — ReceiptPending status==='submitted' (ReceiptsReview.jsx)
 *   • Intercompany     — IntercompanyTransfer status==='pending'
 *                        (IntercompanyTransfers.jsx)
 *
 * Optional LLC + date-range filters (default: all LLCs / all dates). The LLC
 * filter resolves a row's LLC the same way ExpenseCoding does — t.llc_id, else
 * the bank account's llc_id — and matches canonical (LLC-NNNN) or entity-id
 * forms. Receipts have NO LLC dimension, so that tile stays global and is
 * annotated "all LLCs".
 */

const ALL = "all";

export default function BankActivityHub() {
  const [llcFilter, setLlcFilter] = useState(ALL);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  // ── Data (independent queries → tiles render as each resolves) ─────────────
  // Mirrors DepositMatching.jsx:514 — same status set + 2000 limit. Serves
  // tiles 2 (Expense Coding), 3 (Deposit Matching), 9 (Coded Transactions).
  const bankTxQ = useQuery({
    queryKey: ["bank-activity-hub", "bank-transactions"],
    queryFn: () => filterAll("BankTransaction", { status: { $in: ["pending_coding", "coded", "reconciled"] } }, "-transaction_date"),
  });
  // Mirrors DepositMatching.jsx:534 — every allocation row → coded-deposit set.
  const allocationsQ = useQuery({
    queryKey: ["bank-activity-hub", "transaction-allocations"],
    queryFn: () => listAll("TransactionAllocation", ""),
  });
  // Mirrors DepositMatching — live link rows → matched-deposit set (replaces
  // the drifted has_matched_payments flag).
  const linksQ = useQuery({
    queryKey: ["bank-activity-hub", "deposit-match-links"],
    queryFn: fetchLinkedDepositIds,
  });
  // Mirrors ReceiptsReview.jsx:437.
  const receiptsQ = useQuery({
    queryKey: ["bank-activity-hub", "receipts-submitted"],
    queryFn: () => base44.entities.ReceiptPending.filter({ status: "submitted" }, "-submitted_at"),
  });
  // Mirrors IntercompanyTransfers.jsx:34 (filter to pending client-side).
  const transfersQ = useQuery({
    queryKey: ["bank-activity-hub", "intercompany-transfers"],
    queryFn: () => base44.entities.IntercompanyTransfer.list("-created_at", 500),
  });
  // Check Register outstanding total (informational). Mirrors CheckRegister.jsx:150 limit.
  const checksQ = useQuery({
    queryKey: ["bank-activity-hub", "checks-outstanding"],
    queryFn: () => filterAll("CheckRegister", { status: "outstanding" }, "-check_date"),
  });
  const bankAccountsQ = useQuery({
    queryKey: ["bank-activity-hub", "bank-accounts"],
    queryFn: () => base44.entities.BankAccount.list(),
  });
  const llcsQ = useQuery({
    queryKey: ["bank-activity-hub", "llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  const bankTx = bankTxQ.data || [];
  const allocations = allocationsQ.data || [];
  const receipts = receiptsQ.data || [];
  const transfers = transfersQ.data || [];
  const checks = checksQ.data || [];
  const bankAccounts = bankAccountsQ.data || [];
  const llcs = llcsQ.data || [];

  // ── LLC resolution (replicates ExpenseCoding.jsx:603 + dual-format match) ───
  const bankAccountById = useMemo(
    () => Object.fromEntries(bankAccounts.map(b => [b.id, b])),
    [bankAccounts]
  );
  const llcKeyForRow = (t) => {
    if (!t.llc_id) {
      const acct = bankAccountById[t.bank_account_id];
      return acct?.llc_id || null;
    }
    return t.llc_id;
  };
  // True when the row's LLC key matches the active filter. Accepts canonical
  // (LLC-NNNN) or entity-id on either side (same defensive match ExpenseCoding uses).
  const llcMatches = (rowKey) => {
    if (llcFilter === ALL) return true;
    if (!rowKey) return false;
    if (rowKey === llcFilter) return true;
    const filterLlc = llcs.find(l => l.llc_id === llcFilter || l.id === llcFilter);
    const rowLlc = llcs.find(l => l.llc_id === rowKey || l.id === rowKey);
    return !!(filterLlc && rowLlc && filterLlc.id === rowLlc.id);
  };

  // ── Date range (unbounded by default; rows without a date drop out only when
  //    a bound is set, since they can't be placed in the window) ──────────────
  const inDateRange = (raw) => {
    if (!dateFrom && !dateTo) return true;
    const d = (raw || "").slice(0, 10);
    if (!d) return false;
    if (dateFrom && d < dateFrom) return false;
    if (dateTo && d > dateTo) return false;
    return true;
  };

  // depositState — same rule as DepositMatching.jsx depositState(): matched is
  // read from the link rows, never the cached has_matched_payments flag.
  const codedTxIds = useMemo(
    () => new Set(allocations.map(a => a.bank_transaction_id)),
    [allocations]
  );
  const linkedIds = linksQ.data;
  const depositState = (t) => {
    if (isDepositMatched(t, linkedIds)) return "ar_matched";
    if (t.status === "coded" || codedTxIds.has(t.id)) return "coded";
    return "open";
  };

  // ── Counts ─────────────────────────────────────────────────────────────────
  const expenseCodingCount = useMemo(
    () => bankTx.filter(t =>
      t.status === "pending_coding" &&
      !isDepositTransaction(t) &&
      llcMatches(llcKeyForRow(t)) &&
      inDateRange(t.transaction_date)
    ).length,
    [bankTx, bankAccountById, llcFilter, llcs, dateFrom, dateTo]
  );

  const depositOpenCount = useMemo(
    () => bankTx.filter(t =>
      isDepositTransaction(t) &&
      depositState(t) === "open" &&
      llcMatches(llcKeyForRow(t)) &&
      inDateRange(t.transaction_date)
    ).length,
    [bankTx, codedTxIds, linkedIds, bankAccountById, llcFilter, llcs, dateFrom, dateTo]
  );

  // Receipts have no LLC dimension → tile stays GLOBAL (LLC filter not applied).
  const receiptsCount = useMemo(
    () => receipts.filter(r => inDateRange(r.submitted_at)).length,
    [receipts, dateFrom, dateTo]
  );

  // Intercompany — pending; LLC matches if EITHER side matches the filter.
  const transfersPendingCount = useMemo(
    () => transfers.filter(t =>
      (t.status === "pending" || t.status === "in_transit") &&
      (llcMatches(t.from_llc_id) || llcMatches(t.to_llc_id)) &&
      inDateRange(t.created_at)
    ).length,
    [transfers, llcFilter, llcs, dateFrom, dateTo]
  );

  const checksOutstandingCount = useMemo(
    () => checks.filter(c =>
      llcMatches(llcKeyForRow(c)) &&
      inDateRange(c.check_date)
    ).length,
    [checks, bankAccountById, llcFilter, llcs, dateFrom, dateTo]
  );

  const codedCount = useMemo(
    () => bankTx.filter(t =>
      t.status === "coded" &&
      llcMatches(llcKeyForRow(t)) &&
      inDateRange(t.transaction_date)
    ).length,
    [bankTx, bankAccountById, llcFilter, llcs, dateFrom, dateTo]
  );

  // ── Tile definitions (pipeline order) ──────────────────────────────────────
  // kind: "action" = colored needs-attention badge; "total" = muted info total;
  //       "none" = plain nav tile (no number).
  const tiles = [
    { key: "import",   label: "Import Bank CSV",        path: "/bank-import",                icon: Upload,          kind: "none" },
    { key: "expense",  label: "Expense Coding",         path: "/expense-coding",             icon: DollarSign,      kind: "action", count: expenseCodingCount,   loading: bankTxQ.isLoading,                          noun: "to code" },
    { key: "deposit",  label: "Deposit Matching",       path: "/deposit-matching",           icon: ArrowDownToLine, kind: "action", count: depositOpenCount,     loading: bankTxQ.isLoading || allocationsQ.isLoading || linksQ.isLoading, noun: "open" },
    { key: "receipts", label: "Receipts Review",        path: "/receipts-review",            icon: FileText,        kind: "action", count: receiptsCount,        loading: receiptsQ.isLoading,                        noun: "submitted", annotation: "all LLCs" },
    { key: "recon",    label: "Reconciliation",         path: "/transaction-reconciliation", icon: Receipt,         kind: "none" },
    { key: "checks",   label: "Check Register",         path: "/check-register",             icon: ScrollText,      kind: "total",  count: checksOutstandingCount, loading: checksQ.isLoading,                        noun: "outstanding" },
    { key: "inter",    label: "Intercompany Transfers", path: "/intercompany-transfers",     icon: ArrowLeftRight,  kind: "action", count: transfersPendingCount, loading: transfersQ.isLoading,                     noun: "pending" },
    { key: "coded",    label: "Coded Transactions",     path: "/coded-transactions",         icon: CheckCircle,     kind: "total",  count: codedCount,           loading: bankTxQ.isLoading,                          noun: "coded" },
  ];

  const llcOptions = useMemo(
    () => llcs
      .map(l => ({ value: l.llc_id || l.id, label: `${l.llc_id || l.id} — ${llcShortName(l)}` }))
      .sort((a, b) => a.value.localeCompare(b.value)),
    [llcs]
  );

  const filtersActive = llcFilter !== ALL || dateFrom || dateTo;

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto">
      <PageHeader
        title="Bank Activity"
        description="Command center for the bank-activity pipeline — live action counts route you straight to what needs attention."
      />

      {/* Filter bar */}
      <Card className="mb-5">
        <CardContent className="p-3 flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex items-center gap-2 text-sm text-muted-foreground shrink-0">
            <Filter className="w-4 h-4" />
            <span className="font-medium">Filters</span>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">LLC</label>
            <Select value={llcFilter} onValueChange={setLlcFilter}>
              <SelectTrigger className="w-[240px] h-9"><SelectValue placeholder="All LLCs" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All LLCs</SelectItem>
                {llcOptions.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">From</label>
            <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="h-9 w-[150px]" />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">To</label>
            <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="h-9 w-[150px]" />
          </div>
          {filtersActive ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-9"
              onClick={() => { setLlcFilter(ALL); setDateFrom(""); setDateTo(""); }}
            >
              Clear
            </Button>
          ) : null}
        </CardContent>
      </Card>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 mb-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-full bg-amber-500" /> Needs attention
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-full bg-muted-foreground/40" /> Informational total
        </span>
      </div>

      {/* Tile grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {tiles.map(t => <HubTile key={t.key} tile={t} />)}
      </div>
    </div>
  );
}

function CountSkeleton() {
  return <span className="inline-block w-10 h-7 rounded bg-muted animate-pulse align-middle" />;
}

function HubTile({ tile }) {
  const Icon = tile.icon;
  const { kind, count, loading, noun, annotation } = tile;

  return (
    <Link to={tile.path} className="group block focus:outline-none">
      <Card className="h-full transition-colors group-hover:border-primary/50 group-focus-visible:ring-2 group-focus-visible:ring-ring">
        <CardContent className="p-4 flex flex-col h-full min-h-[112px]">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-2.5">
              <span className="p-2 rounded-lg bg-muted text-foreground/70">
                <Icon className="w-5 h-5" />
              </span>
              <span className="font-medium text-sm leading-tight">{tile.label}</span>
            </div>
            <ArrowRight className="w-4 h-4 text-muted-foreground/40 group-hover:text-primary transition-colors" />
          </div>

          <div className="mt-auto pt-3">
            {kind === "action" && (
              loading ? <CountSkeleton /> : (
                count > 0 ? (
                  <div className="flex items-baseline gap-1.5">
                    <span className="inline-flex items-center justify-center min-w-[2rem] px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-lg font-bold tabular-nums">
                      {count}
                    </span>
                    <span className="text-xs text-muted-foreground">{noun}</span>
                    {annotation ? <span className="text-[11px] text-muted-foreground/70 ml-1">· {annotation}</span> : null}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-sm text-emerald-600">
                    <CheckCircle className="w-4 h-4" />
                    <span>All clear</span>
                    {annotation ? <span className="text-[11px] text-muted-foreground/70 ml-1">· {annotation}</span> : null}
                  </div>
                )
              )
            )}

            {kind === "total" && (
              loading ? <CountSkeleton /> : (
                <div className="text-sm text-muted-foreground tabular-nums">
                  <span className="font-semibold text-foreground/70">{count}</span> {noun}
                </div>
              )
            )}

            {kind === "none" && (
              <span className="text-xs text-muted-foreground/70 group-hover:text-primary transition-colors">Open</span>
            )}
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}
