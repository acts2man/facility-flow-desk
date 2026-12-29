import { describe, it, expect } from "vitest";
import { sortRows, nextSort } from "@/lib/tableSort";

const cols = { n: { get: r => r.n }, d: { get: r => r.d } };

describe("tableSort", () => {
  it("sorts numbers by value, not text", () => {
    const rows = [{ n: 100 }, { n: 9 }, { n: 25 }];
    expect(sortRows(rows, cols, { key: "n", dir: "asc" }).map(r => r.n)).toEqual([9, 25, 100]);
    expect(sortRows(rows, cols, { key: "n", dir: "desc" }).map(r => r.n)).toEqual([100, 25, 9]);
  });
  it("keeps blanks last in both directions", () => {
    const rows = [{ d: null }, { d: "2026-01-02" }, { d: "" }, { d: "2025-05-01" }];
    expect(sortRows(rows, cols, { key: "d", dir: "asc" }).map(r => r.d)).toEqual(["2025-05-01", "2026-01-02", null, ""]);
    expect(sortRows(rows, cols, { key: "d", dir: "desc" }).map(r => r.d)).toEqual(["2026-01-02", "2025-05-01", null, ""]);
  });
  it("sorts text case-insensitively and naturally (#9 before #10)", () => {
    const rows = [{ n: "#10 b" }, { n: "#9 a" }, { n: "#2 c" }];
    expect(sortRows(rows, cols, { key: "n", dir: "asc" }).map(r => r.n)).toEqual(["#2 c", "#9 a", "#10 b"]);
  });
  it("returns the original order with no sort, and does not mutate", () => {
    const rows = [{ n: 2 }, { n: 1 }];
    expect(sortRows(rows, cols, null)).toBe(rows);
    sortRows(rows, cols, { key: "n", dir: "asc" });
    expect(rows.map(r => r.n)).toEqual([2, 1]);
  });
  it("cycles asc -> desc -> off", () => {
    let s = nextSort(null, "n");
    expect(s).toEqual({ key: "n", dir: "asc" });
    s = nextSort(s, "n");
    expect(s.dir).toBe("desc");
    expect(nextSort(s, "n")).toBeNull();
    expect(nextSort(s, "d")).toEqual({ key: "d", dir: "asc" });
  });
});

import { filterRows, distinctLabels, BLANK_LABEL } from "@/lib/tableSort";

describe("column filters", () => {
  const c = { f: { get: r => r.f }, y: { get: r => r.y, filterText: r => (r.y ? "Yes" : "No") } };
  const rows = [{ f: "A", y: 1 }, { f: "B", y: 0 }, { f: null, y: 1 }, { f: "A", y: 0 }];
  it("keeps rows whose value is picked, blank included as (blank)", () => {
    expect(filterRows(rows, c, { f: new Set(["A"]) })).toHaveLength(2);
    expect(filterRows(rows, c, { f: new Set([BLANK_LABEL]) })).toEqual([rows[2]]);
    expect(filterRows(rows, c, { f: new Set(["A"]), y: new Set(["Yes"]) })).toEqual([rows[0]]);
  });
  it("lists distinct values with (blank) last; empty selection filters nothing", () => {
    expect(distinctLabels(rows, c.f)).toEqual(["A", "B", BLANK_LABEL]);
    expect(distinctLabels(rows, c.y)).toEqual(["No", "Yes"]);
    expect(filterRows(rows, c, { f: new Set() })).toBe(rows);
  });
});
