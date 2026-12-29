import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Download } from "lucide-react";
import { useTableSort } from "@/lib/tableSort";
import SortableHead from "@/components/finance/SortableHead";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";
import { buildScopedLLCCodes, scopedLLCLabel, buildScopeCaption } from "@/lib/reportScope";
import { STATUS_FILTERS, DEFAULT_STATUS_FILTER } from "@/lib/residentsByLlc";
import {
  buildPcpPharmacyRows, summarizePcp, summarizePharmacy, buildPcpPharmacyExport,
  PCP_FILTERS, NOT_RECORDED,
} from "@/lib/residentsByPcpPharmacy";

/**
 * Residents by PCP and Pharmacy — one row per resident, with the PCP and the
 * pharmacy recorded on the resident, plus a count per PCP and per pharmacy.
 * READ ONLY. Rules live in @/lib/residentsByPcpPharmacy. Props mirror the other
 * Resident Data reports on /finance-reports.
 */
export default function ResidentsByPcpPharmacyReport({
  residents = [], scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [],
}) {
  const [statusFilter, setStatusFilter] = useState(DEFAULT_STATUS_FILTER);
  const [pcpFilter, setPcpFilter] = useState("all");
  const [pharmacyFilter, setPharmacyFilter] = useState("all");

  const { data: pharmacies = [] } = useQuery({
    queryKey: ["pharmacy", "residents-pcp-pharmacy"],
    queryFn: () => base44.entities.Pharmacy.list(),
  });

  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  const args = { residents, facilities, pharmacies, statusFilter, scopedLLCCodes, facilityId, residentId, search };
  // Summaries ignore the PCP / pharmacy dropdowns so the counts always show the whole picture.
  const baseRows = useMemo(() => buildPcpPharmacyRows(args), // eslint-disable-line react-hooks/exhaustive-deps
    [residents, facilities, pharmacies, statusFilter, scopedLLCCodes, facilityId, residentId, search]);
  const rows = useMemo(() => buildPcpPharmacyRows({ ...args, pcpFilter, pharmacyFilter }), // eslint-disable-line react-hooks/exhaustive-deps
    [residents, facilities, pharmacies, statusFilter, scopedLLCCodes, facilityId, residentId, search, pcpFilter, pharmacyFilter]);

  const sortCols = {
    resident: { get: r => r.name },
    home: { get: r => r.home },
    pcp: { get: r => r.pcpLabel },
    doctor: { get: r => r.doctor },
    pharmacy: { get: r => r.pharmacy },
  };
  const tbl = useTableSort(rows, sortCols);
  const shownRows = tbl.sorted;

  const pcpSummary = useMemo(() => summarizePcp(baseRows), [baseRows]);
  const pharmacySummary = useMemo(() => summarizePharmacy(baseRows), [baseRows]);
  const pharmacyOptions = useMemo(() => pharmacySummary.map(s => s.label), [pharmacySummary]);

  const scopeCaption = buildScopeCaption({
    llcLabel: scopedLLCLabel(scopedLLCCodes, allLLCs),
    homeName: facilityId ? facilityMap[facilityId]?.name : null,
    asOf,
  });
  const statusLabelForCaption = STATUS_FILTERS.find(s => s.value === statusFilter)?.label || "";
  const buildExport = () => buildPcpPharmacyExport(shownRows);

  return (
    <div className="p-4">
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
          <Label className="text-xs mb-1 block">PCP</Label>
          <Select value={pcpFilter} onValueChange={setPcpFilter}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PCP_FILTERS.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-52">
          <Label className="text-xs mb-1 block">Pharmacy</Label>
          <Select value={pharmacyFilter} onValueChange={setPharmacyFilter}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All pharmacies</SelectItem>
              {pharmacyOptions.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="ml-auto">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline"><Download className="w-3.5 h-3.5 mr-1" />Export</Button>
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

      <div className="mb-3">
        <p className="text-xs font-semibold mb-1">PCPs</p>
        <div className="flex flex-wrap gap-2">
          {pcpSummary.map(s => (
            <Badge key={s.label} variant="outline" className="text-xs bg-card">{s.label} · {s.count}</Badge>
          ))}
        </div>
      </div>
      <div className="mb-4">
        <p className="text-xs font-semibold mb-1">Pharmacies</p>
        <div className="flex flex-wrap gap-2">
          {pharmacySummary.map(s => (
            <Badge key={s.label} variant="outline" className="text-xs bg-card">{s.label} · {s.count}</Badge>
          ))}
        </div>
        {pharmacySummary.find(s => s.label === NOT_RECORDED) && (
          <p className="text-xs text-muted-foreground mt-1">
            "{NOT_RECORDED}" means no pharmacy is picked on the resident's MAR tab. Nothing is guessed from other records.
          </p>
        )}
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead id="resident" {...tbl}>Resident</SortableHead>
            <SortableHead id="home" {...tbl}>Home</SortableHead>
            <SortableHead id="pcp" {...tbl}>PCP</SortableHead>
            <SortableHead id="doctor" {...tbl}>Doctor / clinic</SortableHead>
            <SortableHead id="pharmacy" {...tbl}>Pharmacy</SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shownRows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-8">
                No residents found for the selected filters.
              </TableCell>
            </TableRow>
          ) : (
            <>
              {shownRows.map(r => (
                <TableRow key={r.residentId}>
                  <TableCell className="font-medium text-xs text-primary">
                    <a href={`/residents/${r.residentId}`}>{r.name}</a>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{r.home}</TableCell>
                  <TableCell className="text-xs">
                    {r.pcpLabel}{r.pcpNote ? <span className="text-muted-foreground"> ({r.pcpNote})</span> : null}
                  </TableCell>
                  <TableCell className="text-xs">{r.doctor || "—"}</TableCell>
                  <TableCell className="text-xs">{r.pharmacy}</TableCell>
                </TableRow>
              ))}
              <TableRow className="bg-foreground text-background font-bold hover:bg-foreground">
                <TableCell colSpan={5} className="text-sm pl-4">
                  Total — {shownRows.length} resident{shownRows.length === 1 ? "" : "s"}
                </TableCell>
              </TableRow>
            </>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
