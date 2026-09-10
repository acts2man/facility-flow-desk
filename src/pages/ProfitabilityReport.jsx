import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO, subMonths } from "date-fns";
import { TrendingUp, TrendingDown, DollarSign, Building2, BarChart3, AlertTriangle, ShieldCheck, ShieldAlert, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import PageHeader from "@/components/PageHeader";
import { accountTypeOf, isDepositTransaction } from "@/lib/financeUtils";

const fmt = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });

function ProfitBadge({ profit }) {
  if (profit > 0) return <Badge className="bg-emerald-100 text-emerald-700 border-0 text-xs"><TrendingUp className="w-3 h-3 mr-1" />{fmt(profit)}</Badge>;
  if (profit < 0) return <Badge className="bg-red-100 text-red-700 border-0 text-xs"><TrendingDown className="w-3 h-3 mr-1" />{fmt(profit)}</Badge>;
  return <Badge className="bg-gray-100 text-gray-600 border-0 text-xs">$0</Badge>;
}

const BLANK_TRUST = { uncodedDebits: 0, uncodedCount: 0, uncat999: 0 };

// Per-LLC trust map: uncoded debits (money out not yet coded, so excluded from
// coded expense) and 999/Uncategorized spend (coded but P&L-neutral). When
// `month` is a "yyyy-MM" string, both are scoped to that period via
// bank_transaction.transaction_date — the SAME date driver the coded-expense
// side uses, so the uncoded figure and the expense figure agree exactly. When
// `month` is null, it is the all-time backlog. Keyed by canonical llc_id code;
// a null code rolls up to __unattributed__.
function computeTrustMap({ transactions, allocations, ids999, txMap, month }) {
  const m = {};
  const ensure = (k) => (m[k] ||= { uncodedDebits: 0, uncodedCount: 0, uncat999: 0 });
  for (const t of transactions) {
    if (month && !t.transaction_date?.startsWith(month)) continue;
    // A debit is "not a deposit" (isDepositTransaction honors direction first,
    // then amount sign) — matches how expense outflow is detected elsewhere.
    if (t.status === "pending_coding" && !isDepositTransaction(t)) {
      const rec = ensure(t.llc_id || "__unattributed__");
      rec.uncodedDebits += Math.abs(Number(t.amount) || 0);
      rec.uncodedCount += 1;
    }
  }
  if (ids999.size) {
    for (const a of allocations) {
      if (!ids999.has(a.expense_category_id)) continue;
      const tx = txMap[a.bank_transaction_id];
      if (month && !tx?.transaction_date?.startsWith(month)) continue;
      ensure(tx?.llc_id || "__unattributed__").uncat999 += Number(a.amount) || 0;
    }
  }
  return m;
}

// Turn a trust map into display rows, scoped to the LLC filter. LLC-level ONLY:
// an uncoded debit has no allocation and bank_transaction.facility_id is null on
// essentially every row, so it cannot be split across facilities.
function scopedTrustRows(llcs, selectedLlcId, map) {
  const out = llcs
    .filter(l => selectedLlcId === "all" || (l.llc_id || l.id) === selectedLlcId)
    .map(l => {
      const code = l.llc_id || l.id;
      return { id: l.id, code, name: l.name || code, ...(map[code] || BLANK_TRUST) };
    });
  const un = map["__unattributed__"];
  if (selectedLlcId === "all" && un && (un.uncodedDebits > 0 || un.uncat999 > 0)) {
    out.push({ id: "__unattributed__", code: "__unattributed__", name: "(No LLC assigned)", ...un });
  }
  return out.sort((a, b) => b.uncodedDebits - a.uncodedDebits);
}

