import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  NO_ANSWERS_MESSAGE, SAVE_BEFORE_STAMP_MS, lateEntryLine, answeredCount, recordDisabledReason, finishDisabledReason, raceTimeout,
} from "@/lib/checkoutReasons";

const MIGRATION = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261215054500_walkthrough_departure_needs_answers.sql"), "utf8");
const ROLLBACK = fs.readFileSync(path.resolve(__dirname, "../../../supabase/rollbacks/20261215054500_rollback_walkthrough_departure_needs_answers.sql"), "utf8");

describe("answeredCount", () => {
  it("counts met, needs attention, not met and N/A; not unanswered or urgent", () => {
    expect(answeredCount({ met: 1, needs_attention: 2, not_met: 3, na: 4, unanswered: 50, urgent: 9 })).toBe(10);
    expect(answeredCount({ met: 0, needs_attention: 0, not_met: 0, na: 0, unanswered: 54, urgent: 0 })).toBe(0);
    expect(answeredCount(null)).toBe(0);
  });
});

describe("recordDisabledReason", () => {
  const base = { kind: "departure", hasPhoto: true };
  it("is empty when Record is allowed or already done", () => {
    expect(recordDisabledReason({ ...base })).toBe("");
    expect(recordDisabledReason({ ...base, recorded: true, blockRecord: true, blockReason: "x" })).toBe("");
  });
  it("names the screen's block first (0 answers), even when there is no photo either", () => {
    expect(recordDisabledReason({ kind: "departure", hasPhoto: false, blockRecord: true, blockReason: NO_ANSWERS_MESSAGE })).toBe("Answer at least one item first.");
  });
  it("then the photo, then a short skip reason", () => {
    expect(recordDisabledReason({ kind: "departure", hasPhoto: false })).toMatch(/^Take a departure photo first/);
    expect(recordDisabledReason({ kind: "arrival", hasPhoto: false })).toMatch(/^Take an arrival photo first/);
    expect(recordDisabledReason({ kind: "departure", skipMode: true, skipReasonOk: false })).toMatch(/^Write at least 10 characters/);
    expect(recordDisabledReason({ kind: "departure", skipMode: true, skipReasonOk: true })).toBe("");
  });
  it("says Saving while a save runs", () => {
    expect(recordDisabledReason({ ...base, busy: true })).toBe("Saving. Please wait.");
  });
  it("never returns an empty line for a block with no text", () => {
    expect(recordDisabledReason({ ...base, blockRecord: true })).not.toBe("");
  });
});

describe("finishDisabledReason", () => {
  it("one plain line for each way Finish is grey", () => {
    expect(finishDisabledReason({ busy: true })).toBe("Sending. Please wait.");
    expect(finishDisabledReason({ departureRecorded: false })).toMatch(/^Finish waits for your departure/);
    expect(finishDisabledReason({ departureRecorded: true, noAnswers: true })).toBe("Answer at least one item first.");
    expect(finishDisabledReason({ departureRecorded: true, blocker: { item: { label: "Smoke alarm" }, message: "Add a note." } })).toBe("Fix this first: Smoke alarm. Add a note.");
    expect(finishDisabledReason({ departureRecorded: true })).toBe("");
  });
});

describe("lateEntryLine (what leadership reads)", () => {
  it("is empty when nothing was entered after check-out", () => {
    expect(lateEntryLine(null)).toBe("");
    expect(lateEntryLine({ count: 0 })).toBe("");
  });
  it("says how many and when, in Pacific, and that the visit times are untouched", () => {
    const one = lateEntryLine({ count: 1, first_at: "2026-12-15T04:07:38Z" });
    expect(one).toBe("1 answer was entered after check-out, the first on Dec 14, 2026, 8:07 PM (Pacific). The arrival and departure times are as recorded at the visit.");
    expect(lateEntryLine({ count: 30, first_at: "2026-12-15T04:07:38Z" })).toMatch(/^30 answers were entered after check-out/);
  });
});

describe("raceTimeout and the 20 second limit", () => {
  it("the limit is 20 seconds", () => { expect(SAVE_BEFORE_STAMP_MS).toBe(20000); });
  it("returns the value when the promise is quicker, timedOut when it is not", async () => {
    expect(await raceTimeout(Promise.resolve(7), 50)).toEqual({ timedOut: false, value: 7 });
    expect(await raceTimeout(new Promise(() => {}), 10)).toEqual({ timedOut: true });
  });
});

describe("the migration says the same thing as the screen", () => {
  it("both stamp functions refuse a FIRST departure with 0 answers, in the screen's exact words", () => {
    const guard = `if w.departure_at is null and not exists (select 1 from public.walkthrough_answer where walkthrough_id = w.id) then`;
    expect(MIGRATION.split(guard).length - 1).toBe(2);
    expect(MIGRATION.split(`'code', 'no_answers', 'error', '${NO_ANSWERS_MESSAGE}'`).length - 1).toBe(2);
  });
  it("a retry of a recorded departure is not asked again: the guard only runs while departure_at is null", () => {
    expect(MIGRATION).not.toMatch(/if not exists \(select 1 from public\.walkthrough_answer/);
  });
  it("revokes public and anon and keeps authenticated on each of the three definer functions", () => {
    for (const f of ["walkthrough_stamp_departure(uuid, text)", "visit_skip_departure(uuid, text)", "walkthrough_get(uuid)"]) {
      expect(MIGRATION).toContain(`revoke all on function public.${f} from public, anon;`);
      expect(MIGRATION).toContain(`grant execute on function public.${f} to authenticated;`);
    }
  });
  it("creates no table, trigger, policy or cron job and drops nothing", () => {
    expect(MIGRATION).not.toMatch(/create (table|trigger|policy|index)|cron\.|\bdrop\b|\btruncate\b|\bdelete from\b/i);
  });
  it("the late-entry marker is derived (answer created after the departure), not stored", () => {
    expect(MIGRATION).toContain("a.created_at > w.departure_at");
    expect(MIGRATION).not.toMatch(/alter table|add column/i);
  });
  it("the rollback puts the live bodies back (no guard, no marker)", () => {
    expect(ROLLBACK).not.toContain("no_answers");
    expect(ROLLBACK).not.toContain("entered_after_checkout");
  });
});
