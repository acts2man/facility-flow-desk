import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { differenceInDays, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download } from "lucide-react";
import { safeFormat, exportToCSV } from "@/lib/financeUtils";
import { useTableSort } from "@/lib/tableSort";
import SortableHead from "@/components/finance/SortableHead";
import StorageLink from "@/components/ui/StorageLink";
import { documentCell } from "@/lib/licReportExport";
import {
  buildScopedLLCCodes,
  scopedLLCLabel,
  buildScopeCaption,
  buildReportFilename,
  complianceStatusOf,
  excludeResidentsByFacilityType,
  NON_LICENSED_FACILITY_TYPES,
} from "@/lib/reportScope";
import { residentSearchText } from "@/lib/residentName";

// LIC625Record uses `expiration_date` (confirmed from schema)
const STATUS_BADGE = {
  no_record:      { label: "No Record",      className: "bg-gray-100 text-gray-500 border-gray-200" },
  missing_expiry: { label: "Missing Expiry", className: "bg-gray-100 text-gray-600 border-gray-200" },
  expired:        { label: "Expired",        className: "bg-red-100 text-red-700 border-red-200" },
  expiring_30:    { label: "Expiring Soon",  className: "bg-orange-50 text-orange-600 border-orange-200" },
  current:        { label: "Active",         className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
};

// Same styling as STATUS_BADGE, but the "expiring" case counts down the days.
function badgeFor(statusKey, record, asOfDate) {
  const base = STATUS_BADGE[statusKey] || STATUS_BADGE.no_record;
  if (statusKey !== "expiring_30") return base;
  const days = differenceInDays(parseISO(record.expiration_date), asOfDate);
  return { ...base, label: `Expires in ${days}d` };
}

// Summary chips — clicking one drives the shared compliance-status filter.
const CHIPS = [
  { key: "no_record",      label: "No 625 on File",     valueClass: "text-gray-600" },
  { key: "expired",        label: "Expired",            valueClass: "text-red-600" },
  { key: "expiring_30",    label: "Expiring ≤ 30 Days", valueClass: "text-orange-600" },
  { key: "missing_expiry", label: "Missing Expiry Date", valueClass: "text-gray-500" },
  { key: "current",        label: "Current",            valueClass: "text-emerald-600" },
];

/**
 * @param {string[]} scopeLLCIds        - LLCs in scope (from ScopeSelector)
 * @param {string|null} facilityId      - Optional single home filter
 * @param {object[]} facilities         - All facility records (for name display)
 * @param {string} complianceStatus     - "all" | one of CHIPS[].key; filters rows + CSV, never the chips
 * @param {function} onComplianceStatusChange - Lets a chip click drive the parent's filter
 */
export default function LIC625Report({
  residents, scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [],
  complianceStatus = "all", onComplianceStatusChange,
}) {
  // Discharged / deceased residents are excluded by default — a compliance queue
  // is about people currently in a bed.
  const [includeInactive, setIncludeInactive] = useState(false);

  const { data: records = [] } = useQuery({
    queryKey: ["lic625-records"],
    queryFn: () => base44.entities.LIC625Record.list(),
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // Residents store llc_id as the LLC code string ("LLC-0001"). null = no filtering.
  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);

  const homeName = facilityId ? facilityMap[facilityId]?.name : null;
  const llcLabel = scopedLLCLabel(scopedLLCCodes, allLLCs);
  const scopeCaption = buildScopeCaption({ llcLabel, homeName, complianceStatus, asOf });

  const filteredResidents = useMemo(() => {
    // Bed-lease and room-and-board homes are out of scope — neither is an
    // SSC-licensed RCFE, so SSC does not hold those LIC records. Dropped here,
    // before the rows/chips are built, so chips, table and CSV all agree.
    let result = excludeResidentsByFacilityType(residents, facilityMap, NON_LICENSED_FACILITY_TYPES)
      .filter(r => {
        if (!includeInactive && r.status !== "active") return false;
        if (residentId && r.id !== residentId) return false;
        if (scopedLLCCodes && !scopedLLCCodes.has(r.llc_id)) return false;
        if (facilityId && r.assigned_facility_id !== facilityId) return false;
        return true;
      });
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(r => residentSearchText(r).includes(q));
    }
    return result;
  }, [residents, facilityMap, scopedLLCCodes, facilityId, residentId, search, includeInactive]);

  // Keep the most recently dated record per resident
  const recordByResident = useMemo(() => {
    const m = {};
    for (const rec of records) {
      if (!m[rec.resident_id] || rec.expiration_date > m[rec.resident_id].expiration_date) {
        m[rec.resident_id] = rec;
      }
    }
    return m;
  }, [records]);

  const asOfDate = useMemo(() => (asOf ? parseISO(asOf) : new Date()), [asOf]);

  // Every resident in scope, with their compliance status. The chips count these
  // — they always show totals for the selected home/LLC, unfiltered by status.
  const rows = useMemo(() => {
    return filteredResidents.map(r => {
      const record = recordByResident[r.id] || null;
      return { resident: r, record, statusKey: complianceStatusOf(record, asOfDate) };
    }).sort((a, b) => {
      // No record first (most urgent), then soonest expiry
      if (!a.record && b.record) return -1;
      if (a.record && !b.record) return 1;
      if (!a.record?.expiration_date) return 1;
      if (!b.record?.expiration_date) return -1;
      return a.record.expiration_date.localeCompare(b.record.expiration_date);
    });
  }, [filteredResidents, recordByResident, asOfDate]);

  // Status filter applies to the table and the CSV only.
  const visibleRows = useMemo(
    () => (complianceStatus === "all" ? rows : rows.filter(r => r.statusKey === complianceStatus)),
    [rows, complianceStatus],
  );

  const counts = useMemo(() => {
    const c = { no_record: 0, missing_expiry: 0, expired: 0, expiring_30: 0, current: 0 };
    for (const row of rows) c[row.statusKey] += 1;
    return c;
  }, [rows]);

  const columns = useMemo(() => ({
    resident: { get: x => `${x.resident.last_name || ""} ${x.resident.first_name || ""}`.trim() },
    facility: { get: x => facilityMap[x.resident.assigned_facility_id]?.name },
    onFile: { get: x => (x.record ? 1 : 0), filterText: x => (x.record ? "Yes" : "No") },
    expiry: { get: x => x.record?.expiration_date, filter: false },
    status: { get: x => badgeFor(x.statusKey, x.record, asOfDate).label },
    document: { get: x => x.record?.document_url, filterText: x => (x.record?.document_url ? "Has document" : "None") },
  }), [facilityMap, asOfDate]);
  const tbl = useTableSort(visibleRows, columns);
  const sortedRows = tbl.sorted;

  const chipClass = (active) =>
    `border rounded-lg px-4 py-2 bg-card text-center transition-colors ${
      active ? "ring-2 ring-primary border-primary" : "hover:bg-accent"
    }`;
  const selectStatus = (key) => onComplianceStatusChange?.(complianceStatus === key ? "all" : key);

  const handleExport = () => exportToCSV(
    sortedRows.map(({ resident: r, record: rec, statusKey }) => ({
      resident: `${r.first_name} ${r.last_name}`,
      facility: facilityMap[r.assigned_facility_id]?.name || "—",
      resident_status: r.status || "—",
      expiration_date: rec?.expiration_date || "—",
      status: badgeFor(statusKey, rec, asOfDate).label,
      document: documentCell(rec),
    })),
    buildReportFilename("lic625", { homeName, llcLabel, complianceStatus }),
  );

  return (
    <div className="p-4">
      {/* Roster scope */}
      <div className="flex items-center gap-2 mb-3">
        <Checkbox
          id="lic625-include-inactive"
          checked={includeInactive}
          onCheckedChange={(v) => setIncludeInactive(v === true)}
        />
        <Label htmlFor="lic625-include-inactive" className="text-xs text-muted-foreground cursor-pointer">
          Include discharged / deceased
        </Label>
      </div>

      {/* Summary chips — always totals for the selected home/LLC; click to filter */}
      <div className="flex flex-wrap gap-3 mb-4">
        <button type="button" onClick={() => onComplianceStatusChange?.("all")} className={chipClass(complianceStatus === "all")}>
          <p className="text-xs text-muted-foreground">Total Residents</p>
          <p className="text-xl font-bold">{rows.length}</p>
        </button>
        {CHIPS.map(chip => (
          <button key={chip.key} type="button" onClick={() => selectStatus(chip.key)} className={chipClass(complianceStatus === chip.key)}>
            <p className="text-xs text-muted-foreground">{chip.label}</p>
            <p className={`text-xl font-bold ${chip.valueClass}`}>{counts[chip.key]}</p>
          </button>
        ))}
        <div className="ml-auto flex items-end">
          <Button size="sm" variant="outline" onClick={handleExport}>
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground mb-2">{scopeCaption}</p>

      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead id="resident" {...tbl}>Resident</SortableHead>
            <SortableHead id="facility" {...tbl}>Facility</SortableHead>
            <SortableHead id="onFile" {...tbl}>625 on File</SortableHead>
            <SortableHead id="expiry" {...tbl}>Expiration Date</SortableHead>
            <SortableHead id="status" {...tbl}>Status</SortableHead>
            <SortableHead id="document" {...tbl}>Document</SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">
                {rows.length === 0
                  ? "No residents found for the selected scope."
                  : "No residents match the selected status."}
              </TableCell>
            </TableRow>
          ) : sortedRows.map(({ resident: r, record: rec, statusKey }) => {
            const badge = badgeFor(statusKey, rec, asOfDate);
            const facilityName = facilityMap[r.assigned_facility_id]?.name;
            return (
              <TableRow key={r.id} className={!rec || !rec.expiration_date ? "bg-gray-50/50" : ""}>
                <TableCell className="font-medium text-xs text-primary">
                  <a href={`/residents/${r.id}`}>{r.first_name} {r.last_name}</a>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{facilityName || "—"}</TableCell>
                <TableCell className="text-xs">{rec ? "Yes" : <span className="text-muted-foreground italic">No</span>}</TableCell>
                <TableCell className="text-xs">
                  {rec?.expiration_date
                    ? safeFormat(rec.expiration_date)
                    : <span className="text-muted-foreground italic">Not set</span>}
                </TableCell>
                <TableCell>
                  <Badge variant="outline" className={`text-xs ${badge.className}`}>{badge.label}</Badge>
                </TableCell>
                <TableCell className="text-xs">
                  {rec?.document_url ? (
                    <StorageLink value={rec.document_url} target="_blank" rel="noreferrer" className="text-primary underline">View</StorageLink>
                  ) : "—"}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
