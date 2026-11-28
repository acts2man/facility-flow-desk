import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { llcShortName, llcLegalName } from "@/lib/llcLabel";
import { format, parseISO, startOfYear } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ArrowLeftRight, Download, Search } from "lucide-react";
import { exportCSV } from "@/lib/reportExporters";
import { buildUserNameByEmail } from "@/lib/userDisplay";
import { isCashOnly, hasNoInvoice, settlementLabel } from "@/lib/intercompanyTransferSettlement";

// ── Intercompany Transfer Report ─────────────────────────────────────────────
// Read-only operational / audit view of cross-LLC cash movement. Transfers are
// invisible to P&L by construction; this report answers "what did misdirected
// payments cost us in moved money." No writes anywhere.

const STATUSES = ["pending", "in_transit", "confirmed", "canceled"];
const DEFAULT_STATUSES = ["pending", "in_transit", "confirmed"]; // all EXCEPT canceled

const STATUS_LABEL = {
  pending: "Pending",
  in_transit: "In Transit",
  confirmed: "Confirmed",
  canceled: "Canceled",
};
const STATUS_BADGE = {
  pending: "bg-amber-100 text-amber-700",
  in_transit: "bg-blue-100 text-blue-700",
  confirmed: "bg-emerald-100 text-emerald-700",
  canceled: "bg-slate-200 text-slate-600",
};

// Sentinel filter value for transfers with a null reason_id.
const UNCATEGORIZED = "__uncategorized__";

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy") : "—"; } catch { return d || "—"; } };
const dateOnly = (ts) => (ts ? String(ts).slice(0, 10) : ""); // ISO timestamp or date → yyyy-MM-dd

