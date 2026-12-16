import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/20261215193500_mc_lt_followup_tasks.sql", "utf8");

describe("MasterCare Long-Term follow-up tasks migration", () => {
  it("no client role can run the functions", () => {
    for (const fn of ["mc_lt_followup_state(date)", "mc_lt_followup_sync(boolean, date)", "mc_lt_followup_sync_trigger()"]) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon, authenticated;`);
    }
  });
  it("defaults to a dry run", () => {
    expect(sql).toMatch(/p_dry_run boolean default true/);
  });
  it("uses the owner's cadences: 2 work days, 5 once the Navigator is known", () => {
    expect(sql).toMatch(/case k\.kind when 'navigator_checkin' then 5 else 2 end/);
  });
  it("escalates at 2 and 5 work days from mc_lt_escalation_rule, in-app only", () => {
    expect(sql).toMatch(/foreach v_tier in array array\[2, 5\]/);
    expect(sql).toMatch(/from public\.mc_lt_escalation_rule e/);
    expect(sql).not.toMatch(/net\.http|send-|email_outbox/i);
  });
  it("routes by role, never by name", () => {
    expect(sql).toMatch(/in \('placement_agent', 'resident_services_coordinator'\)/);
  });
  it("one task per key and person; Mark done closes it", () => {
    expect(sql).toMatch(/uq_task_mc_lt_followup_once/);
    expect(sql).toMatch(/p\.id, p\.id, 'pending'/);
  });
  it("never writes lead.status or a billing table", () => {
    expect(sql).not.toMatch(/update public\.lead\b/);
    expect(sql).not.toMatch(/accounting_invoice|billing_profile|accounting_payment/);
  });
  it("uses Pacific dates, never bare current_date", () => {
    expect(sql).not.toMatch(/current_date|now\(\)::date/);
  });
});
