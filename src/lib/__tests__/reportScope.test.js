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
  excludeResidentsByFacilityType,
  NON_LICENSED_FACILITY_TYPES,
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

  // Neither bed-lease (partner homes) nor room-and-board is an SSC-licensed
  // RCFE, so the LIC 602/603/625 reports must not offer them as a Home.
  describe("excludeTypes", () => {
    const MIXED = [
      { id: "f3",  name: "#3 Golden Heritage",             llc_id: "LLC-0003", status: "active", facility_type: "main" },
      { id: "bl1", name: "A Nurses Touch RCFE",            llc_id: "LLC-0013", status: "active", facility_type: "bed_lease" },
      { id: "bl2", name: "Share The Care",                 llc_id: "LLC-0013", status: "active", facility_type: "bed_lease" },
      { id: "rb1", name: "Dorothy Hisatake - Room and Board", llc_id: "LLC-0013", status: "active", facility_type: "room_and_board" },
    ];
    const ALL_IDS = ["f3", "bl1", "rb1", "bl2"]; // name order: #3, A Nurses…, Dorothy…, Share…

    it("keeps every type by default — existing callers are unchanged", () => {
      expect(facilitiesInScope(MIXED, null).map(f => f.id)).toEqual(ALL_IDS);
      expect(facilitiesInScope(MIXED, null, {}).map(f => f.id)).toEqual(ALL_IDS);
      expect(facilitiesInScope(MIXED, null, { excludeTypes: [] }).map(f => f.id)).toEqual(ALL_IDS);
    });

    it("drops a single excluded facility type", () => {
      expect(facilitiesInScope(MIXED, null, { excludeTypes: ["bed_lease"] }).map(f => f.id))
        .toEqual(["f3", "rb1"]);
      expect(facilitiesInScope(MIXED, null, { excludeTypes: ["room_and_board"] }).map(f => f.id))
        .toEqual(["f3", "bl1", "bl2"]);
    });

    it("drops both non-licensed types together", () => {
      expect(facilitiesInScope(MIXED, null, { excludeTypes: NON_LICENSED_FACILITY_TYPES }).map(f => f.id))
        .toEqual(["f3"]);
    });

    // Sacramento Senior Care LLC is bed-lease + room-and-board only: the Home
    // dropdown gets an empty list and renders its disabled empty-state option.
    it("leaves an entity of only non-licensed homes with no options", () => {
      expect(facilitiesInScope(MIXED, new Set(["LLC-0013"]), { excludeTypes: NON_LICENSED_FACILITY_TYPES }))
        .toEqual([]);
    });

    it("still applies the status and LLC-scope filters", () => {
      const withClosed = [...MIXED, { id: "f9", name: "#9 Closed", llc_id: "LLC-0003", status: "inactive", facility_type: "main" }];
      expect(facilitiesInScope(withClosed, new Set(["LLC-0003"]), { excludeTypes: NON_LICENSED_FACILITY_TYPES }).map(f => f.id))
        .toEqual(["f3"]);
    });
  });
});

