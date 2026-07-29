import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  BadgeDollarSign, ChevronDown, ChevronUp, ChevronsUpDown, Download, ExternalLink, Search,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { exportCSV } from "@/lib/reportExporters";
import { llcDisplayName } from "@/lib/llcDisplayNames";
import { useFacilityAccess } from "@/lib/facilityAccess";
import {
  formatApprovalDate,
  formatRateMoney,
  rateExceptionReasonLabel,
  rateExceptionVariance,
  rateSuffix,
} from "@/lib/rateException";

// Every ACTIVE billing profile flagged as an approved rate exception, across all
// LLCs. The flag is the boolean column `rate_exception` only — never the reason,
// the notes, or a rate-vs-default comparison (see src/lib/rateException.js).
//
// Facility + LLC are derived through the canonical placement chain
// (Assignment → Bed → Room → Facility → llc_id), falling back to the
// denormalized resident.assigned_facility_id only when a resident has no active
// assignment. Facility-scoped roles (caregiver / home_admin / home_director) see
// only their own homes — the same scope the rest of the app applies.

function SortableHead({ label, sortKey, activeKey, dir, onSort, className = "" }) {
  const isActive = activeKey === sortKey;
  return (
    <TableHead className={className}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
        aria-label={`Sort by ${label}`}
      >
        {label}
        {isActive ? (
          dir === "asc" ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />
        ) : (
          <ChevronsUpDown className="w-3.5 h-3.5 text-muted-foreground/40" />
        )}
      </button>
    </TableHead>
  );
}

const FIVE_MIN = 5 * 60 * 1000;

