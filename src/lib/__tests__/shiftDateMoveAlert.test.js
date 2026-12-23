// Pins 20261215231500_shift_date_move_timecard_alert.sql and the timesheet-portal
// deploy declaration (incident 2026-11-14: a shift's date was moved after its
// time report was filed, and a reassigned caregiver's link still submitted).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../../..");
const mig = readFileSync(resolve(root, "supabase/migrations/20261215231500_shift_date_move_timecard_alert.sql"), "utf8");
const config = readFileSync(resolve(root, "supabase/config.toml"), "utf8");
const publicFns = readFileSync(resolve(root, ".github/public-edge-functions.txt"), "utf8");
const portal = readFileSync(resolve(root, "supabase/functions/timesheet-portal/index.ts"), "utf8");

describe("shift date moved after a time report was filed", () => {
  it("the trigger also fires on service_date", () => {
    expect(mig).toMatch(/after insert or update of staff_id, facility_id, service_date on public\.schedule_assignment/);
  });

  it("warns only: no timecard, payment or link row is written by the date branch", () => {
    const branch = mig.slice(mig.indexOf("Date moved under a filed time report"), mig.indexOf("if TG_OP = 'INSERT' then"));
    expect(branch).toMatch(/insert into system_alert/);
    expect(branch).not.toMatch(/update\s+timecard/i);
    expect(branch).not.toMatch(/(update|insert into)\s+timesheet_link/i);
    expect(branch).not.toMatch(/contractor_payment\s+set/i);
    expect(branch).toMatch(/'timecard_shift_date_moved:' \|\| NEW\.id::text/);
    // closes itself when the dates agree again
    expect(branch).toMatch(/resolved_at = now\(\)/);
  });

  it("a date-branch failure can never stop the board save", () => {
    expect(mig).toMatch(/\(date move\) failed for assignment/);
  });

  it("the mismatch alert no longer says NOT been used for a used link", () => {
    expect(mig).toMatch(/when r\.timecard_id is null and not r\.used\s+then 'It has NOT been used/);
    expect(mig).toMatch(/It WAS used, but no time report/);
  });

  it("the mismatch check is hourly, set with cron.alter_job (never a catalog write)", () => {
    expect(mig).toMatch(/cron\.alter_job\(job_id := v_job, schedule := '32 \* \* \* \*'\)/);
    expect(mig).not.toMatch(/update\s+cron\.job/i);
  });
});

describe("timesheet-portal reaches production on merge", () => {
  it("is declared with verify_jwt = false and listed as a reviewed public function", () => {
    expect(config).toMatch(/\[functions\.timesheet-portal\]\nverify_jwt = false/);
    expect(publicFns).toMatch(/^timesheet-portal: .{15,}/m);
  });

  it("main's portal refuses reassigned and revoked links before writing a timecard", () => {
    const submit = portal.slice(portal.indexOf("THE REFUSAL THIS WHOLE CHANGE EXISTS FOR"));
    const refuseDrift = submit.indexOf('error: "reassigned"');
    const refuseRevoked = submit.indexOf("This link is no longer active");
    const write = submit.indexOf('entry_source: "caregiver_self"');
    expect(refuseDrift).toBeGreaterThan(0);
    expect(refuseRevoked).toBeGreaterThan(0);
    expect(refuseDrift).toBeLessThan(write);
    expect(refuseRevoked).toBeLessThan(write);
  });
});
