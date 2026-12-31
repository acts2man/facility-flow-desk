import { describe, it, expect } from "vitest";
import { residentFullName, residentSearchText, residentNameCandidates } from "@/lib/residentName";
import { bestScore } from "@/lib/searchablePages";

const r = { first_name: "Jane", middle_name: "Maple", last_name: "Doe" };

describe("resident middle names in search", () => {
  it("shows the full name", () => {
    expect(residentFullName(r)).toBe("Jane Maple Doe");
    expect(residentFullName({ first_name: "Jane", last_name: "Doe" })).toBe("Jane Doe");
  });
  it("text filters match middle, first+middle, middle+last and first+last", () => {
    for (const q of ["maple", "jane maple", "maple doe", "jane doe", "jane maple doe"]) {
      expect(residentSearchText(r).includes(q)).toBe(true);
    }
  });
  it("the global search ranks a middle-name query above zero", () => {
    for (const q of ["maple", "jane maple", "maple doe"]) {
      expect(bestScore(q, residentNameCandidates(r).filter(Boolean))).toBeGreaterThan(0);
    }
  });
});
