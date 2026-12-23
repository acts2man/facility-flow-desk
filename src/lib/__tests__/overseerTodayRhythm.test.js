// Tuesday / Wednesday section: the pure rules, the hook's failure behaviour and the migration's pinned safety properties.
// The ORDER is the database's; these tests pin that the client never re-orders, and that anything not understood is null.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  normalizeRhythm, todayRhythmOpen, rhythmHomeLabel, rhythmHomePath, issuesLine, NEEDED_HEADING, TODAY_RHYTHM_PAGE, weekdayOf, rhythmDay,
} from "@/lib/overseerTodayRhythm";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: async () => ({ data: null, error: new Error("offline") }) } }));
import { fetchRhythm } from "@/hooks/useTodayRhythm";

const home = (id, n, extra = {}) => ({ facility_id: id, home_number: n, name: `Home ${n}`, rank: null, health_safety: 0, licensing_compliance: 0, other: 0, ...extra });
const GOOD = {
  ok: true, week_start: "2026-12-07", homes_total: 4,
  tuesday: { needed: [home("n1", 9)], priority: [home("p2", 4, { rank: 1, health_safety: 3 }), home("p1", 3, { rank: 2, health_safety: 3 })], mar_checks: true },
  wednesday: [home("w1", 1, { rank: 3 })],
};

describe("the switch", () => {
  it("is page_open.today_rhythm and only the true / 'true' values open it", () => {
    expect(TODAY_RHYTHM_PAGE).toBe("today_rhythm");
    expect(todayRhythmOpen({ "page_open.today_rhythm": "true" })).toBe(true);
    expect(todayRhythmOpen({ "page_open.today_rhythm": true })).toBe(true);
    expect(todayRhythmOpen({ "page_open.today_rhythm": "false" })).toBe(false);
    expect(todayRhythmOpen({})).toBe(false);
    expect(todayRhythmOpen(null)).toBe(false);
  });
});

describe("normalizeRhythm", () => {
  it("keeps the database's order exactly (no sorting)", () => {
    const r = normalizeRhythm(GOOD);
    expect(r.priority.map((h) => h.facility_id)).toEqual(["p2", "p1"]); // home 4 before home 3 on purpose
    expect(r.needed.map((h) => h.facility_id)).toEqual(["n1"]);
    expect(r.wednesday.map((h) => h.facility_id)).toEqual(["w1"]);
    expect(r.mar_checks).toBe(true);
  });
  it.each([
    ["null", null], ["undefined", undefined], ["a string", "x"], ["ok false", { ok: false, error: "no" }], ["no ok", { ...GOOD, ok: undefined }],
    ["no tuesday", { ...GOOD, tuesday: undefined }], ["needed not an array", { ...GOOD, tuesday: { ...GOOD.tuesday, needed: {} } }],
    ["no wednesday", { ...GOOD, wednesday: null }], ["a home with no id", { ...GOOD, wednesday: [{ name: "x" }] }],
    ["no homes at all", { ok: true, tuesday: { needed: [], priority: [], mar_checks: true }, wednesday: [] }],
  ])("answers null for %s", (_n, v) => { expect(normalizeRhythm(v)).toBeNull(); });
  it("never trusts a count it cannot read", () => {
    const r = normalizeRhythm({ ...GOOD, wednesday: [home("w1", 1, { health_safety: "x", other: -4 })] });
    expect(r.wednesday[0].health_safety).toBe(0);
    expect(r.wednesday[0].other).toBe(0);
  });
  it("MAR line only on an explicit true", () => {
    expect(normalizeRhythm({ ...GOOD, tuesday: { ...GOOD.tuesday, mar_checks: "yes" } }).mar_checks).toBe(false);
  });
});

