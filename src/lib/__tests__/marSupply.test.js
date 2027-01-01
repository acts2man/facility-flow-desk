import { describe, it, expect } from "vitest";
import { supplyStatus, supplyAlerts, daysBetween } from "../marSupply";

describe("marSupply", () => {
  it("the 90-day example reorders about a month ahead (default 14 days)", () => {
    const med = { bottle_start_date: "2026-12-18", days_supply: 90 };
    const s = supplyStatus(med, "2026-12-31");
    expect(s.runOut).toBe("2027-03-18");
    expect(s.reorderOn).toBe("2027-03-04");
    expect(s.state).toBe("ok");
    expect(supplyStatus(med, "2027-03-04").state).toBe("reorder");
    expect(supplyStatus(med, "2027-03-18").state).toBe("out");
  });
  it("asks for the start date only after 3 days", () => {
    expect(supplyStatus({ created_at: "2026-12-29T10:00:00Z" }, "2026-12-31").state).toBe("no_start");
    expect(supplyStatus({ created_at: "2026-12-28T10:00:00Z" }, "2026-12-31").state).toBe("ask_start");
  });
  it("a start date with no days of supply cannot count down", () => {
    expect(supplyStatus({ bottle_start_date: "2026-12-18" }, "2026-12-31").state).toBe("no_supply");
  });
  it("zero refills turns the reorder prompt into a call-the-doctor prompt", () => {
    const a = supplyAlerts([{ id: "1", medication_name: "A", bottle_start_date: "2026-10-01", days_supply: 90, refills: 0 }], "2026-12-20");
    expect(a[0].text).toMatch(/call the doctor/);
  });
  it("supplies are skipped and the list is most urgent first", () => {
    const a = supplyAlerts([
      { id: "1", medication_name: "Late", bottle_start_date: "2026-01-01", days_supply: 30, refills: 3 },
      { id: "2", medication_name: "Soon", bottle_start_date: "2026-12-01", days_supply: 40, refills: 1 },
      { id: "3", medication_name: "Gauze", is_supply: true, created_at: "2026-01-01T00:00:00Z" },
    ], "2026-12-31");
    expect(a.map((x) => x.id)).toEqual(["1", "2"]);
  });
  it("date arithmetic is calendar based", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
  });
});
