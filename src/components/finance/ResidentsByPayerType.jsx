import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { addDays, differenceInDays, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Download } from "lucide-react";
import { safeFormat, exportToCSV } from "@/lib/financeUtils";

// Recuperative billing is capped at 90 days per resident. base + 89 days is the
// last covered (Day 90) date; days remaining is measured against the as-of date.
function getDaysRemaining(profile, asOfDate) {
  const base = profile.recoup_start_date || profile.start_date;
  if (!base) return null;
  try {
    return differenceInDays(addDays(parseISO(base), 89), asOfDate);
  } catch {
    return null;
  }
}

/**
 * Residents by Payer Type — groups billing profiles by payer alias and surfaces
 * three actionable worklist chips (recup expired / approaching Day 90 / charity
 * pending income setup). Read-only; pulls ALL profiles (not just active).
 *
 * @param {object[]} residents        - All resident records (from parent)
 * @param {string[]} scopeLLCIds      - LLCs in scope (from ScopeSelector)
 * @param {object[]} allLLCs          - All LLC records (for code-string scoping)
 * @param {string}   asOf             - As-of date (YYYY-MM-DD)
 * @param {string}   search           - Name search string
 * @param {string|null} facilityId    - Optional single facility filter
 * @param {string|null} residentId    - Optional single resident filter
 * @param {object[]} facilities       - All facility records (for name display)
 */
