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
import { Download, ChevronUp, ChevronDown, ChevronsUpDown } from "lucide-react";
import { safeFormat } from "@/lib/financeUtils";
import { useTableSort } from "@/lib/tableSort";
import SortableHead from "@/components/finance/SortableHead";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";
import { buildScopedLLCCodes, scopedLLCLabel, buildScopeCaption } from "@/lib/reportScope";
import { residentSearchText } from "@/lib/residentName";

// ── Canonical payer-alias IDs (stable across environments) ───────────────────
// Charity subsidy alias, MasterCare Recuperative alias, MasterCare Long-Term alias.
const CHARITY_ALIAS_ID = "e615d253-3707-490f-9a25-2b29c2826c3d";
const RECUP_ALIAS_ID   = "4ed10c09-bb96-4097-a3a7-c1602e15a875";
const LT_ALIAS_ID      = "70391de7-21d5-4c81-b4b4-7f87b6a7b02b";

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

// Parse a YYYY-MM-DD (or ISO) string to a Date, or null on any bad value.
function toDate(str) {
  if (!str) return null;
  try {
    const d = parseISO(str);
    return isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

/**
 * Residents by Payer Type — groups billing profiles by payer alias and surfaces
 * two actionable worklist chips: "Recup — needs conversion" (active residents on
 * a recuperative payer with no MasterCare Long-Term profile yet — the pending-wrap
 * population) and "Charity — pending income setup" (active residents on a charity
 * payer whose income setup is not complete). Both chips are ALWAYS active-only and
 * ignore the "Show inactive / ended" toggle; the toggle only widens the main table.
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
  // Sort state for the recup needs-conversion (main) table. Default: resident
  // ascending (last_name, first_name).
  const [convSort, setConvSort] = useState({ key: "resident", dir: "asc" });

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

  // Broad recup detection for the grouped table's Days-Remaining column — catches
  // profiles whose billing_type is blank/"other" but whose payer is recuperative.
  const isRecup = (p) =>
    /recup/i.test(aliasName(p)) ||
    /recup/i.test(p.payer_type || "") ||
    (p.billing_type || "").toLowerCase() === "recuperative";

  // ── Canonical worklist predicates (by alias ID or payer_type text) ──
  // Charity profile: charity alias OR payer_type starting with "charity".
  const isCharityProfile = (p) =>
    p.payer_alias_id === CHARITY_ALIAS_ID ||
    (p.payer_type || "").toLowerCase().startsWith("charity");
  // Recup profile: recup alias OR payer_type containing "recup".
  const isRecupProfile = (p) =>
    p.payer_alias_id === RECUP_ALIAS_ID ||
    (p.payer_type || "").toLowerCase().includes("recup");
  // MasterCare Long-Term profile: LT alias OR payer_type containing "long_term".
  const isMasterCareLTProfile = (p) =>
    p.payer_alias_id === LT_ALIAS_ID ||
    (p.payer_type || "").toLowerCase().includes("long_term");

  // ── Resident lifecycle predicates ──
  // A resident is "active" only when status is exactly "active" AND not soft-deleted.
  const isActiveResident = (r) => r?.status === "active" && !r?.is_soft_deleted;
  // Which residents belong in the MAIN table. Placement-pipeline leads (status
  // "placed") are excluded from this report entirely. The toggle widens the set
  // from active-only to active + discharged + deceased.
  const includeResidentInTable = (r) => {
    if (!r || r.status === "placed") return false;
    if (isActiveResident(r)) return true;
    if (showInactive && (r.status === "discharged" || r.status === "deceased")) return true;
    return false;
  };

  // The 90-day clock starts at recoup_start_date when present, else start_date.
  const clockStart = (p) => (isRecup(p) ? (p.recoup_start_date || p.start_date) : p.start_date);

  // Residents store llc_id as the LLC code string ("LLC-0001"). null = no filtering.
  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);

  const scopeCaption = buildScopeCaption({
    llcLabel: scopedLLCLabel(scopedLLCCodes, allLLCs),
    homeName: facilityId ? facilityMap[facilityId]?.name : null,
    asOf,
  });

  // Scope/search/facility-filtered residents, EXCLUDING placement-pipeline leads
  // (status "placed") which never belong in this report.
  const filteredResidentMap = useMemo(() => {
    let result = residents.filter(r => {
      // Placement-pipeline leads are out of scope for this report entirely.
      if (r.status === "placed") return false;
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
    return Object.fromEntries(result.map(r => [r.id, r]));
  }, [residents, scopedLLCCodes, facilityId, residentId, search]);

  // Soft-deleted billing profiles are excluded from every computation.
  const visibleProfiles = useMemo(() => profiles.filter(p => !p.is_soft_deleted), [profiles]);

  const asOfDate = asOf ? parseISO(asOf) : new Date();

  // ── Profile-active rule (applies to charity worklist + the whole roster) ──
  // A billing profile counts as active for the roster ONLY when it is actively
  // billing, its status is Active (not inactive / paused / ended), and not past its end_date. end_date is compared
  // as a calendar day (string compare) so a profile ending *today* still counts.
  const todayStr = asOf || format(new Date(), "yyyy-MM-dd");
  const isProfileActive = (p) =>
    p.billing_active === true &&
    (p.status ?? "active") === "active" &&
    (p.end_date == null || String(p.end_date).slice(0, 10) >= todayStr);

  // One row per (non-soft-deleted) billing profile whose resident survived the
  // scope/search filters. Resident-status gating is applied downstream.
  const allRows = useMemo(() => {
    const rows = [];
    for (const p of visibleProfiles) {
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
  }, [visibleProfiles, filteredResidentMap, aliasMap, asOfDate]);

  // ── Recup → needs-conversion list (ONE row per resident) ──
  // The "pending wrap" population: DISTINCT ACTIVE residents who have at least one
  // recup profile (current OR expired — end_date / billing_active are ignored) AND
  // have NO MasterCare Long-Term profile yet. Always active-only (ignores toggle).
  const recupConversionRows = useMemo(() => {
    const today = new Date();
    const byResident = {};
    for (const p of visibleProfiles) {
      const r = filteredResidentMap[p.resident_id];
      if (!r || !isActiveResident(r)) continue; // active residents in scope only
      (byResident[p.resident_id] ||= []).push(p);
    }

    const rows = [];
    for (const [rid, list] of Object.entries(byResident)) {
      const recupProfiles = list.filter(isRecupProfile);
      if (recupProfiles.length === 0) continue;       // must have ≥1 recup profile
      if (list.some(isMasterCareLTProfile)) continue; // already wrapped → not pending

      const resident = filteredResidentMap[rid];

      // ── Display-only values (do NOT affect inclusion) ──
      // Recup start = earliest recoup_start_date / start_date across recup profiles.
      const startStr = recupProfiles
        .map(p => p.recoup_start_date || p.start_date)
        .filter(Boolean)
        .sort()[0] || null;
      const recupStartDate = toDate(startStr);

      // Recup End Date column = recup start + 90 days (the 90-day recuperative cap),
      // COMPUTED — never the raw billing_profile.end_date. Rendered for every recup
      // row; currently-billing rows correctly show a future date.
      const recupEndDate = recupStartDate ? addDays(recupStartDate, 90) : null;

      // Days Expired = floor(today − computed end). <= 0 means not yet expired and
      // renders "—"; > 0 renders the integer.
      const daysPast = recupEndDate ? differenceInDays(today, recupEndDate) : null;
      const daysExpired = daysPast != null && daysPast > 0 ? daysPast : null;

      // Stage still reflects the real billing lifecycle (raw status / end_date),
      // independent of the computed 90-day column above.
      const hasActiveRecup = recupProfiles.some(p => p.status === "active");
      const rawEndStrs = recupProfiles.map(p => p.end_date).filter(Boolean).sort();
      const rawEndDate = rawEndStrs.length ? toDate(rawEndStrs[rawEndStrs.length - 1]) : null;
      const ended = !hasActiveRecup && rawEndDate && rawEndDate < today;
      const stage = ended ? "Ended" : hasActiveRecup ? "Active" : "Pending";

      rows.push({
        resident,
        dob: resident.date_of_birth || null,
        // Medi-Cal / CIN # — resident-level field is the single source of truth.
        // Fall back to the primary insurance policy_number when CIN is empty.
        memberId: resident.medi_cal_cin || primaryPolicyNumberByResident[rid] || null,
        recupStartDate,
        recupEndDate,
        daysExpired,
        stage,
      });
    }
    return rows;
  }, [visibleProfiles, filteredResidentMap, primaryPolicyNumberByResident, showInactive]);

  // ── Sorted view of the conversion table (all headers click-to-sort) ──
  const sortedConversionRows = useMemo(() => {
    const { key, dir } = convSort;
    const mul = dir === "asc" ? 1 : -1;
    const nameOf = (r) => `${r.last_name || ""} ${r.first_name || ""}`.trim().toLowerCase();
    const facOf  = (r) => (facilityMap[r.assigned_facility_id]?.name || "").toLowerCase();
    const timeOf = (d) => (d instanceof Date && !isNaN(d.getTime()) ? d.getTime() : null);

    // Text comparators sort empties first in asc; numeric/date comparators sink
    // nulls to the bottom regardless of direction.
    const byText = (a, b) => (a < b ? -mul : a > b ? mul : 0);
    const byNum = (a, b) => {
      if (a == null && b == null) return 0;
      if (a == null) return 1;
      if (b == null) return -1;
      return (a - b) * mul;
    };

    const cmp = (a, b) => {
      switch (key) {
        case "facility":    return byText(facOf(a.resident), facOf(b.resident));
        case "dob":         return byNum(timeOf(toDate(a.dob)), timeOf(toDate(b.dob)));
        case "memberId":    return byText((a.memberId || "").toLowerCase(), (b.memberId || "").toLowerCase());
        case "recupStart":  return byNum(timeOf(a.recupStartDate), timeOf(b.recupStartDate));
        case "recupEnd":    return byNum(timeOf(a.recupEndDate), timeOf(b.recupEndDate));
        case "daysExpired": return byNum(a.daysExpired, b.daysExpired);
        case "stage":       return byText((a.stage || "").toLowerCase(), (b.stage || "").toLowerCase());
        case "resident":
        default:            return byText(nameOf(a.resident), nameOf(b.resident));
      }
    };
    return [...recupConversionRows].sort(cmp);
  }, [recupConversionRows, convSort, facilityMap]);

  const toggleSort = (key) =>
    setConvSort(prev => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));

  // ── Charity — pending income setup ──
  // Charity profiles on ACTIVE residents whose income setup is NOT complete
  // (income_setup_status IS DISTINCT FROM 'complete' — null counts as pending).
  // Always active-only (ignores the toggle).
  const charityRows = useMemo(
    () => allRows.filter(row =>
      isActiveResident(row.resident) &&
      isCharityProfile(row.profile) &&
      isProfileActive(row.profile) &&        // exclude ended/converted charity profiles
      row.resident.income_setup_status !== "complete"
    ),
    [allRows],
  );
  const charityPendingCount = charityRows.length;

  // Main table roster honors the "Show inactive / ended" toggle two ways: via the
  // resident lifecycle AND via the per-payer profile-active rule. When the toggle
  // is OFF, a resident's row for a given payer is hidden if that profile has ended
  // (billing_active false, status 'inactive', or end_date past). When ON, ended /
  // inactive profiles are shown too. The two worklist chips are computed
  // independently and always shown.
  const rosterRows = useMemo(
    () => allRows.filter(row =>
      includeResidentInTable(row.resident) &&
      (showInactive || isProfileActive(row.profile))
    ),
    [allRows, showInactive],
  );

  // When the recup-conversion chip is active we render a dedicated per-resident
  // table (different columns), so the grouped/charity table gets no rows.
  const showConversion = worklistFilter === "recup_needs_conversion";

  const baseDisplayRows = useMemo(() => {
    if (showConversion) return [];
    if (worklistFilter === "charity_pending") return charityRows;
    return rosterRows;
  }, [rosterRows, charityRows, worklistFilter, showConversion]);

  // Column sort / filter apply inside each payer group (groups stay A to Z).
  const rosterCols = useMemo(() => ({
    resident: { get: r => `${r.resident.last_name || ""} ${r.resident.first_name || ""}`.trim() },
    facility: { get: r => facilityMap[r.resident.assigned_facility_id]?.name },
    payer: { get: r => r.displayPayer },
    payerType: { get: r => r.payerType },
    billingType: { get: r => (r.billingType ? r.billingType.replace(/_/g, " ") : null) },
    status: { get: r => r.status },
    start: { get: r => clockStart(r.profile), filter: false },
    end: { get: r => r.profile.end_date, filter: false },
    days: { get: r => (r.recup && r.daysRemaining != null ? r.daysRemaining : null), filter: false },
    setup: { get: r => (r.billingSetupComplete === true ? "Yes" : "No") },
  }), [facilityMap]);
  const tbl = useTableSort(baseDisplayRows, rosterCols);
  const displayRows = tbl.sorted;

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
        rows: sortedConversionRows.map(row => [
          `${row.resident.first_name} ${row.resident.last_name}`,
          facilityMap[row.resident.assigned_facility_id]?.name || "—",
          row.dob || "",
          row.memberId || "",
          row.recupStartDate ? format(row.recupStartDate, "yyyy-MM-dd") : "",
          row.recupEndDate ? format(row.recupEndDate, "yyyy-MM-dd") : "",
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

  // Sortable header cell for the conversion table.
  const SortHeader = ({ sortKey, children, className }) => {
    const active = convSort.key === sortKey;
    return (
      <TableHead className={className}>
        <button
          type="button"
          onClick={() => toggleSort(sortKey)}
          className={`inline-flex items-center gap-1 hover:text-foreground ${className?.includes("text-right") ? "justify-end w-full" : ""}`}
        >
          {children}
          {active
            ? (convSort.dir === "asc" ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)
            : <ChevronsUpDown className="w-3 h-3 opacity-40" />}
        </button>
      </TableHead>
    );
  };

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

      <p className="text-xs text-muted-foreground mb-3">{scopeCaption}</p>

      {/* Recup — needs conversion: dedicated per-resident table (sortable headers) */}
      {showConversion && (
        <Table>
          <TableHeader>
            <TableRow>
              <SortHeader sortKey="resident">Resident</SortHeader>
              <SortHeader sortKey="facility">Facility</SortHeader>
              <SortHeader sortKey="dob">DOB</SortHeader>
              <SortHeader sortKey="memberId">Member / Medi-Cal ID</SortHeader>
              <SortHeader sortKey="recupStart">Recup Start</SortHeader>
              <SortHeader sortKey="recupEnd">Recup End Date</SortHeader>
              <SortHeader sortKey="daysExpired" className="text-right">Days Expired</SortHeader>
              <SortHeader sortKey="stage">Stage</SortHeader>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedConversionRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-sm text-muted-foreground py-8">
                  No residents need recuperative conversion.
                </TableCell>
              </TableRow>
            ) : sortedConversionRows.map((row) => {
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
                  <TableCell className="text-xs">{row.recupStartDate ? format(row.recupStartDate, "MMM d, yyyy") : "—"}</TableCell>
                  <TableCell className="text-xs">{row.recupEndDate ? format(row.recupEndDate, "MMM d, yyyy") : "—"}</TableCell>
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
            <SortableHead id="resident" {...tbl}>Resident</SortableHead>
            <SortableHead id="facility" {...tbl}>Facility</SortableHead>
            <SortableHead id="payer" {...tbl}>Payer</SortableHead>
            <SortableHead id="payerType" {...tbl}>Payer Type</SortableHead>
            <SortableHead id="billingType" {...tbl}>Billing Type</SortableHead>
            <SortableHead id="status" {...tbl}>Status</SortableHead>
            <SortableHead id="start" {...tbl}>Start</SortableHead>
            <SortableHead id="end" {...tbl}>End</SortableHead>
            <SortableHead id="days" {...tbl} className="text-right">Days Remaining</SortableHead>
            <SortableHead id="setup" {...tbl}>Setup Complete</SortableHead>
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
