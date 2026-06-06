import { describe, it, expect } from "vitest";
import { nameSimilarity, findSimilarNames } from "../nameSimilarity";

// Calibration fixtures from the product requirement. MUST_FIRE are real
// same-person duplicates; MUST_NOT_FIRE are genuinely distinct people who only
// share a first OR last name and must not trip the advisory warning.
const MUST_FIRE = [
  ["Gabriela Enriquez", "Gabriela Enquirez"],          // transposition typo
  ["Ordrie Hines Forrester", "Ordrie Forrester"],      // added middle name (subset)
  ["Deaja Colline Malcolm", "Deaja Malcolm"],          // added middle name (subset)
];

const MUST_NOT_FIRE = [
  ["Luisa Mafi", "Luisa Biu"],
  ["Luisa Mafi", "Luisa Saqusaqu"],
  ["Luisa Biu", "Luisa Saqusaqu"],
  ["Barbara Williams", "Dillon Williams"],
  ["Barbara Williams", "Donovan Sr Williams"],
  ["Dillon Williams", "Donovan Sr Williams"],
];

describe("nameSimilarity calibration", () => {
  it.each(MUST_FIRE)("fires for real dupe: %s ≈ %s", (a, b) => {
    expect(nameSimilarity(a, b).tier).not.toBeNull();
  });

  it.each(MUST_NOT_FIRE)("does NOT fire for distinct people: %s vs %s", (a, b) => {
    expect(nameSimilarity(a, b).tier).toBeNull();
  });

  it("flags an exact (post-normalization) match", () => {
    expect(nameSimilarity("Gabriela Enríquez", "gabriela enriquez").tier).toBe("exact");
  });

  it("flags a first/last name swap as name_order", () => {
    const m = nameSimilarity("Gabriela Enriquez", "Enriquez Gabriela");
    expect(m.tier).toBe("near");
    expect(m.reason).toBe("name_order");
  });
});

describe("findSimilarNames", () => {
  const existing = [
    { id: "1", display_name: "Gabriela Enquirez" },
    { id: "2", display_name: "Barbara Williams" },
    { id: "3", display_name: "Dillon Williams" },
  ];

  it("returns the near-miss dupe and not the distinct sharers", () => {
    const hits = findSimilarNames("Gabriela Enriquez", existing, { nameOf: r => r.display_name });
    expect(hits.map(h => h.record.id)).toEqual(["1"]);
  });

  it("returns nothing for a brand-new unique name", () => {
    const hits = findSimilarNames("Zsofia Nagy", existing, { nameOf: r => r.display_name });
    expect(hits).toHaveLength(0);
  });

  it("excludes the record being edited", () => {
    const hits = findSimilarNames("Barbara Williams", existing, { nameOf: r => r.display_name, excludeId: "2" });
    expect(hits.map(h => h.record.id)).not.toContain("2");
  });
});
