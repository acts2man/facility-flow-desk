// Pins the "issued before the due day" rule (migration 20261216091000) and the wording of the overseer's "Coming up" list.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { normalizeUpcoming, dueLine, startLine, homeLine, dayLabel } from "@/lib/overseerUpcomingDuties";

const ROOT = path.resolve(__dirname, "../../..");
const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261216091000_overseer_upcoming_duties.sql"), "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("migration 20261216091000", () => {
  it("seeds issue_work_days_before = 1 for walkthrough and scorecard only, never overwriting a value already there", () => {
    expect(code).toContain("jsonb_build_object('issue_work_days_before', 1)");
    expect(code).toContain("where key in ('rhythm.walkthrough', 'rhythm.scorecard')");
    expect(code).toContain("and not (value ? 'issue_work_days_before')");
  });
  it("does not touch the duty engine, so the late alerts still count from the due date", () => {
    expect(code).not.toMatch(/function public\.overseer_duty_engine/);
    expect(code).not.toMatch(/system_alert|insert into public\.task|cron\./);
  });
  it("is read-only and for overseers only; anon cannot run it", () => {
    expect(code).toContain("if not public.overseer__is_overseer() then");
    expect(code).toContain("revoke all on function public.overseer_upcoming_duties(date) from public, anon;");
    expect(code).toContain("grant execute on function public.overseer_upcoming_duties(date) to authenticated;");
    expect(code).toMatch(/overseer_upcoming_duties[\s\S]*stable\s+security definer\s+set search_path = public, pg_temp/);
    expect(code).not.toMatch(/\b(insert into|delete from)\b/i);
  });
  it("issue date skips weekends and holidays through prev_work_day_on_or_before", () => {
    expect(code).toContain("d := public.prev_work_day_on_or_before(d - 1);");
  });
  it("uses the overseer's work homes (cover included) and the engine's own due date and submitted test", () => {
    expect(code).toContain("select public.overseer__work_homes()");
    expect(code).toContain("public.overseer__duty_due(v_duty, v_ws)");
    expect(code).toContain("public.overseer__duty_submitted(v_duty, h.id, v_ws)");
  });
});

describe("Coming up wording", () => {
  it("drops malformed answers", () => {
    expect(normalizeUpcoming(null)).toEqual([]);
    expect(normalizeUpcoming({ ok: false })).toEqual([]);
    expect(normalizeUpcoming({ ok: true, items: [{ duty: "walkthrough" }, { duty: "scorecard", facility_id: "f", due_date: "2026-12-18" }] })).toHaveLength(1);
  });
  it("words due dates and when a walkthrough can be started", () => {
    expect(dayLabel("2026-12-21")).toBe("Monday, Dec 21");
    expect(dueLine({ state: "due_today" })).toBe("Due today");
    expect(dueLine({ state: "upcoming", due_date: "2026-12-18" })).toBe("Due Friday, Dec 18");
    expect(startLine({ duty: "walkthrough", usable_now: false, usable_from: "2026-12-21" })).toBe("You can start it on Monday, Dec 21.");
    expect(startLine({ duty: "scorecard", usable_now: true, parts_done: 1, parts_total: 3 })).toBe("You can do it now (1 of 3 submitted).");
    expect(homeLine({ home_number: "21", home_name: "Elm" })).toBe("#21 Elm");
  });
});
