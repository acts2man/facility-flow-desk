import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO, subMonths, startOfMonth, endOfMonth } from "date-fns";
import { TrendingUp, TrendingDown, DollarSign, Building2, BarChart3 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import PageHeader from "@/components/PageHeader";
import { accountTypeOf, isDepositTransaction } from "@/lib/financeUtils";

const fmt = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });

function ProfitBadge({ profit }) {
  if (profit > 0) return <Badge className="bg-emerald-100 text-emerald-700 border-0 text-xs"><TrendingUp className="w-3 h-3 mr-1" />{fmt(profit)}</Badge>;
  if (profit < 0) return <Badge className="bg-red-100 text-red-700 border-0 text-xs"><TrendingDown className="w-3 h-3 mr-1" />{fmt(profit)}</Badge>;
  return <Badge className="bg-gray-100 text-gray-600 border-0 text-xs">$0</Badge>;
}

export default function ProfitabilityReport() {
  const [month, setMonth] = useState(format(new Date(), "yyyy-MM"));
  const [view, setView] = useState("facility"); // "facility" | "llc"
  const [selectedLlcId, setSelectedLlcId] = useState("all"); // "all" | LLC canonical llc_id

  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "profitability"],
    queryFn: () => base44.entities.AccountingInvoice.list("-date", 5000),
  });
  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => base44.entities.TransactionAllocation.list("", 10000),
  });
  const { data: transactions = [] } = useQuery({
    queryKey: ["bank-transactions", "all"],
    queryFn: () => base44.entities.BankTransaction.list("", 5000),
  });
  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list(),
  });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });

  const txMap = useMemo(() => Object.fromEntries(transactions.map(t => [t.id, t])), [transactions]);

  // Revenue: invoices (non-void, non-credit-memo) in selected month
  const monthRevenue = useMemo(() => {
    return invoices.filter(inv => {
      if (!inv.date) return false;
      if (inv.status === "void") return false;
      if (inv.invoice_type === "credit_memo") return false;
      return inv.date.startsWith(month);
    });
  }, [invoices, month]);

  // Coded allocations from transactions in selected month, classified by
  // account_type. Non-expense (9xx) allocations — e.g. AR-settlement deposits
  // and inter-account transfers — are excluded entirely. The dead
  // `cat.group === "Non-Expense"` check never excluded them; accountTypeOf does.
  const codedByType = useMemo(() => {
    const income = [];
    const expense = [];
    allocations.forEach(a => {
      const tx = txMap[a.bank_transaction_id];
      if (!tx) return;
      if (!tx.transaction_date?.startsWith(month)) return;
      const cat = categories.find(c => c.id === a.expense_category_id);
      const type = accountTypeOf(cat);
      if (type === "income") income.push(a);
      else if (type === "expense") expense.push(a);
      // non_expense → dropped
    });
    return { income, expense };
  }, [allocations, txMap, month, categories]);

  const monthExpenses = codedByType.expense;
  // "Other Income" = income-coded (6xx) allocations. Kept SEPARATE from the
  // invoice/AR-derived revenue above so AR cash receipts (coded as non-expense
  // transfers) are never double-counted against billed revenue.
  const monthOtherIncome = codedByType.income;

  // Build per-facility data
  const facilityData = useMemo(() => {
    const map = {};
    facilities.forEach(f => { map[f.id] = { id: f.id, name: f.name, llc_id: f.llc_id, revenue: 0, otherIncome: 0, expenses: 0 }; });

    monthRevenue.forEach(inv => {
      if (inv.facility_id && map[inv.facility_id]) {
        map[inv.facility_id].revenue += inv.total || 0;
      }
    });

    monthOtherIncome.forEach(a => {
      const tx = txMap[a.bank_transaction_id];
      const fid = a.facility_id || tx?.facility_id;
      if (fid && map[fid]) {
        // Mirror the expense sign-flip, inverse polarity: a deposit (money in)
        // is normal income → ADD; an outflow coded to income is contra-revenue
        // (e.g. a refund we paid out) → SUBTRACT. allocation.amount is always
        // positive, so flip its sign when the parent txn is NOT a deposit.
        map[fid].otherIncome += isDepositTransaction(tx) ? (a.amount || 0) : -(a.amount || 0);
      }
    });

    monthExpenses.forEach(a => {
      const tx = txMap[a.bank_transaction_id];
      const fid = a.facility_id || tx?.facility_id;
      if (fid && map[fid]) {
        // A refund is a deposit (credit) coded to an EXPENSE category; it nets
        // the expense DOWN rather than adding to it. allocation.amount is always
        // positive, so flip its sign when the parent txn is a deposit.
        map[fid].expenses += isDepositTransaction(tx) ? -(a.amount || 0) : (a.amount || 0);
      }
    });

    return Object.values(map)
      .map(f => ({ ...f, profit: f.revenue + f.otherIncome - f.expenses }))
      .sort((a, b) => b.profit - a.profit);
  }, [facilities, monthRevenue, monthOtherIncome, monthExpenses, txMap]);

  // Build per-LLC data
  const llcData = useMemo(() => {
    const map = {};
    llcs.forEach(l => { map[l.id] = { id: l.id, name: l.name, llc_id: l.llc_id || l.id, revenue: 0, otherIncome: 0, expenses: 0 }; });

    monthRevenue.forEach(inv => {
      const llcKey = Object.keys(map).find(k => map[k].llc_id === inv.llc_id || k === inv.llc_id);
      if (llcKey) map[llcKey].revenue += inv.total || 0;
    });

    monthOtherIncome.forEach(a => {
      const tx = txMap[a.bank_transaction_id];
      const llcId = tx?.llc_id;
      const llcKey = Object.keys(map).find(k => map[k].llc_id === llcId || k === llcId);
      // Mirror the expense sign-flip, inverse polarity — see facilityData above.
      if (llcKey) map[llcKey].otherIncome += isDepositTransaction(tx) ? (a.amount || 0) : -(a.amount || 0);
    });

    monthExpenses.forEach(a => {
      const tx = txMap[a.bank_transaction_id];
      const llcId = tx?.llc_id;
      const llcKey = Object.keys(map).find(k => map[k].llc_id === llcId || k === llcId);
      // Refund (credit-expense) nets the expense down — see facilityData above.
      if (llcKey) map[llcKey].expenses += isDepositTransaction(tx) ? -(a.amount || 0) : (a.amount || 0);
    });

    return Object.values(map)
      .map(l => ({ ...l, profit: l.revenue + l.otherIncome - l.expenses }))
      .sort((a, b) => b.profit - a.profit);
  }, [llcs, monthRevenue, monthOtherIncome, monthExpenses, txMap]);

  // Display-scope filter only — no math change. When a specific LLC is selected,
  // narrow the rows to that LLC (facility rows carry llc_id; llc rows are matched
  // on llc_id, with entity id as a fallback mirroring the llcData match idiom).
  // Totals (below) and chartData already reduce over `rows`, so they inherit the
  // scope automatically — do NOT reduce totals over facilityData/llcData directly.
  const baseRows = view === "facility" ? facilityData : llcData;
  const rows = selectedLlcId === "all"
    ? baseRows
    : baseRows.filter(r => r.llc_id === selectedLlcId || r.id === selectedLlcId);
  const totalRevenue = rows.reduce((s, r) => s + r.revenue, 0);
  const totalOtherIncome = rows.reduce((s, r) => s + r.otherIncome, 0);
  const totalExpenses = rows.reduce((s, r) => s + r.expenses, 0);
  const totalIncome = totalRevenue + totalOtherIncome;
  const totalProfit = totalIncome - totalExpenses;
  const margin = totalIncome > 0 ? ((totalProfit / totalIncome) * 100).toFixed(1) : "0.0";

  const chartData = rows.filter(r => r.revenue > 0 || r.otherIncome > 0 || r.expenses > 0).map(r => ({
    name: r.name.length > 18 ? r.name.slice(0, 16) + "…" : r.name,
    Revenue: Math.round(r.revenue),
    "Other Income": Math.round(r.otherIncome),
    Expenses: Math.round(r.expenses),
    Profit: Math.round(r.profit),
  }));

  return (
    <div>
      <PageHeader
        title="Profitability Report"
        description="Canonical coded P&L — invoice revenue + coded other income vs coded expenses, per facility and per LLC"
      />

      {/* Controls */}
      <div className="flex gap-3 mb-6 flex-wrap">
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Array.from({ length: 12 }, (_, i) => {
              const d = subMonths(new Date(), i);
              const m = format(d, "yyyy-MM");
              return <SelectItem key={m} value={m}>{format(d, "MMM yyyy")}</SelectItem>;
            })}
          </SelectContent>
        </Select>
        <Select value={view} onValueChange={setView}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="facility">By Facility</SelectItem>
            <SelectItem value="llc">By LLC</SelectItem>
          </SelectContent>
        </Select>
        <Select value={selectedLlcId} onValueChange={setSelectedLlcId}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All LLCs</SelectItem>
            {[...llcs]
              .filter(l => l.llc_id)
              .sort((a, b) => (a.name || a.llc_id).localeCompare(b.name || b.llc_id))
              .map(l => (
                <SelectItem key={l.id} value={l.llc_id}>{l.name || l.llc_id}</SelectItem>
              ))}
          </SelectContent>
        </Select>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mb-6">
        {[
          { label: "Invoice Revenue", value: fmt(totalRevenue), color: "text-emerald-600", icon: TrendingUp },
          { label: "Other Income", value: fmt(totalOtherIncome), color: "text-emerald-600", icon: TrendingUp },
          { label: "Total Expenses", value: fmt(totalExpenses), color: "text-red-600", icon: TrendingDown },
          { label: "Net Profit", value: fmt(totalProfit), color: totalProfit >= 0 ? "text-emerald-600" : "text-red-600", icon: DollarSign },
          { label: "Profit Margin", value: `${margin}%`, color: parseFloat(margin) >= 0 ? "text-emerald-600" : "text-red-600", icon: BarChart3 },
        ].map(c => (
          <Card key={c.label}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground uppercase tracking-wide">{c.label}</p>
                  <p className={`text-2xl font-bold mt-1 ${c.color}`}>{c.value}</p>
                </div>
                <c.icon className={`w-8 h-8 opacity-20 ${c.color}`} />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Chart */}
      {chartData.length > 0 && (
        <Card className="mb-6">
          <CardHeader><CardTitle className="text-base">Revenue vs Expenses — {format(parseISO(month + "-01"), "MMMM yyyy")}</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={320}>
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" angle={-30} textAnchor="end" height={60} tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={v => `$${(v / 1000).toFixed(0)}k`} />
                <Tooltip formatter={v => `$${v.toLocaleString()}`} />
                <Legend />
                <Bar dataKey="Revenue" fill="#10b981" />
                <Bar dataKey="Other Income" fill="#34d399" />
                <Bar dataKey="Expenses" fill="#ef4444" />
                <Bar dataKey="Profit" fill="#3b82f6" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      {/* Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            {view === "facility" ? <Building2 className="w-4 h-4" /> : <BarChart3 className="w-4 h-4" />}
            {view === "facility" ? "Per Facility" : "Per LLC"} — {format(parseISO(month + "-01"), "MMMM yyyy")}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/30">
                  <th className="text-left py-2.5 px-4 font-semibold text-muted-foreground">{view === "facility" ? "Facility" : "LLC"}</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Invoice Revenue</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Other Income</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Expenses</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Net Profit</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Margin</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const rowIncome = r.revenue + r.otherIncome;
                  const margin = rowIncome > 0 ? ((r.profit / rowIncome) * 100).toFixed(1) : "—";
                  return (
                    <tr key={r.id} className="border-b hover:bg-muted/20 transition-colors">
                      <td className="py-2.5 px-4 font-medium text-foreground">{r.name}</td>
                      <td className="text-right py-2.5 px-4 text-emerald-700 font-medium">{fmt(r.revenue)}</td>
                      <td className="text-right py-2.5 px-4 text-emerald-600 font-medium">{fmt(r.otherIncome)}</td>
                      <td className="text-right py-2.5 px-4 text-red-600 font-medium">{fmt(r.expenses)}</td>
                      <td className="text-right py-2.5 px-4">
                        <ProfitBadge profit={r.profit} />
                      </td>
                      <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">
                        {margin !== "—" ? `${margin}%` : "—"}
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr><td colSpan={6} className="py-8 text-center text-muted-foreground text-sm">No data for this period</td></tr>
                )}
              </tbody>
              {rows.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 bg-muted/30 font-semibold">
                    <td className="py-2.5 px-4">Total</td>
                    <td className="text-right py-2.5 px-4 text-emerald-700">{fmt(totalRevenue)}</td>
                    <td className="text-right py-2.5 px-4 text-emerald-600">{fmt(totalOtherIncome)}</td>
                    <td className="text-right py-2.5 px-4 text-red-600">{fmt(totalExpenses)}</td>
                    <td className="text-right py-2.5 px-4"><ProfitBadge profit={totalProfit} /></td>
                    <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">{margin}%</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}