// The resident duplicate-matching helpers. The behaviours worth pinning are the ones that were wrong before, and each
// of them could have produced a WRONG ANSWER about whether two records are the same person, or quietly reordered the
// caller's list while answering.
import { describe, it, expect } from "vitest";
import {
  detectDuplicates, findResidentByMatchKey, generateResidentMatchKey, selectPrimaryResident,
} from "@/lib/residentMatch";

const r = (id, key, created) => ({ id, resident_match_key: key, created_date: created });

describe("the match key", () => {
  it("is first|last|dob, lower case", () => {
    expect(generateResidentMatchKey("Maria", "Gomez", "1940-03-02")).toBe("maria|gomez|1940-03-02");
  });

  it("normalizes the way the database matcher does: trim, collapse spaces, fold case, strip accents", () => {
    // find_possible_duplicate_people applies the same four steps, so the client must not disagree with the guard
    // that actually refuses the insert.
    expect(generateResidentMatchKey("  María ", "De  La  Cruz ", "1940-03-02"))
      .toBe("maria|de la cruz|1940-03-02");
    expect(generateResidentMatchKey("JOSÉ", "Ñuñez", "1951-12-01")).toBe("jose|nunez|1951-12-01");
  });

  it("reduces a timestamp to its date without parsing it", () => {
    // `new Date('1940-03-02')` is UTC midnight, which is 1940-03-01 in Pacific. Shifting a date of birth by a day is
    // exactly how two records of one person stop matching.
    expect(generateResidentMatchKey("Maria", "Gomez", "1940-03-02T00:00:00Z")).toBe("maria|gomez|1940-03-02");
    expect(generateResidentMatchKey("Maria", "Gomez", "1940-03-02T23:30:00-08:00")).toBe("maria|gomez|1940-03-02");
  });

  it("returns null rather than a half key when a part is missing or the date is not a date", () => {
    for (const args of [["", "Gomez", "1940-03-02"], ["Maria", "   ", "1940-03-02"], ["Maria", "Gomez", ""],
                        ["Maria", "Gomez", null], [null, null, null], ["Maria", "Gomez", "March 2 1940"],
                        ["Maria", "Gomez", "1940-3-2"]]) {
      expect(generateResidentMatchKey(...args), JSON.stringify(args)).toBeNull();
    }
  });
});

describe("finding a resident by key", () => {
  const residents = [r("a", "maria|gomez|1940-03-02"), r("b", null), r("c", "jose|nunez|1951-12-01")];

  it("finds the one carrying the key", () => {
    expect(findResidentByMatchKey(residents, "jose|nunez|1951-12-01").id).toBe("c");
  });

  it("never matches on a blank key, including a resident whose own key is blank", () => {
    expect(findResidentByMatchKey(residents, null)).toBeNull();
    expect(findResidentByMatchKey(residents, "")).toBeNull();
    expect(findResidentByMatchKey(residents, undefined)).toBeNull();
  });

  it("returns null instead of throwing when there is no list", () => {
    expect(findResidentByMatchKey(undefined, "maria|gomez|1940-03-02")).toBeNull();
    expect(findResidentByMatchKey([null, undefined], "maria|gomez|1940-03-02")).toBeNull();
  });
});

describe("grouping duplicates", () => {
  it("returns only the keys held by more than one record, oldest first", () => {
    const groups = detectDuplicates([
      r("new", "k1", "2026-05-01"), r("old", "k1", "2024-01-01"), r("solo", "k2", "2025-01-01"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].matchKey).toBe("k1");
    expect(groups[0].residents.map((x) => x.id)).toEqual(["old", "new"]);
  });

  it("does NOT reorder the caller's own array", () => {
    // The previous version called residents.sort(...) on the grouped slice, and Array.prototype.sort sorts in place,
    // so looking for duplicates silently reordered the list the caller passed in.
    const input = [r("new", "k1", "2026-05-01"), r("old", "k1", "2024-01-01")];
    const before = input.map((x) => x.id);
    detectDuplicates(input);
    expect(input.map((x) => x.id)).toEqual(before);
  });

  it("ignores records with no key, and survives junk", () => {
    expect(detectDuplicates([r("a", null, "2024-01-01"), r("b", "", "2024-01-01"), null, undefined])).toEqual([]);
    expect(detectDuplicates(null)).toEqual([]);
    expect(detectDuplicates("not a list")).toEqual([]);
  });

  it("orders a record with no creation date LAST rather than leaving the order undefined", () => {
    // A NaN comparator makes every comparison false, so "the oldest record" was whatever order the input happened
    // to be in.
    const groups = detectDuplicates([r("undated", "k", null), r("dated", "k", "2025-06-01")]);
    expect(groups[0].residents.map((x) => x.id)).toEqual(["dated", "undated"]);
  });

  it("breaks a tie on id, so two records created in the same millisecond keep a fixed order", () => {
    const a = detectDuplicates([r("b2", "k", "2025-06-01"), r("a1", "k", "2025-06-01")]);
    const b = detectDuplicates([r("a1", "k", "2025-06-01"), r("b2", "k", "2025-06-01")]);
    expect(a[0].residents.map((x) => x.id)).toEqual(["a1", "b2"]);
    expect(b[0].residents.map((x) => x.id)).toEqual(["a1", "b2"]);
  });
});

describe("choosing the primary record", () => {
  it("is the oldest one", () => {
    const group = { matchKey: "k", residents: [r("new", "k", "2026-05-01"), r("old", "k", "2024-01-01")] };
    expect(selectPrimaryResident(group).id).toBe("old");
  });

  it("leaves the group's own array alone", () => {
    const residents = [r("new", "k", "2026-05-01"), r("old", "k", "2024-01-01")];
    selectPrimaryResident({ matchKey: "k", residents });
    expect(residents.map((x) => x.id)).toEqual(["new", "old"]);
  });

  it("returns null for an empty or malformed group instead of throwing", () => {
    expect(selectPrimaryResident({ residents: [] })).toBeNull();
    expect(selectPrimaryResident({})).toBeNull();
    expect(selectPrimaryResident(null)).toBeNull();
    expect(selectPrimaryResident(undefined)).toBeNull();
  });
});
