import { listAll } from "@/lib/paginatedFetch";
import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Receipt, Download } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import { exportCSV } from "@/lib/reportExporters";
import { todayLA } from "@/lib/dateLA";
import { payoutTypeLabel } from "@/lib/cashNotDeposited";

// ── Year-End Payout Summary ─────────────────────────────────────────────────
// One row per recipient for a calendar year, with the two payout classes as
// SEPARATE columns:
//   A — the disbursement ledger (disbursement_entry: regular staff payouts)
//   B — cash allocations (payment_allocation: the split of cash-not-deposited
//       payments, which is how Mark and Javier land in this report at all)
//
// Everything comes from the v_payout_summary view, which already does the union
// and the grouping in Postgres. Read-only page — no writes anywhere.

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Doubly gated, exactly like /payout-preview: PAYROLL_PATHS keeps the route out
// of reach and PayrollAccessGuard blocks the render, so per-person payout totals
// can never leak through a stale nav or a typed URL.
export default function PayoutSummary() {
  return (
    <PayrollAccessGuard>
      <PayoutSummaryContent />
    </PayrollAccessGuard>
  );
}

function PayoutSummaryContent() {
  // Calendar year in PACIFIC time — a UTC "today" rolls into next year between
  // 4pm PT on Dec 31 and midnight, which would silently show an empty year.
  const currentYear = Number(todayLA().slice(0, 4));
  const [year, setYear] = useState(String(currentYear));
  const [typeFilter, setTypeFilter] = useState("all"); // all | owner_draw | 1099
  const [search, setSearch] = useState("");

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["payout-summary"],
    queryFn: () => listAll("VPayoutSummary", "recipient_name"),
    staleTime: 60000,
  });

  // Years actually present, newest first — never a hardcoded range.
  const yearOptions = useMemo(() => {
    const ys = new Set(rows.map(r => String(r.calendar_year)).filter(Boolean));
    ys.add(String(currentYear));
    return Array.from(ys).sort((a, b) => Number(b) - Number(a));
  }, [rows, currentYear]);

  // Collapse the view's (recipient × type × class × year) grain down to one row
  // per recipient for the selected year, with A and B as their own columns.
  const byRecipient = useMemo(() => {
    const q = search.trim().toLowerCase();
    const m = new Map();
    for (const r of rows) {
      if (String(r.calendar_year) !== year) continue;
      if (typeFilter !== "all" && r.payout_type !== typeFilter) continue;
      if (q && !String(r.recipient_name || "").toLowerCase().includes(q)) continue;

      const key = r.recipient_name;
      if (!m.has(key)) {
        m.set(key, { recipient_name: key, types: new Set(), classA: 0, classB: 0, countA: 0, countB: 0 });
      }
      const g = m.get(key);
      g.types.add(r.payout_type);
      if (r.payout_class === "B") {
        g.classB += Number(r.total_amount || 0);
        g.countB += Number(r.payout_count || 0);
      } else {
        g.classA += Number(r.total_amount || 0);
        g.countA += Number(r.payout_count || 0);
      }
    }
    return [...m.values()]
      .map(g => ({ ...g, total: g.classA + g.classB, typeLabel: [...g.types].map(payoutTypeLabel).join(" + ") }))
      .sort((a, b) => b.total - a.total || a.recipient_name.localeCompare(b.recipient_name));
  }, [rows, year, typeFilter, search]);

  const totals = useMemo(() => byRecipient.reduce(
    (acc, g) => ({ a: acc.a + g.classA, b: acc.b + g.classB, total: acc.total + g.total }),
    { a: 0, b: 0, total: 0 },
  ), [byRecipient]);

  const handleExport = () => {
    exportCSV({
      filename: `payout-summary-${year}`,
      headers: ["Recipient", "Payout Type", "Class A — Staff Payouts", "Class B — Cash Allocations", "Total", "Payouts (A)", "Payouts (B)"],
      rows: byRecipient.map(g => [
        g.recipient_name,
        g.typeLabel,
        g.classA.toFixed(2),
        g.classB.toFixed(2),
        g.total.toFixed(2),
        String(g.countA),
        String(g.countB),
      ]),
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Receipt className="w-6 h-6 text-indigo-600" /> Year-End Payout Summary
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Everything paid out in a calendar year, by recipient. Class A is the staff disbursement ledger; Class B is the cash-not-deposited allocation split.
          </p>
        </div>
        <Button onClick={handleExport} className="gap-2" disabled={byRecipient.length === 0}>
          <Download className="w-4 h-4" /> Export CSV
        </Button>
      </div>

      <Card>
        <CardContent className="p-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Calendar year</label>
              <Select value={year} onValueChange={setYear}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {yearOptions.map(y => <SelectItem key={y} value={y}>{y}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Payout type</label>
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  <SelectItem value="owner_draw">Owner Draw</SelectItem>
                  <SelectItem value="1099">1099</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Recipient</label>
              <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name…" />
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-gray-900">{byRecipient.length}</p>
          <p className="text-sm text-gray-500 mt-1">Recipients</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-gray-900">{fmt(totals.a)}</p>
          <p className="text-sm text-gray-500 mt-1">Class A — staff payouts</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-rose-600">{fmt(totals.b)}</p>
          <p className="text-sm text-gray-500 mt-1">Class B — cash allocations</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-indigo-700">{fmt(totals.total)}</p>
          <p className="text-sm text-gray-500 mt-1">Total paid out {year}</p>
        </CardContent></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">By recipient — {year}</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Recipient</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Class A — Staff Payouts</TableHead>
                <TableHead className="text-right">Class B — Cash Allocations</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={5} className="text-center py-12 text-gray-400">Loading…</TableCell></TableRow>
              ) : byRecipient.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="text-center py-12 text-gray-400">No payouts match the filters</TableCell></TableRow>
              ) : (
                <>
                  {byRecipient.map(g => (
                    <TableRow key={g.recipient_name}>
                      <TableCell className="text-sm font-medium">{g.recipient_name}</TableCell>
                      <TableCell className="text-xs text-gray-500">{g.typeLabel}</TableCell>
                      <TableCell className="text-right text-sm">
                        {g.classA ? fmt(g.classA) : <span className="text-gray-300">—</span>}
                      </TableCell>
                      <TableCell className="text-right text-sm">
                        {g.classB ? fmt(g.classB) : <span className="text-gray-300">—</span>}
                      </TableCell>
                      <TableCell className="text-right text-sm font-semibold">{fmt(g.total)}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-slate-100">
                    <TableCell colSpan={2} className="text-right text-xs font-semibold text-slate-700">
                      Total ({byRecipient.length} recipients)
                    </TableCell>
                    <TableCell className="text-right text-sm font-bold">{fmt(totals.a)}</TableCell>
                    <TableCell className="text-right text-sm font-bold">{fmt(totals.b)}</TableCell>
                    <TableCell className="text-right text-sm font-bold">{fmt(totals.total)}</TableCell>
                  </TableRow>
                </>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
