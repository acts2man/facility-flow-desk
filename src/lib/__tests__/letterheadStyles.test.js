import { describe, it, expect } from "vitest";
import {
  LETTERHEAD_STYLES, FALLBACK_LLC_ID, LETTERHEAD_FONTS_HREF, BODY_FONT,
  getLetterheadStyle, splitAddress, formatAddressLines, formatLetterDate,
} from "@/lib/letterheadStyles";

// Coverage for the per-LLC letterhead map behind the Letterhead / Letter
// generator (src/components/documents/LetterheadGenerator.jsx).
//
// The map is the whole extension point: adding an LLC is one entry, and nothing
// in the component validates that entry. These tests are the guard rails on
// that seam — a new entry with an unrecognised layout, an unloaded font, or an
// off-contract accent colour would otherwise only surface as a broken letter
// after someone printed one and mailed it.

const ALL_IDS = Array.from({ length: 12 }, (_, i) => `LLC-${String(i + 1).padStart(4, "0")}`);

/** Every nested value under a key, e.g. every `color` in a style entry. */
function collectByKey(node, key, out = []) {
  if (!node || typeof node !== "object") return out;
  for (const [k, v] of Object.entries(node)) {
    if (k === key && typeof v === "string") out.push(v);
    else if (v && typeof v === "object") collectByKey(v, key, out);
  }
  return out;
}

/** Every hex colour appearing anywhere in a style entry, however nested. */
function collectHexColors(node, out = new Set()) {
  if (!node || typeof node !== "object") return out;
  for (const v of Object.values(node)) {
    if (typeof v === "string") (v.match(/#[0-9a-f]{3,8}/gi) || []).forEach(c => out.add(c.toUpperCase()));
    else if (v && typeof v === "object") collectHexColors(v, out);
  }
  return out;
}

describe("getLetterheadStyle", () => {
  it("returns the treatment for a known llc_id", () => {
    expect(getLetterheadStyle("LLC-0001").llc).toBe("Abounding Peace");
    expect(getLetterheadStyle("LLC-0012").llc).toBe("Vita Bella");
  });

  it("falls back to LLC-0007 for an unknown, null, undefined, or empty llc_id", () => {
    // A newly-created LLC has no entry — it must still print a real letter.
    const fallback = LETTERHEAD_STYLES[FALLBACK_LLC_ID];
    expect(getLetterheadStyle("LLC-9999")).toBe(fallback);
    expect(getLetterheadStyle(null)).toBe(fallback);
    expect(getLetterheadStyle(undefined)).toBe(fallback);
    expect(getLetterheadStyle("")).toBe(fallback);
  });

  it("has a fallback entry that actually exists", () => {
    expect(LETTERHEAD_STYLES[FALLBACK_LLC_ID]).toBeDefined();
  });
});

describe("LETTERHEAD_STYLES — entry contract", () => {
  it("covers LLC-0001 through LLC-0012", () => {
    for (const id of ALL_IDS) expect(LETTERHEAD_STYLES[id], id).toBeDefined();
  });

  it("gives every entry a layout the generator can render", () => {
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      expect(["stacked", "split"], `${id} layout`).toContain(s.layout);
    }
  });

  it("gives every stacked entry an alignment", () => {
    // `align` drives stacked layouts only; split puts name left / address right.
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      if (s.layout !== "stacked") continue;
      expect(["left", "center", "right"], `${id} align`).toContain(s.align);
    }
  });

  it("gives every entry a date alignment and a renderable address format", () => {
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      expect(["left", "center", "right"], `${id} dateAlign`).toContain(s.dateAlign);
      expect(["single", "twoLine", "middot"], `${id} addressFormat`).toContain(s.addressFormat);
    }
  });

  it("gives every entry name and address typography", () => {
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      expect(typeof s.name, `${id} name`).toBe("object");
      expect(typeof s.address, `${id} address`).toBe("object");
      expect(s.name.fontFamily, `${id} name.fontFamily`).toBeTruthy();
      expect(s.address.fontFamily, `${id} address.fontFamily`).toBeTruthy();
    }
  });

  it("declares only rule kinds the generator knows how to draw", () => {
    const ruleKeys = ["ruleAboveName", "ruleBelowName", "ruleBelowAddress", "ruleBelowBlock"];
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      for (const key of ruleKeys) {
        const rule = s[key];
        if (!rule) continue;
        if (rule.kind !== undefined) expect(["single", "double"], `${id}.${key} kind`).toContain(rule.kind);
        if (rule.thickness !== undefined) expect(typeof rule.thickness, `${id}.${key} thickness`).toBe("number");
      }
    }
  });

  it("keeps ink black/near-black apart from the two deliberate accents", () => {
    // The letter has to survive a mono printer. Gold is LLC-0005's bar, slate is
    // LLC-0010's; a third brand colour sneaking into a new entry is a bug.
    const allowed = new Set(["#111111", "#6B7280", "#B8860B", "#334155"]);
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      for (const c of collectHexColors(s)) {
        expect(allowed.has(c), `${id} uses off-contract colour ${c}`).toBe(true);
      }
    }
  });
});

