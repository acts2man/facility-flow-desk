import React, { useState, useEffect, useMemo, useCallback } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useToast } from "@/components/ui/use-toast";
import {
  Download, Play, ChevronDown, ChevronRight, AlertTriangle, Inbox, Loader2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import PageHeader from "@/components/PageHeader";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import {
  buildMasterCareExportModel,
  exportMasterCareCSV,
  exportMasterCareXLSX,
  exportMasterCarePDF,
} from "@/lib/mastercareExportModel";

// ── Filter option definitions (label + RPC value) ────────────────────────────
const SOURCE_OPTIONS = [
  { value: "all", label: "All" },
  { value: "legacy", label: "Legacy" },
  { value: "crm", label: "CRM" },
];
const PAYER_OPTIONS = [
  { value: "all", label: "All MasterCare" },
  { value: "recuperative", label: "Recuperative" },
  { value: "long_term", label: "Long-Term" },
];
const VIEW_OPTIONS = [
  { value: "internal", label: "Internal" },
  { value: "mastercare", label: "MasterCare (external)" },
];

const SOURCE_LABELS = Object.fromEntries(SOURCE_OPTIONS.map((o) => [o.value, o.label]));
const PAYER_LABELS = Object.fromEntries(PAYER_OPTIONS.map((o) => [o.value, o.label]));

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);

// Status pill styling — keyed by the human label (shared by internal + masked).
const STATUS_CLASS = {
  "Past Due": "bg-red-100 text-red-800 border-red-200",
  "Due Soon": "bg-amber-100 text-amber-800 border-amber-200",
  "No Due Date": "bg-gray-100 text-gray-600 border-gray-200",
  "Current": "bg-green-100 text-green-800 border-green-200",
};
function StatusPill({ label }) {
  return <Badge variant="outline" className={STATUS_CLASS[label] || ""}>{label}</Badge>;
}

