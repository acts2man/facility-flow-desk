// Regression guard for the bed-lease exclusion on the "Pending Activation" surface.
//
// Bed-lease residents (facility.facility_type === "bed_lease", the outside-home
// umbrella-billing population) are created directly rather than through the
// Activation Wizard, so their Resident.activation_score is NULL forever. Because
// NULL coalesces to 0 (< 100), they used to sit in Pending Activation permanently
// as noise. PR #300 added a facility_type === "bed_lease" exclusion to both
// pending-activation surfaces; these tests lock that behavior in so it can't
// silently regress.
//
// Detection is by facility_type ONLY (never by facility name, never by a second
// signal such as llc_id) — a single predicate keeps the two surfaces from drifting.
//
// Two surfaces are covered:
//   1. getPendingActivationResidents  — the shared predicate (imported + exercised
//      directly; real production code).
//   2. Pipeline.jsx `pendingActivationResidents` memo — inline in the component and
//      not exported, so it is mirrored here VERBATIM from src/pages/Pipeline.jsx
//      lines 242-267. If you change the memo's predicate, update `pipelineMemoMirror`
//      below to match (and vice-versa) — the shared fixtures assert both agree.

import { describe, it, expect } from "vitest";
import { getPendingActivationResidents } from "@/lib/pendingActivations";

// --- Fixtures -------------------------------------------------------------

const BED_LEASE_FACILITY = { id: "fac_bedlease", name: "Maplewood Bed Lease", facility_type: "bed_lease", llc_id: "LLC-0013" };
const ROOM_AND_BOARD_FACILITY = { id: "fac_rnb", name: "Cedar Room & Board", facility_type: "room_and_board", llc_id: "LLC-0021" };
const MAIN_FACILITY = { id: "fac_main", name: "#23 Sunrise Home", facility_type: "rcfe", llc_id: "LLC-0004" };
const FACILITIES = [BED_LEASE_FACILITY, ROOM_AND_BOARD_FACILITY, MAIN_FACILITY];

// A bed-lease resident: active, NULL activation_score, no individual active
// billing profile (umbrella-billed). Reachable to the bed-lease facility BOTH via
// the assignment->bed->room->facility chain and via assigned_facility_id.
const bedLeaseResident = {
  id: "res_bedlease",
  first_name: "Ada",
  last_name: "Vaughn",
  status: "placed",
  activation_score: null,
  assigned_facility_id: BED_LEASE_FACILITY.id,
};

// A main-facility resident with the same NULL score — the control. This one SHOULD
// remain in Pending Activation (the exclusion must not over-reach).
const mainResident = {
  id: "res_main",
  first_name: "Ben",
  last_name: "Cole",
  status: "placed",
  activation_score: null,
  assigned_facility_id: MAIN_FACILITY.id,
};

// A room-and-board resident: same profile as the bed-lease one (active, NULL
// score, no individual billing). Also excluded from Pending Activation.
const roomAndBoardResident = {
  id: "res_rnb",
  first_name: "Cara",
  last_name: "Dunn",
  status: "placed",
  activation_score: null,
  assigned_facility_id: ROOM_AND_BOARD_FACILITY.id,
};

const RESIDENTS = [bedLeaseResident, roomAndBoardResident, mainResident];

const ASSIGNMENTS = [
  { id: "asg_bedlease", resident_id: "res_bedlease", status: "active", bed_id: "bed_bedlease", start_date: "2026-06-01" },
  { id: "asg_rnb", resident_id: "res_rnb", status: "active", bed_id: "bed_rnb", start_date: "2026-06-01" },
  { id: "asg_main", resident_id: "res_main", status: "active", bed_id: "bed_main", start_date: "2026-06-01" },
];

const BEDS = [
  { id: "bed_bedlease", room_id: "room_bedlease" },
  { id: "bed_rnb", room_id: "room_rnb" },
  { id: "bed_main", room_id: "room_main" },
];

const ROOMS = [
  { id: "room_bedlease", facility_id: BED_LEASE_FACILITY.id },
  { id: "room_rnb", facility_id: ROOM_AND_BOARD_FACILITY.id },
  { id: "room_main", facility_id: MAIN_FACILITY.id },
];

// No individual active billing profile for either resident.
const BILLING_PROFILES = [];

// --- Surface 1: shared predicate -----------------------------------------

