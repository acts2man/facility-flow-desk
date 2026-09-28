import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Download, Search, ChevronLeft, ChevronRight, ChevronDown, X,
} from "lucide-react";
import { formatFieldChange, formatChangeValue } from "@/lib/billingAudit";
import {
  formatPacificDateTime, auditActor, auditEntityLabel, describeAuditChanges, auditSummaryText,
  fetchAuditPage, ACTOR_FILTERS, actorEmails, buildNameByEmail,
} from "@/lib/auditHistory";
import AuditActor, { useActorNames } from "@/components/audit/AuditActor";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";

const PAGE_SIZE = 50;
const ALL = "__all__"; // Radix SelectItem cannot use an empty-string value.

// ── formatting helpers ───────────────────────────────────────────────────────
function prettyAction(s) {
  return (s || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}
function entityTypeLabel(t) {
  return (t || "record").replace(/_/g, " ");
}
// Always Pacific, whatever the viewer's browser timezone is.
const fmtTime = formatPacificDateTime;
function moneyMaybe(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (Number.isNaN(n)) return null;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}
function distinct(arr) {
  return [...new Set((arr || []).filter(Boolean))].sort();
}

// field_changes is a real jsonb column, so it arrives as an object. Guard the
// string case (defensive) the way BillingAuditTrail historically had to.
function parseFieldChanges(fc) {
  if (fc == null) return null;
  if (typeof fc === "string") {
    try { return JSON.parse(fc); } catch { return null; }
  }
  return typeof fc === "object" ? fc : null;
}

// list_audit_log returns `details` on update, insert, AND delete rows: a
// ready-to-render, ordered array of { label, value } pairs. Values are already
// humanized — IDs resolved to names, timestamps in Pacific, dates formatted,
// booleans as Yes/No, "old → new" / "cleared (was X)" for updates, plumbing/null
// fields omitted. Null only for an entity_type the RPC does not curate yet
// (rare fallback). Guard the shape defensively.
function getDetails(row) {
  return Array.isArray(row?.details) ? row.details : null;
}

// Humanized entity noun for the update lead-in. entityTypeLabel only strips
// underscores ("accounting invoice"); this maps the common types to the noun an
// operator expects. Falls back to entityTypeLabel for anything unlisted.
const FRIENDLY_ENTITY = {
  accounting_invoice: "invoice",
  accounting_payment: "payment",
  billing_profile: "billing profile",
  resident: "resident",
};
function friendlyEntity(t) {
  return FRIENDLY_ENTITY[t] || entityTypeLabel(t);
}

// Per-entity_type whitelist producing a short, readable summary of an
// insert/delete full-row snapshot — so we never dump ~40 raw columns.
const SNAPSHOT_SUMMARY = {
  accounting_invoice: (s) => {
    const num = s.number || s.invoice_number;
    const amt = moneyMaybe(s.total);
    return `invoice ${num || ""}${amt ? ` — ${amt}` : ""}`.trim();
  },
  accounting_payment: (s) => {
    const amt = moneyMaybe(s.amount);
    const ref = s.reference_number;
    return `payment${amt ? ` ${amt}` : ""}${ref ? ` (ref ${ref})` : ""}`;
  },
  resident: (s) => `resident ${[s.first_name, s.last_name].filter(Boolean).join(" ")}`.trim(),
  billing_profile: (s) => {
    const p = s.payer_name || s.payer_alias_name;
    return `billing profile${p ? ` — ${p}` : ""}`;
  },
};

function snapshotSummary(row) {
  const s = parseFieldChanges(row.field_changes) || {};
  const fn = SNAPSHOT_SUMMARY[row.entity_type];
  if (fn) {
    const out = fn(s);
    if (out) return out;
  }
  return `${entityTypeLabel(row.entity_type)}${row.entity_label ? ` ${row.entity_label}` : ""}`.trim();
}

function updateDiffText(fc, lookups) {
  if (!fc) return "";
  return Object.entries(fc)
    .map(([k, v]) => formatFieldChange(k, v, lookups))
    .join(", ");
}

// Plain-English one-liner for the "what happened" column and the export cell.
function changeToText(row, lookups) {
  const fc = parseFieldChanges(row.field_changes);
  if (row.action === "update") {
    const d = updateDiffText(fc, lookups);
    return d ? `Updated ${entityTypeLabel(row.entity_type)}: ${d}` : `Updated ${entityTypeLabel(row.entity_type)}`;
  }
  if (row.action === "insert") return `Created ${snapshotSummary(row)}`;
  if (row.action === "delete") return `Deleted ${snapshotSummary(row)}`;
  return `${prettyAction(row.action)} ${entityTypeLabel(row.entity_type)}`.trim();
}

function exportText(row, lookups, nameByEmail) {
  // Every curated row flattens its `details` array into a human string for the
  // exported file (auditor-facing), e.g. "Created payment — Amount: $6,000.00;
  // Method: Credit Card; …" or "Updated resident — Wrap packet submitted: No → Yes; …".
  const details = getDetails(row);
  if ((row.action === "insert" || row.action === "delete") && details) {
    // insert/delete `details` already includes Notes, so we don't append row.notes.
    const verb = row.action === "insert" ? "Created" : "Deleted";
    const flat = details.map(d => `${d.label}: ${d.value}`).join("; ");
    return `${verb} ${entityTypeLabel(row.entity_type)}${flat ? ` — ${flat}` : ""}`;
  }
  if (row.action === "update") {
    // Changed fields only ("old → new"), or "Saved with no changes" for a null
    // field_changes save. row.notes is separate metadata, keep it.
    const s = auditSummaryText(row, { recordedBy: auditActor(row, nameByEmail).label });
    return row.notes ? `${s} — ${row.notes}` : s;
  }
  // Fallback (details === null): previous field_changes-derived string.
  const base = changeToText(row, lookups);
  return row.notes ? `${base} — ${row.notes}` : base;
}

// Build the lookup maps billingAudit.formatFieldChange consults. resident_name
// is already resolved on each row, so we can resolve resident_id references
// inside field_changes for free.
function buildLookups(rows) {
  const residentById = {};
  for (const r of rows || []) {
    if (r.resident_id && r.resident_name) residentById[r.resident_id] = r.resident_name;
  }
  return { residentById };
}

function toTsFrom(d) { return d ? `${d}T00:00:00` : null; }
function toTsTo(d)   { return d ? `${d}T23:59:59.999` : null; }

function buildParams(f, limit, offset) {
  return {
    date_from: toTsFrom(f.dateFrom),
    date_to: toTsTo(f.dateTo),
    actor: f.actor?.trim() || null,
    resident_id: f.residentId || null,
    entity_type: f.entityType || null,
    action: f.action || null,
    source: f.source || null,
    // The RPC has no entity_id parameter, but p_search matches entity_id, so a
    // record deep link (?entity_id=) rides the search slot.
    search: f.entityId || f.search?.trim() || null,
    limit,
    offset,
  };
}

// One page (or the export set) honoring the All / People only / System only
// filter — see fetchAuditPage for why that can mean one RPC call per source.
function loadAuditRows(f, limit, offset) {
  const { limit: _l, offset: _o, ...params } = buildParams(f, limit, offset);
  return fetchAuditPage(
    async (p) => (await base44.functions.invoke("listAuditLog", p))?.data,
    params,
    f.actorFilter,
    limit,
    offset,
  );
}

const EMPTY_FILTERS = {
  dateFrom: "", dateTo: "", actor: "", entityType: "", action: "", source: "", search: "",
  residentId: "", entityId: "",
};

// ── small local presentational bits (borrowed from SecurityDashboard) ─────────
const SectionLabel = ({ children }) => (
  <div className="text-[11px] font-semibold tracking-[0.12em] text-slate-500 uppercase mb-3">{children}</div>
);

function useDebounced(value, delay = 350) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}

