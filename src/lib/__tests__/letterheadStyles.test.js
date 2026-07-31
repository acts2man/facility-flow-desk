import { describe, it, expect } from "vitest";
import {
  LETTERHEAD_STYLES, FALLBACK_LLC_ID, getLetterheadStyle, fontHrefForStyle,
  letterheadHomeName, splitAddress, formatLetterDate,
} from "@/lib/letterheadStyles";

describe("getLetterheadStyle", () => {
  it("returns the style for a known llc_id", () => {
    expect(getLetterheadStyle("LLC-0001").name).toBe("Abounding Peace");
    expect(getLetterheadStyle("LLC-0012").name).toBe("Vita Bella");
  });

  it("falls back to LLC-0007's treatment for unknown, null, or empty llc_id", () => {
    const fallback = LETTERHEAD_STYLES[FALLBACK_LLC_ID];
    expect(getLetterheadStyle("LLC-9999")).toBe(fallback);
    expect(getLetterheadStyle(null)).toBe(fallback);
    expect(getLetterheadStyle(undefined)).toBe(fallback);
    expect(getLetterheadStyle("")).toBe(fallback);
  });
});

describe("LETTERHEAD_STYLES map", () => {
  it("covers LLC-0001 through LLC-0012", () => {
    for (let n = 1; n <= 12; n++) {
      expect(LETTERHEAD_STYLES[`LLC-${String(n).padStart(4, "0")}`]).toBeDefined();
    }
  });

  it("gives every entry a renderable layout, address mode, and date alignment", () => {
    const layouts = new Set(["centered", "left", "right", "split", "bar"]);
    const addressModes = new Set(["one", "stacked", "middot"]);
    const aligns = new Set(["left", "center", "right"]);
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      expect(layouts.has(s.layout), `${id} layout`).toBe(true);
      expect(addressModes.has(s.address), `${id} address`).toBe(true);
      expect(aligns.has(s.dateAlign), `${id} dateAlign`).toBe(true);
    }
  });

  it("never renders phone, email, website, logo, license, or LLC legal name", () => {
    // The letterhead is exactly two lines (home name + address); no style may
    // reach for any other facility or LLC field.
    const banned = /phone|email|website|logo|license|home_number/i;
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      expect(banned.test(s.css || ""), `${id} css`).toBe(false);
    }
  });

  it("scopes every style's CSS to letterhead classes only", () => {
    // The generator prefixes each selector with "#lh-doc ", so a selector that
    // did not start with .lh- would leak styling into the rest of the letter.
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      const css = (s.css || "").replace(/\/\*[\s\S]*?\*\//g, "");   // drop comments
      const selectors = [...css.matchAll(/(?:^|\})\s*([^{}]+?)\s*\{/g)].map(m => m[1]);
      expect(selectors.length, `${id} has rules`).toBeGreaterThan(0);
      for (const sel of selectors) {
        expect(sel.startsWith(".lh-"), `${id}: "${sel}"`).toBe(true);
      }
    }
  });
});

describe("fontHrefForStyle", () => {
  it("builds a single Google Fonts request for all of a style's families", () => {
    const href = fontHrefForStyle(LETTERHEAD_STYLES["LLC-0011"]);
    expect(href).toContain("family=Cinzel:wght@600");
    expect(href).toContain("family=Lato:wght@400");
    expect(href).toContain("display=swap");
  });

  it("returns null when a style declares no fonts", () => {
    expect(fontHrefForStyle({ fonts: [] })).toBeNull();
    expect(fontHrefForStyle({})).toBeNull();
    expect(fontHrefForStyle(null)).toBeNull();
  });
});

describe("letterheadHomeName", () => {
  it("prefers display_name over name", () => {
    expect(letterheadHomeName({ display_name: "Villa Natomas", name: "#31 Villa Natomas" }))
      .toBe("Villa Natomas");
  });

  it("falls back to name when display_name is empty or whitespace", () => {
    expect(letterheadHomeName({ display_name: "", name: "Legacy Lane" })).toBe("Legacy Lane");
    expect(letterheadHomeName({ display_name: "   ", name: "Legacy Lane" })).toBe("Legacy Lane");
    expect(letterheadHomeName({ name: "Legacy Lane" })).toBe("Legacy Lane");
  });

  it("strips a leading #NN home-number prefix from either column", () => {
    expect(letterheadHomeName({ name: "#23 Abundant Peace" })).toBe("Abundant Peace");
    expect(letterheadHomeName({ display_name: "#7 Golden Legacy" })).toBe("Golden Legacy");
    expect(letterheadHomeName({ name: "#100  Vita Bella" })).toBe("Vita Bella");
  });

  it("leaves a mid-string # alone", () => {
    expect(letterheadHomeName({ name: "Golden Heritage #2 House" })).toBe("Golden Heritage #2 House");
  });

  it("returns an empty string for a missing facility", () => {
    expect(letterheadHomeName(null)).toBe("");
    expect(letterheadHomeName({})).toBe("");
  });
});

describe("splitAddress", () => {
  it("splits on the first comma into street and locality", () => {
    expect(splitAddress("1234 Main St, Sacramento, CA 95820"))
      .toEqual({ street: "1234 Main St", locality: "Sacramento, CA 95820" });
  });

  it("treats a comma-free address as street only", () => {
    expect(splitAddress("1234 Main St")).toEqual({ street: "1234 Main St", locality: "" });
  });

  it("handles empty and missing input", () => {
    expect(splitAddress("")).toEqual({ street: "", locality: "" });
    expect(splitAddress(null)).toEqual({ street: "", locality: "" });
    expect(splitAddress(undefined)).toEqual({ street: "", locality: "" });
  });
});

describe("formatLetterDate", () => {
  it("formats a plain calendar date as 'Month D, YYYY'", () => {
    expect(formatLetterDate("2026-07-31")).toBe("July 31, 2026");
    expect(formatLetterDate("2026-01-05")).toBe("January 5, 2026");
    expect(formatLetterDate("2026-12-25")).toBe("December 25, 2026");
  });

  it("reads the literal date parts — no timezone shift", () => {
    // Constructing a Date from this would parse UTC midnight and render
    // Dec 31 for a Pacific reader.
    expect(formatLetterDate("2027-01-01")).toBe("January 1, 2027");
  });

  it("returns an empty string for missing or malformed values", () => {
    expect(formatLetterDate("")).toBe("");
    expect(formatLetterDate(null)).toBe("");
    expect(formatLetterDate("not-a-date")).toBe("");
    expect(formatLetterDate("2026-13-01")).toBe("");
    expect(formatLetterDate("2026-00-10")).toBe("");
  });
});
