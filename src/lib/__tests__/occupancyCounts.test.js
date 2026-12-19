import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { summarizeBeds, summarizeMainHomes, mainScope } from "@/lib/occupancyCounts";

const facilities = [
  { id: "f1", facility_type: "main" },
  { id: "f2", facility_type: "bed_lease" },
];
const rooms = [
  { id: "r1", facility_id: "f1", status: "active", room_type: "shared_male" },
  { id: "r2", facility_id: "f1", status: "active", room_type: "caregiver" },
  { id: "r3", facility_id: "f2", status: "active", room_type: "private" },
];
const beds = [
  { id: "b1", room_id: "r1", status: "occupied" },
  { id: "b2", room_id: "r1", status: "vacant" },
  { id: "b3", room_id: "r2", status: "vacant" }, // caregiver room: not an opening
  { id: "b4", room_id: "r3", status: "vacant" }, // bed-lease home: out of scope
];
const assignments = [{ bed_id: "b1", status: "active" }, { bed_id: "b9", status: "ended" }];

describe("occupancyCounts: one rule for every screen", () => {
  it("counts main homes only, occupied by active assignment, vacant = bookable openings", () => {
    expect(summarizeMainHomes(facilities, rooms, beds, assignments)).toEqual({ total: 3, occupied: 1, vacant: 1, pct: 33 });
  });
  it("mainScope drops non-main homes, rooms and beds", () => {
    const s = mainScope(facilities, rooms, beds);
    expect(s.facilities.map(f => f.id)).toEqual(["f1"]);
    expect(s.beds.map(b => b.id)).toEqual(["b1", "b2", "b3"]);
  });
  it("an assigned bed never counts as vacant even if bed.status says vacant", () => {
    const r = summarizeBeds([{ id: "b2", room_id: "r1", status: "vacant" }], rooms, [{ bed_id: "b2", status: "active" }]);
    expect(r).toMatchObject({ occupied: 1, vacant: 0 });
  });
  it("the dashboards and mobile hook use this module, not their own formula", () => {
    const read = (p) => readFileSync(p, "utf8");
    for (const p of ["src/pages/Dashboard.jsx", "src/components/dashboard/ExecutiveDirectorDashboard.jsx", "src/components/dashboard/PlacementAgentDashboard.jsx", "src/components/dashboard/HomeAdminDashboard.jsx", "src/components/dashboard/HomeDirectorDashboard.jsx", "src/components/dashboard/CaregiverDashboard.jsx", "src/hooks/useOccupancyData.js"]) {
      expect(read(p)).toContain("@/lib/occupancyCounts");
    }
    expect(read("src/components/dashboard/PlacementAgentDashboard.jsx")).not.toContain("occupied_by");
  });
});
