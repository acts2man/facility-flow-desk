import { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { computeIntakeChecklist } from "@/lib/computeIntakeChecklist";

// The Supabase adapter has no offset/range pagination — list/filter only takes
// (sort, limit). PostgREST applies an implicit 1000-row cap when no limit is
// set, so we pass an explicit high limit to load the whole working set in one
// shot. If any of these tables ever exceeds this, the adapter would need real
// range-based pagination (out of scope — adapter is off-limits here).
const BULK_LIMIT = 5000;

function groupByResident(rows) {
  const map = new Map();
  for (const r of rows || []) {
    if (!r || !r.resident_id) continue;
    if (!map.has(r.resident_id)) map.set(r.resident_id, []);
    map.get(r.resident_id).push(r);
  }
  return map;
}

/**
 * useIntakeQueue — single source of truth for the intake-queue aggregation,
 * shared by the IntakeQueue page and the Compliance Hub.
 *
 * Bulk-loads the working set (residents, active assignments, billing profiles,
 * payer aliases, insurance policies, facilities/beds/rooms), groups in memory,
 * runs computeIntakeChecklist per resident with an active assignment, and keeps
 * residents with >= 1 applicable+not-done item for the given track.
 *
 * @param {"compliance"|"billing"} track
 * @returns {{
 *   loading: boolean,
 *   rows: Array,                 // { resident, checklist, openItems, facilityName, programLabel, daysSinceIntake }, sorted by daysSinceIntake desc
 *   countsByItemKey: Object,     // { [itemKey]: number } — residents with that item open
 *   itemSkeleton: Array,         // ordered [{ key, label }] for the track
 *   totalOpenResidents: number,
 * }}
 */
export function useIntakeQueue(track = "compliance") {
  // ── Bulk loads (grouped in memory — no per-resident queries) ────────────
  const { data: residents = [], isLoading: rLoading } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list("-created_date", BULK_LIMIT),
  });
  const { data: assignments = [], isLoading: asLoading } = useQuery({
    queryKey: ["assignments", "active"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }, undefined, BULK_LIMIT),
  });
  const { data: profiles = [], isLoading: pLoading } = useQuery({
    queryKey: ["billing-profiles", "all"],
    queryFn: () => base44.entities.BillingProfile.list("-created_date", BULK_LIMIT),
  });
  const { data: aliases = [], isLoading: aLoading } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias", BULK_LIMIT),
  });
  const { data: insurancePolicies = [], isLoading: iLoading } = useQuery({
    queryKey: ["insurance-policies", "all"],
    queryFn: () => base44.entities.InsurancePolicy.list("-created_date", BULK_LIMIT),
  });
  const { data: facilities = [], isLoading: fLoading } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(undefined, BULK_LIMIT),
  });
  const { data: beds = [], isLoading: bLoading } = useQuery({
    queryKey: ["beds"],
    queryFn: () => base44.entities.Bed.list(undefined, BULK_LIMIT),
  });
  const { data: rooms = [], isLoading: roLoading } = useQuery({
    queryKey: ["rooms"],
    queryFn: () => base44.entities.Room.list(undefined, BULK_LIMIT),
  });

  const loading =
    rLoading || asLoading || pLoading || aLoading || iLoading || fLoading || bLoading || roLoading;

  // Ordered {key,label} skeleton for this track — keys/labels are static, so we
  // derive them once from an empty compute rather than hardcoding.
  const itemSkeleton = useMemo(
    () => computeIntakeChecklist({})[track].items.map((i) => ({ key: i.key, label: i.label })),
    [track],
  );

  const rows = useMemo(() => {
    const profilesByResident = groupByResident(profiles);
    const policiesByResident = groupByResident(insurancePolicies);

    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f]));
    const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
    const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
    // resident_id -> active assignment (first wins)
    const activeAssignmentByResident = new Map();
    for (const a of assignments) {
      if (a && a.resident_id && !activeAssignmentByResident.has(a.resident_id)) {
        activeAssignmentByResident.set(a.resident_id, a);
      }
    }

    const facilityForResident = (residentId) => {
      const a = activeAssignmentByResident.get(residentId);
      const bed = a ? bedMap[a.bed_id] : null;
      const room = bed ? roomMap[bed.room_id] : null;
      return room ? facilityMap[room.facility_id] : null;
    };

    const out = [];
    for (const resident of residents) {
      // "Active, not soft-deleted" = has an active assignment (canonical
      // placement is the source of truth; discharged/deleted have none).
      if (!activeAssignmentByResident.has(resident.id)) continue;

      const checklist = computeIntakeChecklist({
        resident,
        profiles: profilesByResident.get(resident.id) || [],
        aliases,
        insurancePolicies: policiesByResident.get(resident.id) || [],
      });
      const openItems = checklist[track].items.filter((i) => i.applicable && !i.done);
      if (openItems.length === 0) continue;

      const facility = facilityForResident(resident.id);
      const intakeDate = resident.move_in_date || resident.created_at || null;
      const daysSinceIntake = intakeDate
        ? Math.floor((Date.now() - new Date(intakeDate).getTime()) / 86400000)
        : null;

      out.push({
        resident,
        checklist,
        openItems,
        facilityName: facility
          ? `${facility.home_number ? `#${facility.home_number} ` : ""}${facility.name}`
          : "Unassigned facility",
        programLabel: checklist.primaryAlias?.alias || "No primary payer",
        daysSinceIntake,
      });
    }

    out.sort((a, b) => (b.daysSinceIntake ?? -1) - (a.daysSinceIntake ?? -1));
    return out;
  }, [residents, assignments, profiles, aliases, insurancePolicies, facilities, beds, rooms, track]);

  // Workload counts: residents for whom each item is open (applicable + not done).
  const countsByItemKey = useMemo(() => {
    const counts = {};
    for (const it of itemSkeleton) counts[it.key] = 0;
    for (const row of rows) {
      for (const item of row.openItems) {
        if (counts[item.key] != null) counts[item.key] += 1;
      }
    }
    return counts;
  }, [rows, itemSkeleton]);

  return { loading, rows, countsByItemKey, itemSkeleton, totalOpenResidents: rows.length };
}

export default useIntakeQueue;
