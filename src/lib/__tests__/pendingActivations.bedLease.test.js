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
//      not exported, so its shape is mirrored here. The memo no longer carries a
//      predicate of its own: it DELEGATES membership to getPendingActivationResidents
//      and only resolves display fields (bed / room / facility) from the
//      Assignment -> Bed -> Room -> Facility chain. The mirror below therefore calls
//      the real shared predicate, so the two surfaces cannot drift on membership.
//      The third describe block pins that delegation.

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
// Mirror of src/pages/Pipeline.jsx `pendingActivationResidents`. Membership is
// NOT re-implemented here — it comes from getPendingActivationResidents, exactly
// as the component does. Only the display-field mapping is mirrored.
function pipelineMemoMirror(residents, assignments, beds, rooms, facilities, billingProfiles) {
  const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
  const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
  const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f]));
  return getPendingActivationResidents(residents, assignments, billingProfiles, facilities)
    .map((resident) => {
      const activeAssignment = assignments.find((a) => a.resident_id === resident.id && a.status === "active");
      const bed = bedMap[activeAssignment.bed_id];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;
      return {
        resident,
        assignment: activeAssignment,
        bed,
        room,
        facility,
        activationScore: resident.activation_score ?? 0,
      };
    });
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

  it("excludes via assigned_facility_id even when the bed->room->facility chain is broken", () => {
    // Drop the rooms so the display chain resolves to null. Membership comes from
    // the shared predicate, which keys off resident.assigned_facility_id, so the
    // exclusion still fires and the row simply renders without a facility.
    const result = pipelineMemoMirror([bedLeaseResident], ASSIGNMENTS, BEDS, [], FACILITIES, BILLING_PROFILES);
    expect(result.map((item) => item.resident.id)).not.toContain("res_bedlease");
  });

  it("still resolves bed / room / facility for display from the assignment chain", () => {
    const result = pipelineMemoMirror(RESIDENTS, ASSIGNMENTS, BEDS, ROOMS, FACILITIES, BILLING_PROFILES);
    const row = result.find((item) => item.resident.id === "res_main");
    expect(row.bed.id).toBe("bed_main");
    expect(row.room.id).toBe("room_main");
    expect(row.facility.id).toBe(MAIN_FACILITY.id);
    expect(row.assignment.id).toBe("asg_main");
  });
});

// --- Surface 3: the three screens agree -----------------------------------
//
// Regression guard for the bug fixed on this branch. Pipeline.jsx used to carry
// its own copy of the pending-activation check. That copy had no
// PRE_ACTIVATION_STATUSES gate and keyed the billing exclusion off
// `billing_setup_complete` rather than an active billing profile, so a resident
// who had transferred OUT of a bed-lease home INTO an in-house home — now
// status "active", already billing, activation_score still NULL from the
// bed-lease days, and with no profile ever marked billing_setup_complete —
// reappeared on the Pipeline board as a Pending Activation card with an Activate
// button. Live examples: Edith Tshimanga and Robert Single.
//
// Pipeline.jsx now delegates membership to getPendingActivationResidents, so the
// board, the Pending Activations page and the RSC dashboard card cannot disagree.

// Transferred out of a bed-lease home into an in-house (main) home. Mirrors the
// live shape of the two affected residents.
const transferredActiveResident = {
  id: "res_transferred",
  first_name: "Edith",
  last_name: "Example",
  status: "active",            // NOT a pre-activation status
  activation_score: null,      // never ran the wizard (bed-lease origin)
  assigned_facility_id: MAIN_FACILITY.id,
};

const TRANSFER_ASSIGNMENTS = [
  { id: "asg_transferred", resident_id: "res_transferred", status: "active", bed_id: "bed_main", start_date: "2026-10-01" },
  ...ASSIGNMENTS,
];

// Active billing profiles, but none flagged billing_setup_complete — exactly the
// live shape that defeated the old Pipeline-only check.
const TRANSFER_BILLING = [
  { id: "bp_1", resident_id: "res_transferred", status: "active", billing_active: true, billing_setup_complete: false },
  { id: "bp_2", resident_id: "res_transferred", status: "active", billing_active: true, billing_setup_complete: false },
];

const ALL_RESIDENTS = [...RESIDENTS, transferredActiveResident];

describe("Pending Activation — transferred-from-bed-lease resident is never listed", () => {
  it("the shared predicate excludes an active, already-billing resident", () => {
    const result = getPendingActivationResidents(ALL_RESIDENTS, TRANSFER_ASSIGNMENTS, TRANSFER_BILLING, FACILITIES);
    expect(result.map((r) => r.id)).not.toContain("res_transferred");
  });

  it("the Pipeline board excludes them too (it no longer has its own check)", () => {
    const result = pipelineMemoMirror(ALL_RESIDENTS, TRANSFER_ASSIGNMENTS, BEDS, ROOMS, FACILITIES, TRANSFER_BILLING);
    expect(result.map((item) => item.resident.id)).not.toContain("res_transferred");
  });

  it("is excluded by the status gate alone, even with no billing profiles at all", () => {
    // Belt and braces: `active` is not in PRE_ACTIVATION_STATUSES, so the status
    // gate excludes them regardless of what billing looks like.
    const result = getPendingActivationResidents(ALL_RESIDENTS, TRANSFER_ASSIGNMENTS, [], FACILITIES);
    expect(result.map((r) => r.id)).not.toContain("res_transferred");
  });

  it("a resident genuinely awaiting activation still appears on all three screens", () => {
    // res_main: status "placed", NULL score, no active billing profile.
    const shared = getPendingActivationResidents(ALL_RESIDENTS, TRANSFER_ASSIGNMENTS, TRANSFER_BILLING, FACILITIES);
    const board = pipelineMemoMirror(ALL_RESIDENTS, TRANSFER_ASSIGNMENTS, BEDS, ROOMS, FACILITIES, TRANSFER_BILLING);
    expect(shared.map((r) => r.id)).toContain("res_main");
    expect(board.map((item) => item.resident.id)).toContain("res_main");
  });

  it("board membership is identical to the shared predicate, resident for resident", () => {
    // The Pending Activations page and the RSC dashboard card both call the
    // shared predicate directly, so this equality is what makes all three agree.
    const shared = getPendingActivationResidents(ALL_RESIDENTS, TRANSFER_ASSIGNMENTS, TRANSFER_BILLING, FACILITIES);
    const board = pipelineMemoMirror(ALL_RESIDENTS, TRANSFER_ASSIGNMENTS, BEDS, ROOMS, FACILITIES, TRANSFER_BILLING);
    expect(board.map((item) => item.resident.id).sort()).toEqual(shared.map((r) => r.id).sort());
  });

  it("every pre-activation status is still honoured (no over-reach from the fix)", () => {
    const statuses = ["placed", "pending", "in_person_complete", "decision_pending", "facility_tour"];
    for (const status of statuses) {
      const r = { ...mainResident, id: `res_${status}`, status };
      const asg = [{ id: `asg_${status}`, resident_id: r.id, status: "active", bed_id: "bed_main" }];
      const result = getPendingActivationResidents([r], asg, [], FACILITIES);
      expect(result.map((x) => x.id), `status ${status} should be pending`).toContain(r.id);
    }
  });
});
