import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const mig = (f) => readFileSync(resolve(__dirname, "../../../supabase/migrations", f), "utf8");
const backfill = mig("20270103211700_backfill_tasks_placement_only.sql");
const rsc = mig("20270103211800_discharge_rsc_moved_out_task.sql");
const dual = mig("20270103212300_moved_out_task_dual_role_shared.sql");
const sibTrg = mig("20270103212400_moved_out_task_sibling_trigger.sql");

describe("move-out task routing (owner rule 2026-12-31)", () => {
  it("backfill tasks use the primary-Placement recipient rule, not 'primary or backup'", () => {
    expect(backfill).toMatch(/from public\.discharge_fyi_recipients\('placement_agent'\)/);
    const body = backfill.slice(backfill.indexOf("create or replace function public.backfill_plan_make_tasks"));
    expect(body).not.toMatch(/additional_roles/);
  });

  it("clean-up closes or hands over extra copies and never deletes a task", () => {
    expect(backfill).not.toMatch(/delete\s+from\s+public\.task/i);
    expect(backfill).toMatch(/status = 'cancelled'/);
    expect(backfill).toMatch(/set assigned_to = v_to, reviewer_id = v_to/);
  });

  it("RSC gets a resident_moved_out task and no longer an FYI alert", () => {
    expect(rsc).toMatch(/task_type[\s\S]*'resident_moved_out'/);
    expect(rsc).not.toMatch(/discharge_fyi:rsc:/);
    expect(rsc).toMatch(/discharge_fyi:placement:/);
    expect(rsc).toMatch(/r\.user_id, r\.user_id, 'pending'/);
  });

  it("both busy-table migrations start with a short lock timeout", () => {
    expect(backfill).toMatch(/set local lock_timeout = '3s';/);
    expect(rsc).toMatch(/set local lock_timeout = '3s';/);
  });

  it("moved-out task also reaches dual-role RSC holders from the table, never by name, and is shared", () => {
    expect(dual).toMatch(/from public\.functional_dual_role d/);
    expect(dual).toMatch(/normalize_role\(d\.role\) = 'resident_services_coordinator'/);
    expect(dual).not.toMatch(/@gmail|jvunimatana/);
    expect(dual).toMatch(/discharge_fyi:placement:/);
    expect(dual).not.toMatch(/discharge_fyi:rsc:/);
    expect(dual).toMatch(/create or replace function public\.task_close_moved_out_siblings/);
    expect(sibTrg).toMatch(/when \(new\.task_type = 'resident_moved_out' and new\.status = 'approved'/);
    expect(sibTrg).toMatch(/set local lock_timeout = '3s';/);
    expect(dual).toMatch(/set local lock_timeout = '3s';/);
  });
});