export default function ProfitabilityReport() {
  const [month, setMonth] = useState(format(new Date(), "yyyy-MM"));
  const [view, setView] = useState("facility"); // "facility" | "llc"
  const [selectedLlcId, setSelectedLlcId] = useState("all"); // "all" | LLC canonical llc_id
  // Worst-case floor toggle. OFF by default; DISPLAY-ONLY (never writes). When on,
  // treat every not-yet-coded debit as if it were an expense and show the resulting
  // FLOOR on net profit — the most the entity could lose once its uncoded spend is
  // classified. It is a floor, not an estimate: real expense is somewhere between
  // the coded figure and this floor. Does NOT change how revenue or coded expense
  // is computed — it only subtracts the uncoded-debit total for display.
  const [worstCase, setWorstCase] = useState(false);

  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "profitability"],
    queryFn: () => base44.entities.AccountingInvoice.list("-date", 5000),
  });
  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => base44.entities.TransactionAllocation.list("", 10000),
  });
  // Load EVERY bank_transaction, paginated. A bare list("", 5000) is silently
  // capped at the PostgREST 1000-row ceiling (see src/api/supabaseEntities.js),
  // and there are >2,000 rows — so the trust indicator's uncoded-debit totals
  // would be undercounted, and txMap could miss a coded allocation's parent txn.
  // Range-paginated reads are the only way past the cap. Classification logic for
  // coded expense is unchanged; this only ensures it sees the complete data set.
  const { data: transactions = [] } = useQuery({
    queryKey: ["bank-transactions", "profitability-all"],
    queryFn: async () => {
      const pageSize = 1000;
      const all = [];
      for (let offset = 0; ; offset += pageSize) {
        const page = await base44.entities.BankTransaction.list("", pageSize, offset);
        all.push(...page);
        if (page.length < pageSize) break;
      }
      return all;
    },
  });
  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list(),
  });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });

  const txMap = useMemo(() => Object.fromEntries(transactions.map(t => [t.id, t])), [transactions]);

  // ── Trust / data-completeness signal, per LLC ──────────────────────────────
  // uncodedDebits = money out not yet coded (excluded from coded expense, so it
  // inflates profit); uncat999 = spend coded to 999/Uncategorized (P&L-neutral).
  // We build TWO maps:
  //   • trustPeriod — scoped to the SELECTED MONTH (same transaction_date driver
  //     as coded expense). This is what sits beside the month's P&L: the panel,
  //     the row flag, and the worst-case floor all use it, so a one-month P&L is
  //     never judged against six months of backlog.
  //   • trustAllTime — the full backlog across every period, shown separately in
  //     the top banner and as context, clearly labeled.
  const ids999 = useMemo(
    () => new Set(categories.filter(c => String(c.code ?? "").trim() === "999").map(c => c.id)),
    [categories],
  );
  const trustPeriod = useMemo(
    () => computeTrustMap({ transactions, allocations, ids999, txMap, month }),
    [transactions, allocations, ids999, txMap, month],
  );
  const trustAllTime = useMemo(
    () => computeTrustMap({ transactions, allocations, ids999, txMap, month: null }),
    [transactions, allocations, ids999, txMap],
  );

  // Row-bound flag uses the PERIOD map (matches the month's profit).
  const trustFor = (code) => trustPeriod[code] || BLANK_TRUST;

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

  // Trust rows, scoped to the LLC filter — one set for the selected PERIOD (drives
  // the panel, the row flag and the worst-case floor) and one ALL-TIME (the banner
  // backlog). LLC-level only: uncoded debits can't be split across facilities.
  const periodRows = useMemo(
    () => scopedTrustRows(llcs, selectedLlcId, trustPeriod),
    [llcs, selectedLlcId, trustPeriod],
  );
  const allTimeRows = useMemo(
    () => scopedTrustRows(llcs, selectedLlcId, trustAllTime),
    [llcs, selectedLlcId, trustAllTime],
  );

  // Selected-period figures (beside the month's P&L).
  const flaggedPeriod = periodRows.filter(r => r.uncodedDebits > 0);
  const scopedUncodedPeriod = periodRows.reduce((s, r) => s + r.uncodedDebits, 0);
  const scoped999Period = periodRows.reduce((s, r) => s + r.uncat999, 0);
  // All-time backlog figures (the banner).
  const flaggedAllTime = allTimeRows.filter(r => r.uncodedDebits > 0);
  const scopedUncodedAllTime = allTimeRows.reduce((s, r) => s + r.uncodedDebits, 0);
  const scopedUncodedAllTimeCount = allTimeRows.reduce((s, r) => s + r.uncodedCount, 0);

  // Worst-case FLOOR: coded net profit minus the SELECTED PERIOD's uncoded debits
  // only — never the all-time backlog (that would subtract many months of spend
  // from one month's profit). The most this scope could lose once the period's
  // backlog is classified; real net sits between totalProfit and this. Display-only.
  const floorProfit = totalProfit - scopedUncodedPeriod;
  const floorMargin = totalIncome > 0 ? ((floorProfit / totalIncome) * 100).toFixed(1) : "0.0";
  const monthLabel = format(parseISO(month + "-01"), "MMMM yyyy");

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

      {/* Methodology label — this report mixes accrual revenue with cash-basis spend. */}
      <Alert className="mb-4 border-slate-300 bg-slate-50">
        <Info className="h-4 w-4" />
        <AlertTitle className="text-sm">How these numbers are built</AlertTitle>
        <AlertDescription className="text-xs text-muted-foreground">
          Revenue is <strong>billed</strong> (invoices issued in the period — accrual basis).
          Expenses are <strong>coded bank spend</strong> (bank debits that have been categorized — cash basis).
          The two bases don't match, so treat "Net Profit" as an indicator, not a closed-books figure —
          and read the data-completeness panel below before trusting any margin.
        </AlertDescription>
      </Alert>

      {/* TRUST BANNER — unmissable. Coded expense excludes uncoded debits, so any
          LLC with a backlog shows an inflated profit. Shows the SELECTED MONTH's
          uncoded (what affects the P&L below) AND the full all-time backlog,
          clearly distinguished so a one-month P&L is never read against the whole
          backlog. Triggers whenever a backlog exists in any period. */}
      {flaggedAllTime.length > 0 && (
        <Alert className="mb-6 border-red-300 bg-red-50">
          <ShieldAlert className="h-4 w-4 !text-red-600" />
          <AlertTitle className="text-red-800">
            Uncoded spend is excluded from the profit below
          </AlertTitle>
          <AlertDescription className="text-red-700 text-sm">
            <span className="block">
              <strong>{format(parseISO(month + "-01"), "MMMM yyyy")}:</strong> {fmt(scopedUncodedPeriod)} of
              bank spend is not yet coded {flaggedPeriod.length > 0 ? `across ${flaggedPeriod.length} ${flaggedPeriod.length === 1 ? "LLC" : "LLCs"}` : ""} —
              the net profit shown for this month excludes it.
            </span>
            <span className="block mt-1">
              <strong>All periods (full backlog):</strong> {fmt(scopedUncodedAllTime)} across {scopedUncodedAllTimeCount} lines.
            </span>
            <ul className="mt-2 space-y-0.5">
              {flaggedAllTime.map(r => {
                const periodAmt = (trustPeriod[r.code] || BLANK_TRUST).uncodedDebits;
                return (
                  <li key={r.code} className="font-medium">
                    • {r.name} — {fmt(periodAmt)} this month · {fmt(r.uncodedDebits)} all periods ({r.uncodedCount} {r.uncodedCount === 1 ? "line" : "lines"})
                  </li>
                );
              })}
            </ul>
            <span className="block mt-2 text-xs">
              Code these in Expense Coding to make the P&L real. The worst-case floor below subtracts this month's uncoded only.
            </span>
          </AlertDescription>
        </Alert>
      )}

      {/* Controls */}
      <div className="flex gap-3 mb-6 flex-wrap items-center">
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

        {/* Worst-case floor toggle — OFF by default, display-only. */}
        <label className="flex items-center gap-2 ml-auto cursor-pointer select-none rounded-md border px-3 py-1.5 bg-card">
          <Switch checked={worstCase} onCheckedChange={setWorstCase} aria-label="Worst-case floor" />
          <span className="text-xs font-medium">
            Worst-case floor
            <span className="block text-[10px] text-muted-foreground font-normal">count uncoded debits as expense</span>
          </span>
        </label>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mb-6">
        {[
          { label: "Invoice Revenue", value: fmt(totalRevenue), color: "text-emerald-600", icon: TrendingUp },
          { label: "Other Income", value: fmt(totalOtherIncome), color: "text-emerald-600", icon: TrendingUp },
          {
            label: worstCase ? "Expenses (Floor)" : "Total Expenses",
            value: fmt(worstCase ? totalExpenses + scopedUncodedPeriod : totalExpenses),
            color: "text-red-600", icon: TrendingDown,
            sub: worstCase ? `${fmt(totalExpenses)} coded + ${fmt(scopedUncodedPeriod)} uncoded (this month)` : null,
          },
          {
            label: worstCase ? "Net Profit (Floor)" : "Net Profit",
            value: fmt(worstCase ? floorProfit : totalProfit),
            color: (worstCase ? floorProfit : totalProfit) >= 0 ? "text-emerald-600" : "text-red-600",
            icon: DollarSign,
            sub: worstCase ? "worst case — this month's uncoded debits as expense" : null,
          },
          {
            label: worstCase ? "Margin (Floor)" : "Profit Margin",
            value: `${worstCase ? floorMargin : margin}%`,
            color: parseFloat(worstCase ? floorMargin : margin) >= 0 ? "text-emerald-600" : "text-red-600",
            icon: BarChart3,
          },
        ].map(c => (
          <Card key={c.label} className={worstCase && (c.label.includes("Floor")) ? "border-amber-300 bg-amber-50/40" : ""}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground uppercase tracking-wide">{c.label}</p>
                  <p className={`text-2xl font-bold mt-1 ${c.color}`}>{c.value}</p>
                  {c.sub && <p className="text-[10px] text-muted-foreground mt-0.5 leading-tight">{c.sub}</p>}
                </div>
                <c.icon className={`w-8 h-8 opacity-20 ${c.color}`} />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Data-completeness / trust panel — per LLC, always visible in both views. */}
      <Card className="mb-6">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldCheck className="w-4 h-4" />
            Data Completeness by LLC — can you trust this P&amp;L?
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            "Not Yet Coded — {monthLabel}" is money out dated this month that has not been categorized; it is
            excluded from the expense and profit figures above, so an LLC with a large amount here has an
            unreliable P&amp;L for this month. "All Periods" is the full uncoded backlog across every month, for
            context. Category-999 spend is coded but parked as "Uncategorized" and stays P&amp;L-neutral.
          </p>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/30">
                  <th className="text-left py-2.5 px-4 font-semibold text-muted-foreground">LLC</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Not Yet Coded — {monthLabel}</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">All Periods (backlog)</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Uncategorized 999 ({monthLabel})</th>
                  {worstCase && <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Net Floor (this month)</th>}
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">P&amp;L Trust</th>
                </tr>
              </thead>
              <tbody>
                {periodRows.map(r => {
                  const at = trustAllTime[r.code] || BLANK_TRUST;
                  const flaggedPeriodRow = r.uncodedDebits > 0;   // uncoded THIS month
                  const backlogElsewhere = !flaggedPeriodRow && at.uncodedDebits > 0;
                  return (
                    <tr key={r.code} className={`border-b ${flaggedPeriodRow ? "bg-red-50/50" : ""}`}>
                      <td className="py-2.5 px-4 font-medium text-foreground">{r.name}</td>
                      <td className={`text-right py-2.5 px-4 font-medium ${flaggedPeriodRow ? "text-red-700" : "text-muted-foreground"}`}>
                        {fmt(r.uncodedDebits)}
                        {flaggedPeriodRow && <span className="block text-[10px] font-normal text-red-500">{r.uncodedCount} {r.uncodedCount === 1 ? "line" : "lines"}</span>}
                      </td>
                      <td className={`text-right py-2.5 px-4 ${at.uncodedDebits > 0 ? "text-foreground" : "text-muted-foreground"}`}>
                        {fmt(at.uncodedDebits)}
                        {at.uncodedDebits > 0 && <span className="block text-[10px] font-normal text-muted-foreground">{at.uncodedCount} {at.uncodedCount === 1 ? "line" : "lines"}</span>}
                      </td>
                      <td className="text-right py-2.5 px-4 text-muted-foreground">{fmt(r.uncat999)}</td>
                      {worstCase && (
                        <td className="text-right py-2.5 px-4 text-xs text-amber-700 font-medium">
                          {flaggedPeriodRow ? `≥ −${fmt(r.uncodedDebits)} downside` : "—"}
                        </td>
                      )}
                      <td className="text-right py-2.5 px-4">
                        {flaggedPeriodRow ? (
                          <Badge className="bg-red-100 text-red-700 border-0 text-xs"><ShieldAlert className="w-3 h-3 mr-1" />Not trustworthy</Badge>
                        ) : backlogElsewhere ? (
                          <Badge className="bg-amber-100 text-amber-700 border-0 text-xs"><AlertTriangle className="w-3 h-3 mr-1" />Coded this month</Badge>
                        ) : (
                          <Badge className="bg-emerald-100 text-emerald-700 border-0 text-xs"><ShieldCheck className="w-3 h-3 mr-1" />Fully coded</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {periodRows.length === 0 && (
                  <tr><td colSpan={worstCase ? 6 : 5} className="py-8 text-center text-muted-foreground text-sm">No LLCs in scope</td></tr>
                )}
              </tbody>
              {periodRows.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 bg-muted/30 font-semibold">
                    <td className="py-2.5 px-4">Total</td>
                    <td className={`text-right py-2.5 px-4 ${scopedUncodedPeriod > 0 ? "text-red-700" : "text-muted-foreground"}`}>{fmt(scopedUncodedPeriod)}</td>
                    <td className="text-right py-2.5 px-4 text-muted-foreground">{fmt(scopedUncodedAllTime)}</td>
                    <td className="text-right py-2.5 px-4 text-muted-foreground">{fmt(scoped999Period)}</td>
                    {worstCase && <td className="text-right py-2.5 px-4 text-amber-700">{scopedUncodedPeriod > 0 ? `−${fmt(scopedUncodedPeriod)}` : "—"}</td>}
                    <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">
                      {flaggedPeriod.length > 0 ? `${flaggedPeriod.length} flagged this month` : "coded this month"}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </CardContent>
      </Card>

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
                  // Bind the trust warning to the row itself so a high-margin line
                  // can't be read as good news. LLC view only — uncoded debits live
                  // on the LLC and can't be attributed to a single facility.
                  const rowUncoded = view === "llc" ? trustFor(r.llc_id).uncodedDebits : 0;
                  const rowFlagged = rowUncoded > 0;
                  return (
                    <tr key={r.id} className={`border-b hover:bg-muted/20 transition-colors ${rowFlagged ? "bg-red-50/40" : ""}`}>
                      <td className="py-2.5 px-4 font-medium text-foreground">
                        {r.name}
                        {rowFlagged && (
                          <span className="flex items-center gap-1 text-[10px] font-normal text-red-600 mt-0.5">
                            <AlertTriangle className="w-3 h-3" />{fmt(rowUncoded)} uncoded this month — profit understated
                          </span>
                        )}
                      </td>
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