describe("getPendingActivationResidents — bed-lease exclusion", () => {
  it("excludes a bed-lease resident with a NULL activation_score", () => {
    const result = getPendingActivationResidents(RESIDENTS, ASSIGNMENTS, BILLING_PROFILES, FACILITIES);
    const ids = result.map((r) => r.id);
    expect(ids).not.toContain("res_bedlease");
  });

  it("excludes a room-and-board resident with a NULL activation_score", () => {
    const result = getPendingActivationResidents(RESIDENTS, ASSIGNMENTS, BILLING_PROFILES, FACILITIES);
    const ids = result.map((r) => r.id);
    expect(ids).not.toContain("res_rnb");
  });

  it("still includes a main-facility resident with the same NULL score (no over-reach)", () => {
    const result = getPendingActivationResidents(RESIDENTS, ASSIGNMENTS, BILLING_PROFILES, FACILITIES);
    const ids = result.map((r) => r.id);
    expect(ids).toContain("res_main");
  });

  it("keys off facility_type, not the facility name", () => {
    // A bed-lease facility whose name looks like a normal home is still excluded.
    const disguised = { ...BED_LEASE_FACILITY, name: "Sunrise Cottage" };
    const result = getPendingActivationResidents(
      [bedLeaseResident],
      ASSIGNMENTS,
      BILLING_PROFILES,
      [disguised, MAIN_FACILITY],
    );
    expect(result.map((r) => r.id)).not.toContain("res_bedlease");
  });
});

// --- Surface 2: Pipeline.jsx pendingActivationResidents memo --------------
//
// VERBATIM mirror of src/pages/Pipeline.jsx lines 242-267. Keep in sync with the
// component; the assertions below prove this mirror excludes the bed-lease resident
// exactly as the shared predicate does.
function pipelineMemoMirror(residents, assignments, beds, rooms, facilities, billingProfiles) {
  const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
  const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
  const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f]));
  return residents
    .map((resident) => {
      const activeAssignment = assignments.find((a) => a.resident_id === resident.id && a.status === "active");
      if (!activeAssignment) return null;
      const hasBillingSetupComplete = billingProfiles.some(
        (p) => p.resident_id === resident.id && p.billing_setup_complete === true,
      );
      if (hasBillingSetupComplete) return null;
      const bed = bedMap[activeAssignment.bed_id];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;
      const resolvedFacility = facility || facilityMap[resident.assigned_facility_id];
      if (resolvedFacility?.facility_type === "bed_lease" || resolvedFacility?.facility_type === "room_and_board") return null;
      const activationScore = resident.activation_score ?? 0;
      return { resident, assignment: activeAssignment, bed, room, facility, activationScore };
    })
    .filter((item) => item && item.activationScore < 100);
}

describe("Pipeline pendingActivationResidents memo — bed-lease exclusion", () => {
  it("excludes a bed-lease resident with a NULL activation_score", () => {
    const result = pipelineMemoMirror(RESIDENTS, ASSIGNMENTS, BEDS, ROOMS, FACILITIES, BILLING_PROFILES);
    const ids = result.map((item) => item.resident.id);
    expect(ids).not.toContain("res_bedlease");
  });

  it("excludes a room-and-board resident with a NULL activation_score", () => {
    const result = pipelineMemoMirror(RESIDENTS, ASSIGNMENTS, BEDS, ROOMS, FACILITIES, BILLING_PROFILES);
    const ids = result.map((item) => item.resident.id);
    expect(ids).not.toContain("res_rnb");
  });

  it("still includes a main-facility resident with the same NULL score (no over-reach)", () => {
    const result = pipelineMemoMirror(RESIDENTS, ASSIGNMENTS, BEDS, ROOMS, FACILITIES, BILLING_PROFILES);
    const ids = result.map((item) => item.resident.id);
    expect(ids).toContain("res_main");
  });

  it("excludes via the assigned_facility_id fallback when the bed->room->facility chain is broken", () => {
    // Drop the room so the chain resolves to null; the exclusion must still fire off
    // the denormalized resident.assigned_facility_id.
    const result = pipelineMemoMirror([bedLeaseResident], ASSIGNMENTS, BEDS, [], FACILITIES, BILLING_PROFILES);
    expect(result.map((item) => item.resident.id)).not.toContain("res_bedlease");
  });
});
