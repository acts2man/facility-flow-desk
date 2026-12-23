import { describe, it, expect, vi, beforeEach } from "vitest";

// A FRESH spy per test. vitest 2's spy keeps per-promise settled-result
// tracking on the spy instance, and a rejected promise returned by a spy that
// already recorded a resolved one surfaces as an unhandled rejection even
// though the code under test catches it — so each test gets its own vi.fn().
const holder = { filter: vi.fn() };
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { Resident: { filter: (...args) => holder.filter(...args) } } },
}));

import {
  residentLlcCode,
  missingResidentLlcMessage,
  pniResidentLabel,
  requireResidentLlcId,
} from "@/lib/pniResidentLlc";

// The leak this guards against: a Legacy Lane (LLC-0006) resident's PNI row
// written with llc_id NULL was offered as a candidate on an Abundant Peace
// (LLC-0002) bank deposit. Every insert path now goes through this helper.
const res226 = { id: "r-res226", first_name: "Noel1", last_name: "Res226", llc_id: "LLC-0006" };

describe("residentLlcCode", () => {
  it("returns the resident's LLC code", () => {
    expect(residentLlcCode(res226)).toBe("LLC-0006");
  });
  it("trims whitespace", () => {
    expect(residentLlcCode({ llc_id: "  LLC-0002 " })).toBe("LLC-0002");
  });
  it("treats null / blank / missing / non-string as no LLC", () => {
    expect(residentLlcCode({ llc_id: null })).toBeNull();
    expect(residentLlcCode({ llc_id: "" })).toBeNull();
    expect(residentLlcCode({ llc_id: "   " })).toBeNull();
    expect(residentLlcCode({})).toBeNull();
    expect(residentLlcCode(null)).toBeNull();
    expect(residentLlcCode({ llc_id: 6 })).toBeNull();
  });
});

describe("pniResidentLabel / missingResidentLlcMessage", () => {
  it("names the resident", () => {
    expect(pniResidentLabel(res226)).toBe("Noel1 Res226");
    expect(missingResidentLlcMessage({ first_name: "Parker2", last_name: "Res104" }, "r1"))
      .toMatch(/^Parker2 Res104 has no LLC on their resident record/);
  });
  it("falls back to the id, then a generic label, when no name is known", () => {
    expect(pniResidentLabel(null, "abc")).toBe("resident abc");
    expect(pniResidentLabel(null, undefined)).toBe("this resident");
  });
});

describe("requireResidentLlcId", () => {
  beforeEach(() => { holder.filter = vi.fn(); });

  it("reads the resident fresh by id and returns their LLC", async () => {
    holder.filter.mockResolvedValue([res226]);
    await expect(requireResidentLlcId("r-res226")).resolves.toBe("LLC-0006");
    expect(holder.filter).toHaveBeenCalledWith({ id: "r-res226" });
  });

  it("prefers the fresh row over a stale object passed by the caller", async () => {
    holder.filter.mockResolvedValue([{ ...res226, llc_id: "LLC-0006" }]);
    await expect(requireResidentLlcId("r-res226", { ...res226, llc_id: "LLC-0002" })).resolves.toBe("LLC-0006");
  });

  it("BLOCKS with an error naming the resident when the record has no LLC — never null", async () => {
    holder.filter.mockResolvedValue([{ id: "r-h", first_name: "Parker2", last_name: "Res104", llc_id: null }]);
    await expect(requireResidentLlcId("r-h")).rejects.toThrow(/Parker2 Res104 has no LLC on their resident record/);
  });

  it("a stale object with an LLC does not rescue a fresh row without one", async () => {
    holder.filter.mockResolvedValue([{ id: "r-h", first_name: "Parker2", last_name: "Res104", llc_id: null }]);
    await expect(requireResidentLlcId("r-h", { llc_id: "LLC-0001" })).rejects.toThrow(/Parker2 Res104/);
  });

  it("falls back to the already-loaded row only when the read itself fails", async () => {
    holder.filter.mockRejectedValue(new Error("network"));
    await expect(requireResidentLlcId("r-res226", res226)).resolves.toBe("LLC-0006");
  });

  it("throws when the read fails and there is nothing to fall back on", async () => {
    holder.filter.mockRejectedValue(new Error("network"));
    await expect(requireResidentLlcId("r-x")).rejects.toThrow(/resident r-x has no LLC/);
  });

  it("throws when there is no resident id at all", async () => {
    await expect(requireResidentLlcId(undefined)).rejects.toThrow(/this resident has no LLC/);
    expect(holder.filter).not.toHaveBeenCalled();
  });
});
