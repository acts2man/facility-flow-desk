import { describe, it, expect } from "vitest";
import {
  DEPARTED_RESIDENT_STATUSES,
  isDepartedStatus,
  departedLabel,
  unpaidObligationsByResident,
  departedResidentsStillOwed,
} from "@/lib/bedLeaseDepartedResidents";

// Same YYYY-MM collapse the bed-lease pages use.
const monthIndexOf = (o) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(o.service_month ?? ""));
  return m ? Number(m[1]) * 12 + (Number(m[2]) - 1) : null;
};

function obligation(over = {}) {
  return {
    id: "ob-1",
    resident_id: "res-1",
    facility_id: "fac-1",
    service_month: "2026-06-01",
    amount_owed: 3000,
    status: "payable",
    ...over,
  };
}

describe("isDepartedStatus / departedLabel", () => {
  it("recognizes every departed status", () => {
    for (const s of DEPARTED_RESIDENT_STATUSES) expect(isDepartedStatus(s)).toBe(true);
    expect(isDepartedStatus("active")).toBe(false);
    expect(isDepartedStatus(undefined)).toBe(false);
  });

  it("names the departed status, and falls back for anyone else", () => {
    expect(departedLabel("discharged")).toBe("Discharged");
    expect(departedLabel("deceased")).toBe("Deceased");
    expect(departedLabel("voluntary_left")).toBe("Moved Out");
    // Still `active`, just not placed here any more (transferred elsewhere).
    expect(departedLabel("active")).toBe("Not placed here");
    expect(departedLabel(null)).toBe("Not placed here");
  });
});

describe("unpaidObligationsByResident", () => {
  it("drops paid rows and sorts each resident's months oldest first", () => {
    const map = unpaidObligationsByResident(
      [
        obligation({ id: "a", service_month: "2026-07-01" }),
        obligation({ id: "b", service_month: "2026-05-01" }),
        obligation({ id: "c", service_month: "2026-04-01", status: "paid" }),
        obligation({ id: "d", resident_id: "res-2", status: "pending_mc" }),
      ],
      monthIndexOf,
    );
    expect([...map.keys()]).toEqual(["res-1", "res-2"]);
    expect(map.get("res-1").map(o => o.id)).toEqual(["b", "a"]);
  });

  it("ignores rows without a resident_id", () => {
    const map = unpaidObligationsByResident([obligation({ resident_id: null })], monthIndexOf);
    expect(map.size).toBe(0);
  });
});

describe("departedResidentsStillOwed", () => {
  const residentsById = new Map([
    ["res-1", { id: "res-1", first_name: "Edward", last_name: "Harrison", status: "discharged" }],
    ["res-2", { id: "res-2", first_name: "Ada", last_name: "Lovelace", status: "active" }],
    ["res-3", { id: "res-3", first_name: "Grace", last_name: "Hopper", status: "active" }],
  ]);
  const base = { residentsById, monthIndexOf, nameFor: (id) => `Resident ${id}` };

  it("surfaces a discharged resident who still has unpaid obligations", () => {
    const rows = departedResidentsStillOwed({
      ...base,
      obligations: [
        obligation({ id: "a", resident_id: "res-1", service_month: "2026-05-01", amount_owed: 3000 }),
        obligation({ id: "b", resident_id: "res-1", service_month: "2026-06-01", amount_owed: 1500, status: "pending_mc" }),
      ],
      currentResidentIds: ["res-3"],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "res-1", name: "Edward Harrison", label: "Discharged", total: 4500 });
    expect(rows[0].months.map(m => m.id)).toEqual(["a", "b"]);
    expect(rows[0].months[1].status).toBe("pending_mc");
  });

  it("excludes residents already on the active list", () => {
    const rows = departedResidentsStillOwed({
      ...base,
      obligations: [obligation({ resident_id: "res-3" })],
      currentResidentIds: ["res-3"],
    });
    expect(rows).toEqual([]);
  });

  it("excludes residents whose obligations are all paid", () => {
    const rows = departedResidentsStillOwed({
      ...base,
      obligations: [obligation({ resident_id: "res-1", status: "paid" })],
      currentResidentIds: [],
    });
    expect(rows).toEqual([]);
  });

  it("includes an still-active resident who moved to another home", () => {
    const rows = departedResidentsStillOwed({
      ...base,
      obligations: [obligation({ resident_id: "res-2" })],
      currentResidentIds: [],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Ada Lovelace", label: "Not placed here" });
  });

  it("falls back to the name resolver when the resident row is missing", () => {
    const rows = departedResidentsStillOwed({
      ...base,
      obligations: [obligation({ resident_id: "res-999" })],
      currentResidentIds: [],
    });
    expect(rows[0].name).toBe("Resident res-999");
    expect(rows[0].label).toBe("Not placed here");
  });

  it("accepts a plain object lookup and sorts by name", () => {
    const rows = departedResidentsStillOwed({
      obligations: [
        obligation({ id: "a", resident_id: "res-1" }),
        obligation({ id: "b", resident_id: "res-2" }),
      ],
      currentResidentIds: [],
      residentsById: Object.fromEntries(residentsById),
      monthIndexOf,
    });
    expect(rows.map(r => r.name)).toEqual(["Ada Lovelace", "Edward Harrison"]);
  });
});
