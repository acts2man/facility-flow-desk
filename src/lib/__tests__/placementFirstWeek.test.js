import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  FINDINGS, OVERALL, blankAnswers, saveBlocker, answersPayload, homeCheckBadge, homeCheckPayWarning, flagsByPayout,
} from "@/lib/placementFirstWeek";

const SQL = fs.readFileSync(path.resolve("supabase/migrations/20270103171300_placement_first_week_check.sql"), "utf8");
const items = [{ key: "falls", label: "Falls" }, { key: "oxygen", label: "Oxygen" }];

describe("first-week check rules", () => {
  it("needs every item answered", () => {
    expect(saveBlocker(items, blankAnswers(items), "matches", "")).toBe("Answer every item: Falls.");
  });
  it("needs a note on a different item", () => {
    const a = { falls: { finding: "differs", note: "" }, oxygen: { finding: "matches" } };
    expect(saveBlocker(items, a, "does_not_match", "Falls a lot more")).toBe("Say what is different for: Falls.");
  });
  it("refuses matches when an item differs, and needs comments on does not match", () => {
    const a = { falls: { finding: "differs", note: "Fell 3 times" }, oxygen: { finding: "matches" } };
    expect(saveBlocker(items, a, "matches", "")).toMatch(/Some items are marked different/);
    expect(saveBlocker(items, a, "does_not_match", "short")).toBe("Say what does not match what Placement described.");
    expect(saveBlocker(items, a, "does_not_match", "Falls far more often")).toBeNull();
    expect(answersPayload(items, a)).toEqual([
      { key: "falls", finding: "differs", note: "Fell 3 times" }, { key: "oxygen", finding: "matches", note: null },
    ]);
  });
  it("uses the same values and messages as the database", () => {
    for (const f of FINDINGS) expect(SQL).toContain(`'${f.value}'`);
    for (const o of OVERALL) expect(SQL).toContain(`'${o.value}'`);
    expect(SQL).toContain("Say what does not match what Placement described.");
    expect(SQL).toContain("Say what is different for: ");
  });
  it("flags but never blocks a payout", () => {
    expect(homeCheckBadge({ state: "does_not_match" }).text).toMatch(/needs review/);
    expect(homeCheckBadge({ state: "does_not_match", review_decision: "pay" }).tone).toBe("amber");
    expect(homeCheckBadge({ state: "matches" }).tone).toBe("green");
    expect(homeCheckPayWarning({ state: "matches" })).toBeNull();
    expect(homeCheckPayWarning({ state: "does_not_match" })).toMatch(/before paying/);
    expect(flagsByPayout([{ payout_id: "x", state: "matches" }]).x.state).toBe("matches");
  });
  it("the migration writes no payout, payment or check table", () => {
    const writes = SQL.match(/(insert into|update)\s+public\.(\w+)/gi) || [];
    const tables = new Set(writes.map((w) => w.split(".")[1].toLowerCase()));
    for (const t of tables) {
      expect(["placement_quality_setting", "placement_quality_setting_log", "placement_first_week_check",
        "placement_first_week_review", "task", "task_event"]).toContain(t);
    }
  });
  it("locks the new tables and leaves the payout hold alone", () => {
    for (const t of ["placement_quality_setting", "placement_quality_setting_log", "placement_first_week_check", "placement_first_week_review"]) {
      expect(SQL).toContain(`alter table public.${t} enable row level security;`);
      expect(SQL).toContain(`revoke all on public.${t} from public, anon, authenticated;`);
    }
    expect(SQL).toMatch(/\('window_days', '8'\)/);
    expect(SQL).toMatch(/placement_first_week_window_days\(\) returns integer\s+language sql stable security definer set search_path = public, pg_temp/);
    // the payout hold is not redefined: changing the check window never moves a payout's ready date
    expect(SQL).not.toMatch(/create or replace function public\.placement_payout_hold_days/);
  });
});
