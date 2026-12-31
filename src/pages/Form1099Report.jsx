import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FileText, Download, AlertTriangle } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import { exportCSV } from "@/lib/reportExporters";
import { todayLA } from "@/lib/dateLA";

// ── Year-end 1099 report ─────────────────────────────────────────────────────
// One row per (payee, form type) for a calendar year, from get_form_1099_report():
//   • contractor_payment — the 1099 ledger. Always NEC (payments to workers).
//   • check_register (check_type = 'contractor') — only the checks no ledger row
//     already carries: not linked by check_register_id, and not matched by an
//     UNLINKED same-payee / same-day / same-amount ledger row (one ledger row
//     cancels one check). register_suppressed_* report what that rule dropped.
//     Under the vendor's form_1099_type (default NEC, flagged).
// Threshold: $600 through 2025, $2,000 from 2026 (form_1099_threshold()).
// Every number is computed in Postgres at read time. Read-only page — no writes.

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const FORM_GROUPS = [
  { key: "nec", title: "1099-NEC — contractor / placement pay", box: "Box 1" },
  { key: "misc_rent", title: "1099-MISC — rent to landlords", box: "Box 1 (rents)" },
  { key: "none", title: "Not reportable (form type 'none')", box: null },
];

const PAYEE_TYPE_LABEL = {
  "1099_contractor": "1099 Contractor",
  vendor_corporate: "Vendor (Corporate)",
  employee_w2: "Employee (W-2)",
  landlord: "Landlord",
  attorney: "Attorney",
  government: "Government",
  other: "Other",
};

// Doubly gated like /payout-summary: PAYROLL_PATHS keeps the route out of reach
// and PayrollAccessGuard blocks the render. get_form_1099_report() re-checks
// has_finance_access() in Postgres, so a typed URL cannot read the totals either.
export default function Form1099Report() {
  return (
    <PayrollAccessGuard>
      <Form1099ReportContent />
    </PayrollAccessGuard>
  );
}

