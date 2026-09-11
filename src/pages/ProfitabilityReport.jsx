import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { format, parseISO, subMonths, addMonths } from "date-fns";
import { TrendingUp, TrendingDown, DollarSign, Building2, BarChart3, AlertTriangle, ShieldCheck, ShieldAlert, Info, LineChart as LineChartIcon, X, ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import PageHeader from "@/components/PageHeader";
import { accountTypeOf, isDepositTransaction, invoiceServiceMonth, marginPct, safeFormat } from "@/lib/financeUtils";
import { isConsultingFeeCategory } from "@/lib/consultingFeeCategories";
import { buildExpenseCategoryBreakdown, getCategoryCellTransactions } from "@/lib/expenseBreakdown";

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

// Count of bank_transaction rows (ANY status, not just uncoded) per canonical
// llc_id code in a given "yyyy-MM" month (or all-time when month is null).
// Used to distinguish "no bank data was ever imported for this LLC this
// month" from "everything imported has been coded" — the two look identical
// if you only look at uncoded-debit totals (both are zero), but they are not
// the same claim: zero uncoded spend against zero imported transactions is
// not evidence of a complete P&L, it's an absence of data.
function computeTxCountMap(transactions, month) {
  const m = {};
  for (const t of transactions) {
    if (month && !t.transaction_date?.startsWith(month)) continue;
    const k = t.llc_id || "__unattributed__";
    m[k] = (m[k] || 0) + 1;
  }
  return m;
}

// Does the current LLC scope have ANY imported bank data for the month the
// counts were computed for? "all" scope: true if any LLC has data. A single
// LLC scope: true only if THAT LLC has data.
function hasBankDataForScope(selectedLlcId, txCountMap) {
  if (selectedLlcId === "all") return Object.values(txCountMap).some((n) => n > 0);
  return (txCountMap[selectedLlcId] || 0) > 0;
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

// Enumerate "yyyy-MM" keys from start..end inclusive (ascending). Swaps the ends
// if they arrive reversed, so a custom range is order-independent.
function enumerateMonths(startKey, endKey) {
  let a = startKey, b = endKey;
  if (a > b) [a, b] = [b, a];
  const out = [];
  let cur = parseISO(a + "-01");
  const end = parseISO(b + "-01");
  while (cur <= end) { out.push(format(cur, "yyyy-MM")); cur = addMonths(cur, 1); }
  return out;
}

export default function ProfitabilityReport() {
  const nowMonth = format(new Date(), "yyyy-MM");

  // ── Period selection ────────────────────────────────────────────────────────
  // ONE control decides the window: a single month (the original detail view) or
  // a multi-month range that drives the trend. `anchorMonth` is which single
  // month; custom* bound a custom range. Everything downstream reads `months`.
  const [periodMode, setPeriodMode] = useState("month"); // month | last3 | last6 | last12 | ytd | custom
  const [anchorMonth, setAnchorMonth] = useState(nowMonth);
  const [customStart, setCustomStart] = useState(format(subMonths(new Date(), 5), "yyyy-MM"));
  const [customEnd, setCustomEnd] = useState(nowMonth);

  const [view, setView] = useState("facility"); // "facility" | "llc"
  const [selectedLlcId, setSelectedLlcId] = useState("all"); // "all" | LLC canonical llc_id
  // Worst-case floor toggle. OFF by default; DISPLAY-ONLY (never writes). When on,
  // treat every not-yet-coded debit as if it were an expense and show the resulting
  // FLOOR on net profit — the most the entity could lose once its uncoded spend is
  // classified. It is a floor, not an estimate: real expense is somewhere between
  // the coded figure and this floor. Does NOT change how revenue or coded expense
  // is computed — it only subtracts the uncoded-debit total for display. Works
  // across the trend range as well as the single month.
  const [worstCase, setWorstCase] = useState(false);
  // "Before consulting" toggle. OFF by default. When ON, excludes category 560
  // (Consulting Fees, expense) — and its receiving-side counterpart 670
  // (Consulting Fee Income), should it ever get coded — everywhere on this
  // page: KPI cards, chart, month-by-month table, per-LLC/per-facility rows.
  // Discretionary consulting payments are sized to available cash, not a cost
  // of running the home, and they swamp operating profit when included.
  // Never silent: whenever this is ON, a banner states the excluded amount.
  const [beforeConsulting, setBeforeConsulting] = useState(false);

  const months = useMemo(() => {
    const now = new Date();
    if (periodMode === "custom") return enumerateMonths(customStart, customEnd);
    if (periodMode === "ytd") return enumerateMonths(`${now.getFullYear()}-01`, nowMonth);
    const n = { last3: 3, last6: 6, last12: 12 }[periodMode];
    if (n) return Array.from({ length: n }, (_, i) => format(subMonths(now, n - 1 - i), "yyyy-MM"));
    return [anchorMonth]; // "month"
  }, [periodMode, anchorMonth, customStart, customEnd, nowMonth]);

  const isSingleMonth = months.length === 1;
  // The single month the detail view renders. In range mode the detail block is
  // not shown, so this just needs to stay a valid key for the (harmless) memos.
  const month = isSingleMonth ? months[0] : anchorMonth;

  // Load EVERY accounting_invoice, paginated. A bare list("-date", 5000) is
  // silently capped at the PostgREST 1000-row ceiling (see src/api/
  // supabaseEntities.js) — with >2,900 invoices, that dropped older rows from
  // the window entirely. Because legacy (QuickBooks-imported) invoices carry
  // an issue `date` well before their non-legacy counterparts, the truncated
  // top-1000-by-date window quietly excluded nearly all legacy revenue from
  // every month's P&L, making imported history look like $0 revenue. Range-
  // paginated reads (mirroring the BankTransaction load below) are the only
  // way past the cap.
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "profitability-all"],
    queryFn: async () => {
      const pageSize = 1000;
      const all = [];
      for (let offset = 0; ; offset += pageSize) {
        const page = await base44.entities.AccountingInvoice.list("", pageSize, offset);
        all.push(...page);
        if (page.length < pageSize) break;
      }
      return all;
    },
  });
  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => listAll("TransactionAllocation", ""),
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
  const catById = useMemo(() => Object.fromEntries(categories.map(c => [c.id, c])), [categories]);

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
  // Per-LLC transaction COUNTS (any status) for the selected month — separate
  // from the uncoded-debit trust maps above. Zero uncoded debits against zero
  // imported transactions means no bank data exists yet, not that the month is
  // fully coded.
  const txCountPeriod = useMemo(() => computeTxCountMap(transactions, month), [transactions, month]);

  // Row-bound flag uses the PERIOD map (matches the month's profit).
  const trustFor = (code) => trustPeriod[code] || BLANK_TRUST;

  // Revenue: invoices (non-void, non-credit-memo) whose SERVICE PERIOD is in the
  // selected month. Bucketing by service period — COALESCE(period_start, date),
  // via invoiceServiceMonth — not by the issue `date`, is the whole fix: an
  // invoice issued in Feb or June for MARCH service now lands in March, where the
  // expenses that earned it also sit. Bucketing by `date` scattered one month's
  // revenue across the months it happened to be billed in, so a month could show
  // $0 revenue against a full month of expenses — a phantom loss.
  const monthRevenue = useMemo(() => {
    return invoices.filter(inv => {
      if (inv.status === "void") return false;
      if (inv.invoice_type === "credit_memo") return false;
      return invoiceServiceMonth(inv) === month;
    });
  }, [invoices, month]);

  // Coded allocations from transactions in selected month, classified by
  // account_type. Non-expense (9xx) allocations — e.g. AR-settlement deposits
  // and inter-account transfers — are excluded entirely. The dead
  // `cat.group === "Non-Expense"` check never excluded them; accountTypeOf does.
  const codedByType = useMemo(() => {
    const income = [];
    const expense = [];
    // Consulting fees excluded THIS month (dollar magnitude, same sign logic as
    // the expense/income totals below) — populated regardless of the toggle so
    // the "excluding $X" banner has a number even as beforeConsulting flips.
    let consultingExpense = 0;
    let consultingIncome = 0;
    allocations.forEach(a => {
      const tx = txMap[a.bank_transaction_id];
      if (!tx) return;
      if (!tx.transaction_date?.startsWith(month)) return;
      const cat = catById[a.expense_category_id];
      const type = accountTypeOf(cat);
      if (isConsultingFeeCategory(cat?.code)) {
        if (selectedLlcId === "all" || tx.llc_id === selectedLlcId) {
          if (type === "expense") consultingExpense += isDepositTransaction(tx) ? -(a.amount || 0) : (a.amount || 0);
          else if (type === "income") consultingIncome += isDepositTransaction(tx) ? (a.amount || 0) : -(a.amount || 0);
        }
        if (beforeConsulting) return; // excluded from expense/income streams below
      }
      if (type === "income") income.push(a);
      else if (type === "expense") expense.push(a);
      // non_expense → dropped
    });
    return { income, expense, consultingExpense, consultingIncome };
  }, [allocations, txMap, month, catById, beforeConsulting, selectedLlcId]);

  const monthExpenses = codedByType.expense;
  // "Other Income" = income-coded (6xx) allocations. Kept SEPARATE from the
  // invoice/AR-derived revenue above so AR cash receipts (coded as non-expense
  // transfers) are never double-counted against billed revenue.
  const monthOtherIncome = codedByType.income;
  const consultingExpenseMonth = codedByType.consultingExpense;
  const consultingIncomeMonth = codedByType.consultingIncome;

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
  // Margin guards on displayed whole-dollar income → "—" when there is no
  // material income to divide by (BUG 2 fix — a stray $0.01 of income no longer
  // yields an absurd percentage like -572,941,700%). Same guard everywhere.
  const margin = marginPct(totalProfit, totalIncome);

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
  const floorMargin = marginPct(floorProfit, totalIncome);
  const monthLabel = format(parseISO(month + "-01"), "MMMM yyyy");

  const chartData = rows.filter(r => r.revenue > 0 || r.otherIncome > 0 || r.expenses > 0).map(r => ({
    name: r.name.length > 18 ? r.name.slice(0, 16) + "…" : r.name,
    Revenue: Math.round(r.revenue),
    "Other Income": Math.round(r.otherIncome),
    Expenses: Math.round(r.expenses),
    Profit: Math.round(r.profit),
  }));

  // ── Trend series (multi-month) ──────────────────────────────────────────────
  // One row per month in the selected range, scoped to the LLC filter. Revenue is
  // bucketed by SERVICE PERIOD; expenses/other-income by transaction_date — the
  // same rules the single-month P&L uses. The per-month `uncoded` is the trust
  // signal: a month with uncoded spend understates its expenses, so its net looks
  // better than it is. Attribution is at the selected-LLC scope (view-independent),
  // so the totals match the single-month LLC figures and the DB verification.
  const monthlySeries = useMemo(() => months.map(m => {
    let revenue = 0;
    for (const inv of invoices) {
      if (inv.status === "void" || inv.invoice_type === "credit_memo") continue;
      if (invoiceServiceMonth(inv) !== m) continue;
      if (selectedLlcId !== "all" && inv.llc_id !== selectedLlcId) continue;
      revenue += inv.total || 0;
    }
    let expenses = 0, otherIncome = 0, consultingExpense = 0, consultingIncome = 0;
    for (const a of allocations) {
      const tx = txMap[a.bank_transaction_id];
      if (!tx || !tx.transaction_date?.startsWith(m)) continue;
      if (selectedLlcId !== "all" && tx.llc_id !== selectedLlcId) continue;
      const cat = catById[a.expense_category_id];
      const type = accountTypeOf(cat);
      if (isConsultingFeeCategory(cat?.code)) {
        if (type === "expense") consultingExpense += isDepositTransaction(tx) ? -(a.amount || 0) : (a.amount || 0);
        else if (type === "income") consultingIncome += isDepositTransaction(tx) ? (a.amount || 0) : -(a.amount || 0);
        if (beforeConsulting) continue; // excluded from expenses/otherIncome below
      }
      if (type === "expense") expenses += isDepositTransaction(tx) ? -(a.amount || 0) : (a.amount || 0);
      else if (type === "income") otherIncome += isDepositTransaction(tx) ? (a.amount || 0) : -(a.amount || 0);
    }
    const tm = computeTrustMap({ transactions, allocations, ids999, txMap, month: m });
    const uncoded = scopedTrustRows(llcs, selectedLlcId, tm).reduce((s, r) => s + r.uncodedDebits, 0);
    const income = revenue + otherIncome;
    const profit = income - expenses;
    // No imported bank data at all for the scoped LLC(s) this month — a $0
    // coded expense here is an absence of data, not a coded, zero-expense month.
    const txCountsForMonth = computeTxCountMap(transactions, m);
    const hasBankData = hasBankDataForScope(selectedLlcId, txCountsForMonth);
    return {
      month: m,
      label: format(parseISO(m + "-01"), "MMM ''yy"),
      revenue, otherIncome, expenses, income, profit, uncoded,
      floorProfit: profit - uncoded,
      trustworthy: uncoded === 0,
      hasBankData,
      consultingExpense, consultingIncome,
    };
  }), [months, invoices, allocations, txMap, catById, selectedLlcId, transactions, ids999, llcs, beforeConsulting]);

  const rangeRevenue = monthlySeries.reduce((s, r) => s + r.revenue, 0);
  const rangeExpenses = monthlySeries.reduce((s, r) => s + r.expenses, 0);
  const rangeUncoded = monthlySeries.reduce((s, r) => s + r.uncoded, 0);
  const rangeConsultingExpense = monthlySeries.reduce((s, r) => s + r.consultingExpense, 0);
  const rangeConsultingIncome = monthlySeries.reduce((s, r) => s + r.consultingIncome, 0);
  const flaggedMonths = monthlySeries.filter(r => r.uncoded > 0);
  // Months with zero imported bank data — must not count toward "every month
  // in this range is fully coded" and must not be presented as trustworthy.
  const noBankDataMonths = monthlySeries.filter(r => !r.hasBankData);
  const rangeLabel = months.length
    ? `${format(parseISO(months[0] + "-01"), "MMM yyyy")} – ${format(parseISO(months[months.length - 1] + "-01"), "MMM yyyy")}`
    : "";

  // ── Headline fix ────────────────────────────────────────────────────────────
  // Net Profit and Margin must be computed ONLY over months that have imported
  // bank data. A no-bank-data month contributes $0 coded expense not because it
  // was a good month, but because nothing was ever imported for it — including
  // its revenue in the profit/margin denominator falsely inflates margin (e.g.
  // Abundant Peace YTD counted Jul–Sep revenue against $0 Jul–Sep expenses).
  // Revenue from those months can still be shown, but always labeled separately
  // and never folded into margin.
  const bankDataMonths = monthlySeries.filter(r => r.hasBankData);
  const bankRevenue = bankDataMonths.reduce((s, r) => s + r.revenue, 0);
  const bankOtherIncome = bankDataMonths.reduce((s, r) => s + r.otherIncome, 0);
  const bankExpenses = bankDataMonths.reduce((s, r) => s + r.expenses, 0);
  const bankUncoded = bankDataMonths.reduce((s, r) => s + r.uncoded, 0);
  const bankIncome = bankRevenue + bankOtherIncome;
  const rangeProfit = bankIncome - bankExpenses;
  const rangeFloorProfit = rangeProfit - bankUncoded;
  const rangeMargin = marginPct(worstCase ? rangeFloorProfit : rangeProfit, bankIncome);
  const noBankDataRevenue = noBankDataMonths.reduce((s, r) => s + r.revenue, 0);
  const bankDataRangeLabel = bankDataMonths.length
    ? `${format(parseISO(bankDataMonths[0].month + "-01"), "MMM")}–${format(parseISO(bankDataMonths[bankDataMonths.length - 1].month + "-01"), "MMM yyyy")}`
    : null;

  // ── Expense breakdown (category x month) ────────────────────────────────────
  // Built from data the page already loaded (allocations already carry category
  // via expense_category_id) — no new fetches. The "Uncoded" row uses the SAME
  // per-month uncoded figures the rest of the page already computed, so the
  // breakdown's rows sum exactly to the Expenses column/KPI above.
  const monthlyUncodedMap = useMemo(
    () => Object.fromEntries(monthlySeries.map(r => [r.month, r.uncoded])),
    [monthlySeries],
  );
  const monthHasBankDataMap = useMemo(
    () => Object.fromEntries(monthlySeries.map(r => [r.month, r.hasBankData])),
    [monthlySeries],
  );
  const expenseBreakdown = useMemo(() => buildExpenseCategoryBreakdown({
    months,
    allocations,
    transactions,
    categories,
    selectedLlcId,
    beforeConsulting,
    monthlyUncoded: monthlyUncodedMap,
  }), [months, allocations, transactions, categories, selectedLlcId, beforeConsulting, monthlyUncodedMap]);
  const breakdownGrandTotal = expenseBreakdown.reduce((s, r) => s + r.total, 0);

  // Drill-down panel state — which cell (category x month, or category x Range
  // Total when month is null) is currently open.
  const [drillDown, setDrillDown] = useState(null);
  const drillDownTransactions = useMemo(() => {
    if (!drillDown) return [];
    return getCategoryCellTransactions({
      categoryId: drillDown.categoryId,
      month: drillDown.month,
      months,
      allocations,
      transactions,
      selectedLlcId,
    });
  }, [drillDown, months, allocations, transactions, selectedLlcId]);
  const openDrillDown = (row, month) => {
    const cellTotal = month ? (row.byMonth[month] || 0) : row.total;
    setDrillDown({
      categoryId: row.id,
      categoryName: row.name,
      code: row.code,
      month,
      label: month ? format(parseISO(month + "-01"), "MMMM yyyy") : "Range Total",
      cellTotal,
    });
  };

  // "Clicking a month's Expenses cell in Month by Month scrolls to/highlights
  // that month's column in the breakdown" — a ref per month column plus a
  // transient highlight flag.
  const monthColRefs = useRef({});
  const [highlightedMonth, setHighlightedMonth] = useState(null);
  const scrollToBreakdownMonth = (m) => {
    setHighlightedMonth(m);
    monthColRefs.current[m]?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    window.setTimeout(() => setHighlightedMonth((cur) => (cur === m ? null : cur)), 2000);
  };

  // Trend chart: one grouped set of bars per month. Worst-case folds each month's
  // uncoded into its expenses and net so the floor is visible across the range.
  const trendChartData = monthlySeries.map(r => ({
    name: r.uncoded > 0 ? `${r.label} ⚠` : r.label,
    Revenue: Math.round(r.revenue),
    Expenses: Math.round(worstCase ? r.expenses + r.uncoded : r.expenses),
    "Net Profit": Math.round(worstCase ? r.floorProfit : r.profit),
  }));

  // Month options for the single-month picker and custom-range bounds.
  const monthOptions = useMemo(
    () => Array.from({ length: 24 }, (_, i) => format(subMonths(new Date(), i), "yyyy-MM")),
    [],
  );

  const marginColor = (m) => m === "—" ? "text-muted-foreground" : (parseFloat(m) >= 0 ? "text-emerald-600" : "text-red-600");
  const marginText = (m) => m === "—" ? "—" : `${m}%`;

  return (
    <div>
      <PageHeader
        title="Profitability Report"
        description="Canonical coded P&L — invoice revenue + coded other income vs coded expenses, per facility, per LLC, and over time"
      />

      {/* Methodology label — this report mixes accrual revenue with cash-basis spend. */}
      <Alert className="mb-4 border-slate-300 bg-slate-50">
        <Info className="h-4 w-4" />
        <AlertTitle className="text-sm">How these numbers are built</AlertTitle>
        <AlertDescription className="text-xs text-muted-foreground">
          Revenue is <strong>billed</strong> (invoices, bucketed by the service period they cover — accrual basis).
          Expenses are <strong>coded bank spend</strong> (bank debits that have been categorized, by the date they cleared — cash basis).
          The two bases don't match, so treat "Net Profit" as an indicator, not a closed-books figure —
          and read the data-completeness signal before trusting any margin.
        </AlertDescription>
      </Alert>

      {/* Controls — three choices only: the PERIOD (single month or a range), the
          SCOPE (facility vs LLC breakdown), and the entity FILTER (one LLC or all).
          A single month renders the detailed view; any range renders the trend. */}
      <div className="flex gap-3 mb-6 flex-wrap items-center">
        <Select value={periodMode} onValueChange={setPeriodMode}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="month">Single month</SelectItem>
            <SelectItem value="last3">Last 3 months</SelectItem>
            <SelectItem value="last6">Last 6 months</SelectItem>
            <SelectItem value="last12">Last 12 months</SelectItem>
            <SelectItem value="ytd">Year to date</SelectItem>
            <SelectItem value="custom">Custom range…</SelectItem>
          </SelectContent>
        </Select>

        {periodMode === "month" && (
          <Select value={anchorMonth} onValueChange={setAnchorMonth}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              {monthOptions.map(m => (
                <SelectItem key={m} value={m}>{format(parseISO(m + "-01"), "MMM yyyy")}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {periodMode === "custom" && (
          <div className="flex items-center gap-2">
            <Select value={customStart} onValueChange={setCustomStart}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>
                {monthOptions.map(m => <SelectItem key={m} value={m}>{format(parseISO(m + "-01"), "MMM yyyy")}</SelectItem>)}
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">to</span>
            <Select value={customEnd} onValueChange={setCustomEnd}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>
                {monthOptions.map(m => <SelectItem key={m} value={m}>{format(parseISO(m + "-01"), "MMM yyyy")}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}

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
            {sortLlcsByLabel(llcs.filter(l => l.llc_id))
              .map(l => (
                <SelectItem key={l.id} value={l.llc_id}>{llcShortName(l)}</SelectItem>
              ))}
          </SelectContent>
        </Select>

        {/* Before-consulting toggle — OFF by default. Excludes category 560
            (Consulting Fees) — discretionary payments sized to available cash,
            not a cost of running the home — from expenses everywhere on this
            page. Never silent: a banner below states the excluded amount. */}
        <label className="flex items-center gap-2 ml-auto cursor-pointer select-none rounded-md border px-3 py-1.5 bg-card">
          <Switch checked={beforeConsulting} onCheckedChange={setBeforeConsulting} aria-label="Before consulting" />
          <span className="text-xs font-medium">
            Before consulting
            <span className="block text-[10px] text-muted-foreground font-normal">exclude consulting fees (cat. 560)</span>
          </span>
        </label>

        {/* Worst-case floor toggle — OFF by default, display-only. */}
        <label className="flex items-center gap-2 cursor-pointer select-none rounded-md border px-3 py-1.5 bg-card">
          <Switch checked={worstCase} onCheckedChange={setWorstCase} aria-label="Worst-case floor" />
          <span className="text-xs font-medium">
            Worst-case floor
            <span className="block text-[10px] text-muted-foreground font-normal">count uncoded debits as expense</span>
          </span>
        </label>
      </div>

      {/* Never-silent banner — whenever the toggle is ON, state exactly what is
          excluded and how much, for the scope/period currently shown. */}
      {beforeConsulting && (isSingleMonth ? consultingExpenseMonth > 0 : rangeConsultingExpense > 0) && (
        <Alert className="mb-4 border-amber-300 bg-amber-50">
          <Info className="h-4 w-4 !text-amber-600" />
          <AlertTitle className="text-amber-800 text-sm">Before consulting is ON</AlertTitle>
          <AlertDescription className="text-amber-700 text-xs">
            {isSingleMonth
              ? <>Excluding {fmt(consultingExpenseMonth)} of consulting fees paid in {monthLabel}.</>
              : <>Excluding {fmt(rangeConsultingExpense)} of consulting fees paid across {rangeLabel} — see the "Consulting Excluded" column below for the per-month amount.</>}
            {(isSingleMonth ? consultingIncomeMonth : rangeConsultingIncome) > 0 && (
              <> Also excluding {fmt(isSingleMonth ? consultingIncomeMonth : rangeConsultingIncome)} of consulting income coded on the receiving side (cat. 670), so consolidated profit isn't double-counted.</>
            )}
          </AlertDescription>
        </Alert>
      )}

      {isSingleMonth ? (
        /* ══════════════════ SINGLE-MONTH DETAIL VIEW ══════════════════ */
        <>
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
                  <strong>{monthLabel}:</strong> {fmt(scopedUncodedPeriod)} of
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

          {/* Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mb-6">
            {[
              { label: "Invoice Revenue", value: fmt(totalRevenue), color: "text-emerald-600", icon: TrendingUp },
              { label: "Other Income", value: fmt(totalOtherIncome), color: "text-emerald-600", icon: TrendingUp },
              {
                label: worstCase ? "Expenses (Floor)" : "Total Expenses",
                value: fmt(worstCase ? totalExpenses + scopedUncodedPeriod : totalExpenses),
                color: "text-red-600", icon: TrendingDown,
                sub: worstCase
                  ? `${fmt(totalExpenses)} coded + ${fmt(scopedUncodedPeriod)} uncoded (this month)`
                  : (beforeConsulting && consultingExpenseMonth > 0 ? `excl. ${fmt(consultingExpenseMonth)} consulting` : null),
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
                value: marginText(worstCase ? floorMargin : margin),
                color: marginColor(worstCase ? floorMargin : margin),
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
                      const noBankData = (txCountPeriod[r.code] || 0) === 0;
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
                            {noBankData ? (
                              <Badge className="bg-slate-100 text-slate-600 border-0 text-xs">No bank data</Badge>
                            ) : flaggedPeriodRow ? (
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
              <CardHeader><CardTitle className="text-base">Revenue vs Expenses — {monthLabel}</CardTitle></CardHeader>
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
                {view === "facility" ? "Per Facility" : "Per LLC"} — {monthLabel}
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
                      // No imported bank data for this LLC this month means $0 coded
                      // expense is an absence of data, not a fully-coded $0 — margin
                      // must read "—", never a real (often 100%) percentage. LLC view
                      // only — bank_transaction.llc_id can't be attributed per facility.
                      const rowNoBankData = view === "llc" && (txCountPeriod[r.llc_id] || 0) === 0;
                      const rowMargin = rowNoBankData ? "—" : marginPct(r.profit, rowIncome);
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
                            {marginText(rowMargin)}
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
                        <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">{marginText(margin)}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      ) : (
        /* ══════════════════ MULTI-MONTH TREND VIEW ══════════════════ */
        <>
          {/* Range trust banner — the single most important guard here. An uncoded
              month understates expenses, so it LOOKS like a great month. Total the
              uncoded across the range and name the months affected, so a dip that is
              really a coding gap can never be mistaken for a real dip. */}
          {flaggedMonths.length > 0 ? (
            <Alert className="mb-6 border-red-300 bg-red-50">
              <ShieldAlert className="h-4 w-4 !text-red-600" />
              <AlertTitle className="text-red-800">Some months in this range aren't fully coded</AlertTitle>
              <AlertDescription className="text-red-700 text-sm">
                <span className="block">
                  {fmt(rangeUncoded)} of bank spend across {flaggedMonths.length} {flaggedMonths.length === 1 ? "month" : "months"} is
                  not yet coded. Those months <strong>understate expenses and overstate profit</strong> — a high net there may just be
                  missing coding, not a good month. They are marked ⚠ in the chart and flagged in the table below.
                </span>
                <span className="block mt-2 font-medium">
                  {flaggedMonths.map(r => `${format(parseISO(r.month + "-01"), "MMM yyyy")} (${fmt(r.uncoded)})`).join(" · ")}
                </span>
                <span className="block mt-1 text-xs">Code these in Expense Coding, or turn on the worst-case floor to see the downside.</span>
              </AlertDescription>
            </Alert>
          ) : noBankDataMonths.length > 0 ? (
            <Alert className="mb-6 border-slate-300 bg-slate-50">
              <AlertTriangle className="h-4 w-4 !text-slate-600" />
              <AlertTitle className="text-slate-800">Some months in this range have no imported bank data</AlertTitle>
              <AlertDescription className="text-slate-700 text-sm">
                <span className="block">
                  {noBankDataMonths.length} {noBankDataMonths.length === 1 ? "month has" : "months have"} no bank transactions imported at all for
                  {selectedLlcId === "all" ? " the scoped LLC(s)" : " this LLC"}. A month with no bank data is <strong>not</strong> the same as a
                  fully coded month — expenses and margin show "—" rather than $0 / 100%.
                </span>
                <span className="block mt-2 font-medium">
                  {noBankDataMonths.map(r => format(parseISO(r.month + "-01"), "MMM yyyy")).join(" · ")}
                </span>
              </AlertDescription>
            </Alert>
          ) : (
            <Alert className="mb-6 border-emerald-300 bg-emerald-50">
              <ShieldCheck className="h-4 w-4 !text-emerald-600" />
              <AlertTitle className="text-emerald-800">Every month in this range is fully coded</AlertTitle>
              <AlertDescription className="text-emerald-700 text-sm">
                No uncoded bank spend in the selected range, so the trend below is not distorted by missing coding.
              </AlertDescription>
            </Alert>
          )}

          {/* Range summary cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mb-6">
            {[
              {
                label: "Invoice Revenue",
                value: fmt(rangeRevenue),
                color: "text-emerald-600", icon: TrendingUp,
                sub: noBankDataRevenue > 0
                  ? `${rangeLabel} · incl. ${fmt(noBankDataRevenue)} from no-bank-data months, excluded from margin`
                  : rangeLabel,
              },
              {
                label: worstCase ? "Expenses (Floor)" : "Total Expenses",
                value: fmt(worstCase ? rangeExpenses + rangeUncoded : rangeExpenses),
                color: "text-red-600", icon: TrendingDown,
                sub: worstCase
                  ? `${fmt(rangeExpenses)} coded + ${fmt(rangeUncoded)} uncoded`
                  : (beforeConsulting && rangeConsultingExpense > 0 ? `excl. ${fmt(rangeConsultingExpense)} consulting` : `${months.length} months`),
              },
              {
                label: worstCase ? "Net Profit (Floor)" : "Net Profit",
                value: fmt(worstCase ? rangeFloorProfit : rangeProfit),
                color: (worstCase ? rangeFloorProfit : rangeProfit) >= 0 ? "text-emerald-600" : "text-red-600",
                icon: DollarSign,
                sub: bankDataRangeLabel
                  ? `for ${bankDataRangeLabel} (months with bank data)${worstCase ? " — worst case" : ""}`
                  : (worstCase ? "worst case — range uncoded as expense" : null),
              },
              {
                label: worstCase ? "Margin (Floor)" : "Profit Margin",
                value: marginText(rangeMargin),
                color: marginColor(rangeMargin),
                icon: BarChart3,
                sub: bankDataRangeLabel ? `${bankDataRangeLabel} only` : null,
              },
              {
                label: "Uncoded (range)",
                value: fmt(rangeUncoded),
                color: rangeUncoded > 0 ? "text-red-600" : "text-emerald-600",
                icon: rangeUncoded > 0 ? ShieldAlert : ShieldCheck,
                sub: rangeUncoded > 0 ? `${flaggedMonths.length} ${flaggedMonths.length === 1 ? "month" : "months"} not trustworthy` : "all months coded",
              },
            ].map(c => (
              <Card key={c.label} className={worstCase && c.label.includes("Floor") ? "border-amber-300 bg-amber-50/40" : ""}>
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

          {/* Trend chart — one grouped set of bars per month: revenue, expenses, net. */}
          <Card className="mb-6">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <LineChartIcon className="w-4 h-4" />
                Monthly Trend — {rangeLabel}
                {selectedLlcId !== "all" && <span className="text-xs font-normal text-muted-foreground">· {llcs.find(l => l.llc_id === selectedLlcId)?.name || selectedLlcId}</span>}
              </CardTitle>
              <p className="text-xs text-muted-foreground">Revenue by service period vs coded expenses by month{worstCase ? " (worst-case floor — uncoded counted as expense)" : ""}. Months marked ⚠ have uncoded spend and understate expenses.</p>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={340}>
                <BarChart data={trendChartData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="name" angle={-30} textAnchor="end" height={60} tick={{ fontSize: 11 }} />
                  <YAxis tickFormatter={v => `$${(v / 1000).toFixed(0)}k`} />
                  <Tooltip formatter={v => `$${v.toLocaleString()}`} />
                  <Legend />
                  <Bar dataKey="Revenue" fill="#10b981" />
                  <Bar dataKey="Expenses" fill="#ef4444" />
                  <Bar dataKey="Net Profit" fill="#3b82f6" />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* Month-by-month table — the detail beneath the trend. The uncoded column
              and trust flag sit in the SAME row as the P&L, so a month that looks bad
              (or good) because of missing coding is obvious at a glance. */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <BarChart3 className="w-4 h-4" />
                Month by Month — {rangeLabel}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/30">
                      <th className="text-left py-2.5 px-4 font-semibold text-muted-foreground">Month</th>
                      <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Revenue</th>
                      <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">{worstCase ? "Expenses (Floor)" : "Expenses"}</th>
                      <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">{worstCase ? "Net (Floor)" : "Net Profit"}</th>
                      <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Margin</th>
                      <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Uncoded</th>
                      {beforeConsulting && <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Consulting Excluded</th>}
                      <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground">Trust</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlySeries.map(r => {
                      const shownExpenses = worstCase ? r.expenses + r.uncoded : r.expenses;
                      const shownProfit = worstCase ? r.floorProfit : r.profit;
                      const noBankData = !r.hasBankData;
                      const rowMargin = noBankData ? "—" : marginPct(shownProfit, r.income);
                      const flagged = r.uncoded > 0;
                      return (
                        <tr key={r.month} className={`border-b ${flagged ? "bg-red-50/40" : ""}`}>
                          <td className="py-2.5 px-4 font-medium text-foreground">{format(parseISO(r.month + "-01"), "MMM yyyy")}</td>
                          <td className="text-right py-2.5 px-4 text-emerald-700 font-medium">{fmt(r.revenue)}</td>
                          <td className="text-right py-2.5 px-4 text-red-600 font-medium">
                            {noBankData ? "—" : (
                              <button
                                type="button"
                                onClick={() => scrollToBreakdownMonth(r.month)}
                                className="hover:underline decoration-dotted"
                                title="Jump to this month in the expense breakdown"
                              >
                                {fmt(shownExpenses)}
                              </button>
                            )}
                          </td>
                          <td className="text-right py-2.5 px-4">{noBankData ? <span className="text-muted-foreground text-xs">—</span> : <ProfitBadge profit={shownProfit} />}</td>
                          <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">{marginText(rowMargin)}</td>
                          <td className={`text-right py-2.5 px-4 ${flagged ? "text-red-700 font-medium" : "text-muted-foreground"}`}>{fmt(r.uncoded)}</td>
                          {beforeConsulting && (
                            <td className="text-right py-2.5 px-4 text-amber-700" title={r.consultingIncome > 0 ? `${fmt(r.consultingIncome)} consulting income also excluded (cat. 670)` : undefined}>
                              {fmt(r.consultingExpense)}
                            </td>
                          )}
                          <td className="text-right py-2.5 px-4">
                            {noBankData ? (
                              <Badge className="bg-slate-100 text-slate-600 border-0 text-xs">No bank data</Badge>
                            ) : flagged ? (
                              <Badge className="bg-red-100 text-red-700 border-0 text-xs"><ShieldAlert className="w-3 h-3 mr-1" />Not trustworthy</Badge>
                            ) : (
                              <Badge className="bg-emerald-100 text-emerald-700 border-0 text-xs"><ShieldCheck className="w-3 h-3 mr-1" />Fully coded</Badge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {monthlySeries.length === 0 && (
                      <tr><td colSpan={beforeConsulting ? 8 : 7} className="py-8 text-center text-muted-foreground text-sm">No data for this range</td></tr>
                    )}
                  </tbody>
                  {monthlySeries.length > 0 && (
                    <tfoot>
                      <tr className="border-t-2 bg-muted/30 font-semibold">
                        <td className="py-2.5 px-4">Total</td>
                        <td className="text-right py-2.5 px-4 text-emerald-700">{fmt(rangeRevenue)}</td>
                        <td className="text-right py-2.5 px-4 text-red-600">{fmt(worstCase ? rangeExpenses + rangeUncoded : rangeExpenses)}</td>
                        <td className="text-right py-2.5 px-4"><ProfitBadge profit={worstCase ? rangeFloorProfit : rangeProfit} /></td>
                        <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">{marginText(rangeMargin)}</td>
                        <td className={`text-right py-2.5 px-4 ${rangeUncoded > 0 ? "text-red-700" : "text-muted-foreground"}`}>{fmt(rangeUncoded)}</td>
                        {beforeConsulting && <td className="text-right py-2.5 px-4 text-amber-700">{fmt(rangeConsultingExpense)}</td>}
                        <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">
                          {flaggedMonths.length > 0 ? `${flaggedMonths.length} flagged` : "all coded"}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      {/* ══════════════════ EXPENSE BREAKDOWN ══════════════════
          Category rows (sorted by range total, descending) x one column per
          month + Range Total + % of total expenses. Respects the same date
          range, By LLC / By Facility... scope (LLC filter — the category totals
          are LLC-scoped the same way everything else on this page is), the
          Before-consulting toggle, and the Worst-case floor is reflected via the
          Uncoded row. Built entirely from data already loaded on this page. */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <BarChart3 className="w-4 h-4" />
            Expense Breakdown — {isSingleMonth ? monthLabel : rangeLabel}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            Click any dollar cell to see the transactions behind it. Category rows
            {expenseBreakdown.some(r => r.isUncoded) ? ", including Uncoded," : ""} sum exactly to the Expenses figure above.
          </p>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/30">
                  <th className="sticky left-0 z-10 bg-muted/30 text-left py-2.5 px-4 font-semibold text-muted-foreground min-w-[180px]">Category</th>
                  {months.map(m => (
                    <th
                      key={m}
                      ref={(el) => { monthColRefs.current[m] = el; }}
                      className={`text-right py-2.5 px-4 font-semibold text-muted-foreground whitespace-nowrap transition-colors ${highlightedMonth === m ? "bg-amber-100" : ""}`}
                    >
                      {format(parseISO(m + "-01"), "MMM yyyy")}
                    </th>
                  ))}
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground whitespace-nowrap">Range Total</th>
                  <th className="text-right py-2.5 px-4 font-semibold text-muted-foreground whitespace-nowrap">% of Total</th>
                </tr>
              </thead>
              <tbody>
                {expenseBreakdown.map(row => (
                  <tr key={row.id} className={`border-b hover:bg-muted/10 ${row.isUncoded ? "bg-red-50/40" : ""}`}>
                    <td className="sticky left-0 z-10 bg-card text-left py-2.5 px-4 font-medium text-foreground whitespace-nowrap">
                      {row.isUncoded ? (
                        <span className="text-red-700 flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{row.name}</span>
                      ) : (
                        <>{row.code} — {row.name}</>
                      )}
                    </td>
                    {months.map(m => {
                      const noBankData = monthHasBankDataMap[m] === false;
                      const amt = row.byMonth[m] || 0;
                      return (
                        <td
                          key={m}
                          className={`text-right py-2.5 px-4 whitespace-nowrap transition-colors ${highlightedMonth === m ? "bg-amber-50" : ""} ${row.isUncoded ? "text-red-700" : "text-foreground"}`}
                        >
                          {noBankData ? (
                            <span className="text-muted-foreground">—</span>
                          ) : amt === 0 ? (
                            <span className="text-muted-foreground">{fmt(0)}</span>
                          ) : (
                            <button type="button" className="hover:underline decoration-dotted" onClick={() => openDrillDown(row, m)}>
                              {fmt(amt)}
                            </button>
                          )}
                        </td>
                      );
                    })}
                    <td className="text-right py-2.5 px-4 font-semibold whitespace-nowrap">
                      <button type="button" className="hover:underline decoration-dotted" onClick={() => openDrillDown(row, null)}>
                        {fmt(row.total)}
                      </button>
                    </td>
                    <td className="text-right py-2.5 px-4 text-xs text-muted-foreground whitespace-nowrap">{row.pctOfTotal.toFixed(1)}%</td>
                  </tr>
                ))}
                {expenseBreakdown.length === 0 && (
                  <tr><td colSpan={months.length + 3} className="py-8 text-center text-muted-foreground text-sm">No coded expenses for this period</td></tr>
                )}
              </tbody>
              {expenseBreakdown.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 bg-muted/30 font-semibold">
                    <td className="sticky left-0 z-10 bg-muted/30 py-2.5 px-4">Total</td>
                    {months.map(m => (
                      <td key={m} className={`text-right py-2.5 px-4 whitespace-nowrap ${highlightedMonth === m ? "bg-amber-100" : ""}`}>
                        {monthHasBankDataMap[m] === false ? "—" : fmt(expenseBreakdown.reduce((s, r) => s + (r.byMonth[m] || 0), 0))}
                      </td>
                    ))}
                    <td className="text-right py-2.5 px-4 whitespace-nowrap">{fmt(breakdownGrandTotal)}</td>
                    <td className="text-right py-2.5 px-4 text-xs text-muted-foreground">100%</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Drill-down panel — the transactions behind whichever cell was clicked. */}
      {drillDown && (
        <Card className="mt-4 border-blue-300">
          <CardHeader className="pb-2">
            <div className="flex items-start justify-between gap-4">
              <div>
                <CardTitle className="text-base">
                  {drillDown.categoryName} — {drillDown.label}
                </CardTitle>
                <p className="text-xs text-muted-foreground mt-1">
                  {drillDownTransactions.length} {drillDownTransactions.length === 1 ? "transaction" : "transactions"}, totaling {fmt(drillDown.cellTotal)}
                </p>
              </div>
              <button type="button" onClick={() => setDrillDown(null)} className="text-muted-foreground hover:text-foreground" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="text-left py-2 px-4 font-semibold text-muted-foreground">Date</th>
                    <th className="text-left py-2 px-4 font-semibold text-muted-foreground">Payee / Description</th>
                    <th className="text-left py-2 px-4 font-semibold text-muted-foreground">Bank Account</th>
                    <th className="text-right py-2 px-4 font-semibold text-muted-foreground">Amount</th>
                    <th className="text-right py-2 px-4 font-semibold text-muted-foreground">Link</th>
                  </tr>
                </thead>
                <tbody>
                  {drillDownTransactions.map(t => (
                    <tr key={t.transactionId} className="border-b">
                      <td className="py-2 px-4">{safeFormat(t.date, "MMM d, yyyy")}</td>
                      <td className="py-2 px-4">{t.description}</td>
                      <td className="py-2 px-4 text-muted-foreground">{t.bankAccountId ? t.bankAccountId.slice(0, 8) : "—"}</td>
                      <td className="text-right py-2 px-4 font-medium">{fmt(t.amount)}</td>
                      <td className="text-right py-2 px-4">
                        <Link
                          to={`/coded-transactions?highlight=${t.transactionId}${t.date ? `&month=${String(t.date).slice(0, 7)}` : ""}`}
                          className="inline-flex items-center gap-1 text-blue-600 hover:underline text-xs"
                        >
                          View <ExternalLink className="w-3 h-3" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                  {drillDownTransactions.length === 0 && (
                    <tr><td colSpan={5} className="py-6 text-center text-muted-foreground text-sm">No transactions found</td></tr>
                  )}
                </tbody>
                {drillDownTransactions.length > 0 && (
                  <tfoot>
                    <tr className="border-t-2 bg-muted/30 font-semibold">
                      <td colSpan={3} className="py-2 px-4">Total</td>
                      <td className="text-right py-2 px-4">{fmt(drillDownTransactions.reduce((s, t) => s + t.amount, 0))}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
