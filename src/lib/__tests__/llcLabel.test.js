import { describe, it, expect } from "vitest";
import { llcDisplayName, llcDisplayLabel, facilityDisplayLabel } from "@/lib/llcLabel";

const LLCS = {
  "LLC-0011": { llc_id: "LLC-0011", name: "Golden Heritage Senior Care" },
  "LLC-0002": { llc_id: "LLC-0002", name: "  Abundant Peace  " },
  "LLC-0009": { llc_id: "LLC-0009", name: "" },
};

describe("llcDisplayName / llcDisplayLabel", () => {
  it("never renders a resolvable LLC as a bare code", () => {
    expect(llcDisplayName("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care");
    expect(llcDisplayLabel("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care (LLC-0011)");
  });

  it("trims a padded name", () => {
    expect(llcDisplayLabel("LLC-0002", LLCS)).toBe("Abundant Peace (LLC-0002)");
  });

  it("falls back to the code only when there is no name to show", () => {
    // The one acceptable bare code: the row is missing or its name is blank.
    expect(llcDisplayLabel("LLC-0404", LLCS)).toBe("LLC-0404");
    expect(llcDisplayLabel("LLC-0009", LLCS)).toBe("LLC-0009");
  });

  it("says so when the case carries no LLC at all", () => {
    expect(llcDisplayLabel(null, LLCS)).toBe("No LLC");
    expect(llcDisplayName("", LLCS)).toBe("No LLC");
  });
});

describe("facilityDisplayLabel", () => {
  it("puts the home number in front, the way the business names a home", () => {
    expect(facilityDisplayLabel({ name: "Golden Heritage III", home_number: 12 }))
      .toBe("#12 Golden Heritage III");
  });

  it("does not double the prefix when the name already carries one", () => {
    expect(facilityDisplayLabel({ name: "#12 Golden Heritage III", home_number: 12 }))
      .toBe("#12 Golden Heritage III");
  });

  it("degrades to the plain name, then to a placeholder", () => {
    expect(facilityDisplayLabel({ name: "Golden Heritage III" })).toBe("Golden Heritage III");
    expect(facilityDisplayLabel(null)).toBe("Unassigned home");
  });
});
