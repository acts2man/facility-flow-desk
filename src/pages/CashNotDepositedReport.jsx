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
import { cashDispositionLabel, summarizeAllocation } from "@/lib/cashNotDeposited";

// ── Cash Not Deposited per Home ──────────────────────────────────────────────
// Read-only operational report of payments flagged cash_not_deposited=true: a
// resident's check was cashed and the cash kept, so it settled the invoice but
// never hit the bank. These are excluded from deposit matching and tracked here
// for owner-draw vs 1099 disposition. No writes anywhere.
//
// Grouped LLC → Home with per-home and per-LLC subtotals and a grand total.

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy") : "—"; } catch { return d || "—"; } };

const NONE = "__none__";

export default function CashNotDepositedReport() {
  const yearStart = format(startOfYear(new Date()), "yyyy-MM-dd");
  const today = format(new Date(), "yyyy-MM-dd");

  const [dateFrom, setDateFrom] = useState(yearStart);
  const [dateTo, setDateTo] = useState(today);
  const [llcFilter, setLlcFilter] = useState("all");
  const [dispositionFilter, setDispositionFilter] = useState("all"); // all | owner_draw | 1099
  const [recipientFilter, setRecipientFilter] = useState("all");     // allocation recipient_name
  const [payoutClassFilter, setPayoutClassFilter] = useState("all"); // all | A | B

  // Source: cash-not-deposited payments (partial-indexed on the flag). Client
  // side we drop soft-deleted rows (task: is_soft_deleted = false).
  const { data: rawPayments = [], isLoading } = useQuery({
    queryKey: ["cash-not-deposited-payments"],
    queryFn: () => base44.entities.AccountingPayment.filter({ cash_not_deposited: true }, "-payment_date", 5000),
    staleTime: 30000,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "cnd-report"],
    queryFn: () => base44.entities.Resident.list("last_name", 2000),
    staleTime: 60000,
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", "cnd-report"],
    queryFn: () => base44.entities.Facility.list("name", 500),
    staleTime: 60000,
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "cnd-report"],
    queryFn: () => base44.entities.LLC.list("name", 500),
    staleTime: 60000,
  });
  // The recipient split for these payments. Loaded in one shot and indexed by
  // payment_id — never a per-row query. Rows for payments outside the filters
  // are simply never looked up.
  const { data: allocations = [] } = useQuery({
    queryKey: ["cash-not-deposited-allocations"],
    queryFn: () => base44.entities.PaymentAllocation.list("created_at", 10000),
    staleTime: 30000,
  });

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
  // Legal LLC name (this report feeds owner-draw / 1099 disposition — a
  // tax-adjacent context — so use the legal name, not a friendly override).
  // accounting_payment.llc_id may hold either the LLC code or the row id.
  const llcName = useMemo(() => {
    const m = {};
    for (const l of llcs) { if (l.llc_id) m[l.llc_id] = l.name || l.llc_id; m[l.id] = l.name || l.llc_id || l.id; }
    return (id) => (id ? (m[id] || id) : "No LLC");
  }, [llcs]);

  // LLC codes present on the flagged payments, for the filter select.
  const llcOptions = useMemo(() => {
    const codes = new Set();
    for (const p of rawPayments) if (p.llc_id) codes.add(p.llc_id);
    return Array.from(codes).sort((a, b) => llcName(a).localeCompare(llcName(b)));
  }, [rawPayments, llcName]);

  // payment_id -> its allocation rows, sorted for a stable "Allocated to" string.
  const allocByPayment = useMemo(() => {
    const m = new Map();
    for (const a of allocations) {
      if (!m.has(a.payment_id)) m.set(a.payment_id, []);
      m.get(a.payment_id).push(a);
    }
    for (const rows of m.values()) {
      rows.sort((x, y) => String(x.recipient_name).localeCompare(String(y.recipient_name)));
    }
    return m;
  }, [allocations]);

  // Every recipient that actually appears in a split, for the filter select.
  const recipientOptions = useMemo(() => {
    const names = new Set();
    for (const a of allocations) if (a.recipient_name) names.add(a.recipient_name);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [allocations]);

  const filtered = useMemo(() => {
    return (rawPayments || [])
      .filter(p => !p.is_soft_deleted)
      .filter(p => {
        const d = p.payment_date || "";
        if (dateFrom && d && d < dateFrom) return false;
        if (dateTo && d && d > dateTo) return false;
        if (!d) return false;
        if (llcFilter !== "all" && p.llc_id !== llcFilter) return false;
        if (dispositionFilter !== "all" && (p.cash_disposition || "") !== dispositionFilter) return false;
        // Allocation filters match a payment when ANY of its split rows match —
        // "show me every payment Javier is on", not "payments only Javier is on".
        if (recipientFilter !== "all" || payoutClassFilter !== "all") {
          const rows = allocByPayment.get(p.id) || [];
          const hit = rows.some(r =>
            (recipientFilter === "all" || r.recipient_name === recipientFilter) &&
            (payoutClassFilter === "all" || r.payout_class === payoutClassFilter));
          if (!hit) return false;
        }
        return true;
      });
  }, [rawPayments, dateFrom, dateTo, llcFilter, dispositionFilter, recipientFilter, payoutClassFilter, allocByPayment]);

  // Totals + disposition split.
  const grandTotal = useMemo(() => filtered.reduce((s, p) => s + Number(p.amount || 0), 0), [filtered]);
  const ownerDrawTotal = useMemo(
    () => filtered.filter(p => p.cash_disposition === "owner_draw").reduce((s, p) => s + Number(p.amount || 0), 0),
    [filtered]
  );
  const total1099 = useMemo(
    () => filtered.filter(p => p.cash_disposition === "1099").reduce((s, p) => s + Number(p.amount || 0), 0),
    [filtered]
  );

  // Group LLC → Home with running subtotals.
  const groups = useMemo(() => {
    const byLlc = new Map();
    for (const p of filtered) {
      const llcKey = p.llc_id || NONE;
      if (!byLlc.has(llcKey)) byLlc.set(llcKey, { llcId: p.llc_id, homes: new Map(), total: 0, count: 0 });
      const g = byLlc.get(llcKey);
      const facKey = p.facility_id || NONE;
      if (!g.homes.has(facKey)) g.homes.set(facKey, { facilityId: p.facility_id, rows: [], total: 0 });
      const h = g.homes.get(facKey);
      h.rows.push(p);
      h.total += Number(p.amount || 0);
      g.total += Number(p.amount || 0);
      g.count += 1;
    }
    return [...byLlc.values()]
      .map(g => ({
        ...g,
        homes: [...g.homes.values()]
          .map(h => ({ ...h, rows: h.rows.sort((a, b) => String(b.payment_date || "").localeCompare(String(a.payment_date || ""))) }))
          .sort((a, b) => homeLabel(a.facilityId).localeCompare(homeLabel(b.facilityId))),
      }))
      .sort((a, b) => llcName(a.llcId).localeCompare(llcName(b.llcId)));
  }, [filtered, homeLabel, llcName]);

  const handleExport = () => {
    // Flat rows in group order so the CSV mirrors the on-screen grouping.
    const rows = [];
    for (const g of groups) {
      for (const h of g.homes) {
        for (const p of h.rows) {
          rows.push([
            llcName(g.llcId),
            homeLabel(h.facilityId),
            residentName(p.resident_id),
            p.payment_date || "",
            Number(p.amount || 0).toFixed(2),
            p.cash_taken_by || "",
            summarizeAllocation(allocByPayment.get(p.id) || []),
            cashDispositionLabel(p.cash_disposition),
            p.reference_number || "",
            p.notes || "",
          ]);
        }
      }
    }
    exportCSV({
      filename: `cash-not-deposited-${today}`,
      headers: ["LLC", "Home", "Resident", "Payment Date", "Amount", "Cash Taken By", "Allocated To", "Disposition", "Reference / Check #", "Notes"],
      rows,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Wallet className="w-6 h-6 text-rose-600" /> Cash Not Deposited per Home
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Payments cashed &amp; kept — they settled the invoice but never hit the bank. Excluded from deposit matching; tracked here for owner-draw vs 1099 disposition.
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
              <label className="text-xs font-medium text-gray-500 mb-1 block">Disposition</label>
              <Select value={dispositionFilter} onValueChange={setDispositionFilter}>
                <SelectTrigger><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All dispositions</SelectItem>
                  <SelectItem value="owner_draw">Owner Draw</SelectItem>
                  <SelectItem value="1099">1099</SelectItem>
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
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Payout class</label>
              <Select value={payoutClassFilter} onValueChange={setPayoutClassFilter}>
                <SelectTrigger><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All classes</SelectItem>
                  <SelectItem value="A">A — Staff payouts</SelectItem>
                  <SelectItem value="B">B — Cash allocations</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── Summary chips ────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-gray-900">{filtered.length}</p>
            <p className="text-sm text-gray-500 mt-1">Payments</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-rose-600">{fmt(grandTotal)}</p>
            <p className="text-sm text-gray-500 mt-1">Total cash not deposited</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-gray-900">{fmt(ownerDrawTotal)}</p>
            <p className="text-sm text-gray-500 mt-1">Owner Draw</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-gray-900">{fmt(total1099)}</p>
            <p className="text-sm text-gray-500 mt-1">1099</p>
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
                <TableHead className="whitespace-nowrap">Payment Date</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Cash Taken By</TableHead>
                <TableHead>Allocated To</TableHead>
                <TableHead>Disposition</TableHead>
                <TableHead>Reference / Check #</TableHead>
                <TableHead>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={8} className="text-center py-12 text-gray-400">Loading…</TableCell></TableRow>
              ) : groups.length === 0 ? (
                <TableRow><TableCell colSpan={8} className="text-center py-12 text-gray-400">No cash-not-deposited payments match the filters</TableCell></TableRow>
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
                        {h.rows.map(p => (
                          <TableRow key={p.id}>
                            <TableCell className="text-sm pl-8">{residentName(p.resident_id)}</TableCell>
                            <TableCell className="text-sm whitespace-nowrap">{fmtDate(p.payment_date)}</TableCell>
                            <TableCell className="text-right text-sm font-semibold">{fmt(p.amount)}</TableCell>
                            <TableCell className="text-sm">{p.cash_taken_by || "—"}</TableCell>
                            {/* The split — custody (left) and allocation (here)
                                are different questions and read differently. */}
                            <TableCell className="text-xs">
                              {(() => {
                                const rows = allocByPayment.get(p.id) || [];
                                if (rows.length === 0) return <span className="text-gray-400">—</span>;
                                const isManual = rows.some(r => r.source === "manual");
                                return (
                                  <span className="flex items-center gap-1.5">
                                    <span className="text-gray-700">{summarizeAllocation(rows)}</span>
                                    {isManual && <Badge className="border-0 bg-amber-100 text-amber-800">Manual</Badge>}
                                  </span>
                                );
                              })()}
                            </TableCell>
                            <TableCell>
                              <Badge className={`border-0 ${p.cash_disposition === "owner_draw" ? "bg-blue-100 text-blue-700" : "bg-emerald-100 text-emerald-700"}`}>
                                {cashDispositionLabel(p.cash_disposition)}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-gray-500">{p.reference_number || "—"}</TableCell>
                            <TableCell className="text-xs text-gray-500 max-w-[280px] truncate" title={p.notes || ""}>{p.notes || "—"}</TableCell>
                          </TableRow>
                        ))}
                        <TableRow className="bg-slate-50/60">
                          <TableCell colSpan={2} className="text-right text-xs font-medium text-slate-500 pl-8">Subtotal — {homeLabel(h.facilityId)}</TableCell>
                          <TableCell className="text-right text-sm font-semibold">{fmt(h.total)}</TableCell>
                          <TableCell colSpan={5} />
                        </TableRow>
                      </React.Fragment>
                    ))}
                    <TableRow className="bg-slate-100">
                      <TableCell colSpan={2} className="text-right text-xs font-semibold text-slate-700">Subtotal — {llcName(g.llcId)} ({g.count})</TableCell>
                      <TableCell className="text-right text-sm font-bold">{fmt(g.total)}</TableCell>
                      <TableCell colSpan={5} />
                    </TableRow>
                  </React.Fragment>
                ))
              )}
              {groups.length > 0 && (
                <TableRow className="bg-rose-50">
                  <TableCell colSpan={2} className="text-right text-sm font-bold text-rose-700">Grand total ({filtered.length})</TableCell>
                  <TableCell className="text-right text-sm font-bold text-rose-700">{fmt(grandTotal)}</TableCell>
                  <TableCell colSpan={5} />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
