import { listAll, filterAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO, startOfYear } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Wallet, Download } from "lucide-react";
import { exportCSV } from "@/lib/reportExporters";
import { summarizeAllocation } from "@/lib/cashNotDeposited";
import {
  toReportRows, indexAllocations, filterReportRows, reportTotals,
  CND_CSV_HEADERS, cndCsvRow, sourceLabel,
} from "@/lib/cashNotDepositedReport";
import { useAuth } from "@/lib/AuthContext";
import { canViewCashNotDepositedReport } from "@/lib/permissions";

// ── Cash Not Deposited per Home ──────────────────────────────────────────────
// Read-only operational report of rows flagged cash_not_deposited=true: a
// resident's check was cashed and the cash kept, so it settled the invoice (or
// posted to the resident's PNI balance) but never hit the bank. These are
// excluded from deposit matching and listed here. No writes anywhere.
//
// ACCESS: executive_director / app_manager only (primary functional role) —
// canViewCashNotDepositedReport. Layout shows "Access Denied" to everyone else
// before this page mounts; the page re-checks and fetches nothing without it.
//
// TWO sources, one table — accounting_payment (Payment) and pni_transaction
// (PNI). Both carry the same cash_not_deposited / cash_taken_by columns; the
// Source column says which one a row came from. The legacy cash_disposition
// column is deliberately not shown — the split is "Allocated To".
//
// Row shape, filters, headline totals and CSV columns live in
// src/lib/cashNotDepositedReport.js.
//
// Grouped LLC → Home with per-home and per-LLC subtotals and a grand total.
// NOTE: pni_transaction has no facility_id, so PNI rows group under their LLC in
// the "No home" bucket. Their llc_id is stamped at write time from the
// resident's Assignment → Facility chain (see PniTransactionDialog).

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy") : "—"; } catch { return d || "—"; } };

const NONE = "__none__";

