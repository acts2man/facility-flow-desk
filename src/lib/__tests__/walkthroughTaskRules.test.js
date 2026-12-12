import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canCancelTask } from "@/lib/permissions";
import {
  WALKTHROUGH_CANCEL_ROLES, canCancelWalkthroughTask, isWalkthroughItemTask,
} from "@/lib/walkthroughTaskCancel";
import { repairReviewUrl, parseRepairReviewParams, TODAY_TAB_ID } from "@/lib/repairReviewLink";

const root = join(__dirname, "..", "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");
// SQL comments are stripped: the tests pin what the migration DOES, not what its header says it avoids.
const MIG = read("supabase/migrations/20261212190600_walkthrough_task_rules.sql").split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
const CORE = read("supabase/migrations/20261203040000_overseer_portal_core.sql");
const WORKFLOW = read(".github/workflows/verify-migrations.yml");

const FAC = "f0000000-0000-0000-0000-000000000001";
const TASK = "aaaa0000-0000-0000-0000-000000000001";

describe("cancel: leadership only for a task a walkthrough made", () => {
  it("the screen list is exactly the roles public.overseer__is_leadership() accepts", () => {
    const m = CORE.match(/create or replace function public\.overseer__is_leadership\(\)[\s\S]*?in \(([^)]*)\)/);
    const sql = m[1].split(",").map((x) => x.trim().replace(/'/g, "")).sort();
    expect([...WALKTHROUGH_CANCEL_ROLES].sort()).toEqual(sql);
  });
  it("the migration gates the cancel function with overseer__is_leadership() and nothing wider", () => {
    const fn = MIG.match(/create or replace function public\.walkthrough_task_cancel[\s\S]*?end \$\$;/)[0];
    expect(fn).toMatch(/not public\.overseer__is_leadership\(\) then raise exception 'You do not have access to this\.'/);
  });
  it("the task guard refuses a direct cancel, and it is not behind the proof switch", () => {
    const g = MIG.match(/if new\.status is distinct from old\.status and new\.status = 'cancelled' then[\s\S]*?end if;/)[0];
    expect(g).toMatch(/errcode = '42501'/);
    expect(g).not.toMatch(/maintenance_proof__on|maintenance_proof_blocks_direct_status/);
  });
  const t = (extra = {}) => ({ id: TASK, task_type: "walkthrough_item", assigned_to: "u-assignee", assigned_by: "u-overseer", reviewer_id: null, ...extra });
  it.each(["executive_director", "app_manager", "home_director", "compliance_manager"])("%s may cancel a walkthrough task", (role) => {
    expect(canCancelTask(t(), { id: "u-other", email: "o@example.com" }, role)).toBe(true);
  });
  it.each(["home_overseer", "home_admin", "office_manager", "accounting_manager", "resident_services_coordinator", "placement_agent", "caregiver", "it_department", null, undefined])(
    "%s may not cancel a walkthrough task (not even as its creator or its assignee)", (role) => {
      expect(canCancelTask(t(), { id: "u-overseer" }, role)).toBe(false);
      expect(canCancelTask(t(), { id: "u-assignee" }, role)).toBe(false);
    });
  it("any other task is exactly as before: its creator can still cancel it", () => {
    const plain = { id: "x", task_type: "manual_task", assigned_to: "u-assignee", assigned_by: "u-creator", reviewer_id: null };
    expect(canCancelTask(plain, { id: "u-creator" }, "home_admin")).toBe(true);
    expect(canCancelTask(plain, { id: "u-nobody" }, "home_admin")).toBe(false);
  });
  it("the helpers read only the task type and the role", () => {
    expect(isWalkthroughItemTask({ task_type: "walkthrough_item" })).toBe(true);
    expect(isWalkthroughItemTask({ task_type: "walkthrough_makeup" })).toBe(false);
    expect(isWalkthroughItemTask(null)).toBe(false);
    expect(canCancelWalkthroughTask("compliance_manager")).toBe(true);
    expect(canCancelWalkthroughTask("home_overseer")).toBe(false);
  });
});

describe("the repair review link", () => {
  it("is the same text the database builds", () => {
    const sql = MIG.match(/create or replace function public\.repair_review_url[\s\S]*?\$\$;/)[0];
    expect(sql).toContain("'/care-home?facility_id=' || p_facility::text || '&tab=today&repair=' || p_task::text");
    expect(sql).toContain("'/care-home?tab=today&repair=' || p_task::text");
    expect(repairReviewUrl(FAC, TASK)).toBe(`/care-home?facility_id=${FAC}&tab=today&repair=${TASK}`);
    expect(repairReviewUrl(null, TASK)).toBe(`/care-home?tab=today&repair=${TASK}`);
  });
  it("the submitted-repair alert uses it and no longer points at /tasks", () => {
    const sub = MIG.match(/create or replace function public\.maintenance_proof_submit[\s\S]*?end \$\$;/)[0];
    expect(sub).toContain("public.repair_review_url(t.facility_id, p_task_id)");
    expect(sub).not.toMatch(/\/tasks\?/);
    expect(sub).toMatch(/assigned_role, notify_roles[\s\S]*'compliance_manager', array\['compliance_manager'\]/);
    expect(sub).toMatch(/'maintenance_proof_submit', 'none', false\)/);
  });
  it("the care-home page reads it back: Today tab and a well-formed repair id only", () => {
    expect(parseRepairReviewParams(`?facility_id=${FAC}&tab=today&repair=${TASK}`)).toEqual({ tabId: TODAY_TAB_ID, repairId: TASK });
    expect(parseRepairReviewParams("?tab=today&repair=not-an-id")).toEqual({ tabId: TODAY_TAB_ID, repairId: null });
    expect(parseRepairReviewParams("?tab=documents")).toEqual({ tabId: null, repairId: null });
    expect(parseRepairReviewParams("")).toEqual({ tabId: null, repairId: null });
    expect(parseRepairReviewParams(`?repair=${TASK.toUpperCase()}`).repairId).toBe(TASK);
  });
});

