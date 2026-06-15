import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { addDays, differenceInDays, parseISO, format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Download } from "lucide-react";
import { safeFormat } from "@/lib/financeUtils";
import { calcRecuperativeDays } from "@/lib/recuperative";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";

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
 * two actionable worklist chips: "Recup — needs conversion" (per-resident recups
 * that have ended or are within 14 days of Day 90 AND are NOT yet converted to an
 * active paying payer) and "Charity — pending income setup". Read-only; pulls ALL
 * profiles (not just active).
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
  const [worklistFilter, setWorklistFilter] = useState(null); // null | 'recup_needs_conversion' | 'charity_pending'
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
  // Insurance policies — only used to surface the primary policy_number
  // (Member / Medi-Cal ID) on the recup needs-conversion hand-off list.
  const { data: insurancePolicies = [] } = useQuery({
    queryKey: ["insurance-policies"],
    queryFn: () => base44.entities.InsurancePolicy.list(),
  });

  const aliasMap    = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // Per-resident primary insurance policy_number (Member / Medi-Cal ID).
  const primaryPolicyNumberByResident = useMemo(() => {
    const m = {};
    for (const p of insurancePolicies) {
      if (p.is_primary && p.policy_number && m[p.resident_id] == null) {
        m[p.resident_id] = p.policy_number;
      }
    }
    return m;
  }, [insurancePolicies]);

  // Resolved payer alias display name (same value used for grouping).
  const aliasName = (p) => aliasMap[p.payer_alias_id]?.alias || p.payer_name || "Unknown Payer";

  // Unified recup detection by PAYER, not billing_type — catches profiles whose
  // billing_type is blank/"other" but whose payer is clearly recuperative.
  const isRecup = (p) =>
    /recup/i.test(aliasName(p)) ||
    /recup/i.test(p.payer_type || "") ||
    (p.billing_type || "").toLowerCase() === "recuperative";

  // Charity detection by payer name / payer_type (case-insensitive).
  const isCharity = (p) => /charity/i.test(aliasName(p)) || /charity/i.test(p.payer_type || "");

  // A PLACEMENT profile = an active, paying payer the resident has been converted
  // to: active AND not recup AND not charity (active LT, Private Pay, Kaiser,
  // Sutter, ASC, CalAIM, ILS, Alta…). Active charity is a $0 placeholder and does
  // NOT count as converted.
  const isPlacement = (p) => p.status === "active" && !isRecup(p) && !isCharity(p);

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

  // ── Recup → needs-conversion list (ONE row per resident) ──
  // The recup worklist's sole purpose: residents whose recup has ENDED or is
  // about to end AND who have NOT yet been converted to a paying payer. Anyone
  // with an active placement profile is converted and must NOT appear.
  // Day-90 math comes from recuperative.js (canonical per-resident day count).
  const recupConversionRows = useMemo(() => {
    const today = new Date();
    const byResident = {};
    for (const p of profiles) {
      if (!filteredResidentMap[p.resident_id]) continue; // out of scope
      (byResident[p.resident_id] ||= []).push(p);
    }

    const rows = [];
    for (const [rid, list] of Object.entries(byResident)) {
      const recupProfiles = list.filter(isRecup);
      if (recupProfiles.length === 0) continue;
      // Converted → drop (active charity does NOT count as a placement).
      if (list.some(isPlacement)) continue;

      // Canonical per-resident day count (earliest recoup_start across the
      // resident's recups). Fall back to the single-profile form for recups
      // detected by payer name that lack billing_type === "recuperative".
      let days = calcRecuperativeDays(recupProfiles[0], list);
      if (days == null) {
        const singles = recupProfiles.map(p => calcRecuperativeDays(p)).filter(v => v != null);
        days = singles.length ? Math.max(...singles) : null;
      }
      if (days == null) continue; // no start date — can't place on the timeline

      const daysRemaining = 90 - days;           // signed; negative = past Day 90
      const hasActiveRecup = recupProfiles.some(p => p.status === "active");
      const status = hasActiveRecup ? "active" : "inactive";

      // Needs conversion: ended/inactive recups, OR active recups within 14 days
      // of (or past) Day 90. Healthy active recups (> 14 days out) are excluded.
      if (status === "active" && daysRemaining > 14) continue;

      let stage;
      if (status !== "active") stage = "Ended";
      else if (daysRemaining < 0) stage = "Overdue";
      else stage = "Approaching"; // 0..14

      const projectedDay90 = addDays(today, daysRemaining); // recoup_start + 90

      // Recup end date + days expired:
      //  - ENDED recups: use the profile's ACTUAL end_date (recups often end well
      //    before Day 90). Fall back to the projected Day-90 when end_date is a
      //    data gap.
      //  - ACTIVE recups (Approaching/Overdue, no end_date yet): keep the
      //    projected Day-90 timing.
      let recupEndDate;
      let daysExpired;
      if (stage === "Ended") {
        // Latest end_date among the resident's (non-active) recup profiles.
        const endStr = recupProfiles.map(p => p.end_date).filter(Boolean).sort().pop();
        if (endStr) {
          recupEndDate = parseISO(endStr);
          daysExpired = Math.max(0, differenceInDays(today, recupEndDate));
        } else {
          recupEndDate = projectedDay90; // data gap — fall back to projected Day-90
          daysExpired = Math.max(0, -daysRemaining);
        }
      } else if (stage === "Overdue") {
        recupEndDate = projectedDay90;
        daysExpired = Math.max(0, -daysRemaining);
      } else { // Approaching — not yet expired
        recupEndDate = projectedDay90;
        daysExpired = null;
      }

      const resident = filteredResidentMap[rid];

      rows.push({
        resident,
        daysRemaining,
        daysExpired,
        dob: resident.date_of_birth || null,
        // Medi-Cal / CIN # — resident-level field is the single source of truth
        // (ResidentOverviewCard). Fall back to the primary insurance policy_number
        // only when the resident's CIN is empty.
        memberId: resident.medi_cal_cin || primaryPolicyNumberByResident[rid] || null,
        recupStartDate: addDays(today, -days),
        recupEndDate,
        stage,
      });
    }
    // Most-expired first; Approaching (daysExpired null) sorts after the expired.
    return rows.sort((a, b) => (b.daysExpired ?? -1) - (a.daysExpired ?? -1));
  }, [profiles, filteredResidentMap, aliasMap, primaryPolicyNumberByResident]);

  // ── Charity worklist predicate ──
  const isCharityPending = (row) =>
    (row.payerType === "CharitySubsidy" || row.displayPayer.toLowerCase().includes("charity")) &&
    row.billingSetupComplete !== true;

  // Roster set for the alias groups + charity view honors the "Show inactive /
  // ended" toggle. The two recup worklists are intentionally computed from the
  // FULL row set (allRows) and always shown regardless of the toggle.
  const rosterRows = useMemo(
    () => (showInactive ? allRows : allRows.filter(row => isActiveProfile(row.profile))),
    [allRows, showInactive],
  );

  // Charity chip: from the toggle-filtered roster, so its count equals the rows
  // it actually shows. (The recup chip count comes from recupConversionRows.)
  const charityPendingCount = useMemo(() => rosterRows.filter(isCharityPending).length, [rosterRows]);

  // When the recup-conversion chip is active we render a dedicated per-resident
  // table (different columns), so the grouped/charity table gets no rows.
  const showConversion = worklistFilter === "recup_needs_conversion";

  const displayRows = useMemo(() => {
    if (showConversion) return [];
    if (worklistFilter === "charity_pending") return rosterRows.filter(isCharityPending);
    return rosterRows;
  }, [rosterRows, worklistFilter, showConversion]);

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

  // Build the active view's export payload once; feed it to any exporter.
  // Columns/labels mirror the prior CSV output exactly (per-view).
  const buildExportPayload = () => {
    if (showConversion) {
      return {
        filename: "recup_needs_conversion",
        title: "Recup — needs conversion",
        headers: ["resident", "facility", "dob", "member_medicaid_id", "recup_start", "recup_end_date", "days_expired", "stage"],
        rows: recupConversionRows.map(row => [
          `${row.resident.first_name} ${row.resident.last_name}`,
          facilityMap[row.resident.assigned_facility_id]?.name || "—",
          row.dob || "",
          row.memberId || "",
          format(row.recupStartDate, "yyyy-MM-dd"),
          format(row.recupEndDate, "yyyy-MM-dd"),
          row.daysExpired == null ? "" : row.daysExpired,
          row.stage,
        ]),
      };
    }
    return {
      filename: "residents_by_payer_type",
      title: worklistFilter === "charity_pending" ? "Charity — pending income setup" : "Residents by Payer Type",
      headers: ["resident", "facility", "payer", "payer_type", "billing_type", "status", "start_date", "end_date", "days_remaining", "setup_complete"],
      rows: displayRows.map(row => [
        `${row.resident.first_name} ${row.resident.last_name}`,
        facilityMap[row.resident.assigned_facility_id]?.name || "—",
        row.displayPayer,
        row.payerType || "—",
        row.billingType || "—",
        row.status || "—",
        clockStart(row.profile) || "—",
        row.profile.end_date || "—",
        row.recup && row.daysRemaining != null ? row.daysRemaining : "",
        row.billingSetupComplete === true ? "Yes" : "No",
      ]),
    };
  };

  const worklistChips = [
    { key: "recup_needs_conversion", label: "Recup — needs conversion", count: recupConversionRows.length, className: "text-red-600", cardClass: "border-red-300 bg-red-50 hover:bg-red-100" },
    { key: "charity_pending",        label: "Charity — pending income setup", count: charityPendingCount,   className: "text-amber-600" },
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">
                <Download className="w-3.5 h-3.5 mr-1" />Export
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => exportCSV(buildExportPayload())}>CSV</DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportXLSX(buildExportPayload())}>Excel (.xlsx)</DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportPDF(buildExportPayload())}>PDF</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Recup — needs conversion: dedicated per-resident table */}
      {showConversion && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Resident</TableHead>
              <TableHead>Facility</TableHead>
              <TableHead>DOB</TableHead>
              <TableHead>Member / Medi-Cal ID</TableHead>
              <TableHead>Recup Start</TableHead>
              <TableHead>Recup End Date</TableHead>
              <TableHead className="text-right">Days Expired</TableHead>
              <TableHead>Stage</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {recupConversionRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-sm text-muted-foreground py-8">
                  No residents need recuperative conversion.
                </TableCell>
              </TableRow>
            ) : recupConversionRows.map((row) => {
              const r = row.resident;
              const stageClass =
                row.stage === "Overdue" ? "bg-red-100 text-red-800 border-red-300" :
                row.stage === "Ended"   ? "bg-gray-100 text-gray-600 border-gray-200" :
                                          "bg-orange-50 text-orange-700 border-orange-200";
              return (
                <TableRow key={r.id}>
                  <TableCell className="font-medium text-xs text-primary">
                    <a href={`/residents/${r.id}`}>{r.first_name} {r.last_name}</a>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{facilityMap[r.assigned_facility_id]?.name || "—"}</TableCell>
                  <TableCell className="text-xs">{row.dob ? safeFormat(row.dob) : "—"}</TableCell>
                  <TableCell className="text-xs font-mono">{row.memberId || "—"}</TableCell>
                  <TableCell className="text-xs">{format(row.recupStartDate, "MMM d, yyyy")}</TableCell>
                  <TableCell className="text-xs">{format(row.recupEndDate, "MMM d, yyyy")}</TableCell>
                  <TableCell className={`text-right text-xs font-mono ${row.daysExpired > 0 ? "text-red-600 font-semibold" : ""}`}>{row.daysExpired == null ? "—" : row.daysExpired}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={`text-xs ${stageClass}`}>{row.stage}</Badge>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      {/* Per-group count chips */}
      {!showConversion && groupOrder.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {groupOrder.map(name => (
            <Badge key={name} variant="outline" className="text-xs bg-card">
              {name} · {groups[name].length}
            </Badge>
          ))}
        </div>
      )}

      {!showConversion && (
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
      )}
    </div>
  );
}
