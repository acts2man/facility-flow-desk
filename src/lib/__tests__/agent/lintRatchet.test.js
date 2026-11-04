import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { countErrors, compare, total } from "../../../../scripts/lib/lintRatchet.mjs";

describe("lint ratchet", () => {
  it("counts only severity-2 errors, as repo-relative paths", () => {
    const results = [
      { filePath: "/r/src/a.jsx", errorCount: 2, messages: [{ severity: 2 }, { severity: 2 }, { severity: 1 }] },
      { filePath: "/r/src/b.jsx", errorCount: 0, messages: [{ severity: 1 }] },
    ];
    expect(countErrors(results, "/r")).toEqual({ "src/a.jsx": 2 });
  });
  it("fails on a new file with errors and on a file whose count rises", () => {
    const base = { "src/a.jsx": 2 };
    expect(compare(base, { "src/a.jsx": 3 }).regressions).toEqual([{ file: "src/a.jsx", was: 2, now: 3 }]);
    expect(compare(base, { "src/a.jsx": 2, "src/new.jsx": 1 }).regressions).toEqual([{ file: "src/new.jsx", was: 0, now: 1 }]);
  });
  it("passes when counts stay equal or fall, and reports improvements", () => {
    const base = { "src/a.jsx": 2, "src/b.jsx": 1 };
    const r = compare(base, { "src/a.jsx": 1 });
    expect(r.regressions).toEqual([]);
    expect(r.improvements.map((x) => x.file).sort()).toEqual(["src/a.jsx", "src/b.jsx"]);
  });
  it("the committed baseline is well-formed and its totals match", () => {
    const b = JSON.parse(readFileSync(join(__dirname, "../../../../scripts/eslint-baseline.json"), "utf8"));
    expect(total(b.files)).toBe(b.total);
    expect(Object.keys(b.files).every((f) => !f.startsWith("/") && !f.includes("node_modules"))).toBe(true);
  });
});