describe("excludeResidentsByFacilityType", () => {
  const FACILITY_MAP = {
    main1: { id: "main1", facility_type: "main" },
    bl1:   { id: "bl1",   facility_type: "bed_lease" },
    rb1:   { id: "rb1",   facility_type: "room_and_board" },
  };

  const RESIDENTS = [
    { id: "r1", first_name: "Ada",  last_name: "Byron",  status: "active", llc_id: "LLC-0003", assigned_facility_id: "main1" },
    { id: "r2", first_name: "Grace", last_name: "Hopper", status: "active", llc_id: "LLC-0013", assigned_facility_id: "bl1" },
    { id: "r3", first_name: "Alan", last_name: "Turing", status: "active", llc_id: "LLC-0013", assigned_facility_id: "rb1" },
    { id: "r4", first_name: "Edsger", last_name: "Dijkstra", status: "active", llc_id: "LLC-0003", assigned_facility_id: null },
    { id: "r5", first_name: "Barbara", last_name: "Liskov", status: "active", llc_id: "LLC-0003", assigned_facility_id: "gone" },
  ];

  it("drops residents assigned to a bed-lease home", () => {
    expect(excludeResidentsByFacilityType(RESIDENTS, FACILITY_MAP, NON_LICENSED_FACILITY_TYPES).map(r => r.id))
      .not.toContain("r2");
  });

  it("drops residents assigned to a room-and-board home", () => {
    expect(excludeResidentsByFacilityType(RESIDENTS, FACILITY_MAP, NON_LICENSED_FACILITY_TYPES).map(r => r.id))
      .not.toContain("r3");
  });

  it("keeps unassigned and unknown-facility residents — they are a compliance gap, not a leased bed", () => {
    const kept = excludeResidentsByFacilityType(RESIDENTS, FACILITY_MAP, NON_LICENSED_FACILITY_TYPES).map(r => r.id);
    expect(kept).toEqual(["r1", "r4", "r5"]);
  });

  it("is a no-op without excludeTypes", () => {
    expect(excludeResidentsByFacilityType(RESIDENTS, FACILITY_MAP).map(r => r.id))
      .toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(excludeResidentsByFacilityType(RESIDENTS, FACILITY_MAP, []).map(r => r.id))
      .toEqual(["r1", "r2", "r3", "r4", "r5"]);
  });

  it("honors a narrower exclusion list", () => {
    expect(excludeResidentsByFacilityType(RESIDENTS, FACILITY_MAP, ["bed_lease"]).map(r => r.id))
      .toEqual(["r1", "r3", "r4", "r5"]);
  });

  it("tolerates empty inputs", () => {
    expect(excludeResidentsByFacilityType(undefined, undefined, NON_LICENSED_FACILITY_TYPES)).toEqual([]);
    expect(excludeResidentsByFacilityType([], {}, NON_LICENSED_FACILITY_TYPES)).toEqual([]);
  });

  // Mirrors the LIC 602/603/625 row set: the non-licensed exclusion runs BEFORE
  // the status/LLC/home filters, so chips, table and CSV all agree.
  describe("LIC row set", () => {
    // Same predicate the three LIC report components apply.
    const licRows = (residents, { scopedLLCCodes = null, facilityId = null, includeInactive = false } = {}) =>
      excludeResidentsByFacilityType(residents, FACILITY_MAP, NON_LICENSED_FACILITY_TYPES)
        .filter(r => {
          if (!includeInactive && r.status !== "active") return false;
          if (scopedLLCCodes && !scopedLLCCodes.has(r.llc_id)) return false;
          if (facilityId && r.assigned_facility_id !== facilityId) return false;
          return true;
        });

    it("excludes both the bed-lease and the room-and-board resident, keeps the unassigned one", () => {
      expect(licRows(RESIDENTS).map(r => r.id)).toEqual(["r1", "r4", "r5"]);
    });

    it("leaves an LLC of only non-licensed homes with no rows", () => {
      const nonLicensedOnly = RESIDENTS.filter(r => r.llc_id === "LLC-0013");
      expect(nonLicensedOnly.map(r => r.id)).toEqual(["r2", "r3"]); // guards the fixture
      expect(licRows(nonLicensedOnly, { scopedLLCCodes: new Set(["LLC-0013"]) })).toEqual([]);
    });

    it("does not change the count for an LLC with no excluded homes", () => {
      expect(licRows(RESIDENTS, { scopedLLCCodes: new Set(["LLC-0003"]) }).map(r => r.id))
        .toEqual(["r1", "r4", "r5"]);
    });

    it("returns nothing when an excluded home is somehow still the home filter", () => {
      expect(licRows(RESIDENTS, { facilityId: "bl1" })).toEqual([]);
      expect(licRows(RESIDENTS, { facilityId: "rb1" })).toEqual([]);
    });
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
