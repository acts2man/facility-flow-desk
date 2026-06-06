import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { differenceInDays, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download } from "lucide-react";
import { safeFormat, exportToCSV } from "@/lib/financeUtils";

// LIC625Record uses `expiration_date` (confirmed from schema)
function getExpiryBadge(expirationDate, asOf) {
  if (!expirationDate) return { label: "Missing Expiry", className: "bg-gray-100 text-gray-600 border-gray-200" };
  const asOfDate = asOf ? parseISO(asOf) : new Date();
  const days = differenceInDays(parseISO(expirationDate), asOfDate);
  if (days < 0)   return { label: "Expired",             className: "bg-red-100 text-red-700 border-red-200" };
  if (days <= 30) return { label: `Expires in ${days}d`, className: "bg-orange-50 text-orange-600 border-orange-200" };
  return           { label: "Active",                    className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
}

/**
 * @param {string[]} scopeLLCIds   - LLCs in scope (from ScopeSelector)
 * @param {string|null} facilityId - Optional single facility filter
 * @param {object[]} facilities    - All facility records (for name display)
 */
export default function LIC625Report({ residents, scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [] }) {
  const { data: records = [] } = useQuery({
    queryKey: ["lic625-records"],
    queryFn: () => base44.entities.LIC625Record.list(),
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // Residents store llc_id as the LLC code string ("LLC-0001"), but scopeLLCIds contains
  // database ObjectIDs. Build a set of LLC code strings for the scoped LLCs.
  const scopedLLCCodes = useMemo(() => {
    // null = show all (no LLC filtering)
    if (!allLLCs.length) return null;
    if (scopeLLCIds.length >= allLLCs.length) return null;
    const codes = new Set(allLLCs.filter(l => scopeLLCIds.includes(l.id)).map(l => l.llc_id).filter(Boolean));
    return codes.size > 0 ? codes : null;
  }, [allLLCs, scopeLLCIds]);

  const filteredResidents = useMemo(() => {
    let result = residents.filter(r => {
      if (residentId && r.id !== residentId) return false;
      if (scopedLLCCodes && !scopedLLCCodes.has(r.llc_id)) return false;
      if (facilityId && r.assigned_facility_id !== facilityId) return false;
      return true;
    });
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(r => `${r.first_name} ${r.last_name}`.toLowerCase().includes(q));
    }
    return result;
  }, [residents, scopedLLCCodes, facilityId, residentId, search]);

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

  const rows = useMemo(() => {
    return filteredResidents.map(r => ({
      resident: r,
      record: recordByResident[r.id] || null,
    })).sort((a, b) => {
      // No record first (most urgent), then soonest expiry
      if (!a.record && b.record) return -1;
      if (a.record && !b.record) return 1;
      if (!a.record?.expiration_date) return 1;
      if (!b.record?.expiration_date) return -1;
      return a.record.expiration_date.localeCompare(b.record.expiration_date);
    });
  }, [filteredResidents, recordByResident]);

  const asOfDate          = asOf ? parseISO(asOf) : new Date();
  const noRecordCount     = rows.filter(r => !r.record).length;
  const missingExpiryCount= rows.filter(r => r.record && !r.record.expiration_date).length;
  const expiredCount      = rows.filter(r => r.record?.expiration_date && differenceInDays(parseISO(r.record.expiration_date), asOfDate) < 0).length;
  const expiringSoonCount = rows.filter(r => r.record?.expiration_date && differenceInDays(parseISO(r.record.expiration_date), asOfDate) >= 0 && differenceInDays(parseISO(r.record.expiration_date), asOfDate) <= 30).length;

  return (
    <div className="p-4">
      {/* Summary chips */}
      <div className="flex flex-wrap gap-3 mb-4">
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Total Residents</p>
          <p className="text-xl font-bold">{filteredResidents.length}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">No 625 on File</p>
          <p className="text-xl font-bold text-gray-600">{noRecordCount}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Expired</p>
          <p className="text-xl font-bold text-red-600">{expiredCount}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Expiring ≤ 30 Days</p>
          <p className="text-xl font-bold text-orange-600">{expiringSoonCount}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Missing Expiry Date</p>
          <p className="text-xl font-bold text-gray-500">{missingExpiryCount}</p>
        </div>
        <div className="ml-auto flex items-end">
          <Button size="sm" variant="outline" onClick={() => exportToCSV(rows.map(({ resident: r, record: rec }) => ({
            resident: `${r.first_name} ${r.last_name}`,
            facility: facilityMap[r.assigned_facility_id]?.name || "—",
            expiration_date: rec?.expiration_date || "—",
            status: rec ? (getExpiryBadge(rec.expiration_date, asOf).label) : "No Record",
            document_url: rec?.document_url || "—",
          })), "lic625_report.csv")}>
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Resident</TableHead>
            <TableHead>Facility</TableHead>
            <TableHead>625 on File</TableHead>
            <TableHead>Expiration Date</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Document</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">
                No residents found for the selected scope.
              </TableCell>
            </TableRow>
          ) : rows.map(({ resident: r, record: rec }) => {
            const expiryBadge = rec ? getExpiryBadge(rec.expiration_date, asOf) : null;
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
                  {rec ? (
                    <Badge variant="outline" className={`text-xs ${expiryBadge.className}`}>{expiryBadge.label}</Badge>
                  ) : (
                    <Badge variant="outline" className="text-xs bg-gray-100 text-gray-500 border-gray-200">No Record</Badge>
                  )}
                </TableCell>
                <TableCell className="text-xs">
                  {rec?.document_url ? (
                    <a href={rec.document_url} target="_blank" rel="noreferrer" className="text-primary underline">View</a>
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