export default function IntercompanyTransfersReport() {
  const yearStart = format(startOfYear(new Date()), "yyyy-MM-dd");
  const today = format(new Date(), "yyyy-MM-dd");

  const [dateFrom, setDateFrom] = useState(yearStart);
  const [dateTo, setDateTo] = useState(today);
  const [dateBasis, setDateBasis] = useState("created"); // "created" | "confirmed"
  const [fromLlc, setFromLlc] = useState("all");
  const [toLlc, setToLlc] = useState("all");
  const [statuses, setStatuses] = useState(DEFAULT_STATUSES);
  const [reasonSearch, setReasonSearch] = useState("");
  const [reasonCategory, setReasonCategory] = useState("all"); // "all" | reason.id | UNCATEGORIZED

  // Small data volume — fetch once, filter client-side.
  const { data: transfers = [], isLoading } = useQuery({
    queryKey: ["intercompany-transfers", "report"],
    queryFn: () => listAll("IntercompanyTransfer", "-created_at"),
    staleTime: 30000,
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "all"],
    queryFn: () => base44.entities.LLC.list("name", 500),
    staleTime: 60000,
  });
  // Structured reason categories — for reason_id → label resolution, the
  // category filter, and the Subtotals-by-Reason breakdown.
  const { data: reasons = [] } = useQuery({
    queryKey: ["intercompany-reasons"],
    queryFn: () => base44.entities.IntercompanyReason.list("sort_order", 200),
    staleTime: 60000,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "ict-report-names"],
    queryFn: () => listAll("Resident", "last_name"),
    staleTime: 60000,
  });
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "ict-report"],
    queryFn: () => listAll("AccountingInvoice", "-date"),
    staleTime: 60000,
  });
  // Bank accounts — resolve a transfer's stored account id → last-4 for the
  // From/To columns and the CSV export. Fetch ALL rows (not just active) so an
  // account since deactivated still resolves on a historical transfer. Batched
  // lookup map below, never per-row queries.
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", "all"],
    queryFn: () => base44.entities.BankAccount.list("account_name", 500),
    staleTime: 60000,
  });
  // User (backed by user_profile) — to resolve created_by_email → display name.
  // Bare list() with no sort: user_profile does not support the "-created_date"
  // ordering (that sorted variant is defensively .catch()'d in
  // RecipientAutocomplete), and if the query rejects every created-by cell falls
  // back to the raw email. Matches SecurityDashboard / AppManagerDashboard.
  const { data: users = [] } = useQuery({
    queryKey: ["users", "ict-report"],
    queryFn: () => base44.entities.User.list(),
    staleTime: 60000,
  });

  // Batched lookups (id/code → display), not per-row queries.
  // On-screen: the operating (DBA) name staff recognise.
  const llcName = useMemo(() => {
    const m = {};
    for (const l of llcs) m[l.llc_id] = llcShortName(l);
    return (code) => m[code] || code || "—";
  }, [llcs]);
  // CSV export: the LEGAL entity name — this is a cross-LLC cash-movement record
  // an auditor reads, so it must never carry the DBA alone.
  const llcLegal = useMemo(() => {
    const m = {};
    for (const l of llcs) m[l.llc_id] = llcLegalName(l);
    return (code) => m[code] || code || "—";
  }, [llcs]);
  const residentName = useMemo(() => {
    const m = {};
    for (const r of residents) m[r.id] = `${r.first_name || ""} ${r.last_name || ""}`.trim() || r.id;
    return (id) => m[id] || "—";
  }, [residents]);
  const invoiceNumber = useMemo(() => {
    const m = {};
    // AccountingInvoice's invoice-number column is `number` (text).
    for (const inv of invoices) m[inv.id] = inv.number || "";
    return (id) => (id ? (m[id] || "—") : "—");
  }, [invoices]);
  // Resolve created_by_email → display name (shared helper; see userDisplay.js).
  const createdByName = useMemo(() => buildUserNameByEmail(users), [users]);
  // id → last_four (text; populated on every bank_account row).
  const bankLast4 = useMemo(() => {
    const m = {};
    for (const a of bankAccounts) m[a.id] = a.last_four || "";
    return (id) => (id ? (m[id] || "") : "");
  }, [bankAccounts]);
  // LLC name, with " (…last4)" appended when the transfer carries a bank account
  // id (legacy null ids render the LLC name alone).
  const llcWithAccount = (llcCode, bankAccountId) => {
    const name = llcName(llcCode);
    const l4 = bankLast4(bankAccountId);
    return l4 ? `${name} (…${l4})` : name;
  };
  // Resolve reason_id → category label. Null reason_id renders as "Uncategorized".
  const reasonLabel = useMemo(() => {
    const m = {};
    for (const r of reasons) m[r.id] = r.label || r.id;
    return (id) => (id ? (m[id] || "Uncategorized") : "Uncategorized");
  }, [reasons]);
  // Reason-category options for the filter — all rows, sorted by sort_order.
  const reasonOptions = useMemo(
    () => [...reasons].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)),
    [reasons]
  );

  // LLC codes actually present on transfers, plus any known LLCs, for the selects.
  const llcOptions = useMemo(() => {
    const codes = new Set();
    for (const t of transfers) {
      if (t.from_llc_id) codes.add(t.from_llc_id);
      if (t.to_llc_id) codes.add(t.to_llc_id);
    }
    for (const l of llcs) if (l.llc_id) codes.add(l.llc_id);
    return Array.from(codes).sort((a, b) => llcName(a).localeCompare(llcName(b)));
  }, [transfers, llcs, llcName]);

  const toggleStatus = (s) => {
    setStatuses(prev => prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s]);
  };

  const filtered = useMemo(() => {
    const needle = reasonSearch.trim().toLowerCase();
    return transfers
      .filter(t => {
        // Date basis
        const basisTs = dateBasis === "confirmed" ? t.confirmed_at : t.created_at;
        if (dateBasis === "confirmed" && !t.confirmed_at) return false; // exclude null confirmed
        const d = dateOnly(basisTs);
        if (dateFrom && d && d < dateFrom) return false;
        if (dateTo && d && d > dateTo) return false;
        if (!d) return false;
        // LLC filters (from_llc_id / to_llc_id store the LLC.llc_id code)
        if (fromLlc !== "all" && t.from_llc_id !== fromLlc) return false;
        if (toLlc !== "all" && t.to_llc_id !== toLlc) return false;
        // Status
        if (!statuses.includes(t.status)) return false;
        // Reason category (structured). Uncategorized == null reason_id.
        if (reasonCategory !== "all") {
          if (reasonCategory === UNCATEGORIZED) {
            if (t.reason_id) return false;
          } else if (t.reason_id !== reasonCategory) {
            return false;
          }
        }
        // Reason / reference substring (searches the free-text details + reference)
        if (needle) {
          const hay = `${t.reason || ""} ${t.reference || ""}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      })
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  }, [transfers, dateBasis, dateFrom, dateTo, fromLlc, toLlc, statuses, reasonSearch, reasonCategory]);

  // ── Totals ──────────────────────────────────────────────────────────────────
  const totalAmount = useMemo(() => filtered.reduce((s, t) => s + Number(t.amount || 0), 0), [filtered]);

  const statusSubtotals = useMemo(() => {
    const acc = {};
    for (const s of STATUSES) acc[s] = { count: 0, amount: 0 };
    for (const t of filtered) {
      if (!acc[t.status]) acc[t.status] = { count: 0, amount: 0 };
      acc[t.status].count += 1;
      acc[t.status].amount += Number(t.amount || 0);
    }
    return acc;
  }, [filtered]);

  // Show pending/in_transit/confirmed always; canceled only when included by the filter.
  const visibleSubtotalStatuses = useMemo(
    () => STATUSES.filter(s => s !== "canceled" || statuses.includes("canceled")),
    [statuses]
  );

  const pairBreakdown = useMemo(() => {
    const m = {};
    for (const t of filtered) {
      const key = `${t.from_llc_id || ""}→${t.to_llc_id || ""}`;
      if (!m[key]) m[key] = { from: t.from_llc_id, to: t.to_llc_id, count: 0, amount: 0 };
      m[key].count += 1;
      m[key].amount += Number(t.amount || 0);
    }
    return Object.values(m).sort((a, b) => b.amount - a.amount);
  }, [filtered]);

  // Subtotals by reason category (mirrors pairBreakdown). Null reason_id rolls
  // up into a single "Uncategorized" row, sorted by total desc.
  const reasonBreakdown = useMemo(() => {
    const m = {};
    for (const t of filtered) {
      const key = t.reason_id || UNCATEGORIZED;
      if (!m[key]) {
        m[key] = { key, label: t.reason_id ? reasonLabel(t.reason_id) : "Uncategorized", count: 0, amount: 0 };
      }
      m[key].count += 1;
      m[key].amount += Number(t.amount || 0);
    }
    return Object.values(m).sort((a, b) => b.amount - a.amount);
  }, [filtered, reasonLabel]);

  const handleExport = () => {
    exportCSV({
      filename: `intercompany-transfers-${today}`,
      headers: [
        "Created", "From LLC", "From Account (last 4)", "To LLC", "To Account (last 4)", "Resident",
        "Invoice #", "Settlement", "Amount", "Status",
        "Transfer Started", "Confirmed", "Expected By", "Reference", "Reason Category", "Reason", "Created By",
      ],
      rows: filtered.map(t => [
        fmtDate(t.created_at),
        llcLegal(t.from_llc_id),
        bankLast4(t.from_bank_account_id),
        llcLegal(t.to_llc_id),
        bankLast4(t.to_bank_account_id),
        residentName(t.resident_id),
        hasNoInvoice(t) ? "No invoice" : invoiceNumber(t.invoice_id),
        settlementLabel(t),
        Number(t.amount || 0).toFixed(2),
        STATUS_LABEL[t.status] || t.status || "",
        fmtDate(t.transfer_started_date),
        fmtDate(t.confirmed_at),
        fmtDate(t.expected_by),
        t.reference || "",
        reasonLabel(t.reason_id),
        t.reason || "",
        createdByName(t.created_by_email),
      ]),
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <ArrowLeftRight className="w-6 h-6 text-indigo-600" /> Intercompany Transfer Report
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Audit view of cross-LLC cash movement. Transfers are invisible to P&amp;L — this shows what misdirected payments cost in moved money.
          </p>
        </div>
        <Button onClick={handleExport} className="gap-2" disabled={filtered.length === 0}>
          <Download className="w-4 h-4" /> Export CSV
        </Button>
      </div>

      {/* ── Filters ──────────────────────────────────────────────────────────── */}
      <Card>
        <CardContent className="p-4 space-y-4">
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
              <label className="text-xs font-medium text-gray-500 mb-1 block">Date basis</label>
              <div className="flex gap-1">
                {[["created", "Created"], ["confirmed", "Confirmed"]].map(([val, label]) => (
                  <Button
                    key={val}
                    type="button"
                    variant="outline"
                    onClick={() => setDateBasis(val)}
                    className={`flex-1 text-sm ${dateBasis === val ? "bg-indigo-50 border-indigo-300 text-indigo-700" : ""}`}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Reason / reference</label>
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={reasonSearch}
                  onChange={e => setReasonSearch(e.target.value)}
                  placeholder="Search reason or reference…"
                  className="pl-8"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Reason category</label>
              <Select value={reasonCategory} onValueChange={setReasonCategory}>
                <SelectTrigger><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All categories</SelectItem>
                  {reasonOptions.map(r => (
                    <SelectItem key={r.id} value={r.id}>{r.label}{r.active ? "" : " (inactive)"}</SelectItem>
                  ))}
                  <SelectItem value={UNCATEGORIZED}>Uncategorized</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">From LLC</label>
              <Select value={fromLlc} onValueChange={setFromLlc}>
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
              <label className="text-xs font-medium text-gray-500 mb-1 block">To LLC</label>
              <Select value={toLlc} onValueChange={setToLlc}>
                <SelectTrigger><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All LLCs</SelectItem>
                  {llcOptions.map(code => (
                    <SelectItem key={code} value={code}>{llcName(code)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="lg:col-span-2">
              <label className="text-xs font-medium text-gray-500 mb-1 block">Status</label>
              <div className="flex flex-wrap gap-2 pt-1">
                {STATUSES.map(s => {
                  const on = statuses.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => toggleStatus(s)}
                      className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                        on ? `${STATUS_BADGE[s]} border-transparent` : "bg-white text-gray-400 border-gray-200 hover:border-gray-300"
                      }`}
                    >
                      {STATUS_LABEL[s]}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── Summary chips ────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-gray-900">{filtered.length}</p>
            <p className="text-sm text-gray-500 mt-1">Transfers</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-3xl font-bold text-indigo-600">{fmt(totalAmount)}</p>
            <p className="text-sm text-gray-500 mt-1">Total moved</p>
          </CardContent>
        </Card>
        {visibleSubtotalStatuses.map(s => (
          <Card key={s}>
            <CardContent className="p-5">
              <p className="text-3xl font-bold text-gray-900">{fmt(statusSubtotals[s]?.amount || 0)}</p>
              <p className="text-sm text-gray-500 mt-1">
                {STATUS_LABEL[s]} <span className="text-gray-400">({statusSubtotals[s]?.count || 0})</span>
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* ── From → To pair breakdown ─────────────────────────────────────────── */}
      <Card>
        <CardHeader><CardTitle className="text-base">From → To breakdown</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>From LLC</TableHead>
                <TableHead>To LLC</TableHead>
                <TableHead className="text-right">Count</TableHead>
                <TableHead className="text-right">Total amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pairBreakdown.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="text-center py-8 text-gray-400">No transfers match the filters</TableCell></TableRow>
              ) : pairBreakdown.map(p => (
                <TableRow key={`${p.from}→${p.to}`}>
                  <TableCell className="font-medium">{llcName(p.from)}</TableCell>
                  <TableCell className="font-medium">{llcName(p.to)}</TableCell>
                  <TableCell className="text-right">{p.count}</TableCell>
                  <TableCell className="text-right font-semibold">{fmt(p.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* ── Subtotals by Reason ──────────────────────────────────────────────── */}
      <Card>
        <CardHeader><CardTitle className="text-base">Subtotals by Reason</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reason category</TableHead>
                <TableHead className="text-right">Count</TableHead>
                <TableHead className="text-right">Total amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reasonBreakdown.length === 0 ? (
                <TableRow><TableCell colSpan={3} className="text-center py-8 text-gray-400">No transfers match the filters</TableCell></TableRow>
              ) : reasonBreakdown.map(r => (
                <TableRow key={r.key}>
                  <TableCell className="font-medium">{r.label}</TableCell>
                  <TableCell className="text-right">{r.count}</TableCell>
                  <TableCell className="text-right font-semibold">{fmt(r.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* ── Results table ────────────────────────────────────────────────────── */}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">Created</TableHead>
                <TableHead>From LLC</TableHead>
                <TableHead>To LLC</TableHead>
                <TableHead>Resident</TableHead>
                <TableHead>Invoice #</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="whitespace-nowrap">Transfer started</TableHead>
                <TableHead className="whitespace-nowrap">Confirmed</TableHead>
                <TableHead className="whitespace-nowrap">Expected by</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Reason category</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Created by</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={14} className="text-center py-12 text-gray-400">Loading…</TableCell></TableRow>
              ) : filtered.length === 0 ? (
                <TableRow><TableCell colSpan={14} className="text-center py-12 text-gray-400">No transfers match the filters</TableCell></TableRow>
              ) : (
                <TooltipProvider>
                  {filtered.map(t => (
                    <TableRow key={t.id}>
                      <TableCell className="font-mono text-xs text-gray-500 whitespace-nowrap">{fmtDate(t.created_at)}</TableCell>
                      <TableCell className="text-sm font-medium">{llcWithAccount(t.from_llc_id, t.from_bank_account_id)}</TableCell>
                      <TableCell className="text-sm font-medium">{llcWithAccount(t.to_llc_id, t.to_bank_account_id)}</TableCell>
                      <TableCell className="text-sm">{residentName(t.resident_id)}</TableCell>
                      <TableCell className="font-mono text-xs">
                        {hasNoInvoice(t) ? (
                          <Badge
                            variant="outline"
                            title={isCashOnly(t) ? "Cash transfer only: no invoice, no payment" : "Legacy transfer with no invoice"}
                            className={`font-sans text-[10px] font-medium ${isCashOnly(t) ? "bg-indigo-50 text-indigo-700 border-indigo-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}
                          >
                            No invoice
                          </Badge>
                        ) : invoiceNumber(t.invoice_id)}
                      </TableCell>
                      <TableCell className="text-right text-sm font-semibold">{fmt(t.amount)}</TableCell>
                      <TableCell>
                        <Badge className={`${STATUS_BADGE[t.status] || "bg-gray-100 text-gray-600"} border-0`}>
                          {STATUS_LABEL[t.status] || t.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{fmtDate(t.transfer_started_date)}</TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{fmtDate(t.confirmed_at)}</TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{fmtDate(t.expected_by)}</TableCell>
                      <TableCell className="text-xs text-gray-500">{t.reference || "—"}</TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{reasonLabel(t.reason_id)}</TableCell>
                      <TableCell className="text-xs text-gray-500 max-w-[220px]">
                        {t.reason ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="block truncate cursor-default">{t.reason}</span>
                            </TooltipTrigger>
                            <TooltipContent className="max-w-xs whitespace-pre-wrap">{t.reason}</TooltipContent>
                          </Tooltip>
                        ) : "—"}
                      </TableCell>
                      <TableCell className="text-xs text-gray-500">{createdByName(t.created_by_email)}</TableCell>
                    </TableRow>
                  ))}
                </TooltipProvider>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