// ── main ──────────────────────────────────────────────────────────────────────
export default function AuditLog() {
  // Deep links from a resident's Billing › Audit card:
  //   /audit-log?resident_id=<uuid>[&entity_id=<record id>]
  const [searchParams, setSearchParams] = useSearchParams();
  const residentId = searchParams.get("resident_id") || "";
  const entityId = searchParams.get("entity_id") || "";
  const clearScope = () => setSearchParams({}, { replace: true });
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [actor, setActor] = useState("");
  const [entityType, setEntityType] = useState("");
  const [action, setAction] = useState("");
  const [source, setSource] = useState("");
  const [actorFilter, setActorFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState(null);
  const [exporting, setExporting] = useState(false);

  const debouncedActor = useDebounced(actor, 350);
  const debouncedSearch = useDebounced(search, 350);

  const appliedFilters = useMemo(() => ({
    dateFrom, dateTo, entityType, action, source,
    actor: debouncedActor, search: debouncedSearch,
    residentId, entityId, actorFilter,
  }), [dateFrom, dateTo, entityType, action, source, debouncedActor, debouncedSearch, residentId, entityId, actorFilter]);

  // Any filter change returns to the first page.
  useEffect(() => { setPage(0); }, [appliedFilters]);

  // Facets: derive dropdown option lists from real data (unfiltered sample), so
  // new actions/entity types/sources appear automatically without hardcoding.
  const facetsQ = useQuery({
    queryKey: ["audit-log-facets"],
    queryFn: async () => {
      const res = await base44.functions.invoke("listAuditLog", buildParams(EMPTY_FILTERS, 1000, 0));
      return res?.data?.rows || [];
    },
    staleTime: 5 * 60 * 1000,
  });

  const listQ = useQuery({
    queryKey: ["audit-log", appliedFilters, page],
    queryFn: () => loadAuditRows(appliedFilters, PAGE_SIZE, page * PAGE_SIZE),
    keepPreviousData: true,
  });

  // p_search is an ilike over entity_id / notes / ip; when scoped to one record,
  // keep only that record's rows.
  const rows = useMemo(() => {
    const all = listQ.data?.rows || [];
    return entityId ? all.filter(r => r.entity_id === entityId) : all;
  }, [listQ.data, entityId]);
  const total = listQ.data?.total_count || 0;
  const lookups = useMemo(() => buildLookups(rows), [rows]);
  // Login owners' full names for this page — one user_profile query.
  const nameByEmail = useActorNames(rows);

  // Union facet rows with the current page so a value present now (but beyond
  // the facet sample) still shows in its dropdown.
  const facetRows = facetsQ.data || [];
  const entityTypeOptions = useMemo(
    () => distinct([...facetRows, ...rows].map(r => r.entity_type)),
    [facetRows, rows],
  );
  const actionOptions = useMemo(
    () => distinct([...facetRows, ...rows].map(r => r.action)),
    [facetRows, rows],
  );
  const sourceOptions = useMemo(
    () => distinct([...facetRows, ...rows].map(r => r.source)),
    [facetRows, rows],
  );

  const hasFilters =
    dateFrom || dateTo || actor || entityType || action || source || search || residentId || entityId
    || actorFilter !== "all";

  const clearFilters = () => {
    setDateFrom(""); setDateTo(""); setActor("");
    setEntityType(""); setAction(""); setSource(""); setSearch(""); setActorFilter("all");
    if (residentId || entityId) clearScope();
  };
  const scopedResidentName = rows.find(r => r.resident_name)?.resident_name;

  const start = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const end = Math.min((page + 1) * PAGE_SIZE, total);
  const canPrev = page > 0;
  const canNext = end < total;

  async function runExport(kind) {
    setExporting(true);
    try {
      // Export the CURRENTLY FILTERED result set — not just the visible page.
      const res = await loadAuditRows(appliedFilters, 10000, 0);
      const allRows = res?.rows || [];
      const exLookups = buildLookups(allRows);
      // Login owners' names for the whole export in one user_profile query.
      const emails = actorEmails(allRows);
      const exNames = emails.length
        ? buildNameByEmail(await base44.entities.User.filter({ email: { $in: emails } }))
        : {};
      const payload = {
        filename: `audit_log_${format(new Date(), "yyyy-MM-dd")}`,
        title: "Audit Log",
        headers: [
          "Timestamp", "Actor", "Action", "Record Type", "Record",
          "Resident", "Change Summary", "IP", "Source",
        ],
        rows: allRows.map(r => [
          fmtTime(r.occurred_at),
          auditActor(r, exNames).label,
          prettyAction(r.action),
          entityTypeLabel(r.entity_type),
          r.entity_label || "—",
          r.resident_name || "—",
          exportText(r, exLookups, exNames),
          r.ip_address || "—",
          r.source || "—",
        ]),
      };
      if (kind === "csv") exportCSV(payload);
      else if (kind === "xlsx") exportXLSX(payload);
      else exportPDF(payload);
    } finally {
      setExporting(false);
    }
  }

  const inputCls = "h-9";

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="px-6 md:px-10 py-8 max-w-[1500px] mx-auto">

        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Audit Log</h1>
          <div className="text-sm mt-1 text-slate-500">
            Every change across the CRM — who, what, when, and from where.
          </div>
        </div>

        {/* Filter bar */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 mb-4">
          <div className="flex items-center justify-between mb-3">
            <SectionLabel>Filters</SectionLabel>
            {hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs font-medium inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 -mt-3"
              >
                <X size={12} /> Clear filters
              </button>
            ) : null}
          </div>

          {residentId || entityId ? (
            <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-blue-50 border border-blue-200 px-3 py-1 text-xs text-blue-800">
              <span>
                Showing {entityId ? "one record" : "all records"}
                {residentId ? <> for {scopedResidentName || "the selected resident"}</> : null}
              </span>
              <button type="button" onClick={clearScope} className="hover:text-blue-950" aria-label="Clear record filter">
                <X size={12} />
              </button>
            </div>
          ) : null}

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-slate-500">Who</label>
              <div className="inline-flex rounded-md border border-slate-200 p-0.5 h-9" role="group" aria-label="Who made the change">
                {ACTOR_FILTERS.map(f => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setActorFilter(f.value)}
                    aria-pressed={actorFilter === f.value}
                    className={`px-2.5 text-xs rounded ${actorFilter === f.value ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-slate-500">From</label>
              <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className={`${inputCls} w-[150px]`} />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-slate-500">To</label>
              <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className={`${inputCls} w-[150px]`} />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-slate-500">Actor</label>
              <Input
                type="text"
                placeholder="Actor name"
                value={actor}
                onChange={e => setActor(e.target.value)}
                className={`${inputCls} w-[170px]`}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-slate-500">Record type</label>
              <Select value={entityType || ALL} onValueChange={v => setEntityType(v === ALL ? "" : v)}>
                <SelectTrigger className={`${inputCls} w-[160px]`}>
                  <SelectValue placeholder="All records" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All records</SelectItem>
                  {entityTypeOptions.map(t => (
                    <SelectItem key={t} value={t}>{entityTypeLabel(t)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-slate-500">Action</label>
              <Select value={action || ALL} onValueChange={v => setAction(v === ALL ? "" : v)}>
                <SelectTrigger className={`${inputCls} w-[140px]`}>
                  <SelectValue placeholder="All actions" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All actions</SelectItem>
                  {actionOptions.map(a => (
                    <SelectItem key={a} value={a}>{prettyAction(a)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-slate-500">Source</label>
              <Select value={source || ALL} onValueChange={v => setSource(v === ALL ? "" : v)}>
                <SelectTrigger className={`${inputCls} w-[140px]`}>
                  <SelectValue placeholder="All sources" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All sources</SelectItem>
                  {sourceOptions.map(s => (
                    <SelectItem key={s} value={s}>{prettyAction(s)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
              <label className="text-[11px] font-medium text-slate-500">Search</label>
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <Input
                  type="text"
                  placeholder="Search records, notes, labels…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className={`${inputCls} pl-8`}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Results */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <SectionLabel>Events</SectionLabel>
              {listQ.isFetching ? (
                <span className="text-[11px] text-slate-400 -mt-3">refreshing…</span>
              ) : null}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" disabled={exporting || total === 0}>
                  <Download className="w-3.5 h-3.5 mr-1" />
                  {exporting ? "Exporting…" : "Export"}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => runExport("csv")}>CSV</DropdownMenuItem>
                <DropdownMenuItem onClick={() => runExport("xlsx")}>Excel (.xlsx)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => runExport("pdf")}>PDF</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {listQ.isError ? (
            <div className="py-12 text-center text-sm text-red-500">
              Couldn&#39;t load the audit log. You may not have permission to view it.
            </div>
          ) : listQ.isLoading ? (
            <div className="py-12 text-center text-sm text-slate-400">Loading…</div>
          ) : rows.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-400">
              {hasFilters ? "No events match these filters." : "No audit events recorded yet."}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left">
                    <th className="py-2 pr-3 font-medium text-xs text-slate-500 whitespace-nowrap">When</th>
                    <th className="py-2 pr-3 font-medium text-xs text-slate-500">Actor</th>
                    <th className="py-2 pr-3 font-medium text-xs text-slate-500">What happened</th>
                    <th className="py-2 pr-3 font-medium text-xs text-slate-500">Resident</th>
                    <th className="py-2 pr-3 font-medium text-xs text-slate-500">Record</th>
                    <th className="py-2 pr-3 font-medium text-xs text-slate-500">IP</th>
                    <th className="py-2 font-medium text-xs text-slate-500">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => {
                    const isSnapshot = row.action === "insert" || row.action === "delete";
                    const fc = parseFieldChanges(row.field_changes);
                    const details = getDetails(row);
                    const expandable = isSnapshot && (details || fc);
                    const expanded = expandedId === row.id;
                    const change = describeAuditChanges(row, { recordedBy: auditActor(row, nameByEmail).label });
                    return (
                      <tr key={row.id} className="border-b border-slate-100 last:border-0 align-top">
                        <td className="py-3 pr-3 whitespace-nowrap">
                          <span className="text-xs text-slate-500">{fmtTime(row.occurred_at)}</span>
                        </td>
                        <td className="py-3 pr-3">
                          <div className="text-[13px]"><AuditActor row={row} nameByEmail={nameByEmail} /></div>
                        </td>
                        <td className="py-3 pr-3 max-w-[420px]">
                          {row.action === "update" ? (
                            <>
                              <div className="text-[13px] text-slate-900">Updated {friendlyEntity(row.entity_type)}</div>
                              {/* What changed, one field per line as "old → new". A save whose
                                  field_changes is null changed nothing — say so plainly. */}
                              <div className="mt-0.5 text-xs space-y-0.5">
                                {change.kind === "no_changes" ? (
                                  <div className="text-slate-400 italic">Saved with no changes</div>
                                ) : change.lines.map((l, i) => (
                                  <div key={i} className="break-words">
                                    {l.label ? <><span className="text-slate-500">{l.label}:</span>{" "}</> : null}
                                    <span className="text-slate-900 font-medium">{l.value}</span>
                                  </div>
                                ))}
                              </div>
                            </>
                          ) : (
                            <div className="text-[13px] text-slate-900">{changeToText(row, lookups)}</div>
                          )}
                          {row.notes ? (
                            <div className="text-xs text-slate-400 mt-0.5">{row.notes}</div>
                          ) : null}
                          {expandable ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setExpandedId(expanded ? null : row.id)}
                                className="mt-1 text-xs text-blue-600 inline-flex items-center gap-1 hover:underline"
                              >
                                {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                {expanded ? "Hide fields" : "Show all fields"}
                              </button>
                              {expanded ? (
                                <div className="mt-1.5 rounded border border-slate-200 bg-slate-50 p-2 space-y-0.5">
                                  {details
                                    ? details.map((d, i) => (
                                        <div key={i} className="text-xs flex gap-2">
                                          <span className="text-slate-500 shrink-0 min-w-[130px]">{d.label}</span>
                                          <span className="text-slate-800 break-all">{d.value}</span>
                                        </div>
                                      ))
                                    : Object.entries(fc).map(([k, v]) => (
                                        <div key={k} className="text-xs flex gap-2">
                                          <span className="text-slate-500 font-mono shrink-0">{k}</span>
                                          <span className="text-slate-800 break-all">{formatChangeValue(v)}</span>
                                        </div>
                                      ))}
                                </div>
                              ) : null}
                            </>
                          ) : null}
                        </td>
                        <td className="py-3 pr-3">
                          <span className="text-[13px] text-slate-700">{row.resident_name || "—"}</span>
                        </td>
                        <td className="py-3 pr-3">
                          <div className="text-[13px] text-slate-700">{auditEntityLabel(row.entity_type)}</div>
                          {row.entity_label ? (
                            <div className="text-xs text-slate-400">{row.entity_label}</div>
                          ) : null}
                        </td>
                        <td className="py-3 pr-3">
                          <span className="text-xs font-mono text-slate-400">{row.ip_address || "—"}</span>
                        </td>
                        <td className="py-3">
                          <span className="text-xs text-slate-500">{prettyAction(row.source) || "—"}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          <div className="mt-4 pt-3 border-t border-slate-200 flex items-center justify-between">
            <div className="text-xs text-slate-500">
              {total === 0 ? "No events" : (
                <>Showing <span className="font-mono font-medium">{start}</span>–<span className="font-mono font-medium">{end}</span> of <span className="font-mono font-medium">{total}</span></>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!canPrev}
                onClick={() => setPage(p => Math.max(0, p - 1))}
              >
                <ChevronLeft className="w-3.5 h-3.5 mr-1" /> Prev
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!canNext}
                onClick={() => setPage(p => p + 1)}
              >
                Next <ChevronRight className="w-3.5 h-3.5 ml-1" />
              </Button>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