describe("LETTERHEAD_FONTS_HREF", () => {
  it("loads every web font the map actually references", () => {
    // Catches the common miss when adding an LLC: a new fontFamily whose family
    // never gets added to the single Google Fonts request, so the letterhead
    // silently renders in the fallback face.
    const families = new Set();
    for (const s of Object.values(LETTERHEAD_STYLES)) {
      for (const stack of collectByKey(s, "fontFamily")) {
        const first = /^"([^"]+)"/.exec(stack);
        if (first) families.add(first[1]);
      }
    }
    expect(families.size).toBeGreaterThan(0);
    for (const family of families) {
      expect(LETTERHEAD_FONTS_HREF, `missing ${family}`).toContain(`family=${family.replace(/ /g, "+")}:`);
    }
  });

  it("also loads the shared body face and requests display=swap", () => {
    const body = /^"([^"]+)"/.exec(BODY_FONT);
    expect(body).not.toBeNull();
    expect(LETTERHEAD_FONTS_HREF).toContain(`family=${body[1].replace(/ /g, "+")}:`);
    expect(LETTERHEAD_FONTS_HREF).toContain("display=swap");
  });
});

describe("splitAddress", () => {
  it("splits a stored one-field address on the first comma", () => {
    expect(splitAddress("7124 Hayward Drive, Sacramento, CA 95828"))
      .toEqual({ street: "7124 Hayward Drive", cityStateZip: "Sacramento, CA 95828" });
  });

  it("degrades a comma-free address to street only", () => {
    expect(splitAddress("7124 Hayward Drive"))
      .toEqual({ street: "7124 Hayward Drive", cityStateZip: "" });
  });

  it("trims surrounding whitespace on both halves", () => {
    expect(splitAddress("  7124 Hayward Drive ,  Sacramento, CA 95828  "))
      .toEqual({ street: "7124 Hayward Drive", cityStateZip: "Sacramento, CA 95828" });
  });

  it("handles empty and missing input", () => {
    expect(splitAddress("")).toEqual({ street: "", cityStateZip: "" });
    expect(splitAddress(null)).toEqual({ street: "", cityStateZip: "" });
    expect(splitAddress(undefined)).toEqual({ street: "", cityStateZip: "" });
  });
});

describe("formatAddressLines", () => {
  const ADDRESS = "7124 Hayward Drive, Sacramento, CA 95828";

  it("renders 'single' as the stored address, verbatim, on one line", () => {
    expect(formatAddressLines(ADDRESS, "single")).toEqual([ADDRESS]);
  });

  it("renders 'twoLine' as street then city/state/zip", () => {
    expect(formatAddressLines(ADDRESS, "twoLine"))
      .toEqual(["7124 Hayward Drive", "Sacramento, CA 95828"]);
  });

  it("renders 'middot' as one middot-joined line", () => {
    expect(formatAddressLines(ADDRESS, "middot"))
      .toEqual(["7124 Hayward Drive · Sacramento, CA 95828"]);
  });

  it("never emits a blank line when there is no city/state/zip", () => {
    expect(formatAddressLines("7124 Hayward Drive", "twoLine")).toEqual(["7124 Hayward Drive"]);
    expect(formatAddressLines("7124 Hayward Drive", "middot")).toEqual(["7124 Hayward Drive"]);
  });

  it("returns no lines at all when there is no address on file", () => {
    for (const format of ["single", "twoLine", "middot"]) {
      expect(formatAddressLines("", format), format).toEqual([]);
      expect(formatAddressLines(null, format), format).toEqual([]);
      expect(formatAddressLines("   ", format), format).toEqual([]);
    }
  });

  it("falls back to the single-line rendering for an unrecognised format", () => {
    expect(formatAddressLines(ADDRESS, "nonsense")).toEqual([ADDRESS]);
  });

  it("renders every format declared in the map", () => {
    for (const [id, s] of Object.entries(LETTERHEAD_STYLES)) {
      expect(formatAddressLines(ADDRESS, s.addressFormat).length, id).toBeGreaterThan(0);
    }
  });
});

describe("formatLetterDate", () => {
  it("formats a plain calendar date as 'Month D, YYYY'", () => {
    expect(formatLetterDate("2026-07-31")).toBe("July 31, 2026");
    expect(formatLetterDate("2026-01-05")).toBe("January 5, 2026");
    expect(formatLetterDate("2026-12-25")).toBe("December 25, 2026");
  });

  it("reads the literal date parts rather than constructing a Date", () => {
    // new Date("2027-01-01") parses UTC midnight, which renders as Dec 31 for a
    // Pacific reader — the exact slip CLAUDE.md §3.10 exists to prevent.
    expect(formatLetterDate("2027-01-01")).toBe("January 1, 2027");
    expect(formatLetterDate("2026-03-01")).toBe("March 1, 2026");
  });

  it("ignores a trailing time component", () => {
    expect(formatLetterDate("2026-07-31T23:59:59Z")).toBe("July 31, 2026");
  });

  it("returns an empty string for missing or malformed values", () => {
    expect(formatLetterDate("")).toBe("");
    expect(formatLetterDate(null)).toBe("");
    expect(formatLetterDate(undefined)).toBe("");
    expect(formatLetterDate("not-a-date")).toBe("");
    expect(formatLetterDate("07/31/2026")).toBe("");
    expect(formatLetterDate("2026-13-01")).toBe("");
    expect(formatLetterDate("2026-00-10")).toBe("");
    expect(formatLetterDate("2026-07-00")).toBe("");
  });
});