// Segmented control built from plain buttons (matches the app's shadcn button look).
function Segmented({ options, value, onChange, disabled }) {
  return (
    <div className="inline-flex rounded-md border border-input bg-background p-0.5">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          disabled={disabled}
          onClick={() => onChange(opt.value)}
          className={`px-3 py-1.5 text-sm font-medium rounded-sm transition-colors disabled:opacity-50 ${
            value === opt.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

// Internal-view row status (label + tint key). Internal view shows raw entity info.
function rowStatus(r) {
  if (r.is_past_due) return { key: "past_due", label: "Past Due" };
  if (r.is_due_soon) return { key: "due_soon", label: "Due Soon" };
  if (r.has_no_due_date) return { key: "no_due_date", label: "No Due Date" };
  return { key: "current", label: "Current" };
}

// Internal grouping: LLC -> Home -> Resident, preserving incoming order.
function groupRows(rows) {
  const llcs = [];
  const llcIndex = new Map();
  const homeIndex = new Map();
  const resIndex = new Map();

  for (const r of rows) {
    const llcKey = r.llc_id ?? r.llc_name ?? "—";
    let llc = llcIndex.get(llcKey);
    if (!llc) {
      llc = { key: llcKey, llc_name: r.llc_name || "Unknown LLC", homes: [], owing: 0, pastDue: 0 };
      llcIndex.set(llcKey, llc);
      llcs.push(llc);
    }

    const homeKey = `${llcKey}|${r.facility_id ?? r.home_name ?? "—"}`;
    let home = homeIndex.get(homeKey);
    if (!home) {
      home = { key: homeKey, home_name: r.home_name || "Unknown Home", residents: [], owing: 0, pastDue: 0 };
      homeIndex.set(homeKey, home);
      llc.homes.push(home);
    }

    const resKey = `${homeKey}|${r.resident_id ?? r.resident_name ?? "—"}`;
    let res = resIndex.get(resKey);
    if (!res) {
      res = { key: resKey, resident_name: r.resident_name || "Unknown Resident", invoices: [], owing: 0, pastDue: 0 };
      resIndex.set(resKey, res);
      home.residents.push(res);
    }

    const bal = num(r.balance);
    res.invoices.push(r);
    res.owing += bal;
    home.owing += bal;
    llc.owing += bal;
    if (r.is_past_due) {
      res.pastDue += bal;
      home.pastDue += bal;
      llc.pastDue += bal;
    }
  }

  return llcs;
}

const MONTH_TOTAL_KEYS = ["billed_total", "collected_total", "net_total"];

export default function MastercareOutstandingReport() {
  const { toast } = useToast();

  const [source, setSource] = useState("all");
  const [payer, setPayer] = useState("all");
  const [dueSoonDays, setDueSoonDays] = useState(7);
  const [viewMode, setViewMode] = useState("internal");

  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState([]);
  const [ytd, setYtd] = useState(null);
  const [monthly, setMonthly] = useState([]);
  const [hasRun, setHasRun] = useState(false);
  const [collapsed, setCollapsed] = useState({}); // group key -> true when collapsed

  const reportYear = new Date().getFullYear();

  const runReport = useCallback(async () => {
    setLoading(true);
    const dueSoon = Number.isFinite(Number(dueSoonDays)) ? Number(dueSoonDays) : 7;
    try {
      const [outRes, ytdRes, monthlyRes] = await Promise.all([
        supabase.rpc("get_mastercare_outstanding", {
          p_source: source,
          p_payer: payer,
          p_due_soon_days: dueSoon,
        }),
        supabase.rpc("get_mastercare_ytd", { p_source: source, p_payer: payer }),
        supabase.rpc("get_mastercare_monthly", {
          p_year: reportYear,
          p_source: source,
          p_payer: payer,
        }),
      ]);

      if (outRes.error) throw outRes.error;
      if (ytdRes.error) throw ytdRes.error;
      if (monthlyRes.error) throw monthlyRes.error;

      setRows(Array.isArray(outRes.data) ? outRes.data : []);
      // YTD RPC returns a single row (array of one).
      setYtd(Array.isArray(ytdRes.data) ? ytdRes.data[0] || null : ytdRes.data || null);
      setMonthly(Array.isArray(monthlyRes.data) ? monthlyRes.data : []);
      setHasRun(true);
    } catch (err) {
      toast({
        title: "Report failed to load",
        description: err?.message || "One of the MasterCare report queries returned an error.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [source, payer, dueSoonDays, reportYear, toast]);

  // Auto-run on first load and whenever a toggle / window changes.
  useEffect(() => {
    runReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, payer, dueSoonDays]);

  // ── Client-side totals (so headline always matches the table) ──────────────
  const grouped = useMemo(() => groupRows(rows), [rows]);
  const totalOwing = useMemo(() => rows.reduce((s, r) => s + num(r.balance), 0), [rows]);
  const totalPastDue = useMemo(
    () => rows.reduce((s, r) => s + (r.is_past_due ? num(r.balance) : 0), 0),
    [rows]
  );

  const monthlyTotals = useMemo(() => {
    const t = { billed_total: 0, collected_total: 0, net_total: 0 };
    for (const m of monthly) for (const k of MONTH_TOTAL_KEYS) t[k] += num(m[k]);
    return t;
  }, [monthly]);

  // Masked MasterCare model — drives BOTH the external preview and every export,
  // so masking (no LLC/owner name, no home number, home-grouped) can't be bypassed.
  const exportModel = useMemo(
    () =>
      buildMasterCareExportModel(rows, ytd, monthly, {
        sourceLabel: SOURCE_LABELS[source],
        payerLabel: PAYER_LABELS[payer],
        dueSoonDays: Number(dueSoonDays) || 7,
      }),
    [rows, ytd, monthly, source, payer, dueSoonDays]
  );

  const toggleGroup = (key) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));

  const runExport = (fn, label) => {
    try {
      fn(exportModel);
    } catch (err) {
      toast({
        title: "Export failed",
        description: err?.message || `Could not generate the ${label} file.`,
        variant: "destructive",
      });
    }
  };

  const showEmpty = hasRun && !loading && rows.length === 0;
  const isExternal = viewMode === "mastercare";

  // Shared invoice-table header (Invoice Date … Status). Used by both views.
  const InvoiceTableHead = (
    <TableHeader>
      <TableRow>
        <TableHead className="w-[110px]">Invoice Date</TableHead>
        <TableHead>Invoice #</TableHead>
        <TableHead>Memo</TableHead>
        <TableHead className="text-right">Total</TableHead>
        <TableHead className="text-right">Paid</TableHead>
        <TableHead className="text-right">Balance</TableHead>
        <TableHead className="w-[110px]">Due Date</TableHead>
        <TableHead className="text-right">Days Past Due</TableHead>
        <TableHead>Status</TableHead>
      </TableRow>
    </TableHeader>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="MasterCare Outstanding Report"
        description="Open MasterCare invoices with YTD billed-vs-collected pacing. Downloads always use the masked MasterCare (external) version."
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="gap-2" disabled={loading || rows.length === 0}>
              <Download className="w-4 h-4" /> Download
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => runExport(exportMasterCareCSV, "CSV")}>CSV</DropdownMenuItem>
            <DropdownMenuItem onClick={() => runExport(exportMasterCareXLSX, "Excel")}>Excel (.xlsx)</DropdownMenuItem>
            <DropdownMenuItem onClick={() => runExport(exportMasterCarePDF, "PDF")}>PDF</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>

      {/* Controls */}
      <Card>
        <CardContent className="p-4 flex flex-wrap items-end gap-6">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">View</Label>
            <Segmented options={VIEW_OPTIONS} value={viewMode} onChange={setViewMode} disabled={loading} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Source</Label>
            <Segmented options={SOURCE_OPTIONS} value={source} onChange={setSource} disabled={loading} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Payer</Label>
            <Segmented options={PAYER_OPTIONS} value={payer} onChange={setPayer} disabled={loading} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground" htmlFor="due-soon">Due-soon window (days)</Label>
            <Input
              id="due-soon"
              type="number"
              min={0}
              value={dueSoonDays}
              onChange={(e) => setDueSoonDays(e.target.value === "" ? "" : Number(e.target.value))}
              onBlur={(e) => { if (e.target.value === "") setDueSoonDays(7); }}
              className="w-28"
              disabled={loading}
            />
          </div>
          <Button onClick={runReport} className="gap-2" disabled={loading}>
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            Run Report
          </Button>
        </CardContent>
      </Card>

      {isExternal && (
        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            <b>MasterCare (external) preview.</b> LLC/owner names and home numbers are removed and invoices are grouped
            by home. This is exactly what every download (CSV, Excel, PDF) will contain.
          </span>
        </div>
      )}

      {/* KPI strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {[
          { label: "Total Owing", value: formatCurrency(totalOwing), color: "text-gray-900" },
          { label: "Total Past Due", value: formatCurrency(totalPastDue), color: "text-red-600" },
          { label: "YTD Billed", value: formatCurrency(num(ytd?.ytd_billed_total)), color: "text-gray-900" },
          { label: "YTD Collected", value: formatCurrency(num(ytd?.ytd_collected_total)), color: "text-gray-900" },
          { label: "YTD Net", value: formatCurrency(num(ytd?.ytd_net)), color: num(ytd?.ytd_net) < 0 ? "text-amber-600" : "text-gray-900" },
        ].map((kpi) => (
          <Card key={kpi.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{kpi.label}</p>
              <p className={`text-2xl font-bold mt-1 ${kpi.color}`}>{kpi.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Detail */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Outstanding Detail
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {isExternal ? "MasterCare (external) · " : "Internal · "}{SOURCE_LABELS[source]} · {PAYER_LABELS[payer]}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground gap-2">
              <Loader2 className="w-5 h-5 animate-spin" /> Loading report…
            </div>
          ) : showEmpty ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
              <Inbox className="w-10 h-10 mb-3 opacity-40" />
              <p className="font-medium text-foreground">No outstanding invoices</p>
              <p className="text-sm mt-1">No open MasterCare invoices match this filter combination.</p>
            </div>
          ) : isExternal ? (
            /* ── MasterCare (external) — masked, grouped by HOME only ────────── */
            <div className="space-y-4">
              {exportModel.homes.map((home) => {
                const isCollapsed = !!collapsed[home.key];
                return (
                  <div key={home.key} className="border rounded-lg overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleGroup(home.key)}
                      className="w-full flex items-center justify-between px-4 py-2.5 bg-muted/60 hover:bg-muted text-left"
                    >
                      <span className="flex items-center gap-2 font-semibold text-foreground">
                        {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        {home.home_name}
                      </span>
                      <span className="flex items-center gap-4 text-sm">
                        <span className="text-muted-foreground">
                          Owing <span className="font-semibold text-foreground">{formatCurrency(home.owing)}</span>
                        </span>
                        <span className="text-muted-foreground">
                          Past Due <span className="font-semibold text-red-600">{formatCurrency(home.pastDue)}</span>
                        </span>
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="divide-y">
                        {home.residents.map((res) => (
                          <div key={res.key} className="px-2 py-2">
                            <p className="px-2 pb-1 text-sm font-medium text-foreground">{res.resident_name}</p>
                            <Table>
                              {InvoiceTableHead}
                              <TableBody>
                                {res.invoices.map((inv, i) => {
                                  const rowCls =
                                    inv.status === "Past Due" ? "bg-red-50"
                                      : inv.status === "Due Soon" ? "bg-amber-50" : "";
                                  return (
                                    <TableRow key={`${inv.invoice_number}-${i}`} className={rowCls}>
                                      <TableCell>{safeFormat(inv.invoice_date)}</TableCell>
                                      <TableCell className="font-mono text-xs">{inv.invoice_number}</TableCell>
                                      <TableCell className="max-w-[260px] truncate" title={inv.memo}>{inv.memo}</TableCell>
                                      <TableCell className="text-right">{formatCurrency(inv.total)}</TableCell>
                                      <TableCell className="text-right">{formatCurrency(inv.paid)}</TableCell>
                                      <TableCell className="text-right font-medium">{formatCurrency(inv.balance)}</TableCell>
                                      <TableCell>{inv.due_date ? safeFormat(inv.due_date) : "—"}</TableCell>
                                      <TableCell className="text-right">{inv.days_past_due === "" ? "—" : inv.days_past_due}</TableCell>
                                      <TableCell><StatusPill label={inv.status} /></TableCell>
                                    </TableRow>
                                  );
                                })}
                                <TableRow className="bg-muted/20">
                                  <TableCell colSpan={5} className="font-medium text-right">
                                    Total owing — {res.resident_name}:
                                  </TableCell>
                                  <TableCell className="text-right font-semibold">{formatCurrency(res.owing)}</TableCell>
                                  <TableCell colSpan={3} />
                                </TableRow>
                              </TableBody>
                            </Table>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {exportModel.homes.length > 0 && (
                <div className="flex items-center justify-end gap-8 px-4 py-3 border-t-2 border-foreground/20 bg-muted/40 rounded-b">
                  <span className="text-sm font-bold">
                    Total Owing (all homes): <span className="text-foreground">{formatCurrency(exportModel.totalOwing)}</span>
                  </span>
                  <span className="text-sm font-bold">
                    Total Past Due (all homes): <span className="text-red-600">{formatCurrency(exportModel.totalPastDue)}</span>
                  </span>
                </div>
              )}
            </div>
          ) : (
            /* ── Internal — full view: LLC -> Home -> Resident ──────────────── */
            <div className="space-y-4">
              {grouped.map((llc) => {
                const isCollapsed = !!collapsed[llc.key];
                return (
                  <div key={llc.key} className="border rounded-lg overflow-hidden">
                    {/* LLC header */}
                    <button
                      type="button"
                      onClick={() => toggleGroup(llc.key)}
                      className="w-full flex items-center justify-between px-4 py-2.5 bg-muted/60 hover:bg-muted text-left"
                    >
                      <span className="flex items-center gap-2 font-semibold text-foreground">
                        {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        {llc.llc_name}
                      </span>
                      <span className="flex items-center gap-4 text-sm">
                        <span className="text-muted-foreground">
                          Owing <span className="font-semibold text-foreground">{formatCurrency(llc.owing)}</span>
                        </span>
                        <span className="text-muted-foreground">
                          Past Due <span className="font-semibold text-red-600">{formatCurrency(llc.pastDue)}</span>
                        </span>
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="divide-y">
                        {llc.homes.map((home) => (
                          <div key={home.key}>
                            {/* Home subheader */}
                            <div className="flex items-center justify-between px-4 py-2 bg-muted/30">
                              <span className="font-medium text-sm text-foreground">{home.home_name}</span>
                              <span className="text-sm text-muted-foreground">
                                Subtotal <span className="font-semibold text-foreground">{formatCurrency(home.owing)}</span>
                              </span>
                            </div>

                            {home.residents.map((res) => (
                              <div key={res.key} className="px-2 py-2">
                                <Table>
                                  {InvoiceTableHead}
                                  <TableBody>
                                    {res.invoices.map((r) => {
                                      const s = rowStatus(r);
                                      const rowCls =
                                        s.key === "past_due"
                                          ? "bg-red-50"
                                          : s.key === "due_soon"
                                          ? "bg-amber-50"
                                          : "";
                                      return (
                                        <TableRow key={r.invoice_id} className={rowCls}>
                                          <TableCell>{safeFormat(r.invoice_date)}</TableCell>
                                          <TableCell className="font-mono text-xs">{r.invoice_number}</TableCell>
                                          <TableCell className="max-w-[260px] truncate" title={r.memo || ""}>{r.memo}</TableCell>
                                          <TableCell className="text-right">{formatCurrency(num(r.total))}</TableCell>
                                          <TableCell className="text-right">{formatCurrency(num(r.amount_paid))}</TableCell>
                                          <TableCell className="text-right font-medium">{formatCurrency(num(r.balance))}</TableCell>
                                          <TableCell>{r.due_date ? safeFormat(r.due_date) : "—"}</TableCell>
                                          <TableCell className="text-right">{r.is_past_due ? r.days_past_due : "—"}</TableCell>
                                          <TableCell><StatusPill label={s.label} /></TableCell>
                                        </TableRow>
                                      );
                                    })}
                                    <TableRow className="bg-muted/20">
                                      <TableCell colSpan={5} className="font-medium text-right">
                                        Total owing — {res.resident_name}:
                                      </TableCell>
                                      <TableCell className="text-right font-semibold">{formatCurrency(res.owing)}</TableCell>
                                      <TableCell colSpan={3} />
                                    </TableRow>
                                  </TableBody>
                                </Table>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Grand totals */}
              {grouped.length > 0 && (
                <div className="flex items-center justify-end gap-8 px-4 py-3 border-t-2 border-foreground/20 bg-muted/40 rounded-b">
                  <span className="text-sm font-bold">
                    Total Owing (all LLCs): <span className="text-foreground">{formatCurrency(totalOwing)}</span>
                  </span>
                  <span className="text-sm font-bold">
                    Total Past Due (all LLCs): <span className="text-red-600">{formatCurrency(totalPastDue)}</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Monthly billed vs collected */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Monthly Billed vs Collected — {reportYear}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
              <Loader2 className="w-5 h-5 animate-spin" /> Loading…
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Month</TableHead>
                    <TableHead className="text-right">Billed</TableHead>
                    <TableHead className="text-right">Collected</TableHead>
                    <TableHead className="text-right">Net</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {monthly.map((m) => (
                    <TableRow key={m.month_num}>
                      <TableCell>{m.month_label}</TableCell>
                      <TableCell className="text-right">{formatCurrency(num(m.billed_total))}</TableCell>
                      <TableCell className="text-right">{formatCurrency(num(m.collected_total))}</TableCell>
                      <TableCell className={`text-right ${num(m.net_total) < 0 ? "text-amber-600 font-medium" : ""}`}>
                        {formatCurrency(num(m.net_total))}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-muted/40 font-semibold">
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right">{formatCurrency(monthlyTotals.billed_total)}</TableCell>
                    <TableCell className="text-right">{formatCurrency(monthlyTotals.collected_total)}</TableCell>
                    <TableCell className={`text-right ${monthlyTotals.net_total < 0 ? "text-amber-600" : ""}`}>
                      {formatCurrency(monthlyTotals.net_total)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              <p className="text-xs text-muted-foreground mt-3 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                Net = billed minus collected for that month. A negative month means more was collected than billed
                (catching up on prior periods). This is a pace metric and does not equal the outstanding balance above.
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
