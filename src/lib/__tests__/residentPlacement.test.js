import { describe, it, expect } from "vitest";
import { currentFacilityIdForResident } from "@/lib/residentPlacement";

// Assignment → Bed → Room → Facility. The whole point of the helper is that the
// facility comes from this chain and from nothing else, so the fixtures below
// deliberately carry a CONTRADICTORY Resident.assigned_facility_id.
const chain = {
  activeAssignments: [
    { id: "a1", resident_id: "res-1", bed_id: "bed-1", status: "active" },
    { id: "a2", resident_id: "res-2", bed_id: "bed-2", status: "active" },
  ],
  bedMap: {
    "bed-1": { id: "bed-1", room_id: "room-1" },
    "bed-2": { id: "bed-2", room_id: "room-2" },
    "bed-orphan": { id: "bed-orphan", room_id: "room-missing" },
  },
  roomMap: {
    "room-1": { id: "room-1", facility_id: "fac-golden" },
    "room-2": { id: "room-2", facility_id: "fac-abundant" },
  },
};

describe("currentFacilityIdForResident — Assignment → Bed → Room → Facility", () => {
  it("walks the full chain to the facility", () => {
    expect(currentFacilityIdForResident("res-1", chain)).toBe("fac-golden");
    expect(currentFacilityIdForResident("res-2", chain)).toBe("fac-abundant");
  });

  it("ignores Resident.assigned_facility_id entirely (it is a stale copy)", () => {
    // The denormalized copy says one thing; the chain says another. The chain wins.
    const staleResident = { id: "res-1", assigned_facility_id: "fac-WRONG" };
    expect(currentFacilityIdForResident(staleResident.id, chain)).toBe("fac-golden");
  });

  it("returns null for a resident with no active assignment", () => {
    expect(currentFacilityIdForResident("res-unplaced", chain)).toBeNull();
  });

  it("returns null rather than guessing when a link is missing", () => {
    // Bed present, room not loaded / deleted.
    const broken = {
      ...chain,
      activeAssignments: [{ resident_id: "res-3", bed_id: "bed-orphan", status: "active" }],
    };
    expect(currentFacilityIdForResident("res-3", broken)).toBeNull();

    // Assignment present, bed not loaded.
    const noBed = {
      ...chain,
      activeAssignments: [{ resident_id: "res-4", bed_id: "bed-missing", status: "active" }],
    };
    expect(currentFacilityIdForResident("res-4", noBed)).toBeNull();

    // Room present but carries no facility_id.
    const noFacility = {
      activeAssignments: [{ resident_id: "res-5", bed_id: "bed-5", status: "active" }],
      bedMap: { "bed-5": { id: "bed-5", room_id: "room-5" } },
      roomMap: { "room-5": { id: "room-5" } },
    };
    expect(currentFacilityIdForResident("res-5", noFacility)).toBeNull();
  });

  it("returns null for a missing resident id and for empty reference data", () => {
    expect(currentFacilityIdForResident(null, chain)).toBeNull();
    expect(currentFacilityIdForResident("", chain)).toBeNull();
    expect(currentFacilityIdForResident("res-1")).toBeNull();
    expect(currentFacilityIdForResident("res-1", {})).toBeNull();
  });
});
