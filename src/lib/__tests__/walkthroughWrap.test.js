// Pure rules for the end of a walkthrough (owner decisions 2026-12-18). The database twin is walkthrough_set_fix_plan / walkthrough_submit in
// supabase/migrations/20261218153500_walkthrough_fix_plan.sql; the last block pins the two together.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  FIX_VALUES, choicesFor, findings, defaultFix, addDays, nextWeekday, defaultDue, dueChoices, dueOk, dueTitle, dueShort, fmtWalkDate,
  resolvePicks, buildPlan, cleanExtras, caregiverRows, printGroups, wrapCounts, EXTRA_MAX, EXTRA_TEXT_MAX, whereLabel,
} from "@/lib/walkthroughWrap";

const TODAY = "2026-12-18"; // a Friday
const sections = [
  { section: "kitchen", label: "Kitchen", items: [
    { id: "k1", label: "Counters clean", category: "cleaning" },
    { id: "k2", label: "Door closes", category: "maintenance" },
    { id: "k3", label: "Fridge cold", category: "cleaning" },
  ] },
  { section: "files", label: "Files", items: [{ id: "f1", label: "CPR cards current", category: "files" }] },
];

describe("findings and default picks", () => {
  it("lists only Needs attention / Not met, in screen order, with the note", () => {
    const list = findings(sections, {
      k1: { status: "not_met", note: " sticky " }, k2: { status: "needs_attention", maintenance_route: "refer" },
      k3: { status: "met" }, f1: { status: "needs_attention" },
    });
    expect(list.map((f) => f.key)).toEqual(["k1", "k2", "f1"]);
    expect(list[0].note).toBe("sticky");
    expect(whereLabel(list[0])).toBe("Kitchen");
  });
  it("cleaning, resident care and safety start on Caregiver; a repair follows her route; anything else is I'll fix it", () => {
    expect(defaultFix({ category: "cleaning" })).toBe("caregiver");
    expect(defaultFix({ category: "resident_care" })).toBe("caregiver");
    expect(defaultFix({ category: "safety" })).toBe("caregiver");
    expect(defaultFix({ category: "maintenance", maintenanceRoute: "refer" })).toBe("leadership");
    expect(defaultFix({ category: "maintenance", maintenanceRoute: "self" })).toBe("self");
    expect(defaultFix({ category: "files" })).toBe("self");
    expect(defaultFix({ category: null })).toBe("self");
  });
});

describe("dates", () => {
  it("Thursday by default: the next Thursday after today", () => {
    expect(defaultDue(TODAY)).toBe("2026-12-24");
    expect(defaultDue("2026-12-24")).toBe("2026-12-31"); // on a Thursday, next week's
    expect(nextWeekday(TODAY, 3)).toBe("2026-12-23");
  });
  it("quick choices, month and year rollover, labels", () => {
    expect(dueChoices(TODAY).map((c) => [c.label, c.date])).toEqual([["Tomorrow", "2026-12-19"], ["Wed", "2026-12-23"], ["Thu", "2026-12-24"], ["Fri", "2026-12-25"]]);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(dueTitle(TODAY, "2026-12-19")).toBe("Saturday, Dec 19 (tomorrow)");
    expect(dueTitle(TODAY, "2026-12-24")).toBe("Thursday, Dec 24");
    expect(dueShort(TODAY, "2026-12-30")).toBe("Dec 30");
    expect(dueShort(TODAY, "2026-12-24")).toBe("Thu");
    expect(fmtWalkDate(TODAY)).toBe("Friday, Dec 18, 2026");
    expect(fmtWalkDate("bad")).toBe("");
  });
  it("today to 60 days out, like the database", () => {
    expect(dueOk(TODAY, TODAY)).toBe(true);
    expect(dueOk(TODAY, addDays(TODAY, 60))).toBe(true);
    expect(dueOk(TODAY, addDays(TODAY, 61))).toBe(false);
    expect(dueOk(TODAY, "2026-12-17")).toBe(false);
    expect(dueOk(TODAY, "12/24/2026")).toBe(false);
  });
});

describe("the plan", () => {
  const list = findings(sections, { k1: { status: "not_met" }, k2: { status: "needs_attention", maintenance_route: "self" }, f1: { status: "needs_attention" } });
  it("an item's own due date wins over the list's; Leadership (repairs only) has none; anything not offered falls back to the default", () => {
    const r = resolvePicks(list, { k1: { due: "2026-12-19" }, k2: { fix_by: "leadership", due: "2026-12-20" }, f1: { fix_by: "leadership", due: "2026-12-20" } }, "2026-12-24");
    // k2 is a repair: Leadership is offered and sends it to Maintenance. f1 is not: Leadership is not offered, so it is "I'll fix it".
    expect(r.map((f) => [f.key, f.fixBy, f.due])).toEqual([["k1", "caregiver", "2026-12-19"], ["k2", "leadership", null], ["f1", "self", "2026-12-20"]]);
    expect(buildPlan(r)).toEqual([
      { item_id: "k1", resident_label: null, fix_by: "caregiver", due_date: "2026-12-19" },
      { item_id: "k2", resident_label: null, fix_by: "leadership", due_date: null },
      { item_id: "f1", resident_label: null, fix_by: "self", due_date: "2026-12-20" },
    ]);
    expect(wrapCounts(r)).toEqual({ not_met: 1, needs_attention: 2, caregiver: 1, self: 1, leadership: 1 });
    expect(resolvePicks(list, { k2: { fix_by: "bogus" } }, "2026-12-24")[1].fixBy).toBe("self");
  });
  it("Leadership is offered only on a repair (owner rule 2026-12-18)", () => {
    expect(choicesFor({ category: "maintenance" }).map((c) => c.value)).toEqual(["caregiver", "self", "leadership"]);
    for (const category of ["cleaning", "files", "resident_care", "safety", null]) {
      expect(choicesFor({ category }).map((c) => c.value)).toEqual(["caregiver", "self"]);
    }
  });
  it("her own lines: blanks dropped, long ones cut, at most 30, list day when none of their own", () => {
    const many = Array.from({ length: 35 }, (_, i) => ({ text: `line ${i}` }));
    expect(cleanExtras([{ text: "  " }, { text: "x".repeat(250), due: "2026-12-19" }], "2026-12-24"))
      .toEqual([{ text: "x".repeat(EXTRA_TEXT_MAX), due_date: "2026-12-19" }]);
    expect(cleanExtras(many, "2026-12-24")).toHaveLength(EXTRA_MAX);
  });
  it("the printout: caregiver lines and her own, grouped by day, soonest first", () => {
    const r = resolvePicks(list, { k1: { due: "2026-12-19" } }, "2026-12-24");
    const rows = caregiverRows(r, [{ text: "Wipe patio table", due: "2026-12-23" }], "2026-12-24");
    const groups = printGroups(TODAY, rows);
    expect(groups.map((g) => g.title)).toEqual(["Due Saturday, Dec 19 (tomorrow)", "Due Wednesday, Dec 23"]);
    expect(groups[1].rows[0]).toMatchObject({ where: "Added", task: "Wipe patio table" });
  });
});

describe("matches the database", () => {
  const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261218153500_walkthrough_fix_plan.sql"), "utf8");
  it("the same three choices, the same limits", () => {
    for (const v of FIX_VALUES) expect(sql).toContain(`'${v}'`);
    expect(sql).toMatch(/fix_by in \('caregiver', 'self', 'leadership'\)\)/i);
    expect(sql).toContain(String(EXTRA_MAX));
    expect(sql).toContain(String(EXTRA_TEXT_MAX));
    expect(sql).toMatch(/\+ 60/);
  });
});
