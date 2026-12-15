// Pins migration 20261215182100_overlap_alert_to_task.sql: the overlap guard's alert becomes a task through the
// existing daily promote_alerts_to_tasks run, and nothing else in that function moves.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const NEW = read("supabase/migrations/20261215182100_overlap_alert_to_task.sql");
const OLD = read("supabase/migrations/20261016230728_cpr_renewal_alerts.sql");
const body = (s) => {
  const i = s.indexOf("create or replace function public.promote_alerts_to_tasks");
  const start = s.indexOf("AS $function$", i) + "AS $function$".length;
  return s.slice(start, s.indexOf("$function$", start));
};

describe("overlap alert becomes a task", () => {
  it("adds invoice_period_overlap to the default list cron 37 uses, keeping the six existing types", () => {
    const head = NEW.slice(NEW.indexOf("create or replace function public.promote_alerts_to_tasks"));
    const sig = head.slice(0, head.indexOf("RETURNS"));
    for (const t of ["lost_timesheet_submission", "pay_period_gap", "cpr_renewal_30", "cpr_renewal_15", "cpr_renewal_7", "cpr_renewal_expired", "invoice_period_overlap"]) {
      expect(sig).toContain(`'${t}'::text`);
    }
  });

  it("the body is the previous body plus exactly one acceptance line for the new type", () => {
    const added = `        when 'invoice_period_overlap' then\n          'Decided which invoice stands for the period in the alert, and corrected the invoices and the profile''s next invoice date so the month is billed exactly once.'\n`;
    expect(body(NEW).replace(added, "")).toBe(body(OLD));
    // The previous body is the live one (md5(prosrc) read 2026-12-15).
    expect(createHash("md5").update(body(OLD)).digest("hex")).toBe("75b9a7865a62943dc5edc9fab71c48af");
  });

  it("keeps EXECUTE away from anon / PUBLIC", () => {
    expect(NEW).toMatch(/revoke all on function public\.promote_alerts_to_tasks\(boolean, text\[\]\) from public, anon;/);
  });
});
