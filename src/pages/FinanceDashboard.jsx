import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, LineChart, Line } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import BudgetAlertsList from "@/components/budget/BudgetAlertsList";
import { accountTypeOf, isDepositTransaction } from "@/lib/financeUtils";
import { TrendingDown, TrendingUp, DollarSign, AlertTriangle, Calendar, Code2, ArrowRight, FileX } from "lucide-react";

const COLORS = ["#3b82f6", "#ef4444", "#10b981", "#f59e0b", "#8b5cf6", "#06b6d4", "#ec4899", "#14b8a6"];

export default function FinanceDashboard() {
  const [selectedFacility, setSelectedFacility] = useState("all");
  const [month, setMonth] = useState(format(new Date(), "yyyy-MM"));

  // Fetch all necessary data
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list(),
  });

  const { data: allTransactions = [], isPending: txnsPending } = useQuery({
    queryKey: ["bank-transactions", "all"],
    queryFn: () => base44.entities.BankTransaction.list("", 5000),
  });

  const { data: uncodedTransactions = [] } = useQuery({
    queryKey: ["bank-transactions", "uncoded"],
    queryFn: () => base44.entities.BankTransaction.filter({ status: "pending_coding" }),
  });

  const { data: missingReceiptTransactions = [] } = useQuery({
    queryKey: ["bank-transactions", "missing-receipts"],
    queryFn: async () => {
      const all = await base44.entities.BankTransaction.list("", 10000);
      return all.filter(t => !t.receipt_url);
    },
  });

  const { data: allocations = [], isPending: allocPending } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => base44.entities.TransactionAllocation.list("", 10000),
  });

  const { data: budgets = [] } = useQuery({
    queryKey: ["facility-budgets", month],
    queryFn: () => base44.entities.FacilityBudget.filter({ budget_month: month }),
  });

  // Create transaction map for easy lookup
  const transactionMap = useMemo(() => {
    const map = new Map();
    allTransactions.forEach(t => map.set(t.id, t));
    return map;
  }, [allTransactions]);

  // Uncoded transactions summary
  const uncodedSummary = useMemo(() => {
    const count = uncodedTransactions.length;
    const total = Math.round(uncodedTransactions.reduce((sum, t) => sum + Math.abs(t.amount || 0), 0) * 100) / 100;
    return { count, total };
  }, [uncodedTransactions]);

  // Missing receipt summary
  const missingReceiptSummary = useMemo(() => {
    const count = missingReceiptTransactions.length;
    const total = Math.round(missingReceiptTransactions.reduce((sum, t) => sum + Math.abs(t.amount || 0), 0) * 100) / 100;
    return { count, total };
  }, [missingReceiptTransactions]);

  // Filter allocations based on selected facility, month, and expense status
  const filteredAllocations = useMemo(() => {
    return allocations
      .filter(a => {
        const txn = transactionMap.get(a.bank_transaction_id);
        if (!txn) return false;

        const txnMonth = txn.transaction_date?.substring(0, 7);
        if (txnMonth !== month) return false;

        if (selectedFacility !== "all" && txn.facility_id !== selectedFacility) return false;

        // This is an expense dashboard: only expense-coded allocations count.
        // Income (6xx) and non-expense (9xx) categories are excluded via
        // accountTypeOf(). The old `group === "Non-Expense"` check was dead code
        // (group is never persisted), so 9xx was never actually excluded.
        const category = categories.find(c => c.id === a.expense_category_id);
        if (accountTypeOf(category) !== "expense") return false;

        return true;
      })
      // Precompute the SIGNED expense contribution. A refund is a deposit
      // (credit) coded to an expense category and must net the expense DOWN;
      // allocation.amount is always positive, so flip its sign for deposits.
      // Every downstream expense sum uses `expenseAmount`, not `amount`.
      .map(a => {
        const txn = transactionMap.get(a.bank_transaction_id);
        const expenseAmount = isDepositTransaction(txn) ? -(a.amount || 0) : (a.amount || 0);
        return { ...a, expenseAmount };
      });
  }, [allocations, transactionMap, month, selectedFacility, categories]);

  const navigate = useNavigate();

  // Section 1: Facility Summary (expenses only)
  const facilitySummary = useMemo(() => {
    const facilityMap = {};

    filteredAllocations.forEach(a => {
      const txn = transactionMap.get(a.bank_transaction_id);
      const fid = txn.facility_id || "unknown";
      const category = categories.find(c => c.id === a.expense_category_id);
      // Expense only — skip income (6xx) and non-expense (9xx)
      if (accountTypeOf(category) !== "expense") return;

      if (!facilityMap[fid]) {
        facilityMap[fid] = 0;
      }
      facilityMap[fid] += a.expenseAmount;
    });

    return Object.entries(facilityMap)
      .map(([id, total]) => ({
        name: facilities.find(f => f.id === id)?.name || id,
        value: Math.round(total * 100) / 100,
      }))
      .sort((a, b) => b.value - a.value);
  }, [filteredAllocations, transactionMap, facilities, categories]);

  // Section 2: Category Breakdown (expenses only)
  const categoryBreakdown = useMemo(() => {
    const categoryMap = {};

    filteredAllocations.forEach(a => {
      const cid = a.expense_category_id || "uncategorized";
      const category = categories.find(c => c.id === cid);
      // Expense only — skip income (6xx) and non-expense (9xx)
      if (accountTypeOf(category) !== "expense") return;

      if (!categoryMap[cid]) {
        categoryMap[cid] = 0;
      }
      categoryMap[cid] += a.expenseAmount;
    });

    return Object.entries(categoryMap)
      .map(([id, total]) => ({
        id,
        name: categories.find(c => c.id === id)?.name || id,
        value: Math.round(total * 100) / 100,
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
  }, [filteredAllocations, categories]);

  // Section 3: Vendor Spend
  const vendorSpend = useMemo(() => {
    const vendorMap = {};

    filteredAllocations.forEach(a => {
      const txn = transactionMap.get(a.bank_transaction_id);
      const vendor = txn.vendor_name || "unknown";

      if (!vendorMap[vendor]) {
        vendorMap[vendor] = 0;
      }
      vendorMap[vendor] += a.expenseAmount;
    });

    return Object.entries(vendorMap)
      .map(([name, total]) => ({
        name,
        value: Math.round(total * 100) / 100,
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
  }, [filteredAllocations, transactionMap]);

  // Fetch budget alerts
  const { data: budgetAlerts = [] } = useQuery({
    queryKey: ["budget-alerts", selectedFacility, month],
    queryFn: () =>
      selectedFacility !== "all"
        ? base44.entities.BudgetAlert.filter({
            facility_id: selectedFacility,
            budget_month: month,
            status: "active",
          })
        : Promise.resolve([]),
    enabled: selectedFacility !== "all",
  });

  // Section 4: Budget vs Actual (expenses only)
  const budgetVsActual = useMemo(() => {
    const categoryMap = {};

    filteredAllocations.forEach(a => {
      const cid = a.expense_category_id || "uncategorized";
      const category = categories.find(c => c.id === cid);
      // Budgets are an expense concept only — skip income (6xx) and non-expense (9xx)
      if (accountTypeOf(category) !== "expense") return;

      if (!categoryMap[cid]) {
        categoryMap[cid] = { actual: 0, budget: 0 };
      }
      categoryMap[cid].actual += a.expenseAmount;
    });

    budgets.forEach(b => {
      const budgetCategory = categories.find(c => c.id === b.expense_category_id);
      // Budgets are an expense concept only — skip income (6xx) and non-expense (9xx)
      if (accountTypeOf(budgetCategory) !== "expense") return;

      if (!categoryMap[b.expense_category_id]) {
        categoryMap[b.expense_category_id] = { actual: 0, budget: 0 };
      }
      categoryMap[b.expense_category_id].budget = b.budget_amount;
    });

    const alertedCategories = new Set(budgetAlerts.map(a => a.expense_category_id));

    return Object.entries(categoryMap)
      .map(([id, data]) => ({
        id,
        name: categories.find(c => c.id === id)?.name || id,
        actual: Math.round(data.actual * 100) / 100,
        budget: Math.round(data.budget * 100) / 100,
        variance: Math.round((data.actual - data.budget) * 100) / 100,
        isOverBudget: data.actual > data.budget,
        hasAlert: alertedCategories.has(id),
      }))
      .sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance));
  }, [filteredAllocations, budgets, categories, budgetAlerts]);

  // Totals
  // Facility-level metrics (expenses only)
  const facilityMetrics = useMemo(() => {
    const metricsMap = {};

    filteredAllocations.forEach(a => {
      const txn = transactionMap.get(a.bank_transaction_id);
      const fid = txn?.facility_id || "unknown";
      const category = categories.find(c => c.id === a.expense_category_id);
      // Expense only — skip income (6xx) and non-expense (9xx)
      if (accountTypeOf(category) !== "expense") return;

      if (!metricsMap[fid]) {
        metricsMap[fid] = {
          facility_id: fid,
          facility_name: facilities.find(f => f.id === fid)?.name || fid,
          total_expenses: 0,
          total_transactions: new Set(),
          category_totals: {},
          vendor_totals: {},
        };
      }

      metricsMap[fid].total_expenses += a.expenseAmount;
      metricsMap[fid].total_transactions.add(a.bank_transaction_id);

      // Track by category
      const cid = a.expense_category_id || "uncategorized";
      metricsMap[fid].category_totals[cid] = (metricsMap[fid].category_totals[cid] || 0) + a.expenseAmount;

      // Track by vendor
      const vendor = txn?.vendor_name || "unknown";
      metricsMap[fid].vendor_totals[vendor] = (metricsMap[fid].vendor_totals[vendor] || 0) + a.expenseAmount;
    });

    // Calculate derived metrics
    return Object.values(metricsMap).map(m => {
      const txnCount = m.total_transactions.size;
      const topCategoryId = Object.entries(m.category_totals).sort((a, b) => b[1] - a[1])[0]?.[0];
      const topVendor = Object.entries(m.vendor_totals).sort((a, b) => b[1] - a[1])[0]?.[0];

      return {
        facility_id: m.facility_id,
        facility_name: m.facility_name,
        total_expenses: Math.round(m.total_expenses * 100) / 100,
        total_transactions: txnCount,
        avg_transaction_size: txnCount > 0 ? Math.round((m.total_expenses / txnCount) * 100) / 100 : 0,
        top_category: categories.find(c => c.id === topCategoryId)?.name || topCategoryId || "—",
        top_vendor: topVendor || "—",
      };
    }).sort((a, b) => b.total_expenses - a.total_expenses);
  }, [filteredAllocations, transactionMap, facilities, categories]);

  const totalSpend = Math.round(filteredAllocations.reduce((sum, a) => sum + (a.amount || 0), 0) * 100) / 100;
  const totalBudget = Math.round(budgets.reduce((sum, b) => sum + (b.budget_amount || 0), 0) * 100) / 100;
  const overBudgetCount = budgetVsActual.filter(b => b.isOverBudget).length;

  // True only while the first fetch is in flight. Once the bank-transaction
  // and allocation queries resolve — even to empty arrays — the page renders
  // and the per-section EmptyStates handle empty data gracefully. The previous
  // data-length-based check conflated "still loading" with "no data exists",
  // so an org with no bank transactions sat on a spinner forever.
  const isLoading = txnsPending || allocPending;

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <div className="w-6 h-6 border-3 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Finance Dashboard"
        description="Expense analysis and budget tracking by facility, category, and vendor"
      />

      {/* Controls */}
      <div className="flex gap-3 mb-6 flex-wrap">
        <Select value={selectedFacility} onValueChange={setSelectedFacility}>
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {facilities.map(f => (
              <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Array.from({ length: 12 }, (_, i) => {
              const d = new Date();
              d.setMonth(d.getMonth() - i);
              const m = format(d, "yyyy-MM");
              return (
                <SelectItem key={m} value={m}>
                  {format(d, "MMM yyyy")}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </div>

      {/* Budget Alerts */}
      {selectedFacility !== "all" && (
        <BudgetAlertsList facilityId={selectedFacility} month={month} />
      )}

      {/* Alerts */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        {uncodedSummary.count > 0 && (
          <Card className="border-amber-200 bg-amber-50">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <Code2 className="w-4 h-4 text-amber-600" />
                    <p className="text-sm font-semibold text-amber-900">Uncoded Transactions</p>
                  </div>
                  <p className="text-2xl font-bold text-amber-700">{uncodedSummary.count}</p>
                  <p className="text-xs text-amber-600 mt-1">${uncodedSummary.total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                </div>
                <button
                  onClick={() => navigate("/expense-coding")}
                  className="flex items-center gap-1.5 px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-md transition-colors"
                >
                  Review <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </CardContent>
          </Card>
        )}
        {missingReceiptSummary.count > 0 && (
          <Card className="border-red-200 bg-red-50">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <FileX className="w-4 h-4 text-red-600" />
                    <p className="text-sm font-semibold text-red-900">Missing Receipts</p>
                  </div>
                  <p className="text-2xl font-bold text-red-700">{missingReceiptSummary.count}</p>
                  <p className="text-xs text-red-600 mt-1">${missingReceiptSummary.total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                </div>
                <button
                  onClick={() => navigate("/expense-coding")}
                  className="flex items-center gap-1.5 px-3 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-md transition-colors"
                >
                  Review <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Operating Expenses</p>
                <p className="text-2xl font-bold text-foreground mt-1">${totalSpend.toLocaleString()}</p>
              </div>
              <DollarSign className="w-8 h-8 text-primary/30" />
            </div>
            <p className="text-xs text-muted-foreground mt-2">(non-expense categories excluded)</p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Budget</p>
                <p className="text-2xl font-bold text-foreground mt-1">${totalBudget.toLocaleString()}</p>
              </div>
              <Calendar className="w-8 h-8 text-blue-500/30" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Variance</p>
                <p className={`text-2xl font-bold mt-1 ${totalSpend > totalBudget ? "text-red-600" : "text-green-600"}`}>
                  ${Math.abs(totalSpend - totalBudget).toLocaleString()}
                </p>
              </div>
              {totalSpend > totalBudget ? (
                <TrendingUp className="w-8 h-8 text-red-500/30" />
              ) : (
                <TrendingDown className="w-8 h-8 text-green-500/30" />
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Over Budget</p>
                <p className="text-2xl font-bold text-red-600 mt-1">{overBudgetCount}</p>
              </div>
              <AlertTriangle className="w-8 h-8 text-red-500/30" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        {/* Facility Summary */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Facility Summary</CardTitle>
          </CardHeader>
          <CardContent>
            {facilitySummary.length === 0 ? (
              <EmptyState title="No data" description="No expenses found for selected period" />
            ) : facilitySummary.length > 1 ? (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={facilitySummary}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="name" angle={-45} textAnchor="end" height={80} />
                  <YAxis />
                  <Tooltip formatter={v => `$${v.toLocaleString()}`} />
                  <Bar dataKey="value" fill="#3b82f6" />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="text-center py-8">
                <p className="text-2xl font-bold text-foreground">${facilitySummary[0].value.toLocaleString()}</p>
                <p className="text-sm text-muted-foreground mt-1">{facilitySummary[0].name}</p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Category Breakdown */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Top Expense Categories</CardTitle>
          </CardHeader>
          <CardContent>
            {categoryBreakdown.length === 0 ? (
              <EmptyState title="No data" description="No categories found" />
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie
                    data={categoryBreakdown}
                    cx="50%"
                    cy="50%"
                    labelLine={false}
                    label={({ name, value }) => `${name}: $${value.toLocaleString()}`}
                    outerRadius={80}
                    fill="#8884d8"
                    dataKey="value"
                  >
                    {categoryBreakdown.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={v => `$${v.toLocaleString()}`} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Vendor Spend */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-lg">Top Vendors</CardTitle>
        </CardHeader>
        <CardContent>
          {vendorSpend.length === 0 ? (
            <EmptyState title="No data" description="No vendors found" />
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={vendorSpend} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" />
                <YAxis dataKey="name" type="category" width={150} />
                <Tooltip formatter={v => `$${v.toLocaleString()}`} />
                <Bar dataKey="value" fill="#ef4444" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>

      {/* Facility-Level Metrics */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-lg">Facility Metrics ({month})</CardTitle>
        </CardHeader>
        <CardContent>
          {facilityMetrics.length === 0 ? (
            <EmptyState title="No data" description="No facility metrics available" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 px-3 font-semibold text-muted-foreground">Facility</th>
                    <th className="text-right py-2 px-3 font-semibold text-muted-foreground">Total Expenses</th>
                    <th className="text-right py-2 px-3 font-semibold text-muted-foreground">Transactions</th>
                    <th className="text-right py-2 px-3 font-semibold text-muted-foreground">Avg Size</th>
                    <th className="text-left py-2 px-3 font-semibold text-muted-foreground">Top Category</th>
                    <th className="text-left py-2 px-3 font-semibold text-muted-foreground">Top Vendor</th>
                  </tr>
                </thead>
                <tbody>
                  {facilityMetrics.map(m => (
                    <tr key={m.facility_id} className="border-b hover:bg-muted/30 transition-colors">
                      <td className="py-2 px-3 font-medium text-foreground">{m.facility_name}</td>
                      <td className="text-right py-2 px-3 font-semibold text-foreground">${m.total_expenses.toLocaleString()}</td>
                      <td className="text-right py-2 px-3 text-muted-foreground">{m.total_transactions}</td>
                      <td className="text-right py-2 px-3 text-muted-foreground">${m.avg_transaction_size.toLocaleString()}</td>
                      <td className="py-2 px-3 text-muted-foreground text-xs">{m.top_category}</td>
                      <td className="py-2 px-3 text-muted-foreground text-xs">{m.top_vendor}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Budget vs Actual */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Budget vs Actual by Category</CardTitle>
        </CardHeader>
        <CardContent>
          {budgetVsActual.length === 0 ? (
            <EmptyState title="No data" description="No budget data found" />
          ) : (
            <div className="space-y-3">
              {budgetVsActual.map(item => (
                <div
                  key={item.id}
                  className={`border rounded-lg p-3 transition-colors ${
                    item.hasAlert && item.isOverBudget
                      ? "border-red-300 bg-red-50"
                      : item.hasAlert
                        ? "border-amber-300 bg-amber-50"
                        : "border-border"
                  }`}
                >
                  <div className="flex items-start justify-between mb-2">
                    <div className="flex-1">
                      <p className={`text-sm font-medium ${item.hasAlert ? "text-red-900" : "text-foreground"}`}>
                        {item.name}
                      </p>
                    </div>
                    <div className="flex gap-1">
                      {item.hasAlert && (
                        <Badge className="bg-red-100 text-red-700 text-xs">⚠ Alert</Badge>
                      )}
                      {item.isOverBudget ? (
                        <Badge className="bg-red-100 text-red-700">Over Budget</Badge>
                      ) : (
                        <Badge className="bg-green-100 text-green-700">On Track</Badge>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">Budget</p>
                      <p className="font-semibold text-foreground">${item.budget.toLocaleString()}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Actual</p>
                      <p className={`font-semibold ${item.isOverBudget ? "text-red-600" : "text-foreground"}`}>
                        ${item.actual.toLocaleString()}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Variance</p>
                      <p className={`font-semibold ${item.isOverBudget ? "text-red-600" : "text-green-600"}`}>
                        ${item.variance.toLocaleString()}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 bg-muted rounded-full h-2">
                    <div
                      className={`h-full rounded-full transition-all ${item.isOverBudget ? (item.hasAlert ? "bg-red-600" : "bg-red-500") : "bg-green-500"}`}
                      style={{ width: `${Math.min((item.actual / item.budget) * 100, 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}