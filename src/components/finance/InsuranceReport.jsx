import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { differenceInDays, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download } from "lucide-react";
import { safeFormat, exportToCSV } from "@/lib/financeUtils";

function getExpiryBadge(expirationDate, asOf) {
  if (!expirationDate) return { label: "Missing Expiry", className: "bg-gray-100 text-gray-600 border-gray-200" };
  const asOfDate = asOf ? parseISO(asOf) : new Date();
  const days = differenceInDays(parseISO(expirationDate), asOfDate);
  if (days < 0)   return { label: "Expired",             className: "bg-red-100 text-red-700 border-red-200" };
  if (days <= 30) return { label: `Expires in ${days}d`, className: "bg-orange-50 text-orange-600 border-orange-200" };
  return           { label: "Active",                    className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
}

/**
 * @param {string[]} scopeLLCIds      - LLCs in scope (from ScopeSelector)
 * @param {string|null} facilityId    - Optional single facility filter
 * @param {object[]} facilities       - All facility records (for name display)
 */
export default function InsuranceReport({ residents, scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [] }) {
  const { data: policies = [] } = useQuery({
    queryKey: ["insurance-policies"],
    queryFn: () => base44.entities.InsurancePolicy.list(),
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
      // If a specific resident is selected via smart filter, only show that one
      if (residentId && r.id !== residentId) return false;
      // LLC scope check using the code string (e.g. "LLC-0001")
      if (scopedLLCCodes && !scopedLLCCodes.has(r.llc_id)) return false;
      // Facility filter
      if (facilityId && r.assigned_facility_id !== facilityId) return false;
      return true;
    });
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(r => `${r.first_name} ${r.last_name}`.toLowerCase().includes(q));
    }
    return result;
  }, [residents, scopedLLCCodes, facilityId, residentId, search]);

  const policiesByResident = useMemo(() => {
    const m = {};
    for (const p of policies) {
      if (!m[p.resident_id]) m[p.resident_id] = [];
      m[p.resident_id].push(p);
    }
    return m;
  }, [policies]);

  const rows = useMemo(() => {
    const result = [];
    for (const r of filteredResidents) {
      const rPolicies = policiesByResident[r.id] || [];
      if (rPolicies.length === 0) {
        result.push({ resident: r, policy: null });
      } else {
        for (const p of rPolicies) {
          result.push({ resident: r, policy: p });
        }
      }
    }
    return result.sort((a, b) => {
      if (!a.policy && b.policy) return -1;
      if (a.policy && !b.policy) return 1;
      if (!a.policy?.insurance_expiration_date) return 1;
      if (!b.policy?.insurance_expiration_date) return -1;
      return a.policy.insurance_expiration_date.localeCompare(b.policy.insurance_expiration_date);
    });
  }, [filteredResidents, policiesByResident]);

  const asOfDate          = asOf ? parseISO(asOf) : new Date();
  const noPolicyCount     = rows.filter(r => !r.policy).length;
  const missingExpiryCount= rows.filter(r => r.policy && !r.policy.insurance_expiration_date).length;
  const expiredCount      = rows.filter(r => r.policy?.insurance_expiration_date && differenceInDays(parseISO(r.policy.insurance_expiration_date), asOfDate) < 0).length;
  const expiringSoonCount = rows.filter(r => r.policy?.insurance_expiration_date && differenceInDays(parseISO(r.policy.insurance_expiration_date), asOfDate) >= 0 && differenceInDays(parseISO(r.policy.insurance_expiration_date), asOfDate) <= 30).length;

  return (
    <div className="p-4">
      {/* Summary chips */}
      <div className="flex flex-wrap gap-3 mb-4">
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Total Residents</p>
          <p className="text-xl font-bold">{filteredResidents.length}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">No Policy on File</p>
          <p className="text-xl font-bold text-gray-600">{noPolicyCount}</p>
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
          <Button size="sm" variant="outline" onClick={() => exportToCSV(rows.map(({ resident: r, policy: p }) => ({
            resident: `${r.first_name} ${r.last_name}`,
            facility: facilityMap[r.assigned_facility_id]?.name || "—",
            policy_name: p?.policy_name || "—",
            policy_number: p?.policy_number || "—",
            start_date: p?.insurance_start_date || "—",
            expiration_date: p?.insurance_expiration_date || "—",
            status: p?.status || "No Policy",
            is_primary: p?.is_primary ? "Yes" : "No",
          })), "insurance_report.csv")}>
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Resident</TableHead>
            <TableHead>Facility</TableHead>
            <TableHead>Policy Name</TableHead>
            <TableHead>Policy #</TableHead>
            <TableHead>Primary</TableHead>
            <TableHead>Start Date</TableHead>
            <TableHead>Expiration Date</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} className="text-center text-sm text-muted-foreground py-8">
                No residents found for the selected scope.
              </TableCell>
            </TableRow>
          ) : rows.map(({ resident: r, policy: p }, i) => {
            const expiryBadge = p ? getExpiryBadge(p.insurance_expiration_date, asOf) : null;
            const facilityName = facilityMap[r.assigned_facility_id]?.name;
            return (
              <TableRow key={`${r.id}-${i}`} className={!p || !p.insurance_expiration_date ? "bg-gray-50/50" : ""}>
                <TableCell className="font-medium text-xs text-primary">
                  <a href={`/residents/${r.id}`}>{r.first_name} {r.last_name}</a>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{facilityName || "—"}</TableCell>
                <TableCell className="text-xs">{p?.policy_name || <span className="text-muted-foreground italic">No policy on file</span>}</TableCell>
                <TableCell className="text-xs font-mono">{p?.policy_number || "—"}</TableCell>
                <TableCell className="text-xs">{p ? (p.is_primary ? "Yes" : "No") : "—"}</TableCell>
                <TableCell className="text-xs">{p?.insurance_start_date ? safeFormat(p.insurance_start_date) : "—"}</TableCell>
                <TableCell className="text-xs">
                  {p?.insurance_expiration_date
                    ? safeFormat(p.insurance_expiration_date)
                    : <span className="text-muted-foreground italic">Not set</span>}
                </TableCell>
                <TableCell>
                  {p ? (
                    <Badge variant="outline" className={`text-xs ${expiryBadge.className}`}>{expiryBadge.label}</Badge>
                  ) : (
                    <Badge variant="outline" className="text-xs bg-gray-100 text-gray-500 border-gray-200">No Policy</Badge>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}