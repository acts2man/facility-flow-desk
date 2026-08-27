import { describe, it, expect } from "vitest";
import {
  residentFullName,
  unknownResidentLabel,
  buildResidentNameMap,
  makeResidentNameResolver,
} from "@/lib/residentNames";

// The two rows that drove this: a DISCHARGED resident who still carries unpaid
// payout months, and a CROSS-HOME resident whose obligations sit at one home
// while assigned_facility_id points at another. Neither is in a screen's scoped
// resident list, and both used to render as "Resident <uuid-prefix>".
const TIFFANY = {
  id: "b6cc9f27-e812-4244-84d3-8f5edde1a2fb",
  first_name: "Tiffany",
  last_name: "Davis",
  status: "discharged",
};
const EDITH = {
  id: "e0f325f4-cfbe-492d-bef0-8e9bd7e47b2a",
  first_name: "Edith",
  last_name: "Tshimanga",
  status: "active",
};
const CURRENT = { id: "r-current", first_name: "Laura", last_name: "Scott", status: "active" };

describe("residentFullName", () => {
  it("joins first + last and trims", () => {
    expect(residentFullName(TIFFANY)).toBe("Tiffany Davis");
    expect(residentFullName({ first_name: "Edith" })).toBe("Edith");
    expect(residentFullName({ last_name: "Davis" })).toBe("Davis");
  });

  it("returns an empty string when there is no name at all", () => {
    expect(residentFullName({})).toBe("");
    expect(residentFullName(null)).toBe("");
  });
});

describe("unknownResidentLabel", () => {
  it("is readable and never the bare uuid", () => {
    const label = unknownResidentLabel(EDITH.id);
    expect(label).toBe("Unknown resident (e0f325f4)");
    expect(label).not.toBe(EDITH.id);
  });

  it("renders an em dash for a missing id", () => {
    expect(unknownResidentLabel(null)).toBe("—");
    expect(unknownResidentLabel("")).toBe("—");
  });
});

describe("buildResidentNameMap", () => {
  it("maps every resident across all given lists", () => {
    const map = buildResidentNameMap([CURRENT], [TIFFANY, EDITH]);
    expect(map[CURRENT.id]).toBe("Laura Scott");
    expect(map[TIFFANY.id]).toBe("Tiffany Davis");
    expect(map[EDITH.id]).toBe("Edith Tshimanga");
  });

  it("skips rows with no id and tolerates nullish lists", () => {
    const map = buildResidentNameMap(null, undefined, [{ first_name: "No", last_name: "Id" }, EDITH]);
    expect(Object.keys(map)).toEqual([EDITH.id]);
  });

  it("does not let a blank name displace a real one from a later list", () => {
    const map = buildResidentNameMap([{ id: EDITH.id }], [EDITH]);
    expect(map[EDITH.id]).toBe("Edith Tshimanga");
  });
});

describe("makeResidentNameResolver", () => {
  const broad = buildResidentNameMap([TIFFANY, EDITH]); // every obligation resident
  const narrow = buildResidentNameMap([CURRENT]); // this home's current roster
  const resolve = makeResidentNameResolver(broad, narrow);

  it("names a discharged resident the scoped roster excludes", () => {
    expect(resolve(TIFFANY.id)).toBe("Tiffany Davis");
  });

  it("names a cross-home resident assigned to another facility", () => {
    expect(resolve(EDITH.id)).toBe("Edith Tshimanga");
  });

  it("still names residents that only the narrow map knows", () => {
    expect(resolve(CURRENT.id)).toBe("Laura Scott");
  });

  it("checks the maps in order — the first hit wins", () => {
    const first = { "r-1": "From Broad" };
    const second = { "r-1": "From Narrow" };
    expect(makeResidentNameResolver(first, second)("r-1")).toBe("From Broad");
  });

  it("falls back to a readable label, never the raw uuid", () => {
    const out = resolve("11111111-2222-3333-4444-555555555555");
    expect(out).toBe("Unknown resident (11111111)");
    expect(out).not.toMatch(/^Resident [0-9a-f]{8}$/);
  });

  it("renders an em dash for a null resident_id", () => {
    expect(resolve(null)).toBe("—");
  });

  it("tolerates nullish maps (a query that has not resolved yet)", () => {
    expect(makeResidentNameResolver(undefined, narrow)(CURRENT.id)).toBe("Laura Scott");
  });
});
