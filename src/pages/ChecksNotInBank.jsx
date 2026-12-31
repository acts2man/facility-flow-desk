import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SearchX, Download, Camera } from "lucide-react";
import { exportCSV, exportXLSX } from "@/lib/reportExporters";
import { fetchChecksNotInBank } from "@/lib/checksNotInBankApi";
import {
  STATUSES, statusLabel, statusTone, defaultRange, visibleRows, summarize, EXPORT_HEADERS, exportRow,
} from "@/lib/checksNotInBank";

// ── Checks Not in Bank ───────────────────────────────────────────────────────
// Read-only. Lists posted check payments (not cash-not-deposited) that are not tied to a bank line, and says for
// each one whether a same-amount deposit exists, whether it shares a deposit with another check, landed in another
// company, looks electronic or entered twice, is newer than the bank data, or was not found at all.
// Every rule lives in public.checks_not_in_bank_report() (migration 20270103040000); this page only shows it.
// Nothing here writes a payment, invoice or bank match.
// ACCESS: the route sits beside /deposit-matching in permissions.js; the database function also refuses anyone who
// cannot read bank data (can_use_billing_money_tables()).

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy") : "—"; } catch { return d || "—"; } };
const TONE = {
  red: "bg-red-100 text-red-800 border-red-200",
  amber: "bg-amber-100 text-amber-800 border-amber-200",
  gray: "bg-gray-100 text-gray-700 border-gray-200",
  green: "bg-emerald-100 text-emerald-800 border-emerald-200",
};

function explain(err) {
  if (!err) return "";
  if (err.code === "42501") return "You do not have access to bank data, so this report is not available for your role.";
  if (err.code === "22023") return err.message || "Check the dates.";
  if (err.code === "PGRST202" || /could not find the function/i.test(err.message || "")) {
    return "This report is not set up in the database yet. Try again in a few minutes.";
  }
  return "The report could not be loaded. Try again.";
}