describe("escalation: in-app only, switched off", () => {
  it("is OFF twice: the rule is seeded false and the cron job is registered inactive", () => {
    expect(MIG).toMatch(/\('walkthrough_escalation_enabled', 'false'::jsonb,/);
    expect(MIG).toMatch(/cron\.alter_job\(v_jobid, active := false\)/);
  });
  it("writes system_alert rows only: never a task, an event, a message or an outbox row", () => {
    const sweep = MIG.match(/create or replace function public\.walkthrough_task_escalation_sweep[\s\S]*?end \$\$;/)[0];
    expect(sweep).not.toMatch(/insert into public\.(task|task_event|task_comment|communication|overseer_urgent_outbox|timesheet_link_dispatch|email_delivery_event)/i);
    expect(sweep).not.toMatch(/\btask_id\b\s*,/);
    expect(sweep.match(/promotable\)/g).length).toBe(2);
    expect((sweep.match(/, false\)\s*\n\s*on conflict/g) || []).length).toBe(2);
  });
  it("reads its ladder from the same rules the duty engine reads (no role or day typed in)", () => {
    const sweep = MIG.match(/create or replace function public\.walkthrough_task_escalation_sweep[\s\S]*?end \$\$;/)[0];
    expect(sweep).toContain("overseer__duty_late_days('walkthrough')");
    expect(sweep).toContain("'late_alert'");
    expect(sweep).toContain("overseer__duty_gate(public.overseer__duty_gate_key('walkthrough', 'late'))");
    expect(sweep).not.toMatch(/'home_director'|'compliance_manager'/);
  });
  it("is callable by nobody signed in, and never touches the duty engine or the proof switch", () => {
    expect(MIG).toMatch(/revoke all on function public\.walkthrough_task_escalation_sweep\(boolean, date\) from public, anon, authenticated, service_role;/);
    expect(MIG).not.toMatch(/overseer_duty_engine|duty_alerts_enabled/);
    expect(MIG).not.toMatch(/update\s+public\.overseer_portal_settings|maintenance_proof_enabled['"]?\s*,\s*'true'/);
  });
});

describe("review scope", () => {
  it("leadership and the Maintenance group see every home; an overseer only her own", () => {
    const f = MIG.match(/create or replace function public\.maintenance_review_scope_ok[\s\S]*?\$\$;/)[0];
    expect(f).toMatch(/overseer__is_leadership\(\)\s*\n\s*or public\.overseer__is_member\(\)\s*\n\s*or \(public\.overseer__is_overseer\(\) and public\.overseer__home_ok\(p_facility\)\)/);
  });
  it("both lists apply it, and it widens neither list's own gate", () => {
    expect(MIG).toMatch(/where public\.maintenance_review_scope_ok\(t\.facility_id\)\s*\n\s*and \(p_status/);
    expect(MIG).toMatch(/and public\.maintenance_review_scope_ok\(t\.facility_id\)\), '\[\]'::jsonb\)\);/);
    expect(MIG).toMatch(/if not \(public\.overseer__is_leadership\(\) or public\.overseer__is_member\(\)\) then raise exception/);
  });
});