export default function ResidentsByPayerType({ residents, scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [] }) {
  const [worklistFilter, setWorklistFilter] = useState(null); // null | 'recup_expired' | 'recup_approaching' | 'charity_pending'
  const [showInactive, setShowInactive] = useState(false); // default false = active only

  // A profile is "active" only when its status is exactly "active"; anything
  // else (inactive / ended / paused) counts as not active.
  const isActiveProfile = (p) => p.status === "active";

  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", "by-payer-type"],
    queryFn: () => base44.entities.BillingProfile.list("-created_date"),
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  const aliasMap    = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // Resolved payer alias display name (same value used for grouping).
  const aliasName = (p) => aliasMap[p.payer_alias_id]?.alias || p.payer_name || "Unknown Payer";

  // Unified recup detection by PAYER, not billing_type — catches profiles whose
  // billing_type is blank/"other" but whose payer is clearly recuperative.
  const isRecup = (p) =>
    /recup/i.test(aliasName(p)) ||
    /recup/i.test(p.payer_type || "") ||
    (p.billing_type || "").toLowerCase() === "recuperative";

  // The 90-day clock starts at recoup_start_date when present, else start_date.
  const clockStart = (p) => (isRecup(p) ? (p.recoup_start_date || p.start_date) : p.start_date);

  // Residents store llc_id as the LLC code string ("LLC-0001"), but scopeLLCIds
  // contains database ObjectIDs. Build a set of LLC code strings for the scoped
  // LLCs. (Identical to InsuranceReport's scoping.)
  const scopedLLCCodes = useMemo(() => {
    // null = show all (no LLC filtering)
    if (!allLLCs.length) return null;
    if (scopeLLCIds.length >= allLLCs.length) return null;
    const codes = new Set(allLLCs.filter(l => scopeLLCIds.includes(l.id)).map(l => l.llc_id).filter(Boolean));
    return codes.size > 0 ? codes : null;
  }, [allLLCs, scopeLLCIds]);

  const filteredResidentMap = useMemo(() => {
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
    return Object.fromEntries(result.map(r => [r.id, r]));
  }, [residents, scopedLLCCodes, facilityId, residentId, search]);

  const asOfDate = asOf ? parseISO(asOf) : new Date();

  // One row per billing profile whose resident survived the scope/search filters.
  const allRows = useMemo(() => {
    const rows = [];
    for (const p of profiles) {
      const resident = filteredResidentMap[p.resident_id];
      if (!resident) continue; // drop profiles whose resident is filtered out
      const alias        = aliasMap[p.payer_alias_id];
      const displayPayer = alias?.alias || p.payer_name || "Unknown Payer";
      const payerType    = alias?.payer_type || p.payer_type || "";
      const recup        = isRecup(p);
      rows.push({
        profile: p,
        resident,
        alias,
        displayPayer,
        payerType,
        recup,
        status: p.status,
        billingType: p.billing_type,
        billingSetupComplete: p.billing_setup_complete,
        // Days remaining computed for EVERY recup row, regardless of billing_type.
        daysRemaining: recup ? getDaysRemaining(p, asOfDate) : null,
      });
    }
    return rows;
  }, [profiles, filteredResidentMap, aliasMap, asOfDate]);

  // ── Worklist predicates ──
  const isRecupExpired       = (row) => row.recup && row.status !== "active";
  // Approaching Day 90: still within the window (>= 0 floor) AND <= 14 days out.
  const isRecupApproaching   = (row) => row.recup && row.status === "active" && row.daysRemaining != null && row.daysRemaining >= 0 && row.daysRemaining <= 14;
  // Past Day 90 but still active — these should already have been stopped.
  const isRecupOverdueToStop = (row) => row.recup && row.status === "active" && row.daysRemaining != null && row.daysRemaining < 0;
  const isCharityPending     = (row) =>
    (row.payerType === "CharitySubsidy" || row.displayPayer.toLowerCase().includes("charity")) &&
    row.billingSetupComplete !== true;

  // Roster set for the alias groups + charity view honors the "Show inactive /
  // ended" toggle. The two recup worklists are intentionally computed from the
  // FULL row set (allRows) and always shown regardless of the toggle.
  const rosterRows = useMemo(
    () => (showInactive ? allRows : allRows.filter(row => isActiveProfile(row.profile))),
    [allRows, showInactive],
  );

  // Recup chips: always from the full set (recup_expired must surface ended
  // profiles even in active-only mode; recup_approaching rows are active by
  // definition). Charity chip: from the toggle-filtered roster, so its count
  // equals the rows it actually shows.
  const recupExpiredCount     = useMemo(() => allRows.filter(isRecupExpired).length, [allRows]);
  const recupApproachingCount = useMemo(() => allRows.filter(isRecupApproaching).length, [allRows]);
  const recupOverdueCount     = useMemo(() => allRows.filter(isRecupOverdueToStop).length, [allRows]);
  const charityPendingCount   = useMemo(() => rosterRows.filter(isCharityPending).length, [rosterRows]);

  const displayRows = useMemo(() => {
    if (worklistFilter === "recup_expired")     return allRows.filter(isRecupExpired);
    if (worklistFilter === "recup_approaching") return allRows.filter(isRecupApproaching);
    if (worklistFilter === "recup_overdue")     return allRows.filter(isRecupOverdueToStop);
    if (worklistFilter === "charity_pending")   return rosterRows.filter(isCharityPending);
    return rosterRows;
  }, [allRows, rosterRows, worklistFilter]);

  // Group displayed rows by payer alias name.
  const groups = useMemo(() => {
    const m = {};
    for (const row of displayRows) {
      if (!m[row.displayPayer]) m[row.displayPayer] = [];
      m[row.displayPayer].push(row);
    }
    return m;
  }, [displayRows]);

  const groupOrder = useMemo(() => Object.keys(groups).sort((a, b) => a.localeCompare(b)), [groups]);

  const toggleWorklist = (key) => setWorklistFilter(prev => (prev === key ? null : key));

  const worklistChips = [
    { key: "recup_overdue",     label: "Recup — overdue to stop (past Day 90, still active)", count: recupOverdueCount,     className: "text-red-700", cardClass: "border-red-300 bg-red-50 hover:bg-red-100" },
    { key: "recup_expired",     label: "Recup — expired (needs LT conversion)", count: recupExpiredCount,     className: "text-red-600" },
    { key: "recup_approaching", label: "Recup — approaching Day 90",            count: recupApproachingCount, className: "text-orange-600" },
    { key: "charity_pending",   label: "Charity — pending income setup",        count: charityPendingCount,   className: "text-amber-600" },
  ];

  return (
    <div className="p-4">
      {/* Worklist chips (click to filter) */}
      <div className="flex flex-wrap gap-3 mb-4">
        {worklistChips.map(chip => {
          const active = worklistFilter === chip.key;
          return (
            <button
              key={chip.key}
              onClick={() => toggleWorklist(chip.key)}
              className={`border rounded-lg px-4 py-2 text-left transition-all ${active ? "ring-2 ring-primary bg-primary/5" : (chip.cardClass || "bg-card hover:bg-muted/40")}`}
            >
              <p className="text-xs text-muted-foreground">{chip.label}</p>
              <p className={`text-xl font-bold ${chip.className}`}>{chip.count}</p>
            </button>
          );
        })}
        <div className="ml-auto flex items-end gap-3">
          <div className="flex items-center gap-2 pb-1">
            <Switch id="show-inactive-payer-type" checked={showInactive} onCheckedChange={setShowInactive} />
            <Label htmlFor="show-inactive-payer-type" className="text-xs text-muted-foreground cursor-pointer">Show inactive / ended</Label>
          </div>
          <Button size="sm" variant="outline" onClick={() => exportToCSV(displayRows.map(row => ({
            resident: `${row.resident.first_name} ${row.resident.last_name}`,
            facility: facilityMap[row.resident.assigned_facility_id]?.name || "—",
            payer: row.displayPayer,
            payer_type: row.payerType || "—",
            billing_type: row.billingType || "—",
            status: row.status || "—",
            start_date: clockStart(row.profile) || "—",
            end_date: row.profile.end_date || "—",
            days_remaining: row.recup && row.daysRemaining != null ? row.daysRemaining : "",
            setup_complete: row.billingSetupComplete === true ? "Yes" : "No",
          })), "residents_by_payer_type.csv")}>
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      {/* Per-group count chips */}
      {groupOrder.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {groupOrder.map(name => (
            <Badge key={name} variant="outline" className="text-xs bg-card">
              {name} · {groups[name].length}
            </Badge>
          ))}
        </div>
      )}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Resident</TableHead>
            <TableHead>Facility</TableHead>
            <TableHead>Payer</TableHead>
            <TableHead>Payer Type</TableHead>
            <TableHead>Billing Type</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Start</TableHead>
            <TableHead>End</TableHead>
            <TableHead className="text-right">Days Remaining</TableHead>
            <TableHead>Setup Complete</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {displayRows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={10} className="text-center text-sm text-muted-foreground py-8">
                No billing profiles found for the selected filters.
              </TableCell>
            </TableRow>
          ) : groupOrder.map(name => (
            <React.Fragment key={name}>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableCell colSpan={10} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {name} · {groups[name].length}
                </TableCell>
              </TableRow>
              {groups[name].map((row, i) => {
                const r = row.resident;
                const facilityName = facilityMap[r.assigned_facility_id]?.name;
                return (
                  <TableRow key={`${row.profile.id}-${i}`}>
                    <TableCell className="font-medium text-xs text-primary">
                      <a href={`/residents/${r.id}`}>{r.first_name} {r.last_name}</a>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{facilityName || "—"}</TableCell>
                    <TableCell className="text-xs">{row.displayPayer}</TableCell>
                    <TableCell className="text-xs">{row.payerType || "—"}</TableCell>
                    <TableCell className="text-xs capitalize">{row.billingType ? row.billingType.replace(/_/g, " ") : "—"}</TableCell>
                    <TableCell className="text-xs">
                      <Badge variant="outline" className={`text-xs capitalize ${row.status === "active" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-gray-100 text-gray-600 border-gray-200"}`}>
                        {row.status || "—"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">{clockStart(row.profile) ? safeFormat(clockStart(row.profile)) : "—"}</TableCell>
                    <TableCell className="text-xs">{row.profile.end_date ? safeFormat(row.profile.end_date) : "—"}</TableCell>
                    <TableCell className="text-right text-xs font-mono">
                      {row.recup && row.daysRemaining != null ? row.daysRemaining : ""}
                    </TableCell>
                    <TableCell className="text-xs">{row.billingSetupComplete === true ? "Yes" : "No"}</TableCell>
                  </TableRow>
                );
              })}
            </React.Fragment>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