export default function CustomRatesReport() {
  const [search, setSearch] = useState("");
  const [llcFilter, setLlcFilter] = useState("all");
  const [approverFilter, setApproverFilter] = useState("all");
  const [sortKey, setSortKey] = useState("resident");
  const [sortDir, setSortDir] = useState("asc");

  const { isScoped, allowedFacilityIds, isReady: scopeReady } = useFacilityAccess();

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir(d => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const { data: profiles = [], isLoading } = useQuery({
    queryKey: ["custom-rate-profiles"],
    queryFn: () => base44.entities.BillingProfile.filter({ rate_exception: true, status: "active" }),
    staleTime: FIVE_MIN,
  });

  const { data: residents = [] }   = useQuery({ queryKey: ["residents", "all"],       queryFn: () => base44.entities.Resident.list(),                        staleTime: FIVE_MIN });
  const { data: assignments = [] } = useQuery({ queryKey: ["active-assignments"],     queryFn: () => base44.entities.Assignment.filter({ status: "active" }), staleTime: FIVE_MIN });
  const { data: beds = [] }        = useQuery({ queryKey: ["all-beds"],               queryFn: () => base44.entities.Bed.list(),                             staleTime: FIVE_MIN });
  const { data: rooms = [] }       = useQuery({ queryKey: ["all-rooms"],              queryFn: () => base44.entities.Room.list(),                            staleTime: FIVE_MIN });
  const { data: facilities = [] }  = useQuery({ queryKey: ["facilities"],             queryFn: () => base44.entities.Facility.list(),                        staleTime: FIVE_MIN });
  const { data: llcs = [] }        = useQuery({ queryKey: ["llcs"],                   queryFn: () => base44.entities.LLC.list("name"),                       staleTime: FIVE_MIN });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bedMap      = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])),      [beds]);
  const roomMap     = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])),     [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const llcByCode   = useMemo(() => Object.fromEntries(llcs.map(l => [l.llc_id, l])),   [llcs]);
  const activeAssignmentByResident = useMemo(
    () => Object.fromEntries(assignments.map(a => [a.resident_id, a])),
    [assignments],
  );

  // Assignment → Bed → Room → Facility. Falls back to the denormalized
  // resident.assigned_facility_id (display convenience only) when the resident
  // has no active assignment — e.g. a profile still active post-discharge.
  const facilityForResident = (residentId) => {
    const assignment = activeAssignmentByResident[residentId];
    const bed = assignment ? bedMap[assignment.bed_id] : null;
    const room = bed ? roomMap[bed.room_id] : null;
    const viaChain = room ? facilityMap[room.facility_id] : null;
    if (viaChain) return viaChain;
    const fallbackId = residentMap[residentId]?.assigned_facility_id;
    return fallbackId ? facilityMap[fallbackId] || null : null;
  };

  const rows = useMemo(() => profiles.map(p => {
    const resident = residentMap[p.resident_id] || null;
    const facility = facilityForResident(p.resident_id);
    const llc = facility?.llc_id ? llcByCode[facility.llc_id] : null;
    const variance = rateExceptionVariance(p);
    return {
      profile: p,
      residentId: p.resident_id,
      residentName: resident ? `${resident.first_name} ${resident.last_name}`.trim() : "",
      facilityId: facility?.id || null,
      facilityName: facility?.name || "",
      llcCode: facility?.llc_id || "",
      llcName: facility?.llc_id ? llcDisplayName(llc || facility.llc_id) : "",
      payer: p.payer_name || "",
      rate: Number(p.rate_amount) || 0,
      suffix: rateSuffix(p.rate_type),
      standardRate:
        p.rate_exception_standard_rate === null || p.rate_exception_standard_rate === undefined
          ? null
          : Number(p.rate_exception_standard_rate),
      varianceDollars: variance?.dollars ?? null,
      variancePercent: variance?.percent ?? null,
      approvedBy: p.rate_exception_authorized_by || "",
      reason: rateExceptionReasonLabel(p.rate_exception_reason) || "",
      approvedAt: p.rate_exception_approved_at || null,
    };
  }), [profiles, residentMap, activeAssignmentByResident, bedMap, roomMap, facilityMap, llcByCode]);

  // Facility scoping — narrows only, never widens. A scoped user with no
  // resolved facility list sees nothing rather than everything.
  const scopedRows = useMemo(() => {
    if (!isScoped) return rows;
    const allowed = new Set(allowedFacilityIds || []);
    return rows.filter(r => r.facilityId && allowed.has(r.facilityId));
  }, [rows, isScoped, allowedFacilityIds]);

  const llcOptions = useMemo(() => {
    const seen = new Map();
    scopedRows.forEach(r => { if (r.llcCode && !seen.has(r.llcCode)) seen.set(r.llcCode, r.llcName || r.llcCode); });
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [scopedRows]);

  const approverOptions = useMemo(
    () => [...new Set(scopedRows.map(r => r.approvedBy).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [scopedRows],
  );

  const filtered = useMemo(() => scopedRows.filter(r => {
    if (llcFilter !== "all" && r.llcCode !== llcFilter) return false;
    if (approverFilter !== "all" && r.approvedBy !== approverFilter) return false;
    if (search.trim() && !r.residentName.toLowerCase().includes(search.trim().toLowerCase())) return false;
    return true;
  }), [scopedRows, llcFilter, approverFilter, search]);

  const sorted = useMemo(() => {
    const dir = sortDir === "asc" ? 1 : -1;
    const cmpStr = (a, b) => (a || "").localeCompare(b || "", undefined, { sensitivity: "base" });
    // null numbers / dates sort last in BOTH directions.
    const cmpNullableNum = (a, b) => {
      if (a === null && b === null) return 0;
      if (a === null) return 1;
      if (b === null) return -1;
      return dir * (a - b);
    };
    return [...filtered].sort((a, b) => {
      switch (sortKey) {
        case "facility":  return dir * cmpStr(a.facilityName, b.facilityName);
        case "llc":       return dir * cmpStr(a.llcName, b.llcName);
        case "payer":     return dir * cmpStr(a.payer, b.payer);
        case "rate":      return dir * (a.rate - b.rate);
        case "standard":  return cmpNullableNum(a.standardRate, b.standardRate);
        case "variance":  return cmpNullableNum(a.varianceDollars, b.varianceDollars);
        case "approver":  return dir * cmpStr(a.approvedBy, b.approvedBy);
        case "reason":    return dir * cmpStr(a.reason, b.reason);
        case "approved":  return cmpNullableNum(
          a.approvedAt ? Date.parse(`${a.approvedAt}T00:00:00`) : null,
          b.approvedAt ? Date.parse(`${b.approvedAt}T00:00:00`) : null,
        );
        case "resident":
        default:          return dir * cmpStr(a.residentName, b.residentName);
      }
    });
  }, [filtered, sortKey, sortDir]);

  const formatVariance = (row) => {
    if (row.varianceDollars === null) return "";
    const money = formatRateMoney(Math.abs(row.varianceDollars));
    const sign = row.varianceDollars < 0 ? "−" : row.varianceDollars > 0 ? "+" : "";
    const pct = row.variancePercent === null ? null : `${row.variancePercent > 0 ? "+" : row.variancePercent < 0 ? "−" : ""}${Math.abs(row.variancePercent).toFixed(1)}%`;
    return `${sign}${money}${pct ? ` (${pct})` : ""}`;
  };

  const handleExport = () => {
    exportCSV({
      filename: "custom-rates",
      headers: [
        "Resident", "Facility", "LLC", "Payer", "Rate", "Rate Unit", "Standard Rate",
        "Variance ($)", "Variance (%)", "Approved By", "Reason", "Approval Date",
      ],
      rows: sorted.map(r => [
        r.residentName,
        r.facilityName,
        r.llcName,
        r.payer,
        r.rate.toFixed(2),
        r.suffix.replace(/^\//, ""),
        r.standardRate === null ? "" : r.standardRate.toFixed(2),
        r.varianceDollars === null ? "" : r.varianceDollars.toFixed(2),
        r.variancePercent === null ? "" : r.variancePercent.toFixed(1),
        r.approvedBy,
        r.reason,
        r.approvedAt || "",
      ]),
    });
  };

  const loading = isLoading || (isScoped && !scopeReady);

  return (
    <div>
      <PageHeader
        title="Custom Rates"
        description="Active billing profiles billing at an approved exception to the standard rate"
      />

      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            placeholder="Search resident..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>
        <Select value={llcFilter} onValueChange={setLlcFilter}>
          <SelectTrigger className="w-48 h-8 text-xs"><SelectValue placeholder="All LLCs" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All LLCs</SelectItem>
            {llcOptions.map(([code, name]) => (
              <SelectItem key={code} value={code}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={approverFilter} onValueChange={setApproverFilter}>
          <SelectTrigger className="w-44 h-8 text-xs"><SelectValue placeholder="All approvers" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All approvers</SelectItem>
            {approverOptions.map(name => (
              <SelectItem key={name} value={name}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" className="h-8 text-xs" onClick={handleExport} disabled={sorted.length === 0}>
          <Download className="w-3.5 h-3.5 mr-1.5" />Export CSV
        </Button>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : sorted.length === 0 ? (
            <EmptyState
              icon={BadgeDollarSign}
              title="No custom rates"
              description="No active billing profile is flagged as an approved rate exception. Flag one from the resident's Billing tab."
            />
          ) : (
            /* Horizontal scrolling at narrow widths comes from the shadcn Table
               primitive, which wraps every table in its own
               `div.relative.w-full.overflow-auto` — the enclosing div here is
               belt-and-braces, not the scroller.
               min-w-max sizes the table to max-content so cells keep their
               natural width instead of being squeezed into two-line wraps
               ("Kathleen / Martin") on a phone: at 380px it takes the table from
               500px to 634px and the swipe range from 146px to 280px, with every
               column reachable. At >=1024px the card is wider than max-content,
               so w-full still wins and nothing changes. */
            <div className="overflow-x-auto">
              <Table className="min-w-max">
                <TableHeader>
                  <TableRow>
                    <SortableHead label="Resident" sortKey="resident" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortableHead label="Facility" sortKey="facility" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortableHead label="LLC" sortKey="llc" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="hidden lg:table-cell" />
                    <SortableHead label="Payer" sortKey="payer" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortableHead label="Rate" sortKey="rate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortableHead label="Standard" sortKey="standard" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="hidden md:table-cell" />
                    <SortableHead label="Variance" sortKey="variance" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="hidden md:table-cell" />
                    <SortableHead label="Approved by" sortKey="approver" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortableHead label="Reason" sortKey="reason" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="hidden lg:table-cell" />
                    <SortableHead label="Approved" sortKey="approved" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="hidden lg:table-cell" />
                    <TableHead className="w-16" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.map(r => (
                    <TableRow key={r.profile.id}>
                      <TableCell className="text-sm font-medium">
                        {r.residentName || <span className="text-muted-foreground italic">Unknown</span>}
                      </TableCell>
                      <TableCell className="text-xs">{r.facilityName || "—"}</TableCell>
                      <TableCell className="hidden lg:table-cell text-xs">{r.llcName || "—"}</TableCell>
                      <TableCell className="text-xs">{r.payer || "—"}</TableCell>
                      <TableCell className="font-mono text-xs whitespace-nowrap">
                        {formatRateMoney(r.rate)}<span className="text-muted-foreground">{r.suffix}</span>
                      </TableCell>
                      <TableCell className="hidden md:table-cell font-mono text-xs whitespace-nowrap">
                        {r.standardRate === null
                          ? <span className="text-muted-foreground">—</span>
                          : <>{formatRateMoney(r.standardRate)}<span className="text-muted-foreground">{r.suffix}</span></>}
                      </TableCell>
                      <TableCell className="hidden md:table-cell font-mono text-xs whitespace-nowrap">
                        {r.varianceDollars === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className={r.varianceDollars < 0 ? "text-violet-700 dark:text-violet-300" : ""}>
                            {formatVariance(r)}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">{r.approvedBy || "—"}</TableCell>
                      <TableCell className="hidden lg:table-cell text-xs">{r.reason || "—"}</TableCell>
                      <TableCell className="hidden lg:table-cell text-xs whitespace-nowrap">
                        {formatApprovalDate(r.approvedAt) || "—"}
                      </TableCell>
                      <TableCell>
                        <Link
                          to={`/residents/${r.residentId}?tab=billing`}
                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                        >
                          <ExternalLink className="w-3 h-3" />View
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {!loading && sorted.length > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">
          {sorted.length} flagged profile{sorted.length !== 1 ? "s" : ""}
          {sorted.length !== scopedRows.length ? ` of ${scopedRows.length}` : ""}
        </p>
      )}
    </div>
  );
}
