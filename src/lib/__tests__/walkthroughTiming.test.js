import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  WALKTHROUGH_TIMING_ROLES, walkthroughTimingRpcArgs, visitsForHome, summarizeByWeek, reasonTally, interruptionRows,
  toWalkthroughTimingExport, minutesText,
} from "@/lib/walkthroughTiming";
import { careHomeReportRoles, CARE_HOME_REPORT_TYPES } from "@/lib/careHomeReports";

const root = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(path.join(root, "supabase/migrations/20261230183700_walkthrough_timing_report.sql"), "utf8");

describe("walkthrough timing: one role list in three places", () => {
  it("the SQL gate's /* timing_roles */ array, the lib list and the report entry agree", () => {
    const m = MIG.match(/array\[([^\]]*)\]\s*\/\*\s*timing_roles\s*\*\//);
    expect(m).toBeTruthy();
    const sql = m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "")).sort();
    expect(sql).toEqual([...WALKTHROUGH_TIMING_ROLES].sort());
    expect(careHomeReportRoles("walkthrough_timing").sort()).toEqual([...WALKTHROUGH_TIMING_ROLES].sort());
    expect(CARE_HOME_REPORT_TYPES.find((r) => r.id === "walkthrough_timing").group).toBe("Overseer Accountability");
  });
  it("the gate reads the real login, needs an active profile, and nothing widens it", () => {
    expect(MIG).toMatch(/up\.id = auth\.uid\(\)/);
    expect(MIG).toMatch(/up\.is_active/);
    expect(MIG).not.toMatch(/additional_roles/);
    expect(MIG).not.toMatch(/tab_access/);
  });
  it("both functions are revoked from PUBLIC and anon, read only, and pg_temp is last", () => {
    expect(MIG).toMatch(/revoke all on function public\.can_view_walkthrough_timing\(\) from public, anon/);
    expect(MIG).toMatch(/revoke all on function public\.walkthrough_timing_report\(date, integer\) from public, anon/);
    expect((MIG.match(/set search_path to 'public', 'pg_temp'/g) || []).length).toBe(2);
    expect(MIG).toMatch(/errcode = '42501'/);
    expect(MIG).not.toMatch(/\b(insert into|update public\.|delete from)\b/i);
  });
  it("home 5, practice visits and non-overseers are left out in the SQL", () => {
    expect(MIG).toMatch(/c_home   constant text := '5'/);
    expect(MIG).toMatch(/<> c_home/);
    expect(MIG).toMatch(/not w\.is_practice|w\.is_practice is not true|coalesce\(w\.is_practice, false\) = false/);
    expect(MIG).toMatch(/overseer_accountability__overseers\(\)/);
  });
});

const steps = [1, 2, 3, 4, 5].map((n) => ({ step_no: n, title: `S${n}` }));
const v = (o) => ({ overseer_id: "a", overseer_name: "Ana Alvarez", week_start: "2026-12-28", visit_date: "2026-12-28", home_number: "1", home_name: "Oak",
  checked_out: true, active_minutes: 60, over: false, interruptions: [], steps: [], ...o });

describe("walkthrough timing: counting", () => {
  it("rpc args clamp the weeks and pass the picked week", () => {
    expect(walkthroughTimingRpcArgs("2026-12-28")).toEqual({ p_week_start: "2026-12-28", p_weeks: 8 });
    expect(walkthroughTimingRpcArgs(null, 0)).toEqual({ p_week_start: null, p_weeks: 8 });
    expect(walkthroughTimingRpcArgs(null, 40).p_weeks).toBe(26);
  });
  it("the home picker only narrows", () => {
    const rep = { visits: [v({}), v({ home_number: "2" })] };
    expect(visitsForHome(rep, null)).toHaveLength(2);
    expect(visitsForHome(rep, "2")).toHaveLength(1);
    expect(visitsForHome(null, null)).toEqual([]);
  });
  it("one row per overseer per week; averages skip visits not checked out; open pauses count but add no minutes", () => {
    const rows = summarizeByWeek([
      v({ active_minutes: 85, over: true, over_reason: "Staff shortage - two called out",
        interruptions: [{ kind: "pause", reason: "Other", minutes: 5 }],
        steps: [{ step_no: 1, minutes: 5 }, { step_no: 2, minutes: 45 }, { step_no: 3, minutes: null }] }),
      v({ active_minutes: 55, steps: [{ step_no: 1, minutes: 7 }] }),
      v({ checked_out: false, active_minutes: null, interruptions: [{ kind: "stop", reason: "Resident emergency or AWOL", minutes: 30 }, { kind: "pause", reason: "Licensing visit", minutes: null, open: true }] }),
      v({ week_start: "2026-12-21", visit_date: "2026-12-22", active_minutes: 40 }),
      v({ overseer_id: "b", overseer_name: "Ben Brooks", active_minutes: 30 }),
    ], steps);
    expect(rows.map((r) => `${r.overseer_name}|${r.week_start}`)).toEqual(["Ana Alvarez|2026-12-28", "Ana Alvarez|2026-12-21", "Ben Brooks|2026-12-28"]);
    const r = rows[0];
    expect(r).toMatchObject({ visits: 3, checked_out: 2, active_total: 140, active_avg: 70, over: 1, pauses: 2, pause_minutes: 5, stops: 1, stop_minutes: 30, still_open: 1 });
    expect(r.step_avg).toEqual({ 1: 6, 2: 45, 3: null, 4: null, 5: null });
  });
  it("reasons are tallied by kind, over-time reasons use the label only", () => {
    const t = reasonTally([
      v({ over: true, over_reason: "Staff shortage - two called out", interruptions: [{ kind: "pause", reason: "Other", minutes: 5 }, { kind: "pause", reason: "Other", minutes: 3 }] }),
      v({ over: true, over_reason: "Staff shortage" }),
    ]);
    expect(t[0]).toMatchObject({ kind: "over", reason: "Staff shortage", count: 2 });
    expect(t.find((x) => x.kind === "pause")).toMatchObject({ reason: "Other", count: 2, minutes: 8 });
  });
  it("every pause and stop is listed, newest first", () => {
    const rows = interruptionRows([v({ interruptions: [{ kind: "pause", started_at: "2026-12-28T17:20:00Z", minutes: 5 }, { kind: "stop", started_at: "2026-12-28T18:00:00Z", minutes: 30 }] })]);
    expect(rows.map((r) => r.kind)).toEqual(["stop", "pause"]);
  });
  it("export has one line per summary row and a column per step", () => {
    const rows = summarizeByWeek([v({})], steps);
    const ex = toWalkthroughTimingExport(rows, steps);
    expect(ex.headers).toContain("Avg S5 (min)");
    expect(ex.rows).toHaveLength(1);
    expect(ex.rows[0].length).toBe(ex.headers.length);
  });
  it("minutes read plainly", () => {
    expect(minutesText(null)).toBe("-");
    expect(minutesText(45)).toBe("45 min");
    expect(minutesText(90)).toBe("1 h 30 min");
    expect(minutesText(120)).toBe("2 h");
  });
});