export default function CashNotDepositedReport() {
  const { functionalRole } = useAuth();
  const allowed = canViewCashNotDepositedReport(functionalRole);
  const yearStart = format(startOfYear(new Date()), "yyyy-MM-dd");
  const today = format(new Date(), "yyyy-MM-dd");

  const [dateFrom, setDateFrom] = useState(yearStart);
  const [dateTo, setDateTo] = useState(today);
  const [llcFilter, setLlcFilter] = useState("all");
  const [recipientFilter, setRecipientFilter] = useState("all");     // allocation recipient_name

  // Source: cash-not-deposited payments (partial-indexed on the flag). Client
  // side we drop soft-deleted rows (task: is_soft_deleted = false).
  const { data: rawPayments = [], isLoading } = useQuery({
    queryKey: ["cash-not-deposited-payments"],
    queryFn: () => filterAll("AccountingPayment", { cash_not_deposited: true }, "-payment_date"),
    staleTime: 30000,
    enabled: allowed,
  });
  // Same flag on pni_transaction (partial-indexed the same way). A PNI deposit
  // whose check was cashed and kept belongs in these totals like a payment.
  const { data: rawPni = [], isLoading: isLoadingPni } = useQuery({
    queryKey: ["cash-not-deposited-pni"],
    queryFn: () => filterAll("PniTransaction", { cash_not_deposited: true }, "-transaction_date"),
    staleTime: 30000,
    enabled: allowed,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "cnd-report"],
    queryFn: () => listAll("Resident", "last_name"),
    staleTime: 60000,
    enabled: allowed,
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", "cnd-report"],
    queryFn: () => base44.entities.Facility.list("name", 500),
    staleTime: 60000,
    enabled: allowed,
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "cnd-report"],
    queryFn: () => base44.entities.LLC.list("name", 500),
    staleTime: 60000,
    enabled: allowed,
  });
  // The recipient split for these payments. Loaded in one shot and indexed by
  // payment_id — never a per-row query. Rows for payments outside the filters
  // are simply never looked up.
  const { data: allocations = [] } = useQuery({
    queryKey: ["cash-not-deposited-allocations"],
    queryFn: () => listAll("PaymentAllocation", "created_at"),
    staleTime: 30000,
    enabled: allowed,
  });

  const rows = useMemo(() => toReportRows(rawPayments, rawPni), [rawPayments, rawPni]);

  // Batched id → display lookups (never per-row queries).
  const residentName = useMemo(() => {
    const m = {};
    for (const r of residents) m[r.id] = `${r.first_name || ""} ${r.last_name || ""}`.trim() || r.full_name || r.id;
    return (id) => (id ? (m[id] || "Unknown resident") : "—");
  }, [residents]);
  // Home label keeps the #NN home-number prefix used across the operational UI.
  const homeLabel = useMemo(() => {
    const m = {};
    for (const f of facilities) m[f.id] = f.home_number ? `#${f.home_number} ${f.name}` : f.name;
    return (id) => (id ? (m[id] || "Unknown home") : "No home");
  }, [facilities]);
  // Legal LLC name (this report is a tax-adjacent context, so use the legal
  // name, not a friendly override).
  // accounting_payment.llc_id may hold either the LLC code or the row id.
  const llcName = useMemo(() => {
    const m = {};
    for (const l of llcs) { if (l.llc_id) m[l.llc_id] = l.name || l.llc_id; m[l.id] = l.name || l.llc_id || l.id; }
    return (id) => (id ? (m[id] || id) : "No LLC");
  }, [llcs]);

  // LLC codes present on the flagged rows (both sources), for the filter select.
  const llcOptions = useMemo(() => {
    const codes = new Set();
    for (const r of rows) if (r.llc_id) codes.add(r.llc_id);
    return Array.from(codes).sort((a, b) => llcName(a).localeCompare(llcName(b)));
  }, [rows, llcName]);

  // source row id -> its allocation rows (both sources, one map).
  const allocBySource = useMemo(() => indexAllocations(allocations), [allocations]);

  // Every recipient that actually appears in a split, for the filter select.
  const recipientOptions = useMemo(() => {
    const names = new Set();
    for (const a of allocations) if (a.recipient_name) names.add(a.recipient_name);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [allocations]);

  const filtered = useMemo(
    () => filterReportRows(rows, { dateFrom, dateTo, llcFilter, recipientFilter }, allocBySource),
    [rows, dateFrom, dateTo, llcFilter, recipientFilter, allocBySource],
  );

  // The two headline numbers.
  const { total: grandTotal, pniCount } = useMemo(() => reportTotals(filtered), [filtered]);

  // Group LLC → Home with running subtotals.
  const groups = useMemo(() => {
    const byLlc = new Map();
    for (const r of filtered) {
      const llcKey = r.llc_id || NONE;
      if (!byLlc.has(llcKey)) byLlc.set(llcKey, { llcId: r.llc_id, homes: new Map(), total: 0, count: 0 });
      const g = byLlc.get(llcKey);
      const facKey = r.facility_id || NONE;
      if (!g.homes.has(facKey)) g.homes.set(facKey, { facilityId: r.facility_id, rows: [], total: 0 });
      const h = g.homes.get(facKey);
      h.rows.push(r);
      h.total += Number(r.amount || 0);
      g.total += Number(r.amount || 0);
      g.count += 1;
    }
    return [...byLlc.values()]
      .map(g => ({
        ...g,
        homes: [...g.homes.values()]
          .map(h => ({ ...h, rows: h.rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || ""))) }))
          .sort((a, b) => homeLabel(a.facilityId).localeCompare(homeLabel(b.facilityId))),
      }))
      .sort((a, b) => llcName(a.llcId).localeCompare(llcName(b.llcId)));
  }, [filtered, homeLabel, llcName]);

  const handleExport = () => {
    // Flat rows in group order so the CSV mirrors the on-screen grouping.
    const csvRows = [];
    for (const g of groups) {
      for (const h of g.homes) {
        for (const r of h.rows) {
          csvRows.push(cndCsvRow(r, {
            llc: llcName(g.llcId),
            home: homeLabel(h.facilityId),
            resident: residentName(r.resident_id),
            allocRows: allocBySource.get(r.id) || [],
          }));
        }
      }
    }
    exportCSV({
      filename: `cash-not-deposited-${today}`,
      headers: CND_CSV_HEADERS,
      rows: csvRows,
    });
  };

  // Layout already shows "Access Denied" for this path; this is the second
  // line. Every query above is disabled without access, so nothing is fetched.
  if (!allowed) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Wallet className="w-6 h-6 text-rose-600" /> Cash Not Deposited per Home
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Payments and PNI deposits cashed and kept. They settled the invoice or posted to the resident&apos;s PNI balance but never hit the bank. Excluded from deposit matching.
          </p>
        </div>
        <Button onClick={handleExport} className="gap-2" disabled={filtered.length === 0}>
          <Download className="w-4 h-4" /> Export CSV
        </Button>
      </div>

      {/* ── Filters ──────────────────────────────────────────────────────────── */}
      <Card>
        <CardContent className="p-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">From date</label>
              <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">To date</label>
              <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">LLC</label>
              <Select value={llcFilter} onValueChange={setLlcFilter}>
                <SelectTrigger><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All LLCs</SelectItem>
                  {llcOptions.map(code => (
                    <SelectItem key={code} value={code}>{llcName(code)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Allocated to</label>
              <Select value={recipientFilter} onValueChange={setRecipientFilter}>
                <SelectTrigger><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All recipients</SelectItem>
                  {recipientOptions.map(name => (
                    <SelectItem key={name} value={name}>{name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── Summary chips ────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-4">
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-gray-900">{filtered.length}</p>
            <p className="text-sm text-gray-500 mt-1">
              Entries{pniCount > 0 ? ` (${pniCount} PNI)` : ""}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-rose-600">{fmt(grandTotal)}</p>
            <p className="text-sm text-gray-500 mt-1">Total cash not deposited</p>
          </CardContent>
        </Card>
      </div>

      {/* ── Grouped detail: LLC → Home ───────────────────────────────────────── */}
      <Card>
        <CardHeader><CardTitle className="text-base">Detail by LLC &amp; Home</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Resident</TableHead>
                <TableHead>Source</TableHead>
                <TableHead className="whitespace-nowrap">Date</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Cash Taken By</TableHead>
                <TableHead>Allocated To</TableHead>
                <TableHead>Reference / Check #</TableHead>
                <TableHead>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading || isLoadingPni ? (
                <TableRow><TableCell colSpan={8} className="text-center py-12 text-gray-400">Loading…</TableCell></TableRow>
              ) : groups.length === 0 ? (
                <TableRow><TableCell colSpan={8} className="text-center py-12 text-gray-400">No cash-not-deposited entries match the filters</TableCell></TableRow>
              ) : (
                groups.map(g => (
                  <React.Fragment key={g.llcId || NONE}>
                    <TableRow className="bg-slate-100">
                      <TableCell colSpan={8} className="font-semibold text-slate-800">{llcName(g.llcId)}</TableCell>
                    </TableRow>
                    {g.homes.map(h => (
                      <React.Fragment key={h.facilityId || NONE}>
                        <TableRow className="bg-slate-50">
                          <TableCell colSpan={8} className="text-sm font-medium text-slate-600 pl-6">{homeLabel(h.facilityId)}</TableCell>
                        </TableRow>
                        {h.rows.map(r => (
                          <TableRow key={`${r.source}:${r.id}`}>
                            <TableCell className="text-sm pl-8">{residentName(r.resident_id)}</TableCell>
                            <TableCell>
                              <Badge className={`border-0 ${r.source === "pni" ? "bg-indigo-100 text-indigo-700" : "bg-slate-100 text-slate-700"}`}>
                                {sourceLabel(r.source)}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-sm whitespace-nowrap">{fmtDate(r.date)}</TableCell>
                            <TableCell className="text-right text-sm font-semibold">{fmt(r.amount)}</TableCell>
                            <TableCell className="text-sm">{r.cash_taken_by || "—"}</TableCell>
                            {/* The split — custody (left) and allocation (here)
                                are different questions and read differently.
                                payment_allocation is keyed by payment_id, so a
                                PNI row simply has none. */}
                            <TableCell className="text-xs">
                              {(() => {
                                const allocRows = allocBySource.get(r.id) || [];
                                if (allocRows.length === 0) return <span className="text-gray-400">—</span>;
                                const isManual = allocRows.some(a => a.source === "manual");
                                return (
                                  <span className="flex items-center gap-1.5">
                                    <span className="text-gray-700">{summarizeAllocation(allocRows)}</span>
                                    {isManual && <Badge className="border-0 bg-amber-100 text-amber-800">Manual</Badge>}
                                  </span>
                                );
                              })()}
                            </TableCell>
                            <TableCell className="text-xs text-gray-500">{r.reference_number || "—"}</TableCell>
                            <TableCell className="text-xs text-gray-500 max-w-[280px] truncate" title={r.notes || ""}>{r.notes || "—"}</TableCell>
                          </TableRow>
                        ))}
                        <TableRow className="bg-slate-50/60">
                          <TableCell colSpan={3} className="text-right text-xs font-medium text-slate-500 pl-8">Subtotal — {homeLabel(h.facilityId)}</TableCell>
                          <TableCell className="text-right text-sm font-semibold">{fmt(h.total)}</TableCell>
                          <TableCell colSpan={4} />
                        </TableRow>
                      </React.Fragment>
                    ))}
                    <TableRow className="bg-slate-100">
                      <TableCell colSpan={3} className="text-right text-xs font-semibold text-slate-700">Subtotal — {llcName(g.llcId)} ({g.count})</TableCell>
                      <TableCell className="text-right text-sm font-bold">{fmt(g.total)}</TableCell>
                      <TableCell colSpan={4} />
                    </TableRow>
                  </React.Fragment>
                ))
              )}
              {groups.length > 0 && (
                <TableRow className="bg-rose-50">
                  <TableCell colSpan={3} className="text-right text-sm font-bold text-rose-700">Grand total ({filtered.length})</TableCell>
                  <TableCell className="text-right text-sm font-bold text-rose-700">{fmt(grandTotal)}</TableCell>
                  <TableCell colSpan={4} />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
