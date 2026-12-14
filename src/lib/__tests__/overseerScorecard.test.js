import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  mondayOf, previousMonday, shortDate, bandFor, disagreementHint, gapChip, basisLabel, computedLine, initialAnswers, answersToArray, mergeWarnings,
  blockersByItem, scoreLines, blockerMessage,
} from "@/lib/overseerScorecardView";
import { STUB_RULES, stubItems } from "@/lib/__fixtures__/scorecardStub";

const rated = { code: "RES-1", kind: "rated" };
const only = { code: "RES-7", kind: "rating_only" };

describe("view helpers read the rules object", () => {
  it("chip appears at a difference of 3, not at 2, and follows the rules value", () => {
    expect(gapChip(STUB_RULES, 10, 8)).toBeNull();
    expect(gapChip(STUB_RULES, 10, 7)).toEqual({ n: 3, text: "differs by 3" });
    const strict = { ...STUB_RULES, item_gap_chip_threshold: 2 };
    expect(gapChip(strict, 10, 8)).toEqual({ n: 2, text: "differs by 2" });
    expect(gapChip({}, 10, 1)).toBeNull(); // no rule, no chip
    expect(gapChip(STUB_RULES, null, 1)).toBeNull();
  });
  it("disagreement hint uses item_bands and min_reason_chars from the rules", () => {
    expect(disagreementHint(STUB_RULES, rated, { rating: 9, status: "met" })).toBeNull();
    const h = disagreementHint(STUB_RULES, rated, { rating: 4, status: "met" });
    expect(h).toContain("8 to 10");
    expect(h).toContain("10 characters");
    const moved = { ...STUB_RULES, item_bands: { ...STUB_RULES.item_bands, met: [3, 10] } };
    expect(disagreementHint(moved, rated, { rating: 4, status: "met" })).toBeNull();
    expect(disagreementHint(STUB_RULES, only, { rating: 1 })).toBeNull();
    expect(disagreementHint(STUB_RULES, rated, { rating: 1, status: "na" })).toBeNull();
    expect(bandFor({}, "met")).toBeNull();
  });
  it("basis label only for monday, text from the rules", () => {
    expect(basisLabel(STUB_RULES, "monday", 5.4)).toBe("Based on Monday's answers");
    expect(basisLabel(STUB_RULES, "monday", 0)).toBe("Based on Monday's answers"); // a zero score is still a score
    expect(basisLabel(STUB_RULES, "monday", null)).toBeNull(); // no computed score: hidden, whatever the basis says
    expect(basisLabel(STUB_RULES, "monday")).toBeNull();
    expect(basisLabel(STUB_RULES, "latest", 5.4)).toBeNull();
    expect(basisLabel(STUB_RULES, null, 5.4)).toBeNull();
    expect(basisLabel({ ...STUB_RULES, basis_label_monday: "X" }, "monday", 1)).toBe("X");
  });
  it("computed line", () => {
    expect(computedLine({ source_labels: ["Q one", "Q two"], computed_status: "met", computed_points: 10 })).toBe("Computed from: Q one; Q two Met (10)");
    expect(computedLine({ source_labels: ["Q one"], computed_status: null })).toContain("Q one");
    // S3a's sample: a rating-only item has empty source_codes and source_labels and nothing computed.
    expect(computedLine({ source_codes: [], source_labels: [], computed_status: null, computed_points: null, basis: null }))
      .toBe("Computed from: no walkthrough question");
    expect(computedLine(undefined)).toBe("Computed from: no walkthrough question");
  });
  it("starts_na opens as N/A and rating-only rows never send a status", () => {
    const items = stubItems().filter((i) => i.scorecard === "staff");
    expect(initialAnswers(items)).toEqual({ "STF-3": { status: "na" } });
    const arr = answersToArray([rated, only], { "RES-1": { rating: 9, status: "met" }, "RES-7": { rating: 5, status: "met" } });
    expect(arr.find((a) => a.item_code === "RES-7")).toEqual({ item_code: "RES-7", rating: 5, status: null, reason: null });
    const na = answersToArray([rated], { "RES-1": { rating: 9, status: "na" } });
    expect(na[0]).toEqual({ item_code: "RES-1", rating: null, status: "na", reason: null });
  });
  it("misc", () => {
    expect(mondayOf("2026-12-02")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(mondayOf("2026-12-07")).toBe("2026-12-07");
    expect(mondayOf("2027-01-01")).toBe("2026-12-28");
  });
  it("previousMonday steps back exactly one week, across a month and a year", () => {
    expect(previousMonday("2026-12-14")).toBe("2026-12-07");
    expect(previousMonday("2026-12-07")).toBe("2026-11-30");
    expect(previousMonday("2027-01-04")).toBe("2026-12-28");
    expect(shortDate("2026-12-07")).toBe("Dec 7");
    expect(mergeWarnings({ a: [1], b: [2] }, ["a"], [{ item_code: "c", message: "m" }])).toEqual({ b: [2], c: [{ item_code: "c", message: "m" }] });
    expect(blockersByItem([{ item_code: "a", code: "x" }, { item_code: "a", code: "y" }])).toEqual({ a: ["x", "y"] });
    expect(scoreLines({ computed: null, overseer: 7.25, gap: null, counted_items: 3 })[0]).toEqual(["Computed score", "None"]);
    // S3a's submit_ok sample: 5.40 / 5.60 / 0.20 arrive as the numbers 5.4 / 5.6 / 0.2
    expect(scoreLines({ computed: 5.4, overseer: 5.6, gap: 0.2, counted_items: 5 })).toEqual(
      [["Computed score", "5.40"], ["Your score", "5.60"], ["Gap", "0.20"], ["Items counted", "5"]]);
    expect(blockerMessage("nope")).toContain("fix");
  });
});

describe("stub shape", () => {
  it("21 items: 7, 6, 8; rating-only RES-7, FAC-6, STF-8; STF-3 starts N/A", () => {
    const it = stubItems();
    expect(it).toHaveLength(21);
    for (const [k, n] of [["resident", 7], ["facility", 6], ["staff", 8]]) expect(it.filter((i) => i.scorecard === k)).toHaveLength(n);
    expect(it.filter((i) => i.kind === "rating_only").map((i) => i.code)).toEqual(["RES-7", "FAC-6", "STF-8"]);
    expect(it.find((i) => i.code === "STF-3").starts_na).toBe(true);
  });
});

// ---- (e) source scans ----
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
const SRC = path.resolve(process.cwd(), "src");
const isTestish = (p) => p.includes(`${path.sep}__tests__${path.sep}`) || p.includes(`${path.sep}__fixtures__${path.sep}`);
const prod = walk(SRC).filter((p) => !isTestish(p));
const rel = (p) => path.relative(SRC, p).split(path.sep).join("/");

describe("source guards", () => {
  it("only overseerScorecardApi.js calls a scorecard function", () => {
    // A call is the function name as a string literal passed to rpc/transport, or .rpc( with it.
    const re = /["'`]scorecard_[a-z_]+["'`]/;
    const offenders = prod.filter((p) => re.test(fs.readFileSync(p, "utf8"))).map(rel)
      .filter((f) => f !== "lib/overseerScorecardApi.js");
    // The leadership report stream reads scorecard_week_overview through its own api file; allowed to arrive later.
    const unexpected = offenders.filter((f) => f !== "lib/overseerReportApi.js");
    expect(unexpected).toEqual([]);
    expect(prod.map(rel)).toContain("lib/overseerScorecardApi.js");
  });
  it("production code never imports the fixtures", () => {
    // An import or dynamic import of a fixtures path. A comment that merely names the folder (overseerMarCheckApi.js does) is not one.
    const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`][^"'`]*__fixtures__/;
    expect(prod.filter((p) => re.test(fs.readFileSync(p, "utf8"))).map(rel)).toEqual([]);
  });
  it("owned files hold no 14-digit stamp, no money field, no resident name field", () => {
    const owned = walk(SRC).filter((p) => /overseerScorecard|__fixtures__\/scorecard|components\/overseer\/scorecard/.test(p));
    expect(owned.length).toBeGreaterThan(5);
    for (const p of owned) {
      const t = fs.readFileSync(p, "utf8");
      expect(t, rel(p)).not.toMatch(/\b\d{14}\b/);
      if (!/__tests__/.test(p)) {
        expect(t, rel(p)).not.toMatch(/\b(rate_amount|amount|price|dollar|resident_name|first_name|last_name)\b/i);
      }
    }
  });
});
