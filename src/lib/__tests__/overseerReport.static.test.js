// Static proofs for the leadership report: nothing writes, only the three read functions are named, no stamp text.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { REPORT_FUNCTIONS } from "@/lib/overseerReportApi";
import { addDays, currentWeekStart, isMonday, lateText, mondayOnOrBefore, weekOptions } from "@/components/overseer/report/reportLogic";

const DIR = "src/components/overseer/report";
const OWNED = [
  ...fs.readdirSync(DIR).map((f) => path.join(DIR, f)),
  "src/lib/overseerReportApi.js",
  ...fs.readdirSync("src/lib/__fixtures__").filter((f) => f.startsWith("report")).map((f) => path.join("src/lib/__fixtures__", f)),
  ...fs.readdirSync("src/lib/__tests__").filter((f) => f.startsWith("overseerReport")).map((f) => path.join("src/lib/__tests__", f)),
];
const read = (f) => fs.readFileSync(f, "utf8");

describe("(d) no control writes", () => {
  const componentFiles = fs.readdirSync(DIR).map((f) => path.join(DIR, f));
  const WRITE = /\.(insert|update|upsert|delete)\s*\(|\.rpc\s*\(|supabase|fetch\s*\(|<textarea|<Textarea|<input\b|<form\b|onSubmit|contentEditable|type=["']submit["']/i;
  it("no component file contains a write call, a form field or a direct database call", () => {
    for (const f of componentFiles) expect(read(f), f).not.toMatch(WRITE);
  });
  it("the components only call the report API module", () => {
    for (const f of componentFiles) {
      const imports = [...read(f).matchAll(/from\s+["']@\/lib\/([^"']+)["']/g)].map((m) => m[1]);
      for (const i of imports) expect(["overseerReportApi", "dateLA", "careHomeReportControls"], f).toContain(i);
    }
  });
  it("the API module names exactly the three read functions and no write function", () => {
    expect(REPORT_FUNCTIONS).toEqual(["scorecard_week_overview", "scorecard_get", "scorecard_list_for_home"]);
    const named = [...read("src/lib/overseerReportApi.js").matchAll(/["'`]((?:scorecard|overseer|walkthrough|mar_check)_[a-z_]+)["'`]/g)].map((m) => m[1]);
    for (const n of new Set(named)) expect(REPORT_FUNCTIONS).toContain(n);
    expect(read("src/lib/overseerReportApi.js")).not.toMatch(/scorecard_(save|submit|start|carry)|overseer_rule_set|\.from\s*\(/);
  });
});

describe("(f) no 14-digit stamp in any owned file", () => {
  it("none", () => {
    for (const f of OWNED) {
      if (f.endsWith(".json")) continue; // recorded responses are copied byte for byte; they hold no stamp, checked next
      expect(read(f), f).not.toMatch(/(?<!\d)\d{14}(?!\d)/);
    }
    for (const f of OWNED.filter((x) => x.endsWith(".json"))) expect(read(f), f).not.toMatch(/(?<!\d)\d{14}(?!\d)/);
  });
});

describe("week helpers (Pacific calendar strings, no UTC slice)", () => {
  it("Mondays", () => {
    expect(mondayOnOrBefore("2026-12-04")).toBe("2026-11-30"); // Friday -> Monday
    expect(mondayOnOrBefore("2026-12-06")).toBe("2026-11-30"); // Sunday -> Monday before
    expect(mondayOnOrBefore("2026-11-30")).toBe("2026-11-30");
    expect(isMonday("2026-11-30")).toBe(true);
    expect(isMonday("2026-12-01")).toBe(false);
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(currentWeekStart("2026-12-04")).toBe("2026-11-30");
    const opts = weekOptions(12, "2026-12-04");
    expect(opts).toHaveLength(12);
    expect(opts.every(isMonday)).toBe(true);
  });
  it("late text", () => {
    expect(lateText(0)).toBe("");
    expect(lateText(null)).toBe("");
    expect(lateText(1)).toBe("Late by 1 work day");
    expect(lateText(3)).toBe("Late by 3 work days");
  });
});
