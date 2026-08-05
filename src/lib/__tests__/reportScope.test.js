import { describe, it, expect } from "vitest";
import {
  buildScopedLLCCodes,
  facilitiesInScope,
  scopedLLCLabel,
  cleanFacilityName,
  slugify,
  complianceStatusOf,
  buildScopeCaption,
  buildReportFilename,
} from "@/lib/reportScope";

// Three LLCs shaped like the real records: a uuid `id` and a separate `llc_id`
// code string, which is what Resident.llc_id / Facility.llc_id actually store.
const LLCS = [
  { id: "11111111-1111-1111-1111-111111111111", llc_id: "LLC-0001", name: "Abounding Peace Senior Care" },
  { id: "22222222-2222-2222-2222-222222222222", llc_id: "LLC-0003", name: "Golden Heritage Senior Care" },
  { id: "33333333-3333-3333-3333-333333333333", llc_id: "LLC-0007", name: "Loving Legacy Senior Care" },
];

describe("buildScopedLLCCodes", () => {
  // The bug: LLCContext publishes CODE strings, every report matched them
  // against llc.id (a uuid), got an empty set, and fell through to "show all".
  it("resolves code strings to the same codes", () => {
    expect(buildScopedLLCCodes(["LLC-0003"], LLCS)).toEqual(new Set(["LLC-0003"]));
  });

  it("resolves uuids to their code strings", () => {
    expect(buildScopedLLCCodes(["22222222-2222-2222-2222-222222222222"], LLCS)).toEqual(new Set(["LLC-0003"]));
  });

  it("accepts a mix of uuids and codes", () => {
    expect(buildScopedLLCCodes(["LLC-0001", "33333333-3333-3333-3333-333333333333"], LLCS))
      .toEqual(new Set(["LLC-0001", "LLC-0007"]));
  });

  it("returns null when every LLC is selected (no filtering)", () => {
    expect(buildScopedLLCCodes(["LLC-0001", "LLC-0003", "LLC-0007"], LLCS)).toBeNull();
    expect(buildScopedLLCCodes(LLCS.map(l => l.id), LLCS)).toBeNull();
  });

  it("returns null for empty / unknown scope values", () => {
    expect(buildScopedLLCCodes([], LLCS)).toBeNull();
    expect(buildScopedLLCCodes(["LLC-9999"], LLCS)).toBeNull();
    expect(buildScopedLLCCodes(["LLC-0003"], [])).toBeNull();
    expect(buildScopedLLCCodes(undefined, undefined)).toBeNull();
  });

  it("filters residents down to the selected LLC", () => {
    const residents = [
      { id: "r1", llc_id: "LLC-0003" },
      { id: "r2", llc_id: "LLC-0001" },
      { id: "r3", llc_id: "LLC-0003" },
    ];
    const codes = buildScopedLLCCodes(["LLC-0003"], LLCS);
    expect(residents.filter(r => !codes || codes.has(r.llc_id)).map(r => r.id)).toEqual(["r1", "r3"]);
  });
});

describe("facilitiesInScope", () => {
  const FACILITIES = [
    { id: "f2",  name: "#2 Abounding Peace",   llc_id: "LLC-0001", status: "active" },
    { id: "f11", name: "#11 Loving Legacy II", llc_id: "LLC-0007", status: "active" },
    { id: "f3",  name: "#3 Golden Heritage",   llc_id: "LLC-0003", status: "active" },
    { id: "f9",  name: "#9 Closed Home",       llc_id: "LLC-0003", status: "inactive" },
  ];

  it("drops non-active homes", () => {
    expect(facilitiesInScope(FACILITIES, null).map(f => f.id)).not.toContain("f9");
  });

  it("keeps only homes inside the scoped LLC codes", () => {
    const codes = buildScopedLLCCodes(["LLC-0003"], LLCS);
    expect(facilitiesInScope(FACILITIES, codes).map(f => f.id)).toEqual(["f3"]);
  });

  it("sorts numerically so #2 precedes #11", () => {
    expect(facilitiesInScope(FACILITIES, null).map(f => f.id)).toEqual(["f2", "f3", "f11"]);
  });
});

describe("scopedLLCLabel", () => {
  it("uses the LLC name, never the code", () => {
    expect(scopedLLCLabel(new Set(["LLC-0003"]), LLCS)).toBe("Golden Heritage Senior Care");
  });
  it("falls back to All Entities when unscoped", () => {
    expect(scopedLLCLabel(null, LLCS)).toBe("All Entities");
  });
  it("summarizes a multi-LLC scope", () => {
    expect(scopedLLCLabel(new Set(["LLC-0001", "LLC-0003"]), LLCS)).toBe("2 LLCs");
  });
});

describe("cleanFacilityName / slugify", () => {
  it("strips the UI-only #NN prefix", () => {
    expect(cleanFacilityName("#11 Loving Legacy Senior Care II")).toBe("Loving Legacy Senior Care II");
  });
  it("slugifies to a filename-safe token", () => {
    expect(slugify("#11 Loving Legacy Senior Care II")).toBe("loving_legacy_senior_care_ii");
    expect(slugify("")).toBe("");
    expect(slugify(null)).toBe("");
  });
});

describe("complianceStatusOf", () => {
  const asOf = new Date("2026-08-05T00:00:00");

  it("classifies a missing record", () => {
    expect(complianceStatusOf(null, asOf)).toBe("no_record");
  });
  it("classifies a record with no expiration date", () => {
    expect(complianceStatusOf({ expiration_date: null }, asOf)).toBe("missing_expiry");
  });
  it("classifies an expired record", () => {
    expect(complianceStatusOf({ expiration_date: "2026-08-04" }, asOf)).toBe("expired");
  });
  it("treats an expiry on the as-of date as expiring, not expired", () => {
    expect(complianceStatusOf({ expiration_date: "2026-08-05" }, asOf)).toBe("expiring_30");
  });
  it("classifies the 30-day boundary as expiring and day 31 as current", () => {
    expect(complianceStatusOf({ expiration_date: "2026-09-04" }, asOf)).toBe("expiring_30");
    expect(complianceStatusOf({ expiration_date: "2026-09-05" }, asOf)).toBe("current");
  });
});

describe("buildScopeCaption", () => {
  it("reads LLC · home · status · as-of", () => {
    expect(buildScopeCaption({
      llcLabel: "Golden Heritage Senior Care",
      homeName: "#11 Loving Legacy Senior Care II",
      complianceStatus: "expired",
      asOf: "2026-08-05",
    })).toBe("Golden Heritage Senior Care · #11 Loving Legacy Senior Care II · Expired only · as of 08/05/2026");
  });

  it("omits the home and status segments when they are not set", () => {
    expect(buildScopeCaption({ llcLabel: "All Entities", complianceStatus: "all", asOf: "2026-08-05" }))
      .toBe("All Entities · as of 08/05/2026");
  });
});

describe("buildReportFilename", () => {
  it("prefers the home slug and appends the status", () => {
    expect(buildReportFilename("lic602", {
      homeName: "#11 Loving Legacy Senior Care II",
      llcLabel: "Golden Heritage Senior Care",
      complianceStatus: "expired",
    })).toBe("lic602_loving_legacy_senior_care_ii_expired.csv");
  });

  it("falls back to the LLC name, then all_entities", () => {
    expect(buildReportFilename("lic603", { llcLabel: "Golden Heritage Senior Care", complianceStatus: "all" }))
      .toBe("lic603_golden_heritage_senior_care.csv");
    expect(buildReportFilename("lic625", {})).toBe("lic625_all_entities.csv");
  });
});
