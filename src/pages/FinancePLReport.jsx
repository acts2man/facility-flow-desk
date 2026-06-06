import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format, subMonths, startOfYear } from "date-fns";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { formatCurrency } from "@/lib/financeUtils";
import { Download, ChevronDown, ChevronRight } from "lucide-react";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import { useLLC } from "@/components/finance/LLCContext";

function PLReportInner() {
  const { selectedLLCId, scopeLLCIds, allLLCs } = useLLC();
  const today = format(new Date(), "yyyy-MM-dd");
  const yearStart = format(startOfYear(new Date()), "yyyy-MM-dd");

  const [dateMode, setDateMode] = useState("ytd");
  const [startDate, setStartDate] = useState(yearStart);
  const [endDate, setEndDate] = useState(today);
  const [byHome, setByHome] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState({});

  // CLAUDE.md §3 rule 3: filter by canonical custom llc_id (e.g. "LLC-0012"), not entity id.
  const scopedLlcId = scopeLLCIds && scopeLLCIds.length === 1 ? scopeLLCIds[0] : null;

  const { data: glTransactions = [] } = useQuery({
    queryKey: ["pl-gl-transactions", scopedLlcId, startDate, endDate],
    queryFn: () => scopedLlcId
      ? base44.entities.GeneralLedgerTransaction.filter({
          llc_id: scopedLlcId,
          transaction_date: { $gte: startDate, $lte: endDate },
        })
      : Promise.resolve([]),
    enabled: !!scopedLlcId,
  });

  const { data: coaCodes = [] } = useQuery({
    queryKey: ["coa-codes-pl", scopedLlcId],
    queryFn: () => scopedLlcId
      ? base44.entities.ChartOfAccounts.filter({ llc_id: scopedLlcId, active: true })
      : Promise.resolve([]),
    enabled: !!scopedLlcId,
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities-pl"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const coaMap = useMemo(() => Object.fromEntries(coaCodes.map(c => [c.code, c])), [coaCodes]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // Group GL codes by type
  const revenueLines = useMemo(() => {
    const lines = {};
    glTransactions
      .filter(t => t.type === "income" && (!byHome || t.facility_id))
      .forEach(t => {
        const coa = coaMap[t.gl_code];
        const key = `${t.gl_code}-${byHome ? t.facility_id : "all"}`;
        if (!lines[key]) {
          lines[key] = {
            code: t.gl_code,
            name: coa?.name || `Code ${t.gl_code}`,
            facility_id: byHome ? t.facility_id : null,
            total: 0,
            count: 0,
          };
        }
        lines[key].total += t.amount;
        lines[key].count += 1;
      });
    return Object.values(lines).sort((a, b) => b.total - a.total);
  }, [glTransactions, coaMap, byHome]);

  const expenseLines = useMemo(() => {
    const lines = {};
    glTransactions
      .filter(t => t.type === "expense" && (!byHome || t.facility_id))
      .forEach(t => {
        const coa = coaMap[t.gl_code];
        const key = `${t.gl_code}-${byHome ? t.facility_id : "all"}`;
        if (!lines[key]) {
          lines[key] = {
            code: t.gl_code,
            name: coa?.name || `Code ${t.gl_code}`,
            facility_id: byHome ? t.facility_id : null,
            total: 0,
            count: 0,
          };
        }
        lines[key].total += Math.abs(t.amount);
        lines[key].count += 1;
      });
    return Object.values(lines).sort((a, b) => b.total - a.total);
  }, [glTransactions, coaMap, byHome]);

  const nonExpenseLines = useMemo(() => {
    const lines = {};
    glTransactions
      .filter(t => t.type !== "income" && t.type !== "expense")
      .forEach(t => {
        const coa = coaMap[t.gl_code];
        const key = `${t.gl_code}`;
        if (!lines[key]) {
          lines[key] = {
            code: t.gl_code,
            name: coa?.name || `Code ${t.gl_code}`,
            type: t.type,
            total: 0,
            count: 0,
          };
        }
        lines[key].total += t.amount;
        lines[key].count += 1;
      });
    return Object.values(lines);
  }, [glTransactions, coaMap]);

  const totalRevenue = revenueLines.reduce((s, l) => s + l.total, 0);
  const totalExpenses = expenseLines.reduce((s, l) => s + l.total, 0);
  const netIncome = totalRevenue - totalExpenses;
  const totalNonExpense = nonExpenseLines.reduce((s, l) => s + Math.abs(l.total), 0);

  const toggleGroup = (code) => {
    setExpandedGroups(p => ({ ...p, [code]: !p[code] }));
  };

  const handleExport = () => {
    const data = [
      ["P&L REPORT", `${startDate} to ${endDate}`],
      byHome ? ["By Home"] : ["By LLC"],
      [],
      ["REVENUE"],
      ...revenueLines.map(l => ["  " + l.name, formatCurrency(l.total)]),
      ["TOTAL REVENUE", formatCurrency(totalRevenue)],
      [],
      ["EXPENSES"],
      ...expenseLines.map(l => ["  " + l.name, formatCurrency(l.total)]),
      ["TOTAL EXPENSES", formatCurrency(totalExpenses)],
      [],
      ["NET INCOME", formatCurrency(netIncome)],
      [],
      ["NON-EXPENSE ITEMS"],
      ...nonExpenseLines.map(l => ["  " + l.name, formatCurrency(l.total)]),
    ];
    const csv = data.map(row => row.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pl-report-${startDate}-to-${endDate}.csv`;
    a.click();
  };

  // Fail-loud on facility-scope (`fac:xxx`) until proper facility-level filtering is built (see docs/followups.md).
  if (selectedLLCId === "all" || (typeof selectedLLCId === "string" && selectedLLCId.startsWith("fac:"))) {
    return (
      <div>
        <PageHeader title="P&L Report" description="Profit & Loss statement by revenue and expenses" />
        <Card>
          <CardContent className="p-8 text-center text-muted-foreground text-sm">
            Please select a specific LLC to view the P&L report.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="P&L Report" description="Revenue, expenses, and net income analysis" >
        <Button size="sm" onClick={handleExport} className="gap-1">
          <Download className="w-3.5 h-3.5" />Export CSV
        </Button>
      </PageHeader>

      {/* Controls */}
      <Card className="mb-6">
        <CardContent className="p-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <Label className="text-xs mb-1 block">Date Range</Label>
              <Select value={dateMode} onValueChange={setDateMode}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ytd">Year to Date</SelectItem>
                  <SelectItem value="month">This Month</SelectItem>
                  <SelectItem value="quarter">This Quarter</SelectItem>
                  <SelectItem value="custom">Custom</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs mb-1 block">Start Date</Label>
              <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="h-8 w-full border rounded text-xs px-2" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">End Date</Label>
              <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="h-8 w-full border rounded text-xs px-2" />
            </div>
            <div className="flex items-end">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={byHome} onChange={e => setByHome(e.target.checked)} className="w-4 h-4 rounded" />
                <span className="text-xs">Group by Facility</span>
              </label>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* P&L Summary */}
      <div className="space-y-6">
        {/* Revenue Section */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">REVENUE</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {revenueLines.length === 0 ? (
              <p className="text-xs text-muted-foreground">No revenue recorded</p>
            ) : (
              revenueLines.map(line => (
                <div key={line.code} className="flex justify-between text-sm border-b pb-2">
                  <span className="text-muted-foreground">{line.name}</span>
                  <span className="font-mono font-semibold text-emerald-700">{formatCurrency(line.total)}</span>
                </div>
              ))
            )}
            <div className="flex justify-between text-sm font-bold border-t-2 border-foreground pt-2 mt-3">
              <span>Total Revenue</span>
              <span className="font-mono text-lg text-emerald-700">{formatCurrency(totalRevenue)}</span>
            </div>
          </CardContent>
        </Card>

        {/* Expenses Section */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">EXPENSES</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {expenseLines.length === 0 ? (
              <p className="text-xs text-muted-foreground">No expenses recorded</p>
            ) : (
              expenseLines.map(line => (
                <div key={line.code} className="flex justify-between text-sm border-b pb-2">
                  <span className="text-muted-foreground">{line.name}</span>
                  <span className="font-mono font-semibold text-red-700">{formatCurrency(line.total)}</span>
                </div>
              ))
            )}
            <div className="flex justify-between text-sm font-bold border-t-2 border-foreground pt-2 mt-3">
              <span>Total Expenses</span>
              <span className="font-mono text-lg text-red-700">{formatCurrency(totalExpenses)}</span>
            </div>
          </CardContent>
        </Card>

        {/* Net Income */}
        <Card className={netIncome > 0 ? "border-emerald-300 bg-emerald-50" : "border-red-300 bg-red-50"}>
          <CardContent className="p-6 flex justify-between items-center">
            <span className="text-lg font-bold">NET INCOME</span>
            <span className={`text-3xl font-bold font-mono ${netIncome > 0 ? "text-emerald-700" : "text-red-700"}`}>
              {formatCurrency(netIncome)}
            </span>
          </CardContent>
        </Card>

        {/* Non-Expense Items */}
        {nonExpenseLines.length > 0 && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">NON-EXPENSE ITEMS (Not included in net income)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {nonExpenseLines.map(line => (
                <div key={line.code} className="flex justify-between text-sm border-b pb-2">
                  <span className="text-muted-foreground">{line.name}</span>
                  <span className="font-mono">{formatCurrency(line.total)}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

export default function FinancePLReport() {
  return <FinanceWrapper><PLReportInner /></FinanceWrapper>;
}