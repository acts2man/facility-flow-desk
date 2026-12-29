import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download } from "lucide-react";
import { safeFormat, exportToCSV } from "@/lib/financeUtils";
import { useTableSort } from "@/lib/tableSort";
import SortableHead from "@/components/finance/SortableHead";
import PrescheduledPill from "@/components/residents/PrescheduledPill";
import { apptDaysNotice, preschedulingRecorded } from "@/lib/transportationPrescheduling";
import { isMotiveCareAppointment } from "@/lib/transportationType";
import { buildScopedLLCCodes, scopedLLCLabel, buildScopeCaption, buildReportFilename } from "@/lib/reportScope";
import { residentSearchText } from "@/lib/residentName";

// Transport-mode labels (mirror the ResidentTransportation schema / tab).
const TRANSPORT_MODE_LABEL = {
  ambulatory: "Ambulatory",
  wheelchair_van: "Wheelchair van",
  gurney_litter_van: "Gurney / litter van",
  ambulance_bls: "Ambulance — BLS",
  ambulance_als: "Ambulance — ALS",
  ambulance_sct: "Ambulance — SCT",
  air_transport: "Air transport",
};

// MotiveCare plan display, derived from the resident's primary InsurancePolicy —
// same precedence the Transportation tab uses.
function derivePlanLabel(policies) {
  const list = policies || [];
  if (!list.length) return "—";
  const primary = list.find(p => p.is_primary) || list[0];
  if (primary?.policy_name === "Anthem Blue Cross (Medi-Cal)") return "Anthem";
  if (primary?.policy_name === "Health Net (Medi-Cal)") return "Health Net";
  if (list.some(p => p.policy_name === "Anthem Blue Cross (Medi-Cal)")) return "Anthem";
  if (list.some(p => p.policy_name === "Health Net (Medi-Cal)")) return "Health Net";
  return "—";
}

// ── PCS validity helpers — match the Transportation tab exactly ──────────────
const pcsValid   = (a, today) => !!a?.pcs_on_file && (!a.pcs_on_file_expiration || a.pcs_on_file_expiration >= today);
const pcsExpired = (a, today) => !!a?.pcs_on_file && !!a.pcs_on_file_expiration && a.pcs_on_file_expiration < today;
const pcsSatisfied = (a, today) => !!a?.pcs_processed || pcsValid(a, today);
// "Awaiting the form": PCS required, not cancelled, and not yet satisfied
// (includes an expired on-file form — a new one is needed).
const needsPCS = (a, today) => !!a?.pcs_required && a.status !== "cancelled" && !pcsSatisfied(a, today);

// Furthest completed workflow step, for the "Awaiting PCS — <stage>" label.
function furthestPcsStage(a) {
  const steps = [
    ["pcs_form_filled", "filled"],
    ["pcs_sent_to_pcp", "sent to PCP"],
    ["pcs_audited", "audited"],
    ["pcs_submitted", "submitted"],
    ["pcs_called_24h", "called 24h"],
  ];
  let stage = "not started";
  for (const [k, label] of steps) if (a?.[k]) stage = label;
  return stage;
}

function pcsStatusLabel(a, today) {
  if (!a) return "—";
  if (!a.pcs_required) return "Not required (ambulatory)";
  if (a.pcs_processed) return "PCS processed";
  if (pcsValid(a, today)) return "PCS on file (valid)";
  if (pcsExpired(a, today)) return "PCS expired";
  return `Awaiting PCS — ${furthestPcsStage(a)}`;
}

