import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  COLLECTIONS_SKIP_REASONS, validateSkip, isResend, isAttemptEffort, weekRange, addDays,
} from "@/lib/collectorReport";

const MIGRATION = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261215061500_collections_honest_worklist_and_collector_report.sql"),
  "utf8"
);

describe("collector report rules", () => {
  it("skip reasons match collections_skip_reasons() in SQL", () => {
    const m = MIGRATION.match(/collections_skip_reasons\(\)[\s\S]*?array\[([^\]]+)\]/);
    const sql = m[1].split(",").map((x) => x.trim().replace(/'/g, ""));
    expect(COLLECTIONS_SKIP_REASONS.map((r) => r.value)).toEqual(sql);
  });

  it("every skip reason is allowed by cwi_closed_reason_check", () => {
    const check = MIGRATION.slice(MIGRATION.indexOf("add constraint cwi_closed_reason_check"));
    for (const r of COLLECTIONS_SKIP_REASONS) expect(check).toContain(`'${r.value}'`);
  });

  it("'other' needs a note", () => {
    expect(validateSkip("skip_other", "")).toBeTruthy();
    expect(validateSkip("skip_other", "family paying Friday")).toBeNull();
    expect(validateSkip("skip_paid", "")).toBeNull();
    expect(validateSkip("nope", "")).toBeTruthy();
  });

  it("resends and MasterCare statements are not attempts", () => {
    expect(isResend({ outcome: "reminder_resent" })).toBe(true);
    expect(isResend({ outcome: "other", notes: "Invoice reminder resent: INV-1." })).toBe(true);
    expect(isAttemptEffort({ outcome: "other", contact_method: "email", notes: "Invoice reminder resent to a@b.c" })).toBe(false);
    expect(isAttemptEffort({ outcome: "statement_sent", contact_method: "email" })).toBe(false);
    expect(isAttemptEffort({ outcome: "left_voicemail", contact_method: "phone" })).toBe(true);
    expect(isAttemptEffort({ outcome: "other", contact_method: "system" })).toBe(false);
  });

  it("the SQL resend rule uses the same note prefix", () => {
    expect(MIGRATION).toContain("like 'invoice reminder resent%'");
  });

  it("reminder dialogs log the reminder_resent outcome", () => {
    for (const f of ["SendReminderDialog.jsx", "SendGroupReminderDialog.jsx"]) {
      const src = fs.readFileSync(path.resolve(__dirname, "../../components/collections", f), "utf8");
      expect(src).toContain('outcome: "reminder_resent"');
    }
  });

  it("the worklist close guard runs as the caller", () => {
    const i = MIGRATION.indexOf("function public.collections_worklist_close_guard()");
    expect(MIGRATION.slice(i, i + 200)).toContain("security invoker");
  });

  it("week and day helpers", () => {
    expect(weekRange("2026-12-17")).toEqual({ start: "2026-12-14", end: "2026-12-18" });
    expect(weekRange("2026-12-14")).toEqual({ start: "2026-12-14", end: "2026-12-18" });
    expect(addDays("2026-12-01", -1)).toBe("2026-11-30");
  });
});
