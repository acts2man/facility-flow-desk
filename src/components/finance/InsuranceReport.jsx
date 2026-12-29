import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { differenceInDays, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download, ArrowUp, ArrowDown, CornerDownRight, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { buildCarrierOptions, residentMatchesCarriers } from "@/lib/insuranceCarrierFilter";
import { safeFormat, exportToCSV } from "@/lib/financeUtils";
import { buildScopedLLCCodes, scopedLLCLabel, buildScopeCaption, buildReportFilename } from "@/lib/reportScope";
import { residentSearchText } from "@/lib/residentName";

function getExpiryBadge(expirationDate, asOf) {
  if (!expirationDate) return { label: "Missing Expiry", className: "bg-gray-100 text-gray-600 border-gray-200" };
  const asOfDate = asOf ? parseISO(asOf) : new Date();
  const days = differenceInDays(parseISO(expirationDate), asOfDate);
  if (days < 0)   return { label: "Expired",             className: "bg-red-100 text-red-700 border-red-200" };
  if (days <= 30) return { label: `Expires in ${days}d`, className: "bg-orange-50 text-orange-600 border-orange-200" };
  return           { label: "Active",                    className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
}

// Classify a single policy into one status segment based on its expiration date.
function policySegment(policy, asOfDate) {
  if (!policy?.insurance_expiration_date) return "missing";
  const days = differenceInDays(parseISO(policy.insurance_expiration_date), asOfDate);
  if (days < 0) return "expired";
  if (days <= 30) return "expiring";
  return "active";
}

// A resident matches a segment if ANY of their policies fall in it.
// Zero policies => "no_policy".
function residentSegments(policies, asOfDate) {
  if (!policies.length) return new Set(["no_policy"]);
  const set = new Set();
  for (const p of policies) set.add(policySegment(p, asOfDate));
  return set;
}

// Order policies so the "primary" policy is first:
// is_primary wins; otherwise the most recent by start date.
function orderPolicies(policies) {
  return [...policies].sort((a, b) => {
    if (a.is_primary && !b.is_primary) return -1;
    if (!a.is_primary && b.is_primary) return 1;
    return (b.insurance_start_date || "").localeCompare(a.insurance_start_date || "");
  });
}

const STATUS_RANK = { expired: 0, expiring: 1, missing: 2, active: 3, no_policy: 4 };

const CARDS = [
  { key: "no_policy", label: "No Policy on File", valueClass: "text-gray-600" },
  { key: "expired",   label: "Expired",           valueClass: "text-red-600" },
  { key: "expiring",  label: "Expiring ≤ 30 Days", valueClass: "text-orange-600" },
  { key: "missing",   label: "Missing Expiry Date", valueClass: "text-gray-500" },
  { key: "active",    label: "Active Policy",      valueClass: "text-emerald-600" },
];

const COLUMNS = [
  { key: "resident",        label: "Resident" },
  { key: "facility",        label: "Facility" },
  { key: "policy_name",     label: "Policy Name" },
  { key: "policy_number",   label: "Policy #" },
  { key: "primary",         label: "Primary" },
  { key: "start_date",      label: "Start Date" },
  { key: "expiration_date", label: "Expiration Date" },
  { key: "status",          label: "Status" },
];

/**
 * @param {string[]} scopeLLCIds      - LLCs in scope (from ScopeSelector)
 * @param {string|null} facilityId    - Optional single facility filter
 * @param {object[]} facilities       - All facility records (for name display)
 */
export default function InsuranceReport({ residents, scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [] }) {
  const [cardFilter, setCardFilter] = useState(null);
  const [selectedCarriers, setSelectedCarriers] = useState([]);
  const [sortKey, setSortKey] = useState("resident");
  const [sortDir, setSortDir] = useState("asc");

  const { data: policies = [] } = useQuery({
    queryKey: ["insurance-policies"],
    queryFn: () => base44.entities.InsurancePolicy.list(),
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const asOfDate = useMemo(() => (asOf ? parseISO(asOf) : new Date()), [asOf]);

  // Residents store llc_id as the LLC code string ("LLC-0001"). null = no filtering.
  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);

  const homeName = facilityId ? facilityMap[facilityId]?.name : null;
  const llcLabel = scopedLLCLabel(scopedLLCCodes, allLLCs);
  const scopeCaption = buildScopeCaption({ llcLabel, homeName, asOf });

  // Data-fetch layer filter: inactive residents are ALWAYS excluded so both the
  // summary cards and the table operate on the same active-only set.
  const filteredResidents = useMemo(() => {
    let result = residents.filter(r => {
      if (r.status !== "active") return false;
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
      result = result.filter(r => residentSearchText(r).includes(q));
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

  // Carrier options come from the residents in scope (before the carrier filter itself).
  const carrierOptions = useMemo(
    () => buildCarrierOptions(filteredResidents.flatMap(r => policiesByResident[r.id] || [])),
    [filteredResidents, policiesByResident]
  );
  const toggleCarrier = (key) =>
    setSelectedCarriers(prev => (prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]));

  // One grouped row per resident.
  const residentRows = useMemo(() => {
    return filteredResidents
      .filter(r => residentMatchesCarriers(policiesByResident[r.id] || [], selectedCarriers))
      .map(r => {
      const ordered = orderPolicies(policiesByResident[r.id] || []);
      return {
        resident: r,
        facilityName: facilityMap[r.assigned_facility_id]?.name || "",
        policies: ordered,
        primary: ordered[0] || null,
        extras: ordered.slice(1),
        segments: residentSegments(ordered, asOfDate),
      };
    });
  }, [filteredResidents, policiesByResident, facilityMap, asOfDate, selectedCarriers]);

  // Summary counts are RESIDENT counts so they reconcile with the grouped table.
  const counts = useMemo(() => {
    const c = { no_policy: 0, expired: 0, expiring: 0, missing: 0, active: 0 };
    for (const row of residentRows) {
      for (const seg of row.segments) c[seg] += 1;
    }
    return c;
  }, [residentRows]);

  // Card filter -> visible rows.
  const filteredRows = useMemo(() => {
    if (!cardFilter) return residentRows;
    return residentRows.filter(row => row.segments.has(cardFilter));
  }, [residentRows, cardFilter]);

  const sortValue = (row, key) => {
    const p = row.primary;
    switch (key) {
      case "resident":        return `${row.resident.last_name || ""} ${row.resident.first_name || ""}`.trim().toLowerCase();
      case "facility":        return row.facilityName.toLowerCase();
      case "policy_name":     return (p?.policy_name || "").toLowerCase();
      case "policy_number":   return (p?.policy_number || "").toLowerCase();
      case "primary":         return p?.is_primary ? 1 : 0;
      case "start_date":      return p?.insurance_start_date || "";
      case "expiration_date": return p?.insurance_expiration_date || "";
      case "status":          return p ? STATUS_RANK[policySegment(p, asOfDate)] : STATUS_RANK.no_policy;
      default:                return "";
    }
  };

  const sortedRows = useMemo(() => {
    const arr = [...filteredRows];
    arr.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      let cmp;
      if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
      else cmp = String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return arr;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredRows, sortKey, sortDir, asOfDate]);

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir(d => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const toggleCard = (key) => setCardFilter(prev => (prev === key ? null : key));

  const handleExport = () => {
    const data = [];
    for (const row of sortedRows) {
      const r = row.resident;
      if (row.policies.length === 0) {
        data.push({
          resident: `${r.first_name} ${r.last_name}`,
          facility: row.facilityName || "—",
          policy_name: "—",
          policy_number: "—",
          is_primary: "—",
          start_date: "—",
          expiration_date: "—",
          status: "No Policy",
        });
      } else {
        row.policies.forEach(p => {
          data.push({
            resident: `${r.first_name} ${r.last_name}`,
            facility: row.facilityName || "—",
            policy_name: p.policy_name || "—",
            policy_number: p.policy_number || "—",
            is_primary: p.is_primary ? "Yes" : "No",
            start_date: p.insurance_start_date || "—",
            expiration_date: p.insurance_expiration_date || "—",
            status: getExpiryBadge(p.insurance_expiration_date, asOf).label,
          });
        });
      }
    }
    exportToCSV(data, buildReportFilename("insurance", { homeName, llcLabel }));
  };

  const SortHeader = ({ colKey, label }) => (
    <TableHead>
      <button
        type="button"
        onClick={() => toggleSort(colKey)}
        className="inline-flex items-center gap-1 hover:text-foreground select-none"
      >
        {label}
        {sortKey === colKey && (sortDir === "asc"
          ? <ArrowUp className="w-3 h-3" />
          : <ArrowDown className="w-3 h-3" />)}
      </button>
    </TableHead>
  );

  return (
    <div className="p-4">
      {/* Summary cards — clickable toggles that filter the table */}
      <div className="flex flex-wrap gap-3 mb-4">
        <button
          type="button"
          onClick={() => setCardFilter(null)}
          className={`border rounded-lg px-4 py-2 bg-card text-center transition-colors ${
            cardFilter === null ? "ring-2 ring-primary border-primary" : "hover:bg-accent"
          }`}
        >
          <p className="text-xs text-muted-foreground">Total Residents</p>
          <p className="text-xl font-bold">{residentRows.length}</p>
        </button>
        {CARDS.map(card => (
          <button
            key={card.key}
            type="button"
            onClick={() => toggleCard(card.key)}
            className={`border rounded-lg px-4 py-2 bg-card text-center transition-colors ${
              cardFilter === card.key ? "ring-2 ring-primary border-primary" : "hover:bg-accent"
            }`}
          >
            <p className="text-xs text-muted-foreground">{card.label}</p>
            <p className={`text-xl font-bold ${card.valueClass}`}>{counts[card.key]}</p>
          </button>
        ))}
        <div className="ml-auto flex items-end">
          <Button size="sm" variant="outline" onClick={handleExport}>
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" type="button">
              {selectedCarriers.length ? `Insurance type (${selectedCarriers.length})` : "Insurance type: All"}
              <ChevronDown className="w-3.5 h-3.5 ml-1" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 max-h-72 overflow-y-auto p-2">
            {carrierOptions.length === 0 ? (
              <p className="text-xs text-muted-foreground p-2">No insurance policies on file.</p>
            ) : carrierOptions.map(opt => (
              <label key={opt.key} className="flex items-center gap-2 px-2 py-1 text-xs rounded hover:bg-accent cursor-pointer">
                <Checkbox checked={selectedCarriers.includes(opt.key)} onCheckedChange={() => toggleCarrier(opt.key)} />
                {opt.label}
              </label>
            ))}
          </PopoverContent>
        </Popover>
        {selectedCarriers.length > 0 && (
          <Button size="sm" variant="ghost" type="button" onClick={() => setSelectedCarriers([])}>Clear</Button>
        )}
      </div>

      <p className="text-xs text-muted-foreground mb-2">{scopeCaption}</p>

      <Table>
        <TableHeader>
          <TableRow>
            {COLUMNS.map(col => <SortHeader key={col.key} colKey={col.key} label={col.label} />)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sortedRows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={COLUMNS.length} className="text-center text-sm text-muted-foreground py-8">
                {cardFilter ? "No residents match the selected filter." : "No residents found for the selected scope."}
              </TableCell>
            </TableRow>
          ) : sortedRows.map(row => {
            const r = row.resident;
            const hasPolicies = row.policies.length > 0;
            const primary = row.primary;
            const primaryBadge = primary ? getExpiryBadge(primary.insurance_expiration_date, asOf) : null;
            return (
              <React.Fragment key={r.id}>
                {/* Primary line (or "no policy" line) */}
                <TableRow className={`border-t-2 ${!hasPolicies ? "bg-gray-50/50" : ""}`}>
                  <TableCell className="font-medium text-xs text-primary align-top">
                    <a href={`/residents/${r.id}`}>{r.first_name} {r.last_name}</a>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground align-top">{row.facilityName || "—"}</TableCell>
                  <TableCell className="text-xs align-top">
                    {primary?.policy_name || <span className="text-muted-foreground italic">No policy on file</span>}
                  </TableCell>
                  <TableCell className="text-xs font-mono align-top">{primary?.policy_number || "—"}</TableCell>
                  <TableCell className="text-xs align-top">{primary ? (primary.is_primary ? "Yes" : "No") : "—"}</TableCell>
                  <TableCell className="text-xs align-top">{primary?.insurance_start_date ? safeFormat(primary.insurance_start_date) : "—"}</TableCell>
                  <TableCell className="text-xs align-top">
                    {primary?.insurance_expiration_date
                      ? safeFormat(primary.insurance_expiration_date)
                      : <span className="text-muted-foreground italic">Not set</span>}
                  </TableCell>
                  <TableCell className="align-top">
                    {primary ? (
                      <Badge variant="outline" className={`text-xs ${primaryBadge.className}`}>{primaryBadge.label}</Badge>
                    ) : (
                      <Badge variant="outline" className="text-xs bg-gray-100 text-gray-500 border-gray-200">No Policy</Badge>
                    )}
                  </TableCell>
                </TableRow>
                {/* Additional policies — indented sub-lines within the same resident group */}
                {row.extras.map(p => {
                  const badge = getExpiryBadge(p.insurance_expiration_date, asOf);
                  return (
                    <TableRow key={p.id} className="bg-muted/30 border-t-0">
                      <TableCell className="align-top" />
                      <TableCell className="align-top" />
                      <TableCell className="text-xs align-top">
                        <span className="inline-flex items-center gap-1 pl-4 text-muted-foreground">
                          <CornerDownRight className="w-3 h-3" />
                          {p.policy_name || "—"}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs font-mono align-top">{p.policy_number || "—"}</TableCell>
                      <TableCell className="text-xs align-top">{p.is_primary ? "Yes" : "No"}</TableCell>
                      <TableCell className="text-xs align-top">{p.insurance_start_date ? safeFormat(p.insurance_start_date) : "—"}</TableCell>
                      <TableCell className="text-xs align-top">
                        {p.insurance_expiration_date
                          ? safeFormat(p.insurance_expiration_date)
                          : <span className="text-muted-foreground italic">Not set</span>}
                      </TableCell>
                      <TableCell className="align-top">
                        <Badge variant="outline" className={`text-xs ${badge.className}`}>{badge.label}</Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </React.Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
