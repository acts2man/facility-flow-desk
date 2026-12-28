import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/20261228214500_mc_lt_verify_eligibility_task.sql", "utf8");

describe("MasterCare Long-Term: Verify Anthem eligibility task for the RSC", () => {
  it("adds the verify_eligibility kind, gated on the stage and the saved pre-assessment", () => {
    expect(sql).toMatch(/when t\.stage = 'verify_eligibility' and t\.referral_sent_at is null\s+and t\.pre_assessment_completed_at is not null then 'verify_eligibility'/);
    expect(sql).toMatch(/when 'verify_eligibility' then 1/);
  });
  it("is created at once, not on its due date", () => {
    expect(sql).toMatch(/where s\.due_date <= v_today or s\.kind = 'verify_eligibility' loop/);
  });
  it("goes to the RSC only, by role, and never escalates", () => {
    expect(sql).toMatch(/public\.normalize_role\(fa\.assigned_role\) = 'resident_services_coordinator'/);
    expect(sql).toMatch(/\) other where r\.kind <> 'verify_eligibility'/);
    expect(sql).toMatch(/if r\.kind <> 'verify_eligibility' and v_today >= public\.add_work_days/);
    expect(sql).toMatch(/in \('resident_services_coordinator', 'rsc_verify'\) then 'resident_services'/);
  });
  it("runs when the pre-assessment is saved", () => {
    expect(sql).toMatch(/after update of pre_assessment_completed_at on public\.lead/);
  });
  it("keeps the functions closed and writes no lead status or billing", () => {
    expect(sql).toContain("revoke all on function public.mc_lt_followup_state(date) from public, anon, authenticated;");
    expect(sql).toContain("revoke all on function public.mc_lt_followup_sync(boolean, date) from public, anon, authenticated;");
    expect(sql).not.toMatch(/update public\.lead\b/);
    expect(sql).not.toMatch(/accounting_invoice|billing_profile|accounting_payment|current_date|now\(\)::date/);
  });
});
