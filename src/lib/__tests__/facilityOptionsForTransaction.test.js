import { describe, it, expect } from "vitest";
import { facilityOptionsForTransaction } from "@/lib/codingSort";

const FACILITIES = [
  { id: "f31", name: "#31 Abundant Peace", llc_id: "LLC-0002" },
  { id: "f2", name: "#2 Love and Serenity II", llc_id: "LLC-0008" },
  { id: "fa", name: "#5 Facility A", llc_id: "LLC-0001" },
  { id: "fb", name: "#6 Facility B", llc_id: "LLC-0001" },
];

const tx = (llc_id, facility_id = null) => ({ llc_id, facility_id });

describe("facilityOptionsForTransaction", () => {
  it("filters to a single-facility LLC and auto-selects it", () => {
    const { options, autoFacilityId } = facilityOptionsForTransaction(FACILITIES, tx("LLC-0002"));
    expect(options.map(f => f.id)).toEqual(["f31"]);
    expect(autoFacilityId).toBe("f31");
  });

  it("filters a multi-facility LLC to just its facilities but does NOT auto-select", () => {
    const { options, autoFacilityId } = facilityOptionsForTransaction(FACILITIES, tx("LLC-0001"));
    expect(options.map(f => f.id)).toEqual(["fa", "fb"]);
    expect(autoFacilityId).toBe("");
  });

  it("falls back to the full list (no auto-select) when llc_id is blank", () => {
    const { options, autoFacilityId } = facilityOptionsForTransaction(FACILITIES, tx(""));
    expect(options.map(f => f.id)).toEqual(["f31", "f2", "fa", "fb"]);
    expect(autoFacilityId).toBe("");
  });

  it("falls back to the full list (no auto-select) when no facility matches the LLC", () => {
    const { options, autoFacilityId } = facilityOptionsForTransaction(FACILITIES, tx("LLC-9999"));
    expect(options.map(f => f.id)).toEqual(["f31", "f2", "fa", "fb"]);
    expect(autoFacilityId).toBe("");
  });

  it("is safe when facilities is null/undefined", () => {
    expect(facilityOptionsForTransaction(null, tx("LLC-0002"))).toEqual({ options: [], autoFacilityId: "" });
    expect(facilityOptionsForTransaction(undefined, tx("LLC-0002"))).toEqual({ options: [], autoFacilityId: "" });
  });

  it("is safe when transaction is null/undefined (treats as no LLC → full list)", () => {
    const { options, autoFacilityId } = facilityOptionsForTransaction(FACILITIES, null);
    expect(options).toBe(FACILITIES);
    expect(autoFacilityId).toBe("");
  });
});