function Form1099ReportContent() {
  // Calendar year in PACIFIC time — a UTC "today" rolls into next year between
  // 4pm PT on Dec 31 and midnight. January is 1099 season for the PRIOR year,
  // so default to last year through January, this year otherwise.
  const today = todayLA();
  const currentYear = Number(today.slice(0, 4));
  const defaultYear = today.slice(5, 7) === "01" ? currentYear - 1 : currentYear;
  const [year, setYear] = useState(String(defaultYear));
  const [onlyAtThreshold, setOnlyAtThreshold] = useState(false);
  const [onlyMissingW9, setOnlyMissingW9] = useState(false);
  const [search, setSearch] = useState("");

  // The ledger goes back to 2024 (disbursement backfill). Never a hardcoded end.
  const yearOptions = useMemo(() => {
    const ys = [];
    for (let y = currentYear; y >= 2024; y -= 1) ys.push(String(y));
    return ys;
  }, [currentYear]);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["form-1099-report", year],
    queryFn: async () => {
      const { data, error: rpcError } = await supabase.rpc("get_form_1099_report", { p_tax_year: Number(year) });
      if (rpcError) throw rpcError;
      return data || [];
    },
    staleTime: 60000,
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => {
      if (onlyAtThreshold && !r.meets_threshold) return false;
      if (onlyMissingW9 && !r.w9_missing) return false;
      if (q && !String(r.payee_name || "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, onlyAtThreshold, onlyMissingW9, search]);

  const byForm = useMemo(() => {
    const m = { nec: [], misc_rent: [], none: [] };
    for (const r of filtered) (m[r.form_type] || (m[r.form_type] = [])).push(r);
    return m;
  }, [filtered]);

  const threshold = rows[0]?.threshold ?? (Number(year) >= 2026 ? 2000 : 600);

  const stats = useMemo(() => {
    const reportable = rows.filter(r => r.form_type !== "none");
    return {
      payees: reportable.length,
      atThreshold: reportable.filter(r => r.meets_threshold).length,
      missingW9: reportable.filter(r => r.meets_threshold && r.w9_missing).length,
      typeUnset: rows.filter(r => r.form_type_defaulted).length,
      suppressed: rows.reduce((acc, r) => acc + Number(r.register_suppressed_count || 0), 0),
      suppressedTotal: rows.reduce((acc, r) => acc + Number(r.register_suppressed_total || 0), 0),
      total: reportable.reduce((acc, r) => acc + Number(r.total || 0), 0),
    };
  }, [rows]);

  const handleExport = () => {
    exportCSV({
      filename: `form-1099-report-${year}`,
      headers: [
        "Form", "Payee", "Payee Type", "1099 Type (vendor)", "Type Defaulted",
        "Ledger Total", "Register + Bank Total", "Total", "Payments", "Register Rows Suppressed", "Suppressed Total",
        "Threshold", "Meets Threshold",
        "W-9 On File", "W-9 Received", "Tax ID Type", "Tax ID Last 4", "By LLC",
      ],
      rows: filtered.map(r => [
        r.form_type,
        r.payee_name,
        PAYEE_TYPE_LABEL[r.payee_type] || r.payee_type || "",
        r.form_1099_type || "(not set)",
        r.form_type_defaulted ? "yes" : "no",
        Number(r.ledger_total || 0).toFixed(2),
        Number(r.register_total || 0).toFixed(2),
        Number(r.total || 0).toFixed(2),
        String(r.payment_count ?? ""),
        String(r.register_suppressed_count ?? 0),
        Number(r.register_suppressed_total || 0).toFixed(2),
        Number(r.threshold || 0).toFixed(2),
        r.meets_threshold ? "yes" : "no",
        r.has_w9 ? "yes" : "NO",
        r.w9_received_at || "",
        (r.tax_id_type || "").toUpperCase(),
        r.tax_id_last4 || "",
        (Array.isArray(r.by_llc) ? r.by_llc : []).map(x => `${x.llc_id}: ${Number(x.total || 0).toFixed(2)}`).join("; "),
      ]),
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <FileText className="w-6 h-6 text-indigo-600" /> 1099 Report — {year}
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Paid per payee in a calendar year, grouped by form. Reporting floor for {year}: {fmt(threshold)} per payee.
            Totals come from the 1099 ledger plus contractor checks the ledger does not carry; nothing is stored.
          </p>
        </div>
        <Button onClick={handleExport} className="gap-2" disabled={filtered.length === 0}>
          <Download className="w-4 h-4" /> Export CSV
        </Button>
      </div>

      <Card>
        <CardContent className="p-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Tax year</label>
              <Select value={year} onValueChange={setYear}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {yearOptions.map(y => <SelectItem key={y} value={y}>{y}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1 block">Payee</label>
              <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name…" />
            </div>
            <label className="flex items-center gap-2 text-sm pb-2">
              <Checkbox checked={onlyAtThreshold} onCheckedChange={(v) => setOnlyAtThreshold(!!v)} />
              Only at or above {fmt(threshold)}
            </label>
            <label className="flex items-center gap-2 text-sm pb-2">
              <Checkbox checked={onlyMissingW9} onCheckedChange={(v) => setOnlyMissingW9(!!v)} />
              Only missing W-9
            </label>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-gray-900">{stats.payees}</p>
          <p className="text-sm text-gray-500 mt-1">Reportable payees paid</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-indigo-700">{stats.atThreshold}</p>
          <p className="text-sm text-gray-500 mt-1">At or above {fmt(threshold)}</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className={`text-3xl font-bold ${stats.missingW9 > 0 ? "text-rose-600" : "text-gray-900"}`}>{stats.missingW9}</p>
          <p className="text-sm text-gray-500 mt-1">Need a 1099, no W-9</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className={`text-3xl font-bold ${stats.typeUnset > 0 ? "text-amber-600" : "text-gray-900"}`}>{stats.typeUnset}</p>
          <p className="text-sm text-gray-500 mt-1">Checks on an untyped payee</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-gray-900">{fmt(stats.total)}</p>
          <p className="text-sm text-gray-500 mt-1">Reportable paid {year}</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-3xl font-bold text-gray-900">{stats.suppressed}</p>
          <p className="text-sm text-gray-500 mt-1" title="Contractor checks dropped because an unlinked ledger row for the same payee has the same date and amount">
            Duplicate checks dropped{stats.suppressed > 0 ? ` (${fmt(stats.suppressedTotal)})` : ""}
          </p>
        </CardContent></Card>
      </div>

      {error && (
        <Card className="border-rose-200 bg-rose-50">
          <CardContent className="p-4 text-sm text-rose-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> Could not load the report: {error.message}
          </CardContent>
        </Card>
      )}

      {FORM_GROUPS.map(g => (
        <FormGroupTable
          key={g.key}
          group={g}
          rows={byForm[g.key] || []}
          isLoading={isLoading}
          year={year}
        />
      ))}
    </div>
  );
}

function FormGroupTable({ group, rows, isLoading, year }) {
  const groupTotal = rows.reduce((acc, r) => acc + Number(r.total || 0), 0);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center justify-between gap-3">
          <span>{group.title}{group.box ? <span className="text-gray-400 font-normal"> · {group.box}</span> : null}</span>
          <span className="text-sm font-normal text-gray-500">{rows.length} payee{rows.length === 1 ? "" : "s"} · {fmt(groupTotal)}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Payee</TableHead>
              <TableHead>Payee type</TableHead>
              <TableHead className="text-right">Ledger</TableHead>
              <TableHead className="text-right" title="Contractor checks in the check register, plus rent coded to 510 Rent / Lease in Expense Coding (1099-MISC rent)">Register / bank</TableHead>
              <TableHead className="text-right">Total {year}</TableHead>
              <TableHead>By LLC (issuer)</TableHead>
              <TableHead>Threshold</TableHead>
              <TableHead>W-9</TableHead>
              <TableHead>Tax ID</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={9} className="text-center py-10 text-gray-400">Loading…</TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={9} className="text-center py-10 text-gray-400">No payees in this group for {year}</TableCell></TableRow>
            ) : rows.map(r => (
              <TableRow key={`${r.form_type}-${r.vendor_id || r.staff_id || r.payee_name}`}>
                <TableCell className="text-sm">
                  <div className="font-medium">{r.payee_name}</div>
                  {r.form_type_defaulted && (
                    <div className="text-[11px] text-amber-700 flex items-center gap-1 mt-0.5">
                      <AlertTriangle className="w-3 h-3" /> 1099 type not set on vendor — checks counted as NEC
                    </div>
                  )}
                  {!r.vendor_id && (
                    <div className="text-[11px] text-rose-700 mt-0.5">No vendor record — link one on Staff / Vendors</div>
                  )}
                  {Number(r.register_suppressed_count) > 0 && (
                    <div
                      className="text-[11px] text-gray-500 mt-0.5"
                      title="Register checks with the same date and amount as an unlinked ledger row for this payee were counted once, from the ledger."
                    >
                      {r.register_suppressed_count} duplicate check{Number(r.register_suppressed_count) === 1 ? "" : "s"} dropped ({fmt(r.register_suppressed_total)}) — counted once from the ledger
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-xs text-gray-500">{PAYEE_TYPE_LABEL[r.payee_type] || r.payee_type || "—"}</TableCell>
                <TableCell className="text-right text-sm">{fmt(r.ledger_total)}</TableCell>
                <TableCell className="text-right text-sm">{fmt(r.register_total)}</TableCell>
                <TableCell className="text-right text-sm font-semibold">{fmt(r.total)}</TableCell>
                <TableCell className="text-xs text-gray-600">
                  {(Array.isArray(r.by_llc) ? r.by_llc : []).map(x => (
                    <div key={x.llc_id || "none"}>{x.llc_name || x.llc_id || "—"}: {fmt(x.total)}</div>
                  ))}
                </TableCell>
                <TableCell>
                  {r.meets_threshold ? (
                    <Badge className="bg-indigo-600 hover:bg-indigo-600">File</Badge>
                  ) : (
                    <Badge variant="outline" className="text-gray-500">Below {fmt(r.threshold)}</Badge>
                  )}
                </TableCell>
                <TableCell>
                  {r.has_w9 ? (
                    <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">On file</Badge>
                  ) : (
                    <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200">Missing</Badge>
                  )}
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {r.tax_id_last4 ? `${(r.tax_id_type || "").toUpperCase()} •••-${r.tax_id_last4}` : <span className="text-rose-700">none</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
