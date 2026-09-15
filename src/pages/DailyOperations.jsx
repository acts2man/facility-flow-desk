import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { format, isToday, parseISO, differenceInDays, startOfDay, endOfDay } from "date-fns";
import { useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import DashboardCommunications from "@/components/communications/DashboardCommunications";
import { accountTypeOf, isDepositTransaction } from "@/lib/financeUtils";
import {
  TrendingUp, TrendingDown, DollarSign, AlertTriangle,
  Code2, FileX, ArrowRight, CheckCircle, Clock, RefreshCw,
  Zap, Building2
} from "lucide-react";

const fmt = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtShort = (n) => {
  const abs = Math.abs(n || 0);
  if (abs >= 1000000) return `$${(n / 1000000).toFixed(1)}M`;
  if (abs >= 1000) return `$${(n / 1000).toFixed(1)}K`;
  return fmt(n);
};

function KPICard({ label, value, subtext, color = "text-foreground", icon: Icon, trend }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide mb-1">{label}</p>
            <p className={`text-2xl font-bold ${color}`}>{value}</p>
            {subtext && <p className="text-xs text-muted-foreground mt-1">{subtext}</p>}
          </div>
          {Icon && <Icon className="w-8 h-8 text-muted-foreground/20 shrink-0" />}
        </div>
        {trend !== undefined && (
          <div className={`flex items-center gap-1 mt-2 text-xs font-medium ${trend >= 0 ? "text-emerald-600" : "text-red-500"}`}>
            {trend >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            {trend >= 0 ? "+" : ""}{fmtShort(trend)} vs. yesterday
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AlertRow({ icon: Icon, iconColor, title, count, amount, actionLabel, onAction }) {
  if (count === 0) return null;
  return (
    <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-card">
      <div className="flex items-center gap-3">
        <div className={`w-8 h-8 rounded-full flex items-center justify-center ${iconColor}`}>
          <Icon className="w-4 h-4" />
        </div>
        <div>
          <p className="text-sm font-medium text-foreground">{title}</p>
          {amount > 0 && <p className="text-xs text-muted-foreground">{fmt(amount)}</p>}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Badge variant="outline" className="text-sm font-bold">{count}</Badge>
        {onAction && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onAction}>
            {actionLabel} <ArrowRight className="w-3 h-3 ml-1" />
          </Button>
        )}
      </div>
    </div>
  );
}

export default function DailyOperations() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedLLC, setSelectedLLC] = useState("all");
  const today = new Date();
  const todayStr = format(today, "yyyy-MM-dd");
  const thisMonth = format(today, "yyyy-MM");

  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "all"],
    queryFn: () => listAll("AccountingInvoice", "-date"),
  });
  const { data: payments = [] } = useQuery({
    queryKey: ["accounting-payments", "ops"],
    queryFn: () => base44.entities.AccountingPayment.list("-payment_date", 500),
  });
  const { data: transactions = [] } = useQuery({
    queryKey: ["bank-transactions", "ops"],
    queryFn: () => listAll("BankTransaction", "-transaction_date"),
  });
  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "ops"],
    queryFn: () => listAll("TransactionAllocation", ""),
  });
  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list(),
  });
  const { data: collectionCases = [] } = useQuery({
    queryKey: ["collection-cases", "all"],
    queryFn: () => base44.entities.CollectionCase.list("-created_date", 500),
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const runMatchMutation = useMutation({
    mutationFn: () => base44.functions.invoke("matchInvoiceToTransaction", { run_all: true }),
    onSuccess: (res) => {
      const d = res.data;
      toast({ title: `Matching complete: ${d.auto_reconciled} reconciled, ${d.possible_matches} need review, ${d.unmatched} unmatched` });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const llcFacilityIds = useMemo(() => {
    if (selectedLLC === "all") return new Set(facilities.map(f => f.id));
    const llcRecord = llcs.find(l => l.id === selectedLLC);
    if (!llcRecord) return new Set();
    return new Set(facilities.filter(f => f.llc_id === llcRecord.llc_id || f.llc_id === llcRecord.id).map(f => f.id));
  }, [selectedLLC, llcs, facilities]);

  // LLC scope for BANK TRANSACTIONS. A bank row's home is NOT on the row —
  // bank_transaction.facility_id is NULL on every row, because a transaction
  // can be split across several homes (census split) and one column cannot
  // hold that. The home lives on transaction_allocation.facility_id. What the
  // bank row DOES carry is llc_id (populated on 100% of rows, canonical
  // "LLC-0001" form per CLAUDE.md §3 rule 3), so LLC scope reads that
  // directly. The old `llcFacilityIds.has(t.facility_id)` test compared a
  // facility-id Set against a column that is always NULL, so every one of the
  // KPI cards below silently read 0 the moment an LLC was picked.
  // Legacy rows may hold the entity id instead of the canonical code, so both
  // forms are accepted (same defensive pattern as ExpenseCoding's llcFilter).
  const scopeLlcKeys = useMemo(() => {
    if (selectedLLC === "all") return null; // null = no LLC narrowing at all
    const llcRecord = llcs.find(l => l.id === selectedLLC);
    if (!llcRecord) return new Set();
    return new Set([llcRecord.llc_id, llcRecord.id].filter(Boolean));
  }, [selectedLLC, llcs]);

  /** True when a bank_transaction belongs to the selected LLC (or none is selected). */
  const txInScope = useMemo(
    () => (t) => !scopeLlcKeys || (t?.llc_id != null && scopeLlcKeys.has(t.llc_id)),
    [scopeLlcKeys]
  );

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const transactionMap = useMemo(() => Object.fromEntries(transactions.map(t => [t.id, t])), [transactions]);

  // Scope invoices
  const scopedInvoices = useMemo(() =>
    invoices.filter(inv => selectedLLC === "all" || llcFacilityIds.has(inv.facility_id)),
    [invoices, selectedLLC, llcFacilityIds]
  );

  // Today's revenue = invoices dated today
  const todayRevenue = useMemo(() =>
    scopedInvoices
      .filter(inv => inv.date === todayStr && inv.status !== "void")
      .reduce((s, inv) => s + (inv.total || 0), 0),
    [scopedInvoices, todayStr]
  );

  // Month revenue
  const monthRevenue = useMemo(() =>
    scopedInvoices
      .filter(inv => (inv.date || "").startsWith(thisMonth) && inv.status !== "void")
      .reduce((s, inv) => s + (inv.total || 0), 0),
    [scopedInvoices, thisMonth]
  );

  // Today's expenses = bank transactions today
  const todayExpenses = useMemo(() => {
    return transactions
      .filter(t => t.transaction_date === todayStr && (t.amount || 0) < 0 && txInScope(t))
      .reduce((s, t) => s + Math.abs(t.amount || 0), 0);
  }, [transactions, todayStr, txInScope]);

  // Month expenses via allocations
  const monthExpenses = useMemo(() => {
    return allocations.reduce((sum, a) => {
      const txn = transactionMap[a.bank_transaction_id];
      if (!txn) return sum;
      const txnMonth = (txn.transaction_date || "").substring(0, 7);
      if (txnMonth !== thisMonth) return sum;
      if (!txInScope(txn)) return sum;
      const cat = categories.find(c => c.id === a.expense_category_id);
      // Expense only — exclude income (6xx) and non-expense (9xx) so they don't
      // inflate the expense total. The old `group === "Non-Expense"` check was
      // dead code (group is never persisted) and never excluded 9xx.
      if (accountTypeOf(cat) !== "expense") return sum;
      // Refund (credit-expense deposit) nets the expense down; amount is positive.
      return sum + (isDepositTransaction(txn) ? -(a.amount || 0) : (a.amount || 0));
    }, 0);
  }, [allocations, transactionMap, thisMonth, txInScope, categories]);

  const todayNet = todayRevenue - todayExpenses;
  const monthNet = monthRevenue - monthExpenses;

  // Overdue invoices
  const overdueInvoices = useMemo(() =>
    scopedInvoices.filter(inv => {
      if (inv.status === "paid" || inv.status === "void") return false;
      if (!inv.due_date) return false;
      return differenceInDays(today, parseISO(inv.due_date)) > 0;
    }),
    [scopedInvoices, today]
  );
  const overdueTotal = overdueInvoices.reduce((s, inv) => s + (inv.balance || inv.total || 0), 0);

  // Uncategorized transactions. Uncoded rows have NO allocations at all, so
  // they have no home — LLC is the only scope they can honestly carry.
  const uncodedCount = transactions.filter(t =>
    t.status === "pending_coding" && txInScope(t)
  ).length;
  const uncodedAmount = transactions
    .filter(t => t.status === "pending_coding" && txInScope(t))
    .reduce((s, t) => s + Math.abs(t.amount || 0), 0);

  // Missing receipts on coded transactions
  const missingReceiptCount = transactions.filter(t =>
    t.status === "coded" && !t.receipt_url && txInScope(t)
  ).length;

  // Unreconciled deposits (possible matches)
  const unreconciledDeposits = transactions.filter(t =>
    (t.amount || 0) > 0 && !t.reconciled && txInScope(t)
  ).length;

  // Stale collection cases (7+ days no contact)
  const staleCases = collectionCases.filter(c => {
    if (c.status === "closed") return false;
    if (!c.last_attempt_date) return true;
    return differenceInDays(today, parseISO(c.last_attempt_date)) >= 7;
  }).length;

  // Profit by facility (this month)
  const facilityProfits = useMemo(() => {
    const map = {};

    // Revenue per facility from invoices
    scopedInvoices
      .filter(inv => (inv.date || "").startsWith(thisMonth) && inv.status !== "void")
      .forEach(inv => {
        const fid = inv.facility_id || "unknown";
        if (!map[fid]) map[fid] = { revenue: 0, expenses: 0 };
        map[fid].revenue += inv.total || 0;
      });

    // Expenses per facility from allocations. The home is `a.facility_id` — on
    // the ALLOCATION, never on the parent bank row (always NULL; see
    // scopeLlcKeys above). Reading txn.facility_id put every coded expense in
    // the whole company under a single "unknown" row while every real home
    // showed revenue with zero expenses.
    //
    // The amount is `a.amount` — that home's SHARE — not txn.amount. A census
    // split writes one allocation per home off one bank row, so a $300,000
    // check split four ways contributes each home's own slice here, never
    // $300,000 to each of them.
    allocations.forEach(a => {
      const txn = transactionMap[a.bank_transaction_id];
      if (!txn) return;
      if ((txn.transaction_date || "").substring(0, 7) !== thisMonth) return;
      // Scope expenses to the selected LLC the same way revenue is scoped, so
      // the two columns of this table always describe the same cohort.
      if (!txInScope(txn)) return;
      const cat = categories.find(c => c.id === a.expense_category_id);
      // Expense only — exclude income (6xx) and non-expense (9xx)
      if (accountTypeOf(cat) !== "expense") return;
      const fid = a.facility_id || "unknown";
      if (!map[fid]) map[fid] = { revenue: 0, expenses: 0 };
      // Refund (credit-expense deposit) nets the expense down; amount is positive.
      map[fid].expenses += isDepositTransaction(txn) ? -(a.amount || 0) : (a.amount || 0);
    });

    return Object.entries(map)
      .map(([fid, data]) => ({
        fid,
        name: facilityMap[fid]?.name || fid,
        revenue: Math.round(data.revenue * 100) / 100,
        expenses: Math.round(data.expenses * 100) / 100,
        net: Math.round((data.revenue - data.expenses) * 100) / 100,
      }))
      .sort((a, b) => b.net - a.net);
  }, [scopedInvoices, allocations, transactionMap, categories, facilityMap, thisMonth, txInScope]);

  const hasAlerts = uncodedCount > 0 || missingReceiptCount > 0 || overdueInvoices.length > 0 || staleCases > 0 || unreconciledDeposits > 0;

  return (
    <div className="space-y-8">
      <div>
        <PageHeader title="Daily Operations" description={`${format(today, "EEEE, MMMM d, yyyy")} — live financial snapshot`}>
        <Select value={selectedLLC} onValueChange={setSelectedLLC}>
          <SelectTrigger className="w-44 h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All LLCs</SelectItem>
            {sortLlcsByLabel(llcs).map(l => <SelectItem key={l.id} value={l.id}>{llcShortName(l)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          variant="outline"
          className="h-8 text-xs gap-1.5"
          onClick={() => runMatchMutation.mutate()}
          disabled={runMatchMutation.isPending}
        >
          {runMatchMutation.isPending
            ? <><div className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin" />Matching...</>
            : <><Zap className="w-3.5 h-3.5" />Auto-Match Deposits</>
          }
        </Button>
      </PageHeader>

      {/* Today KPIs */}
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">Today</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mb-6">
        <KPICard label="Revenue Today" value={fmtShort(todayRevenue)} icon={TrendingUp} color="text-emerald-600" />
        <KPICard label="Expenses Today" value={fmtShort(todayExpenses)} icon={TrendingDown} color="text-red-500" />
        <KPICard
          label="Net Today"
          value={fmtShort(todayNet)}
          icon={DollarSign}
          color={todayNet >= 0 ? "text-emerald-600" : "text-red-500"}
        />
      </div>

      {/* Month KPIs */}
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">{format(today, "MMMM yyyy")}</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mb-8">
        <KPICard label="Revenue MTD" value={fmtShort(monthRevenue)} icon={TrendingUp} color="text-emerald-600" />
        <KPICard label="Expenses MTD" value={fmtShort(monthExpenses)} icon={TrendingDown} color="text-red-500" />
        <KPICard
          label="Net MTD"
          value={fmtShort(monthNet)}
          icon={DollarSign}
          color={monthNet >= 0 ? "text-emerald-600" : "text-red-500"}
        />
      </div>

      {/* Action Alerts */}
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">Action Required</p>
      {!hasAlerts ? (
        <Card className="border-emerald-200 bg-emerald-50 mb-8">
          <CardContent className="p-4 flex items-center gap-3">
            <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0" />
            <p className="text-sm font-medium text-emerald-700">All clear — no pending actions</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2 mb-8">
          <AlertRow icon={AlertTriangle} iconColor="bg-red-100 text-red-600" title="Overdue Invoices"
            count={overdueInvoices.length} amount={overdueTotal} actionLabel="Collections" onAction={() => navigate("/finance-collections")} />
          <AlertRow icon={Code2} iconColor="bg-amber-100 text-amber-600" title="Uncategorized Transactions"
            count={uncodedCount} amount={uncodedAmount} actionLabel="Code Now" onAction={() => navigate("/expense-coding")} />
          <AlertRow icon={FileX} iconColor="bg-orange-100 text-orange-600" title="Missing Receipts"
            count={missingReceiptCount} amount={0} actionLabel="Review" onAction={() => navigate("/coded-transactions")} />
          <AlertRow icon={RefreshCw} iconColor="bg-blue-100 text-blue-600" title="Unreconciled Deposits"
            count={unreconciledDeposits} amount={0} actionLabel="Reconcile" onAction={() => navigate("/transaction-reconciliation")} />
          <AlertRow icon={Clock} iconColor="bg-purple-100 text-purple-600" title="Collection Cases — No Contact 7+ Days"
            count={staleCases} amount={0} actionLabel="Follow Up" onAction={() => navigate("/finance-collections")} />
        </div>
      )}

      {/* Profit by Facility */}
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">
        Profit by Facility — {format(today, "MMMM yyyy")}
      </p>
      <Card>
        <CardContent className="p-0">
          {facilityProfits.length === 0 ? (
            <EmptyState icon={Building2} title="No data" description="No revenue or expense data for this month." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="text-left py-2.5 px-4 font-semibold text-muted-foreground text-xs">Facility</th>
                    <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground text-xs">Revenue</th>
                    <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground text-xs">Expenses</th>
                    <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground text-xs">Net Profit</th>
                    <th className="py-2.5 px-4 w-32"></th>
                  </tr>
                </thead>
                <tbody>
                  {facilityProfits.map(row => (
                    <tr key={row.fid} className="border-b last:border-0 hover:bg-muted/20 transition-colors">
                      <td className="py-3 px-4 font-medium">{row.name}</td>
                      <td className="text-right py-3 px-4 text-emerald-600 font-semibold">{fmtShort(row.revenue)}</td>
                      <td className="text-right py-3 px-4 text-red-500 font-semibold">{fmtShort(row.expenses)}</td>
                      <td className={`text-right py-3 px-4 font-bold ${row.net >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                        {row.net >= 0 ? "+" : ""}{fmtShort(row.net)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="w-full bg-muted rounded-full h-1.5">
                          <div
                            className={`h-full rounded-full ${row.net >= 0 ? "bg-emerald-500" : "bg-red-500"}`}
                            style={{ width: `${row.revenue > 0 ? Math.min(Math.abs(row.net) / row.revenue * 100, 100) : 0}%` }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t bg-muted/30">
                    <td className="py-2.5 px-4 font-bold text-xs">TOTAL</td>
                    <td className="text-right py-2.5 px-4 font-bold text-emerald-600 text-xs">
                      {fmtShort(facilityProfits.reduce((s, r) => s + r.revenue, 0))}
                    </td>
                    <td className="text-right py-2.5 px-4 font-bold text-red-500 text-xs">
                      {fmtShort(facilityProfits.reduce((s, r) => s + r.expenses, 0))}
                    </td>
                    <td className={`text-right py-2.5 px-4 font-bold text-xs ${monthNet >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                      {monthNet >= 0 ? "+" : ""}{fmtShort(monthNet)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      </div>

      {/* Communications Section */}
      <div>
        <h2 className="text-lg font-semibold text-foreground mb-4">Communications</h2>
        <div className="h-[600px]">
          <DashboardCommunications />
        </div>
      </div>
    </div>
  );
}