import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
const SQL = read("supabase/migrations/20261202080000_recover_stalled_runs.sql");

describe("a stalled run restarts itself", () => {
  it("only ever recovers a plan_proposed implementation", () => {
    expect(SQL).toMatch(/l\.kind\s*=\s*'implement'/);
    expect(SQL).toMatch(/l\.status\s*=\s*'plan_proposed'/);
    // needs_info is genuinely waiting for a person; recovering it would ask the
    // same question forever.
    expect(SQL).toMatch(/`needs_info` -- that one IS waiting for a person/);
  });

  it("protection still stops it, in every form", () => {
    expect(SQL).toMatch(/not l\.protected_review_required/);
    expect(SQL).toMatch(/coalesce\(l\.policy_state, ?'none'\) <> 'protected'/);
    expect(SQL).toMatch(/not t\.protected_review/);
    expect(SQL).toMatch(/not a\.protected_area/);
  });

  it("only recovers work its own assessment says is ready", () => {
    expect(SQL).toMatch(/a\.recommendation = 'code_change'/);
    expect(SQL).toMatch(/cardinality\(coalesce\(a\.questions[^)]*\)\) = 0/);
    expect(SQL).toMatch(/cardinality\(coalesce\(a\.acceptance_criteria[^)]*\)\) > 0/);
  });

  it("never touches a run that may still be alive, or one that produced a PR", () => {
    expect(SQL).toMatch(/l\.pr_number is null/);
    expect(SQL).toMatch(/o\.status in \('reserved','sent','accepted','investigating','in_progress','pr_ready'\)/);
    expect(SQL).toMatch(/under 5 minutes would race a run/);
  });

  it("cannot loop: recovery is bounded per thread and says so once", () => {
    expect(SQL).toMatch(/p_max_recoveries integer default 2/);
    expect(SQL).toMatch(/v_prior >= greatest\(coalesce\(p_max_recoveries, ?2\), ?0\)/);
    expect(SQL).toMatch(/Automatic recovery is exhausted/);
  });

  it("also resets engineering_status, without which the dispatcher sees nothing", () => {
    expect(SQL).toMatch(/set engineering_status = 'assessed'/);
    expect(SQL).toMatch(/superseding the link alone is NOT enough/);
  });

  it("replaces the brittle literal with one shared release predicate", () => {
    expect(SQL).toMatch(/create or replace function public\.ai_dev_link_is_released/);
    expect(SQL).toMatch(/public\.ai_dev_link_is_released\(l\.failure\)/);
    // the old inline literal comparison must be gone from the dispatcher
    expect(SQL).not.toMatch(/coalesce\(failure = 'Report path review cleared/);
  });

  it("restates the parameter default create-or-replace cannot drop", () => {
    expect(SQL).toMatch(/ai_dev_implement_candidates\(p_limit integer default 2\)/);
    expect(SQL).toMatch(/cannot remove a\s*\n-- parameter default/);
  });

  it("keeps every other dispatcher condition", () => {
    for (const cond of [
      "if not c.enabled then",
      "if not c.implement_enabled then",
      "v_fu_used < c.followup_max_per_day",
      "a.confidence in ('high', 'medium')",
      "cardinality(a.evidence) > 0",
      "t.assess_blocked_at is null",
    ]) {
      expect(SQL).toContain(cond);
    }
  });

  it("schedules itself through the supported cron API, not a catalog write", () => {
    expect(SQL).toMatch(/cron\.schedule\('ai-dev-recover-stalled'/);
    expect(SQL).not.toMatch(/insert\s+into\s+cron\.job/i);
    expect(SQL).not.toMatch(/update\s+cron\.job\s+set/i);
    // and it says how to turn it off
    expect(SQL).toMatch(/cron\.alter_job\(\(select jobid from cron\.job where jobname = 'ai-dev-recover-stalled'\), active := false\)/);
  });

  it("revokes PUBLIC and anon on every function it defines", () => {
    for (const fn of [
      "public.ai_dev_link_is_released(text)",
      "public.ai_dev_recover_stalled_runs(boolean, integer, integer)",
      "public.ai_dev_implement_candidates(integer)",
    ]) {
      expect(SQL).toContain(`revoke all on function ${fn} from public, anon`);
    }
  });

  it("touches no billing or resident object", () => {
    for (const bad of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "next_invoice_date", "public.resident"]) {
      expect(SQL).not.toContain(bad);
    }
  });
});