// Resident-level status keys + badge styling (mirrors Insurance badge styles).
const STATUS = {
  NONE:      { key: "No Appointments", className: "bg-gray-100 text-gray-500 border-gray-200" },
  UPCOMING:  { key: "Upcoming",        className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  PENDING:   { key: "PCS Pending",     className: "bg-amber-50 text-amber-700 border-amber-200" },
  EXPIRED:   { key: "PCS Expired",     className: "bg-red-100 text-red-700 border-red-200" },
  COMPLETED: { key: "Completed",       className: "bg-gray-100 text-gray-600 border-gray-200" },
  CANCELLED: { key: "Cancelled",       className: "bg-gray-100 text-gray-500 border-gray-200" },
};
// The "actionable" set shown by default.
const ACTIONABLE = new Set([STATUS.UPCOMING.key, STATUS.PENDING.key, STATUS.EXPIRED.key]);

function residentStatus(rep, apptCount, today) {
  if (!apptCount || !rep) return STATUS.NONE;
  if (pcsExpired(rep, today)) return STATUS.EXPIRED;
  if (rep.status === "cancelled") return STATUS.CANCELLED;
  if (rep.status === "completed") return STATUS.COMPLETED;
  if (rep.pcs_required && !pcsSatisfied(rep, today)) return STATUS.PENDING;
  return STATUS.UPCOMING;
}

// Pick the single "most-actionable" appointment to represent a resident:
//   1. any appointment awaiting PCS (soonest upcoming, else soonest),
//   2. else the soonest upcoming scheduled appointment,
//   3. else the most recent appointment.
function pickRepresented(appts, today) {
  const list = appts || [];
  if (!list.length) return null;
  const asc  = (arr) => [...arr].sort((a, b) => (a.appointment_date || "9999-99-99").localeCompare(b.appointment_date || "9999-99-99"));
  const desc = (arr) => [...arr].sort((a, b) => (b.appointment_date || "").localeCompare(a.appointment_date || ""));

  const needing = list.filter(a => needsPCS(a, today));
  if (needing.length) {
    const upcoming = asc(needing.filter(a => a.appointment_date && a.appointment_date >= today));
    return (upcoming[0] || asc(needing)[0]);
  }
  const upcomingScheduled = asc(list.filter(a => a.status === "scheduled" && a.appointment_date && a.appointment_date >= today));
  if (upcomingScheduled.length) return upcomingScheduled[0];
  return desc(list)[0];
}

/**
 * Transportation report — one row per resident, left-joined to their
 * ResidentTransportation appointments. Mirrors InsuranceReport's filtering,
 * summary chips, table, CSV export, and "every resident" left-join behavior.
 */
export default function TransportationReport({ residents, scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [] }) {
  const [showAll, setShowAll] = useState(false);
  const [notPrescheduledOnly, setNotPrescheduledOnly] = useState(false);

  const { data: appointments = [] } = useQuery({
    queryKey: ["transportation-appointments", "all"],
    queryFn: () => base44.entities.ResidentTransportation.list(),
  });
  const { data: policies = [] } = useQuery({
    queryKey: ["insurance-policies", "all"],
    queryFn: () => base44.entities.InsurancePolicy.list(),
  });
  const { data: profiles = [] } = useQuery({
    queryKey: ["transportation-profiles", "all"],
    queryFn: () => base44.entities.ResidentTransportationProfile.list(),
  });

  const facilityMap = useMemo(() => Object.fromEntries((facilities || []).map(f => [f.id, f])), [facilities]);

  // Residents store llc_id as the LLC code string ("LLC-0001"). null = no filtering.
  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);

  const homeName = facilityId ? facilityMap[facilityId]?.name : null;
  const llcLabel = scopedLLCLabel(scopedLLCCodes, allLLCs);
  const scopeCaption = buildScopeCaption({ llcLabel, homeName, asOf });

  const filteredResidents = useMemo(() => {
    let result = (residents || []).filter(r => {
      if (residentId && r.id !== residentId) return false;
      if (scopedLLCCodes && !scopedLLCCodes.has(r.llc_id)) return false;
      if (facilityId && r.assigned_facility_id !== facilityId) return false;
      return true;
    });
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(r => {
        const name = residentSearchText(r);
        const fac = (facilityMap[r.assigned_facility_id]?.name || "").toLowerCase();
        return name.includes(q) || fac.includes(q);
      });
    }
    return result;
  }, [residents, scopedLLCCodes, facilityId, residentId, search, facilityMap]);

  // MotiveCare rows only. Private-company rides (transport_type = 'private')
  // are excluded here, at the source, so every count, status, filter, table
  // row and CSV line below reflects MotiveCare appointments alone. A missing
  // or NULL transport_type (rows read before the column shipped) counts as
  // MotiveCare.
  const apptsByResident = useMemo(() => {
    const m = {};
    for (const a of (appointments || [])) {
      if (!a?.resident_id) continue;
      if (!isMotiveCareAppointment(a)) continue;
      (m[a.resident_id] ||= []).push(a);
    }
    return m;
  }, [appointments]);

  const policiesByResident = useMemo(() => {
    const m = {};
    for (const p of (policies || [])) {
      if (!p?.resident_id) continue;
      (m[p.resident_id] ||= []).push(p);
    }
    return m;
  }, [policies]);

  const profileByResident = useMemo(() => {
    const m = {};
    for (const p of (profiles || [])) {
      if (p?.resident_id && !m[p.resident_id]) m[p.resident_id] = p;
    }
    return m;
  }, [profiles]);

  const today = format(new Date(), "yyyy-MM-dd");

  const allRows = useMemo(() => {
    return filteredResidents.map(r => {
      const appts = apptsByResident[r.id] || [];
      const rep = pickRepresented(appts, today);
      const status = residentStatus(rep, appts.length, today);
      return {
        resident: r,
        appts,
        rep,
        status,
        planLabel: derivePlanLabel(policiesByResident[r.id]),
        motivcareZip: profileByResident[r.id]?.motivcare_zip_on_record || "",
      };
    }).sort((a, b) => {
      // Actionable first, then by represented appointment date ascending.
      const aAct = ACTIONABLE.has(a.status.key) ? 0 : 1;
      const bAct = ACTIONABLE.has(b.status.key) ? 0 : 1;
      if (aAct !== bAct) return aAct - bAct;
      return (a.rep?.appointment_date || "9999-99-99").localeCompare(b.rep?.appointment_date || "9999-99-99");
    });
  }, [filteredResidents, apptsByResident, policiesByResident, profileByResident, today]);

  // "Not pre-scheduled only" narrows to residents whose represented appointment
  // is the one the Pre-scheduled column shows as amber — filter and column stay
  // in agreement. Residents with no appointment at all drop out.
  const visibleRows = useMemo(() => {
    const base = showAll ? allRows : allRows.filter(row => ACTIONABLE.has(row.status.key));
    return notPrescheduledOnly ? base.filter(row => row.rep && preschedulingRecorded(row.rep) && !row.rep.prescheduled_6_days) : base;
  }, [allRows, showAll, notPrescheduledOnly]);

  const sortColumns = useMemo(() => ({
    resident: { get: x => `${x.resident.last_name || ""} ${x.resident.first_name || ""}`.trim() },
    facility: { get: x => facilityMap[x.resident.assigned_facility_id]?.name },
    plan: { get: x => x.planLabel },
    appt: { get: x => x.rep?.appointment_date },
    mode: { get: x => x.rep && (TRANSPORT_MODE_LABEL[x.rep.transport_mode] || x.rep.transport_mode) },
    pcs: { get: x => pcsStatusLabel(x.rep, today) },
    pre: { get: x => (x.rep && preschedulingRecorded(x.rep) ? (x.rep.prescheduled_6_days ? 1 : 0) : null) },
    status: { get: x => x.status.key },
  }), [facilityMap, today]);
  const { sorted: sortedRows, sort, toggle } = useTableSort(visibleRows, sortColumns);

  const upcomingCount = allRows.filter(r => r.status.key === STATUS.UPCOMING.key).length;
  const pendingCount  = allRows.filter(r => r.status.key === STATUS.PENDING.key).length;
  const expiredCount  = allRows.filter(r => r.status.key === STATUS.EXPIRED.key).length;
  const notPrescheduledCount = allRows.filter(r => r.rep && preschedulingRecorded(r.rep) && !r.rep.prescheduled_6_days).length;

  const apptCell = (row) => {
    if (!row.rep) return "—";
    const datePart = row.rep.appointment_date ? safeFormat(row.rep.appointment_date) : "No date";
    const purpose = row.rep.purpose ? ` · ${row.rep.purpose}` : "";
    return `${datePart}${purpose}`;
  };

  return (
    <div className="p-4">
      {/* Summary chips */}
      <div className="flex flex-wrap gap-3 mb-4">
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Total Residents</p>
          <p className="text-xl font-bold">{filteredResidents.length}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Upcoming Appointments</p>
          <p className="text-xl font-bold text-emerald-600">{upcomingCount}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">PCS Pending</p>
          <p className="text-xl font-bold text-amber-600">{pendingCount}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">PCS Expired</p>
          <p className="text-xl font-bold text-red-600">{expiredCount}</p>
        </div>
        <div className="border rounded-lg px-4 py-2 bg-card text-center">
          <p className="text-xs text-muted-foreground">Not Pre-scheduled</p>
          <p className="text-xl font-bold text-amber-600">{notPrescheduledCount}</p>
        </div>
        <div className="ml-auto flex items-end gap-2">
          <Button size="sm" variant={notPrescheduledOnly ? "default" : "outline"} onClick={() => setNotPrescheduledOnly(v => !v)}>
            Not pre-scheduled only
          </Button>
          <Button size="sm" variant={showAll ? "default" : "outline"} onClick={() => setShowAll(v => !v)}>
            {showAll ? "Showing all residents" : "Show all residents"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => exportToCSV(sortedRows.map((row) => ({
            resident: `${row.resident.first_name || ""} ${row.resident.last_name || ""}`.trim(),
            facility: facilityMap[row.resident.assigned_facility_id]?.name || "—",
            motivcare_plan: row.planLabel,
            motivcare_zip: row.motivcareZip || "—",
            appointment_date: row.rep?.appointment_date || "—",
            purpose: row.rep?.purpose || "—",
            transport_mode: row.rep ? (TRANSPORT_MODE_LABEL[row.rep.transport_mode] || row.rep.transport_mode || "—") : "—",
            pcs_status: pcsStatusLabel(row.rep, today),
            prescheduled_6_days: row.rep && preschedulingRecorded(row.rep) ? (row.rep.prescheduled_6_days ? "Yes" : "No") : "—",
            days_notice: row.rep && apptDaysNotice(row.rep) !== null ? apptDaysNotice(row.rep) : "—",
            other_appointments: row.appts.length > 1 ? row.appts.length - 1 : 0,
            status: row.status.key,
          })), buildReportFilename("transportation", { homeName, llcLabel }))}>
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground mb-2">{scopeCaption}</p>

      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead id="resident" sort={sort} onSort={toggle}>Resident</SortableHead>
            <SortableHead id="facility" sort={sort} onSort={toggle}>Facility</SortableHead>
            <SortableHead id="plan" sort={sort} onSort={toggle}>MotiveCare Plan</SortableHead>
            <SortableHead id="appt" sort={sort} onSort={toggle}>Next / Relevant Appointment</SortableHead>
            <SortableHead id="mode" sort={sort} onSort={toggle}>Transport Mode</SortableHead>
            <SortableHead id="pcs" sort={sort} onSort={toggle}>PCS Status</SortableHead>
            <SortableHead id="pre" sort={sort} onSort={toggle}>Pre-scheduled</SortableHead>
            <SortableHead id="status" sort={sort} onSort={toggle}>Status</SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} className="text-center text-sm text-muted-foreground py-8">
                {allRows.length === 0
                  ? "No residents found for the selected scope."
                  : notPrescheduledOnly
                    ? "Every appointment in view is pre-scheduled."
                    : "No actionable transportation items. Use “Show all residents” to see everyone."}
              </TableCell>
            </TableRow>
          ) : sortedRows.map((row, i) => {
            const r = row.resident;
            const facilityName = facilityMap[r.assigned_facility_id]?.name;
            const moreCount = row.appts.length > 1 ? row.appts.length - 1 : 0;
            return (
              <TableRow key={`${r.id}-${i}`} className={row.status.key === STATUS.NONE.key ? "bg-gray-50/50" : ""}>
                <TableCell className="font-medium text-xs text-primary">
                  <a href={`/residents/${r.id}`}>{r.first_name} {r.last_name}</a>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{facilityName || "—"}</TableCell>
                <TableCell className="text-xs">{row.planLabel}</TableCell>
                <TableCell className="text-xs">
                  {row.rep ? (
                    <span>
                      {apptCell(row)}
                      {moreCount > 0 && <span className="ml-1 text-muted-foreground">(+{moreCount} more)</span>}
                    </span>
                  ) : (
                    <span className="text-muted-foreground italic">No appointments</span>
                  )}
                </TableCell>
                <TableCell className="text-xs">
                  {row.rep ? (TRANSPORT_MODE_LABEL[row.rep.transport_mode] || row.rep.transport_mode || "—") : "—"}
                </TableCell>
                <TableCell className="text-xs">{pcsStatusLabel(row.rep, today)}</TableCell>
                <TableCell>{row.rep ? <PrescheduledPill appt={row.rep} /> : <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                <TableCell>
                  <Badge variant="outline" className={`text-xs ${row.status.className}`}>{row.status.key}</Badge>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
