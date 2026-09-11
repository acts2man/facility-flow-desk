import { describe, it, expect } from "vitest";
import {
  llcDisplayName,
  llcDisplayLabel,
  llcLegalName,
  llcDbaName,
  llcShortName,
  llcCombinedName,
  llcProseName,
  llcSearchText,
  facilityDisplayLabel,
} from "@/lib/llcLabel";

const LLCS = {
  "LLC-0011": { llc_id: "LLC-0011", name: "Golden Heritage Senior Care", dba_name: null },
  "LLC-0002": { llc_id: "LLC-0002", name: "1 North American Investment Company LLC", dba_name: "Abundant Peace" },
  "LLC-0004": { llc_id: "LLC-0004", name: "  Diana Garcia (Sole Proprietor)  ", dba_name: "  Golden Legacy Senior Care  " },
  "LLC-0009": { llc_id: "LLC-0009", name: "", dba_name: null },
};

describe("llcShortName", () => {
  it("shows the DBA alone when there is one", () => {
    expect(llcShortName("LLC-0002", LLCS)).toBe("Abundant Peace");
    expect(llcShortName(LLCS["LLC-0004"])).toBe("Golden Legacy Senior Care");
  });
  it("falls back to the legal name when there is no DBA", () => {
    expect(llcShortName("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care");
  });
  it("falls back to the code, then a placeholder", () => {
    expect(llcShortName("LLC-0404", LLCS)).toBe("LLC-0404");
    expect(llcShortName("LLC-0009", LLCS)).toBe("LLC-0009");
    expect(llcShortName("", LLCS)).toBe("No LLC");
    expect(llcShortName(null, LLCS)).toBe("No LLC");
  });
});

// The column ships nullable and 18 of 20 LLCs have dba_name = null in live
// (only LLC-0002 "Abundant Peace" and LLC-0004 "Golden Legacy Senior Care" are
// set). A null dba_name must degrade to the legal name — never blank, never
// "null (Legal Name)". This is the whole reason #796 carries no migration: the
// column already exists; the app just has to render it and fall back cleanly.
describe("null dba_name falls back to the legal name (live shape)", () => {
  const LIVE = {
    "LLC-0002": { llc_id: "LLC-0002", name: "1 North American Investment Company LLC", dba_name: "Abundant Peace" },
    "LLC-0003": { llc_id: "LLC-0003", name: "Golden Heritage Senior Care LLC", dba_name: null },
  };
  it("renders the legal name when dba_name is null", () => {
    expect(llcShortName("LLC-0003", LIVE)).toBe("Golden Heritage Senior Care LLC");
    expect(llcCombinedName("LLC-0003", LIVE)).toBe("Golden Heritage Senior Care LLC");
    expect(llcProseName("LLC-0003", LIVE)).toBe("Golden Heritage Senior Care LLC");
    expect(llcDbaName("LLC-0003", LIVE)).toBe(null);
  });
  it("never yields blank or a 'null (...)' string", () => {
    for (const fn of [llcShortName, llcCombinedName, llcProseName, llcLegalName]) {
      const out = fn("LLC-0003", LIVE);
      expect(out).toBeTruthy();
      expect(out).not.toContain("null");
    }
  });
  it("still shows the DBA where one is set", () => {
    expect(llcShortName("LLC-0002", LIVE)).toBe("Abundant Peace");
  });
});

describe("llcCombinedName", () => {
  it("puts the DBA first, legal name in parentheses", () => {
    expect(llcCombinedName("LLC-0002", LLCS))
      .toBe("Abundant Peace (1 North American Investment Company LLC)");
  });
  it("trims padded names on both sides", () => {
    expect(llcCombinedName("LLC-0004", LLCS))
      .toBe("Golden Legacy Senior Care (Diana Garcia (Sole Proprietor))");
  });
  it("shows the legal name alone when there is no DBA — never 'null (...)'", () => {
    expect(llcCombinedName("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care");
  });
});

describe("llcLegalName / llcDbaName", () => {
  it("legal name is always the registered name", () => {
    expect(llcLegalName("LLC-0002", LLCS)).toBe("1 North American Investment Company LLC");
    expect(llcLegalName("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care");
  });
  it("dba name is the trimmed operating name, or null", () => {
    expect(llcDbaName("LLC-0002", LLCS)).toBe("Abundant Peace");
    expect(llcDbaName("LLC-0004", LLCS)).toBe("Golden Legacy Senior Care");
    expect(llcDbaName("LLC-0011", LLCS)).toBe(null);
    expect(llcDbaName("LLC-0404", LLCS)).toBe(null);
  });
});

// Financial/auditor-facing exports (e.g. the Intercompany-Transfers and
// Custom-Rates CSVs) resolve LLC names through llcLegalName, NEVER llcShortName.
// This pins that llcLegalName returns the registered legal name even for the
// two LLCs that carry a DBA — so a DBA can never leak into an export column.
describe("llcLegalName never yields the DBA (export/auditor surfaces)", () => {
  it("returns the legal name for LLCs that HAVE a dba", () => {
    expect(llcLegalName("LLC-0002", LLCS)).toBe("1 North American Investment Company LLC");
    expect(llcLegalName(LLCS["LLC-0004"])).toBe("Diana Garcia (Sole Proprietor)");
    // and never the operating name
    expect(llcLegalName("LLC-0002", LLCS)).not.toBe("Abundant Peace");
    expect(llcLegalName(LLCS["LLC-0004"])).not.toContain("dba");
  });
});

describe("llcProseName", () => {
  it("reads 'Legal, dba Trading' when there is a DBA", () => {
    expect(llcProseName("LLC-0002", LLCS))
      .toBe("1 North American Investment Company LLC, dba Abundant Peace");
  });
  it("reads the legal name alone otherwise", () => {
    expect(llcProseName("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care");
  });
});

describe("llcSearchText", () => {
  it("matches on the DBA, the legal name, and the code", () => {
    const hay = llcSearchText("LLC-0002", LLCS);
    expect(hay).toContain("abundant peace");
    expect(hay).toContain("1 north american investment company llc");
    expect(hay).toContain("llc-0002");
  });
});

describe("llcDisplayName / llcDisplayLabel (backward compatible)", () => {
  it("displayName prefers the DBA, then the legal name", () => {
    expect(llcDisplayName("LLC-0002", LLCS)).toBe("Abundant Peace");
    expect(llcDisplayName("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care");
  });
  it("displayLabel appends the code", () => {
    expect(llcDisplayLabel("LLC-0002", LLCS)).toBe("Abundant Peace (LLC-0002)");
    expect(llcDisplayLabel("LLC-0011", LLCS)).toBe("Golden Heritage Senior Care (LLC-0011)");
  });
  it("falls back to the code only when there is no name to show", () => {
    expect(llcDisplayLabel("LLC-0404", LLCS)).toBe("LLC-0404");
    expect(llcDisplayLabel("LLC-0009", LLCS)).toBe("LLC-0009");
  });
  it("says so when there is no LLC at all", () => {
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
