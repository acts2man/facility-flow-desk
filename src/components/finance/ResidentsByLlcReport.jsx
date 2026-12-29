import { useTableSort } from "@/lib/tableSort";
import SortableHead from "@/components/finance/SortableHead";
import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listAll } from "@/lib/paginatedFetch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Download } from "lucide-react";
import { safeFormat } from "@/lib/financeUtils";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";
import { buildScopedLLCCodes, scopedLLCLabel, buildScopeCaption } from "@/lib/reportScope";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import {
  buildResidentsByLlcRows, groupRowsByLlc, buildResidentsByLlcExport, totalResidents,
  STATUS_FILTERS, DEFAULT_STATUS_FILTER,
} from "@/lib/residentsByLlc";

/**
 * Residents by LLC — one row per resident, grouped under the LLC that owns
 * them (resident.llc_id -> llc.llc_id), with a count beside every heading and
 * a grand total under the table.
 *
 * READ ONLY: no write, no mutation, no schema change. Every rule lives in
 * @/lib/residentsByLlc so it can be tested without a browser; this file only
 * paints it and owns the two controls the report ships itself (Status and LLC).
 *
 * Props mirror the other Resident Data reports on /finance-reports exactly, so
 * the page wires it up the same way.
 *
 * @param {object[]} residents      All resident records (from the page)
 * @param {string[]} scopeLLCIds    LLCs in scope (ScopeSelector)
 * @param {object[]} allLLCs        All LLC records — names and code scoping
 * @param {string}   asOf           As-of date (YYYY-MM-DD), caption only
 * @param {string}   search         Search text from the page's smart filter
 * @param {string|null} facilityId  Optional single home filter
 * @param {string|null} residentId  Optional single resident filter
 * @param {object[]} facilities     All facility records (home names)
 */