describe("wording helpers", () => {
  it("labels and paths", () => {
    expect(rhythmHomeLabel(home("a", 12))).toBe("#12 Home 12");
    expect(rhythmHomePath("a b")).toBe("/care-home?facility_id=a%20b");
    expect(issuesLine(home("a", 1, { health_safety: 3, licensing_compliance: 2, other: 1 }))).toBe("Health & safety 3 · Licensing 2 · Other 1");
    expect(NEEDED_HEADING).toBe("Walkthrough still needed - do this first");
  });
});

describe("which day of the rhythm", () => {
  it("reads a Pacific YYYY-MM-DD as a weekday without time-zone drift", () => {
    expect(weekdayOf("2026-12-21")).toBe(1);
    expect(weekdayOf("2026-12-27")).toBe(0);
    expect(weekdayOf("nope")).toBeNull();
    expect(weekdayOf(null)).toBeNull();
  });
  it("Monday, Tuesday and Wednesday only", () => {
    expect(rhythmDay("2026-12-21")).toBe("monday");
    expect(rhythmDay("2026-12-22")).toBe("tuesday");
    expect(rhythmDay("2026-12-23")).toBe("wednesday");
    expect(rhythmDay("2026-12-24")).toBeNull();
    expect(rhythmDay("2026-12-26")).toBeNull();
    expect(rhythmDay(undefined)).toBeNull();
  });
});

describe("fetchRhythm never throws", () => {
  it("good answer", async () => { expect((await fetchRhythm(async () => GOOD)).priority).toHaveLength(2); });
  it("refusal, throw and garbage are all null", async () => {
    expect(await fetchRhythm(async () => ({ ok: false, error: "x" }))).toBeNull();
    expect(await fetchRhythm(async () => { throw new Error("boom"); })).toBeNull();
    expect(await fetchRhythm(async () => 42)).toBeNull();
  });
});

describe("the migration (text pins)", () => {
  const dir = path.resolve(__dirname, "../../../supabase");
  const mig = fs.readFileSync(path.join(dir, "migrations/20261207055500_overseer_tuesday_ranking.sql"), "utf8");
  const rb = fs.readFileSync(path.join(dir, "rollbacks/20261207055500_rollback_overseer_tuesday_ranking.sql"), "utf8");
  const code = mig.replace(/--.*$/gm, "");
  it("is a read-only, stable, definer function that checks the overseer first", () => {
    expect(code).toMatch(/security definer/i);
    expect(code).toMatch(/\bstable\b/i);
    expect(code).toMatch(/if not public\.overseer__is_overseer\(\)/i);
    expect(code).toMatch(/errcode\s*=\s*'42501'/i);
    const body = code.slice(code.search(/\$\w*\$/));
    expect(body).not.toMatch(/\b(insert\s+into|update\s+\w+\s+set|delete\s+from|truncate|drop\s|alter\s|create\s+table)\b/i);
  });
  it("is secure by default: PUBLIC and anon revoked, authenticated + service_role granted", () => {
    expect(code).toMatch(/revoke all on function public\.overseer_tuesday_ranking\(\) from public/i);
    expect(code).toMatch(/revoke all on function public\.overseer_tuesday_ranking\(\) from anon/i);
    expect(code).toMatch(/grant execute on function public\.overseer_tuesday_ranking\(\) to authenticated, service_role/i);
  });
  it("counts only needs_attention / not_met and never reads a MAR table or touches walkthrough_submit", () => {
    expect(code).toMatch(/needs_attention/);
    expect(code).toMatch(/not_met/);
    expect(code).not.toMatch(/\bmar_check(_issue|_item|_notice|_resident)?\b/i);
    expect(code).not.toMatch(/walkthrough_submit/);
  });
  it("orders health, licensing, other, then lowest home number", () => {
    expect(code).toMatch(/row_number\(\) over \(order by p\.hs desc, p\.lic desc, p\.oth desc, p\.hn asc/i);
  });
  it("rollback drops exactly that function", () => {
    expect(rb).toMatch(/drop function if exists public\.overseer_tuesday_ranking\(\)/i);
  });
});