export default function ChecksNotInBank() {
  const init = defaultRange();
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [llc, setLlc] = useState("all");
  const [status, setStatus] = useState("all");
  const [includeMatches, setIncludeMatches] = useState(false);

  const reportQ = useQuery({
    queryKey: ["checks-not-in-bank", from, to, llc, includeMatches],
    queryFn: () => fetchChecksNotInBank({ from, to, llcId: llc === "all" ? null : llc, includeMatches }),
    enabled: Boolean(from && to),
    staleTime: 60000,
    retry: false,
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "checks-not-in-bank"],
    queryFn: () => base44.entities.LLC.list("name", 500),
    staleTime: 300000,
  });
  const llcName = useMemo(() => {
    const m = {};
    for (const l of llcs) if (l.llc_id) m[l.llc_id] = l.name || l.llc_id;
    return (id) => (id ? (m[id] || id) : "No company");
  }, [llcs]);
  const llcOptions = useMemo(
    () => llcs.filter((l) => l.llc_id).slice().sort((a, b) => String(a.name).localeCompare(String(b.name))),
    [llcs],
  );

  const all = reportQ.data || [];
  const summary = useMemo(() => summarize(all), [all]);
  const rows = useMemo(() => visibleRows(all, { includeMatches, status }), [all, includeMatches, status]);
  const feedThrough = useMemo(() => {
    const m = new Map();
    for (const r of all) if (r.llc_id && r.bank_data_through) m.set(r.llc_id, r.bank_data_through);
    return Array.from(m.entries()).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  }, [all]);

  const doExport = (kind) => {
    const args = {
      filename: `checks-not-in-bank-${from}-to-${to}`,
      headers: EXPORT_HEADERS,
      rows: rows.map((r) => exportRow(r, llcName)),
    };
    if (kind === "xlsx") exportXLSX(args); else exportCSV(args);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <SearchX className="w-6 h-6 text-rose-600" /> Checks Not in Bank
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Check payments posted in the CRM that are not tied to a bank deposit (cash-not-deposited checks are left out).
            Each row says why. This page changes nothing.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="gap-2" disabled={rows.length === 0} onClick={() => doExport("csv")}>
            <Download className="w-4 h-4" /> CSV
          </Button>
          <Button className="gap-2" disabled={rows.length === 0} onClick={() => doExport("xlsx")}>
            <Download className="w-4 h-4" /> Excel
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="p-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Check date from</label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Check date to</label>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Company</label>
              <Select value={llc} onValueChange={setLlc}>
                <SelectTrigger><SelectValue placeholder="All companies" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All companies</SelectItem>
                  {llcOptions.map((l) => <SelectItem key={l.llc_id} value={l.llc_id}>{l.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Group</label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger><SelectValue placeholder="All groups" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All groups</SelectItem>
                  {STATUSES.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm text-gray-600">
            <input type="checkbox" checked={includeMatches} onChange={(e) => setIncludeMatches(e.target.checked)} />
            Also list checks with a same-amount deposit (likely deposited, just not tied)
          </label>
        </CardContent>
      </Card>

      {reportQ.isError && (
        <Card><CardContent className="p-4 text-sm text-red-700">{explain(reportQ.error)}</CardContent></Card>
      )}

      {summary.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {summary.map((s) => (
            <button key={s.key} type="button" onClick={() => { setStatus(status === s.key ? "all" : s.key); if (s.key === "amount_match") setIncludeMatches(true); }}
              className={`text-left rounded-lg border p-3 ${TONE[s.tone]} ${status === s.key ? "ring-2 ring-offset-1 ring-gray-400" : ""}`}>
              <p className="text-xs font-medium">{s.label}</p>
              <p className="text-lg font-bold">{s.count} · {fmt(s.total)}</p>
            </button>
          ))}
        </div>
      )}

      {feedThrough.length > 0 && (
        <p className="text-xs text-gray-500">
          Bank data through: {feedThrough.map(([id, d]) => `${llcName(id)} ${fmtDate(d)}`).join(" · ")}
        </p>
      )}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Group</TableHead>
                <TableHead>Check date</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Check #</TableHead>
                <TableHead>Resident(s)</TableHead>
                <TableHead>Home / company</TableHead>
                <TableHead>Why</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reportQ.isLoading && (
                <TableRow><TableCell colSpan={7} className="text-center text-gray-500 py-8">Loading…</TableCell></TableRow>
              )}
              {!reportQ.isLoading && !reportQ.isError && rows.length === 0 && (
                <TableRow><TableCell colSpan={7} className="text-center text-gray-500 py-8">No checks in this group for these dates.</TableCell></TableRow>
              )}
              {rows.map((r) => (
                <TableRow key={(r.payment_ids || []).join("-") || `${r.check_number}-${r.check_date}`}>
                  <TableCell><Badge variant="outline" className={TONE[statusTone(r.status)]}>{statusLabel(r.status)}</Badge></TableCell>
                  <TableCell className="whitespace-nowrap">{fmtDate(r.check_date)}</TableCell>
                  <TableCell className="text-right font-medium">{fmt(r.amount)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {r.check_number || "—"}
                    {r.has_photo && <Camera className="inline w-3.5 h-3.5 ml-1 text-gray-400" aria-label="Photo on file" />}
                  </TableCell>
                  <TableCell>{r.resident_names || "—"}{r.payment_count > 1 ? <span className="text-xs text-gray-400"> ({r.payment_count} rows)</span> : null}</TableCell>
                  <TableCell className="text-sm">{r.home_name || "—"}<div className="text-xs text-gray-400">{llcName(r.llc_id)}</div></TableCell>
                  <TableCell className="text-sm text-gray-700 min-w-[260px]">
                    {r.reason}
                    {Number(r.pni_amount) > 0 && <div className="text-xs text-gray-500">Includes {fmt(r.pni_amount)} to personal funds.</div>}
                    {r.bank_transaction_id && r.bank_date && (
                      <div className="text-xs text-gray-500">Deposit: {fmtDate(r.bank_date)} · {llcName(r.bank_llc_id)}{r.bank_description ? ` · ${r.bank_description}` : ""}</div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