export default function ResidentsByLlcReport({
  residents = [], scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [],
}) {
  const [statusFilter, setStatusFilter] = useState(DEFAULT_STATUS_FILTER);
  const [llcFilter, setLlcFilter] = useState("all");
  // Off by default — an LLC with nobody in it is a heading with nothing under it.
  const [showEmptyLlcs, setShowEmptyLlcs] = useState(false);

  // Room numbers. Paginated so this cannot silently truncate if the home count
  // grows past the 1,000-row PostgREST cap (CLAUDE.md §15).
  const { data: rooms = [] } = useQuery({
    queryKey: ["rooms", "residents-by-llc"],
    queryFn: () => listAll("Room"),
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const llcByCode = useMemo(
    () => Object.fromEntries((allLLCs || []).filter(l => l?.llc_id).map(l => [l.llc_id, l])),
    [allLLCs],
  );

  // Residents store llc_id as the LLC code string ("LLC-0001"); null = no filtering.
  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);

  // The in-report LLC dropdown narrows WITHIN the page scope, so it can never
  // widen what the ScopeSelector allows.
  const llcOptions = useMemo(() => {
    const inScope = (allLLCs || []).filter(l => l?.llc_id && (!scopedLLCCodes || scopedLLCCodes.has(l.llc_id)));
    return sortLlcsByLabel(inScope, llcByCode);
  }, [allLLCs, scopedLLCCodes, llcByCode]);

  // A scope change can strand an LLC picked from the previous one.
  const effectiveLlcFilter = useMemo(
    () => (llcFilter !== "all" && !llcOptions.some(l => l.llc_id === llcFilter) ? "all" : llcFilter),
    [llcFilter, llcOptions],
  );

  const rows = useMemo(() => buildResidentsByLlcRows({
    residents, facilities, rooms, llcs: allLLCs,
    statusFilter, scopedLLCCodes, llcFilter: effectiveLlcFilter, facilityId, residentId, search,
  }), [residents, facilities, rooms, allLLCs, statusFilter, scopedLLCCodes, effectiveLlcFilter, facilityId, residentId, search]);

  // Column sort / filter apply to the rows before grouping, so each LLC block is
  // ordered and narrowed the same way; the LLC blocks themselves stay A to Z.
  const sortCols = useMemo(() => ({
    llc: { get: r => r.llcName },
    resident: { get: r => r.name },
    home: { get: r => r.home },
    room: { get: r => r.room },
    moveIn: { get: r => r.moveInDate, filter: false },
    placement: { get: r => r.placementLabel },
  }), []);
  const tbl = useTableSort(rows, sortCols);

  const groups = useMemo(() => groupRowsByLlc(tbl.sorted, {
    includeEmpty: showEmptyLlcs, llcs: allLLCs, scopedLLCCodes, llcFilter: effectiveLlcFilter,
  }), [tbl.sorted, showEmptyLlcs, allLLCs, scopedLLCCodes, effectiveLlcFilter]);

  const total = totalResidents(groups);

  const scopeCaption = buildScopeCaption({
    llcLabel: scopedLLCLabel(scopedLLCCodes, allLLCs),
    homeName: facilityId ? facilityMap[facilityId]?.name : null,
    asOf,
  });

  const statusLabelForCaption = STATUS_FILTERS.find(s => s.value === statusFilter)?.label || "";
  const buildExport = () => buildResidentsByLlcExport(groups, {
    filename: "residents_by_llc",
    title: `Residents by LLC — ${statusLabelForCaption}`,
  });

  return (
    <div className="p-4">
      {/* Controls the report ships itself — the page owns Home and Search. */}
      <div className="flex flex-wrap gap-3 items-end mb-4">
        <div className="min-w-40">
          <Label className="text-xs mb-1 block">Status</Label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {STATUS_FILTERS.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-52">
          <Label className="text-xs mb-1 block">LLC</Label>
          <Select value={effectiveLlcFilter} onValueChange={setLlcFilter}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All LLCs</SelectItem>
              {llcOptions.map(l => (
                <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l, llcByCode)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2 pb-2">
          <Switch id="show-empty-llcs" checked={showEmptyLlcs} onCheckedChange={setShowEmptyLlcs} />
          <Label htmlFor="show-empty-llcs" className="text-xs text-muted-foreground cursor-pointer">
            Show LLCs with no residents
          </Label>
        </div>
        <div className="ml-auto">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">
                <Download className="w-3.5 h-3.5 mr-1" />Export
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => exportCSV(buildExport())}>CSV</DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportXLSX(buildExport())}>Excel (.xlsx)</DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportPDF(buildExport())}>PDF</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <p className="text-xs text-muted-foreground mb-3">{scopeCaption} · {statusLabelForCaption}</p>

      {/* Per-LLC count chips */}
      {groups.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {groups.map(g => (
            <Badge key={g.llcCode || g.llcName} variant="outline" className="text-xs bg-card">
              {g.llcName} · {g.count}
            </Badge>
          ))}
        </div>
      )}

      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead id="llc" {...tbl}>LLC</SortableHead>
            <SortableHead id="resident" {...tbl}>Resident</SortableHead>
            <SortableHead id="home" {...tbl}>Home</SortableHead>
            <SortableHead id="room" {...tbl}>Room</SortableHead>
            <SortableHead id="moveIn" {...tbl}>Move-In Date</SortableHead>
            <SortableHead id="placement" {...tbl}>Placement Type</SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">
                No residents found for the selected filters.
              </TableCell>
            </TableRow>
          ) : (
            <>
              {groups.map(group => (
                <React.Fragment key={group.llcCode || group.llcName}>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableCell colSpan={6} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {group.llcName} · {group.count} resident{group.count === 1 ? "" : "s"}
                    </TableCell>
                  </TableRow>
                  {group.count === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="pl-8 text-xs text-muted-foreground italic py-2">
                        No residents in this LLC.
                      </TableCell>
                    </TableRow>
                  ) : group.rows.map(r => (
                    <TableRow key={r.residentId}>
                      <TableCell className="text-xs text-muted-foreground">{group.llcName}</TableCell>
                      <TableCell className="font-medium text-xs text-primary">
                        <a href={`/residents/${r.residentId}`}>{r.name}</a>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{r.home}</TableCell>
                      <TableCell className="text-xs">{r.room}</TableCell>
                      <TableCell className="text-xs">{r.moveInDate ? safeFormat(r.moveInDate) : "—"}</TableCell>
                      <TableCell className="text-xs">{r.placementLabel}</TableCell>
                    </TableRow>
                  ))}
                </React.Fragment>
              ))}

              {/* Grand total */}
              <TableRow className="bg-foreground text-background font-bold hover:bg-foreground">
                <TableCell colSpan={5} className="text-sm pl-4">
                  Grand Total — {total} resident{total === 1 ? "" : "s"} across {groups.filter(g => g.count > 0).length} LLC{groups.filter(g => g.count > 0).length === 1 ? "" : "s"}
                </TableCell>
                <TableCell className="text-right text-sm font-mono">{total}</TableCell>
              </TableRow>
            </>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
