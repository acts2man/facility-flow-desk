import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { countBookableOpenings } from "@/lib/bookableOpenings";
import { isMainFacility } from "@/lib/occupancyCounts";

// Paginated fetch-all: a bare base44.entities.X.list() returns only the first
// page (~100 rows), so a single call silently under-counts once active
// assignments exceed one page — beds for the overflow rows render as vacant.
// Loop until a page returns fewer than pageSize rows. Mirrors the helper at
// base44/functions/importResidents/entry.ts:21-32.
async function fetchAllAssignments(pageSize = 100) {
  const results = [];
  let skip = 0;
  while (true) {
    const page = await base44.entities.Assignment.list(undefined, pageSize, skip);
    results.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
  }
  return results;
}

/**
 * Centralized occupancy read.
 *
 * Per CLAUDE.md / the mobile build brief, ALL occupancy reads should flow
 * through this hook. It is intentionally a thin wrapper around the four
 * existing inline queries used by `src/pages/Occupancy.jsx` and
 * `src/pages/Dashboard.jsx` — same query keys, same `base44.entities.X.list()`
 * calls, no new caching layer — so consumers share the React Query cache with
 * those pages and reads stay deduplicated.
 *
 * Source of truth for placement: Assignment → Bed → Room → Facility.
 * `Bed.status` is NEVER used to derive occupancy.
 *
 * Optional filtering:
 * @param {object} [opts]
 * @param {string[]} [opts.facilityIds] - if provided, totals/perFacility are
 *   limited to these facility IDs. Useful for users with `allowedFacilityIds`.
 *
 * @returns {{
 *   facilities: any[],
 *   rooms: any[],
 *   beds: any[],
 *   assignments: any[],
 *   activeAssignments: any[],
 *   totalBeds: number,
 *   occupiedBeds: number,
 *   vacantBeds: number,
 *   occupancyPct: number,
 *   perFacility: { facility: any, total: number, occupied: number, vacant: number, pct: number }[],
 *   isLoading: boolean,
 *   isError: boolean,
 * }}
 */
export function useOccupancyData(opts = {}) {
  const facilityIdFilter = opts.facilityIds;

  const facilitiesQ  = useQuery({ queryKey: ["facilities"],  queryFn: () => base44.entities.Facility.list() });
  const roomsQ       = useQuery({ queryKey: ["all-rooms"],   queryFn: () => base44.entities.Room.list() });
  const bedsQ        = useQuery({ queryKey: ["all-beds"],    queryFn: () => base44.entities.Bed.list() });
  const assignmentsQ = useQuery({ queryKey: ["assignments"], queryFn: () => fetchAllAssignments() });

  const facilities  = facilitiesQ.data  || [];
  const rooms       = roomsQ.data       || [];
  const beds        = bedsQ.data        || [];
  const assignments = assignmentsQ.data || [];

  const filteredFacilities = useMemo(() => {
    // Main care homes only (src/lib/occupancyCounts.js): the same scope as the
    // Vacancy Tracker, so no screen counts bed-lease / room-and-board beds.
    const mainOnly = facilities.filter(isMainFacility);
    if (!facilityIdFilter || facilityIdFilter.length === 0) return mainOnly;
    const allowed = new Set(facilityIdFilter);
    return mainOnly.filter(f => allowed.has(f.id));
  }, [facilities, facilityIdFilter]);

  const filteredFacilityIds = useMemo(
    () => new Set(filteredFacilities.map(f => f.id)),
    [filteredFacilities],
  );

  const filteredRooms = useMemo(() => {
    return rooms.filter(r => filteredFacilityIds.has(r.facility_id));
  }, [rooms, facilityIdFilter, filteredFacilityIds]);

  const filteredRoomIds = useMemo(
    () => new Set(filteredRooms.map(r => r.id)),
    [filteredRooms],
  );

  const filteredBeds = useMemo(() => {
    return beds.filter(b => filteredRoomIds.has(b.room_id));
  }, [beds, filteredRoomIds]);

  const activeAssignments = useMemo(
    () => assignments.filter(a => a.status === "active"),
    [assignments],
  );

  const filteredBedIdsSet = useMemo(() => new Set(filteredBeds.map(b => b.id)), [filteredBeds]);
  const occupiedBeds = useMemo(
    () => activeAssignments.filter(a => filteredBedIdsSet.has(a.bed_id)).length,
    [activeAssignments, filteredBedIdsSet],
  );
  const totalBeds = filteredBeds.length;
  // Openings ("Open Beds" on mobile) = bookable vacancies only: a vacant bed in
  // an active, resident-type room. Empty caregiver/office/inactive-room beds do
  // NOT count. Same predicate as the desktop Vacancy Tracker.
  const roomById = useMemo(() => new Map(filteredRooms.map(r => [r.id, r])), [filteredRooms]);
  const vacantBeds = useMemo(() => countBookableOpenings(filteredBeds, roomById), [filteredBeds, roomById]);
  const occupancyPct = totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0;

  const perFacility = useMemo(() => {
    const roomsByFacility = new Map();
    for (const r of filteredRooms) {
      if (!roomsByFacility.has(r.facility_id)) roomsByFacility.set(r.facility_id, []);
      roomsByFacility.get(r.facility_id).push(r.id);
    }
    const facilityByRoom = new Map(filteredRooms.map(r => [r.id, r.facility_id]));
    const bedsByFacility = new Map();
    for (const b of filteredBeds) {
      // resolve facility via room
      const roomFacility = facilityByRoom.get(b.room_id);
      if (!roomFacility) continue;
      if (!bedsByFacility.has(roomFacility)) bedsByFacility.set(roomFacility, []);
      bedsByFacility.get(roomFacility).push(b);
    }
    const out = filteredFacilities.map(f => {
      const fBeds = bedsByFacility.get(f.id) || [];
      const total = fBeds.length;
      const idSet = new Set(fBeds.map(b => b.id));
      const occupied = activeAssignments.filter(a => idSet.has(a.bed_id)).length;
      // vacant = bookable openings only (same predicate as summary total).
      const vacant = countBookableOpenings(fBeds, roomById);
      const pct = total > 0 ? Math.round((occupied / total) * 100) : 0;
      return { facility: f, total, occupied, vacant, pct };
    });
    return out;
  }, [filteredFacilities, filteredRooms, filteredBeds, activeAssignments, roomById]);

  const isLoading = facilitiesQ.isLoading || roomsQ.isLoading || bedsQ.isLoading || assignmentsQ.isLoading;
  const isError = facilitiesQ.isError || roomsQ.isError || bedsQ.isError || assignmentsQ.isError;

  return {
    facilities: filteredFacilities,
    rooms: filteredRooms,
    beds: filteredBeds,
    assignments,
    activeAssignments,
    totalBeds,
    occupiedBeds,
    vacantBeds,
    occupancyPct,
    perFacility,
    isLoading,
    isError,
  };
}