describe("the proof is part of the automatic check", () => {
  it("the workflow runs the #1450 proof, this PR's proof and the mutation check", () => {
    expect(WORKFLOW).toContain("bash scripts/verify-maintenance-proof-sql.sh");
    expect(WORKFLOW).toContain("bash scripts/verify-walkthrough-task-rules-sql.sh");
    expect(WORKFLOW).toContain("bash scripts/mutate-maintenance-proof-sql.sh");
  });
  it("the mutation check breaks #1450's rules too, not only this PR's", () => {
    const m = read("scripts/mutate-maintenance-proof-sql.sh");
    expect((m.match(/"#1450:/g) || []).length).toBeGreaterThanOrEqual(5);
    expect(m).toContain("20261212124700_maintenance_proof_photos.sql");
  });
  it("the four rules that stay switched off are still switched off", () => {
    expect(read("supabase/migrations/20261212124700_maintenance_proof_photos.sql")).toContain("values ('maintenance_proof_enabled', 'false')");
    expect(MIG).not.toMatch(/maintenance_proof_enabled/);
  });
});

describe("hygiene", () => {
  it("no name of a real person in the migration, the rollback or the tests", () => {
    for (const p of ["supabase/migrations/20261212190600_walkthrough_task_rules.sql", "supabase/rollbacks/20261212190600_rollback_walkthrough_task_rules.sql",
      "supabase/tests/walkthrough_task_rules/02_checks.sql", "supabase/tests/walkthrough_task_rules/01_seed_local.sql"]) {
      expect(read(p)).not.toMatch(/Troy\s+Johnson/i);
    }
  });
  it("every new SECURITY DEFINER function is revoked from public and anon in the same file", () => {
    for (const name of ["walkthrough_task_cancel", "walkthrough_task_escalation_sweep", "walkthrough_escalation__on", "maintenance_review_scope_ok", "repair_review_url"]) {
      expect(MIG).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`));
    }
  });
});

describe("the alert-closing job cannot cancel a walkthrough task", () => {
  const fn = MIG.slice(MIG.indexOf("create or replace function public.resolve_alert_tasks()"));
  const body = fn.slice(0, fn.indexOf("$function$;", fn.indexOf("as $function$") + 10));
  it("resolve_alert_tasks skips walkthrough_item as it already skips recurring_task", () => {
    expect(body).toMatch(/t\.task_type is distinct from 'recurring_task'/);
    expect(body).toMatch(/t\.task_type is distinct from 'walkthrough_item'/);
  });
  it("is still the cancel-on-resolved-alert job for everything else (nothing else was changed)", () => {
    expect(body).toMatch(/set status\s+= 'cancelled'/);
    expect(body).toMatch(/a\.resolved_at is not null/);
  });
  it("is not made callable by anyone signed in", () => {
    expect(MIG).toMatch(/revoke all on function public\.resolve_alert_tasks\(\) from public, anon, authenticated;/);
    expect(MIG).not.toMatch(/grant execute on function public\.resolve_alert_tasks/);
  });
  it("the rollback puts the live text back", () => {
    const rb = read("supabase/rollbacks/20261212190600_rollback_walkthrough_task_rules.sql");
    expect(rb).toMatch(/create or replace function public\.resolve_alert_tasks\(\)/);
    expect(rb.slice(rb.indexOf("public.resolve_alert_tasks()"))).not.toMatch(/'walkthrough_item'/);
  });
});
