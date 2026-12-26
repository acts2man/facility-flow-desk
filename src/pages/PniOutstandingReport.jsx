import React, { useState, useEffect, useMemo, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { useToast } from "@/components/ui/use-toast";
import {
  Download, Play, ChevronDown, ChevronRight, Inbox, Loader2, ArrowUpDown,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import PageHeader from "@/components/PageHeader";
import GetPniPayLinkButton from "@/components/billing/GetPniPayLinkButton";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import {
  groupPniRows,
  buildPniExportModel,
  exportPniCSV,
  exportPniXLSX,
  exportPniPDF,
} from "@/lib/pniOutstandingExportModel";
import { pniRowRecipientStatus } from "@/lib/pniRecipient";

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);
// recipient_email is the PRIVATE-PAY billing profile email
// (public.pni_recipient_email — never a MasterCare / charity / other payer's
// address); has_private_pay_profile=false means there is no such profile.
// Only a valid address counts as "has email".
const hasEmail = (r) => pniRowRecipientStatus(r).state === "ok";

const AGING_OPTIONS = ["0-30", "31-60", "61-90", "90+", "n/a"];

// Status pill styling for the aging cell.
function statusPill(status) {
  if (status === "discharged") {
    return <Badge variant="outline" className="bg-gray-100 text-gray-600 border-gray-200">Discharged</Badge>;
  }
  return null;
}

// Multi-select rendered as a row of toggle pills (matches the app's Segmented
// look). An empty selection means "no filter" (all values pass).
function PillMultiSelect({ options, selected, onToggle }) {
  return (
    <div className="inline-flex flex-wrap gap-1">
      {options.map((opt) => {
        const active = selected.includes(opt.value);
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onToggle(opt.value)}
            className={`px-3 py-1.5 text-sm font-medium rounded-md border transition-colors ${
              active
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background text-muted-foreground border-input hover:text-foreground"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

// Sortable column header button.
function SortHeader({ label, sortKey, sort, onSort, className = "" }) {
  const active = sort.key === sortKey;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={`inline-flex items-center gap-1 hover:text-foreground ${active ? "text-foreground font-semibold" : ""} ${className}`}
    >
      {label}
      <ArrowUpDown className={`w-3 h-3 ${active ? "opacity-100" : "opacity-40"}`} />
    </button>
  );
}

export default function PniOutstandingReport() {
  const { toast } = useToast();
  const [searchParams] = useSearchParams();

  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState([]);
  const [hasRun, setHasRun] = useState(false);
  const [collapsed, setCollapsed] = useState({});

  // ── Filters (client-side) ──────────────────────────────────────────────────
  const [llcFilter, setLlcFilter] = useState([]);        // llc_id[]
  const [agingFilter, setAgingFilter] = useState([]);    // bucket[]
  const [needsOnly, setNeedsOnly] = useState(searchParams.get("needs") === "1");
  const [includeDischarged, setIncludeDischarged] = useState(true); // default ON
  const [blockedOnly, setBlockedOnly] = useState(false);

  // ── Sort (default owed DESC) ────────────────────────────────────────────────
  const [sort, setSort] = useState({ key: "owed", dir: "desc" });

  const runReport = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.rpc("get_pni_outstanding");
      if (error) throw error;
      setRows(Array.isArray(data) ? data : []);
      setHasRun(true);
    } catch (err) {
      toast({
        title: "Report failed to load",
        description: err?.message || "The PNI outstanding query returned an error.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    runReport();
  }, [runReport]);

  // Honor the "?needs=1" deep-link from the Billing Hub card on first load.
  useEffect(() => {
    if (searchParams.get("needs") === "1") setNeedsOnly(true);
  }, [searchParams]);

  // Available LLC options derived from the fetched dataset.
  const llcOptions = useMemo(() => {
    const map = new Map();
    for (const r of rows) {
      const id = r.llc_id ?? r.llc_name;
      if (id != null && !map.has(id)) map.set(id, r.llc_name || String(id));
    }
    return Array.from(map, ([value, label]) => ({ value, label })).sort((a, b) =>
      String(a.label).localeCompare(String(b.label))
    );
  }, [rows]);

  const agingOptions = useMemo(() => AGING_OPTIONS.map((v) => ({ value: v, label: v })), []);

  // ── Apply filters ───────────────────────────────────────────────────────────
  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (llcFilter.length && !llcFilter.includes(r.llc_id ?? r.llc_name)) return false;
      if (agingFilter.length && !agingFilter.includes(r.aging_bucket)) return false;
      if (needsOnly && !r.needs_statement) return false;
      if (!includeDischarged && r.resident_status === "discharged") return false;
      if (blockedOnly && hasEmail(r)) return false;
      return true;
    });
  }, [rows, llcFilter, agingFilter, needsOnly, includeDischarged, blockedOnly]);

  // ── Sort (applied to leaf resident rows before grouping) ────────────────────
  const sortedRows = useMemo(() => {
    const dir = sort.dir === "asc" ? 1 : -1;
    const cmp = (a, b) => {
      if (sort.key === "owed") return (num(a.owed) - num(b.owed)) * dir;
      if (sort.key === "age_days") {
        const av = a.age_days == null ? -Infinity : num(a.age_days);
        const bv = b.age_days == null ? -Infinity : num(b.age_days);
        return (av - bv) * dir;
      }
      if (sort.key === "last_statement_date") {
        const av = a.last_statement_date || "";
        const bv = b.last_statement_date || "";
        if (av === bv) return 0;
        // Empty dates sort last regardless of direction.
        if (!av) return 1;
        if (!bv) return -1;
        return av < bv ? -1 * dir : 1 * dir;
      }
      return 0;
    };
    return [...filteredRows].sort(cmp);
  }, [filteredRows, sort]);

  // Group LLC -> Home -> Resident; order groups by owed DESC for a stable,
  // money-first layout while the leaf rows follow the active column sort.
  const grouped = useMemo(() => {
    const llcs = groupPniRows(sortedRows);
    llcs.sort((a, b) => b.owed - a.owed);
    for (const llc of llcs) llc.homes.sort((a, b) => b.owed - a.owed);
    return llcs;
  }, [sortedRows]);

  // ── KPI aggregates ──────────────────────────────────────────────────────────
  const kpis = useMemo(() => {
    const totalOutstanding = filteredRows.reduce((s, r) => s + num(r.owed), 0);
    const residentsOwing = filteredRows.length;

    const needsRows = filteredRows.filter((r) => r.needs_statement);
    const needsCount = needsRows.length;
    const needsOwed = needsRows.reduce((s, r) => s + num(r.owed), 0);

    const agedRows = filteredRows.filter((r) => r.aging_bucket === "90+");
    const agedCount = agedRows.length;
    const agedOwed = agedRows.reduce((s, r) => s + num(r.owed), 0);

    const blockedRows = filteredRows.filter((r) => !hasEmail(r));
    const blockedCount = blockedRows.length;
    const blockedOwed = blockedRows.reduce((s, r) => s + num(r.owed), 0);

    return {
      totalOutstanding, residentsOwing,
      needsCount, needsOwed,
      agedCount, agedOwed,
      blockedCount, blockedOwed,
    };
  }, [filteredRows]);

  const onSort = (key) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));

  const toggleGroup = (key) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));

  const toggleIn = (setter) => (value) =>
    setter((cur) => (cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value]));

  const exportModel = useMemo(
    () =>
      buildPniExportModel(sortedRows, {
        llcLabel: llcFilter.length
          ? llcOptions.filter((o) => llcFilter.includes(o.value)).map((o) => o.label).join(", ")
          : "All LLCs",
        agingLabel: agingFilter.length ? agingFilter.join(", ") : "All ages",
        needsOnly, includeDischarged, blockedOnly,
      }),
    [sortedRows, llcFilter, agingFilter, needsOnly, includeDischarged, blockedOnly, llcOptions]
  );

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

  const showEmpty = hasRun && !loading && filteredRows.length === 0;

  // ── Detail table for a single home's residents ──────────────────────────────
  const renderResidentTable = (home) => (
    <div key={home.key} className="px-2 py-2">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Resident</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">
              <SortHeader label="Owed" sortKey="owed" sort={sort} onSort={onSort} className="ml-auto" />
            </TableHead>
            <TableHead>Aging</TableHead>
            <TableHead className="text-right">
              <SortHeader label="Age (days)" sortKey="age_days" sort={sort} onSort={onSort} className="ml-auto" />
            </TableHead>
            <TableHead>Last Purchase</TableHead>
            <TableHead>
              <SortHeader label="Last Statement" sortKey="last_statement_date" sort={sort} onSort={onSort} />
            </TableHead>
            <TableHead>Statement Status</TableHead>
            <TableHead>Recipient Email</TableHead>
            {/* Copy-only, role-gated, and it renders nothing at all for a user
                who may not mint links — see GetPniPayLinkButton. */}
            <TableHead className="text-right">Pay Link</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {home.residents.map((r) => {
            const aged = r.aging_bucket === "90+";
            const discharged = r.resident_status === "discharged";
            const recipient = pniRowRecipientStatus(r);
            return (
              <TableRow
                key={r.resident_id}
                className={r.needs_statement ? "border-l-4 border-l-amber-400" : ""}
              >
                <TableCell className="font-medium">
                  <span className="flex items-center gap-2">
                    {r.resident_name}
                    {discharged && statusPill("discharged")}
                  </span>
                </TableCell>
                <TableCell className="capitalize">{r.resident_status || "—"}</TableCell>
                <TableCell className="text-right font-medium">{formatCurrency(num(r.owed))}</TableCell>
                <TableCell className={aged ? "text-red-600 font-medium" : ""}>{r.aging_bucket || "n/a"}</TableCell>
                <TableCell className="text-right">{r.age_days ?? "—"}</TableCell>
                <TableCell>{r.last_txn_date ? safeFormat(r.last_txn_date) : "—"}</TableCell>
                <TableCell>{r.last_statement_date ? safeFormat(r.last_statement_date) : "—"}</TableCell>
                <TableCell>{r.last_statement_status || "—"}</TableCell>
                <TableCell>
                  {recipient.state === "ok" ? (
                    <span className="text-sm">{recipient.email}</span>
                  ) : (
                    <Badge
                      variant="outline"
                      className="bg-red-100 text-red-800 border-red-200"
                      title={recipient.state === "invalid" ? recipient.email : undefined}
                    >
                      {recipient.label}
                    </Badge>
                  )}
                </TableCell>
                {/* A missing email does NOT disable this button: the popover
                    asks for one and the RPC saves it. NOTE: until
                    get_pni_pay_link writes the billing profile, an address
                    saved there lands on the resident record, which this
                    column no longer reads. */}
                <TableCell className="text-right">
                  <GetPniPayLinkButton row={r} />
                </TableCell>
              </TableRow>
            );
          })}
          <TableRow className="bg-muted/20">
            <TableCell colSpan={2} className="font-medium text-right">Subtotal:</TableCell>
            <TableCell className="text-right font-semibold">{formatCurrency(home.owed)}</TableCell>
            <TableCell colSpan={7} />
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="PNI Outstanding Report"
        description="Residents with a positive Personal Needs / Incidentals balance owed. Read-only reporting."
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="gap-2" disabled={loading || filteredRows.length === 0}>
              <Download className="w-4 h-4" /> Download
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => runExport(exportPniCSV, "CSV")}>CSV</DropdownMenuItem>
            <DropdownMenuItem onClick={() => runExport(exportPniXLSX, "Excel")}>Excel (.xlsx)</DropdownMenuItem>
            <DropdownMenuItem onClick={() => runExport(exportPniPDF, "PDF")}>PDF</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>

      {/* KPI strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Total Outstanding</p>
            <p className="text-2xl font-bold mt-1 text-gray-900">{formatCurrency(kpis.totalOutstanding)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Residents Owing</p>
            <p className="text-2xl font-bold mt-1 text-gray-900">{kpis.residentsOwing}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Needs Statement</p>
            <p className="text-2xl font-bold mt-1 text-amber-600">{kpis.needsCount}</p>
            <p className="text-xs text-muted-foreground mt-1">{formatCurrency(kpis.needsOwed)} outstanding</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Aged 90+</p>
            <p className="text-2xl font-bold mt-1 text-red-600">{kpis.agedCount}</p>
            <p className="text-xs text-muted-foreground mt-1">{formatCurrency(kpis.agedOwed)} outstanding</p>
          </CardContent>
        </Card>
        <Card className="border-red-300 bg-red-50">
          <CardContent className="p-4">
            <p className="text-xs text-red-700">Blocked — No Email</p>
            <p className="text-2xl font-bold mt-1 text-red-700">{kpis.blockedCount}</p>
            <p className="text-xs text-red-700/80 mt-1">{formatCurrency(kpis.blockedOwed)} outstanding</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-wrap items-start gap-6">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">LLC</Label>
              <PillMultiSelect options={llcOptions} selected={llcFilter} onToggle={toggleIn(setLlcFilter)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Aging bucket</Label>
              <PillMultiSelect options={agingOptions} selected={agingFilter} onToggle={toggleIn(setAgingFilter)} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex items-center gap-2">
              <Switch id="needs-only" checked={needsOnly} onCheckedChange={setNeedsOnly} />
              <Label htmlFor="needs-only" className="text-sm font-normal cursor-pointer">Needs statement only</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="include-discharged" checked={includeDischarged} onCheckedChange={setIncludeDischarged} />
              <Label htmlFor="include-discharged" className="text-sm font-normal cursor-pointer">Include discharged</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="blocked-only" checked={blockedOnly} onCheckedChange={setBlockedOnly} />
              <Label htmlFor="blocked-only" className="text-sm font-normal cursor-pointer">Blocked (no email) only</Label>
            </div>
            <Button variant="outline" size="sm" onClick={runReport} className="gap-2 ml-auto" disabled={loading}>
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              Refresh
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Detail */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Outstanding Detail
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              LLC → Home → Resident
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
              <p className="font-medium text-foreground">No outstanding PNI balances</p>
              <p className="text-sm mt-1">No residents match this filter combination.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {grouped.map((llc) => {
                const isCollapsed = !!collapsed[llc.key];
                return (
                  <div key={llc.key} className="border rounded-lg overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleGroup(llc.key)}
                      className="w-full flex items-center justify-between px-4 py-2.5 bg-muted/60 hover:bg-muted text-left"
                    >
                      <span className="flex items-center gap-2 font-semibold text-foreground">
                        {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        {llc.llc_name}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        Owed <span className="font-semibold text-foreground">{formatCurrency(llc.owed)}</span>
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="divide-y">
                        {llc.homes.map((home) => (
                          <div key={home.key}>
                            <div className="flex items-center justify-between px-4 py-2 bg-muted/30">
                              <span className="font-medium text-sm text-foreground">{home.home_name}</span>
                              <span className="text-sm text-muted-foreground">
                                Subtotal <span className="font-semibold text-foreground">{formatCurrency(home.owed)}</span>
                              </span>
                            </div>
                            {renderResidentTable(home)}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {grouped.length > 0 && (
                <div className="flex items-center justify-end px-4 py-3 border-t-2 border-foreground/20 bg-muted/40 rounded-b">
                  <span className="text-sm font-bold">
                    Total Outstanding (all LLCs): <span className="text-foreground">{formatCurrency(kpis.totalOutstanding)}</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
