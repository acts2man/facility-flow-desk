// Pins 20261207051500_overseer_duty_engine.sql.
// The behaviour is proven by `TEST_LOGIN_EMAIL=... bash scripts/verify-overseer-duty-engine-sql.sh` (throwaway Postgres, 200+ checks,
// the live read-only dry-run query compared with the engine row for row, and the assembled live batch run against synthetic data)
// and `scripts/mutate-overseer-duty-engine-sql.sh` (every mutation of the migration must fail that proof). This file keeps the
// properties that matter from being edited away: in-app alerts only, never promotable, nothing hard-coded that lives in
// overseer_rule, no billing table, locked grants, an OFF switch and an INACTIVE job.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const VER = "20261207051500";
const sql = fs.readFileSync(path.join(ROOT, `supabase/migrations/${VER}_overseer_duty_engine.sql`), "utf8");
const rollback = fs.readFileSync(path.join(ROOT, `supabase/rollbacks/${VER}_rollback_overseer_duty_engine.sql`), "utf8");
const code = sql
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");
const codeLower = code.toLowerCase();

const FUNCTIONS = [
  "overseer__duty_enabled()",
  "overseer__duty_rule(text)",
  "overseer__duty_due(text, date)",
  "overseer__duty_late_days(text)",
  "overseer__duty_gate(text)",
  "overseer__duty_gate_key(text, text)",
  "overseer__duty_submitted(text, uuid, date)",
  "overseer__duty_homes(uuid)",
  "overseer_duty_engine(boolean, date)",
];

describe("overseer duty engine migration", () => {
  it("is later than the live ledger maximum recorded when it was written", () => {
    expect(VER > "20261204018000").toBe(true);
  });

  it("seeds ONE switch, OFF, and never overwrites it on a re-run", () => {
    expect(code).toMatch(/insert into public\.overseer_rule \(key, value, note\) values\s*\('duty_alerts_enabled', 'false'::jsonb,/);
    expect(codeLower).toContain("on conflict (key) do nothing");
    expect(code).toContain("r.value in ('true'::jsonb, '\"true\"'::jsonb)");
  });

  it("writes only system_alert (and seeds its own switch row): no task, thread, message, e-mail or billing table", () => {
    const writes = [...codeLower.matchAll(/\b(insert into|update|delete from)\s+(public\.)?([a-z_\.]+)/g)].map((m) => m[3]);
    const allowed = new Set(["overseer_rule", "system_alert", "sa"]);
    for (const w of writes) expect(allowed.has(w)).toBe(true);
    for (const forbidden of [
      "accounting_", "billing_", "invoice", "payment", "payer_alias", "collection_", "intercompany", "check_register", "contractor_payment",
      "public.task", "task_event", "communication_", "send-alert-task-emails", "net.http", "pg_net",
    ]) {
      expect(codeLower).not.toContain(forbidden);
    }
  });

  it("every alert is in its own domain, never promotable, never task-linked", () => {
    expect(code).toContain("'overseer_duty', case when v_lv = 0 then 'info' else 'warning' end");
    expect(code).toMatch(/h\.facility_id::text, false\)\s*on conflict \(context_key\) where resolved_at is null do nothing/);
    expect(code).not.toMatch(/task_id\s*[,)]/);
    expect(code).toContain("'overseer_duty_reminder' when 1 then 'overseer_duty_late_day1' else 'overseer_duty_late_day2'");
  });

  it("a key is deterministic (level, duty, week, home, overseer) and never recreated once it exists, open or resolved", () => {
    expect(code).toContain("v_key := 'overseer_duty:' || v_lname || ':' || v_duty || ':' || v_wk::text || ':' || h.facility_id::text || ':' || o.id::text;");
    expect(code).toContain("if exists (select 1 from public.system_alert sa where sa.context_key = v_key) then");
  });

  it("reads days, roles, labels, scope, late days, start weeks and the hour from overseer_rule - none is typed in", () => {
    for (const key of ["'rhythm.'", "'late_alert'", "'walkthrough_late_start_week'", "'mar_check_first_week'", "'late_flags_start_week'", "late_alert_hour"]) {
      expect(code).toContain(key);
    }
    expect(code).toContain("v_la ->> 'day1_role'");
    expect(code).toContain("v_la ->> 'day2_role'");
    expect(code).toContain("r ->> 'weekday'");
    expect(code).toContain("r ->> 'holiday_shift'");
    // the two late-alert roles are looked up as data, never named in code
    expect(codeLower).not.toContain("compliance_manager");
    expect(codeLower).not.toContain("home_director");
    expect(codeLower).not.toContain("team lead");
  });

  it("reuses the existing date helpers and defines no second copy of a date rule", () => {
    for (const fn of ["recurring_task_shift(", "add_work_days(", "is_work_day(", "overseer__week_start(", "overseer__today()", "overseer__my_homes()"]) {
      expect(code).toContain(fn);
    }
    expect(codeLower).not.toMatch(/create (or replace )?function public\.(is_work_day|add_work_days|next_work_day_on_or_after|prev_work_day_on_or_before|recurring_task_shift|overseer__week_start|overseer__today|overseer__thursday|overseer_late_work_days)\b/);
    expect(code).not.toMatch(/current_date|now\(\)::date|\.toISOString/);
  });

  it("has the start-week mapping the owner chose (2026-12-07)", () => {
    expect(code).toContain("when 'walkthrough' then 'walkthrough_late_start_week'");
    expect(code).toContain("case when p_level = 'reminder' then 'mar_check_first_week' else 'late_flags_start_week' end");
    expect(code).toContain("when 'scorecard'   then 'late_flags_start_week'");
  });

  it("excludes the test login (by hash, no address stored), home 5, practice homes, inactive and excluded overseers", () => {
    expect(code).toContain("c_test_login_md5 constant text    := '445ec7f70855f15de1b5cd70e889e21e'");
    expect(code).toContain("md5(lower(btrim(coalesce(up.email, '')))) <> c_test_login_md5");
    expect(sql).not.toMatch(/aol\.com|@[a-z0-9.-]+\.(com|net|org)/i);
    expect(code).toContain("c_excluded_homes constant text[]  := array['5']");
    expect(code).toContain("x.home_name !~* 'practice'");
    expect(code).toContain("not coalesce(up.exclude_from_task_assignment, false)");
    expect(code).toMatch(/where coalesce\(up\.is_active, false\)\s+and not coalesce\(up\.exclude_from_task_assignment/);
  });

  it("verify is NOT built: it prints a skipped row and creates nothing", () => {
    expect(code).toContain("if v_duty = 'verify' then");
    expect(code).toContain("skipped: verify is not built");
  });

  it("a real run while OFF writes nothing, a dry run is the default", () => {
    expect(code).toMatch(/p_dry_run boolean default true/);
    expect(code).toContain("if not p_dry_run and not v_on then");
    expect(code).toContain("disabled: duty_alerts_enabled is off, nothing written");
  });

  it("revokes PUBLIC, anon, authenticated and service_role on every function", () => {
    for (const f of FUNCTIONS) {
      const re = new RegExp(`revoke all on function public\\.${f.replace(/[()]/g, "\\$&")}\\s+from public, anon, authenticated, service_role;`);
      expect(code).toMatch(re);
    }
    expect((code.match(/\bsecurity definer\b/g) || []).length).toBeGreaterThanOrEqual(8);
    expect(code).not.toMatch(/grant execute/i);
  });

  it("registers the job INACTIVE, hourly, reading the hour from the rule, and never re-registers an existing job", () => {
    expect(code).toContain("cron.schedule('overseer-duty-engine-daily', '0 * * * *'");
    expect(code).toContain("perform cron.alter_job(v_jobid, active := false);");
    expect(code).toContain("if exists (select 1 from cron.job where jobname = 'overseer-duty-engine-daily') then");
    expect(code).toContain("late_alert_hour");
    expect(code).toContain("America/Los_Angeles");
    expect(code).not.toMatch(/active := true/);
  });

  it("only closes its OWN open alerts, by type, domain and writer, and only on a well-formed source id", () => {
    expect(code).toContain("sa.alert_domain = 'overseer_duty'");
    expect(code).toContain("sa.triggered_by_action = 'overseer_duty_engine'");
    expect(code).toContain("sa.alert_type in ('overseer_duty_reminder', 'overseer_duty_late_day1', 'overseer_duty_late_day2')");
    expect(code).toContain("sa.source_entity_id ~ '^(walkthrough|mar_check|scorecard)");
  });

  it("borrows a sign-in claim for overseer__my_homes() and puts the caller's claim back", () => {
    expect(code).toContain("perform set_config('request.jwt.claim.sub', p_user::text, true);");
    expect(code).toContain("perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);");
    expect(code).toContain("perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);");
  });
});

describe("overseer duty engine rollback", () => {
  it("removes exactly what the migration added", () => {
    expect(rollback).toContain("cron.unschedule('overseer-duty-engine-daily')");
    for (const f of FUNCTIONS) {
      const sig = f.replace(/^overseer/, "public.overseer");
      expect(rollback).toContain(`drop function if exists ${sig};`);
    }
    expect(rollback).toContain("delete from public.overseer_rule where key = 'duty_alerts_enabled';");
    expect(rollback.toLowerCase()).not.toMatch(/drop table|truncate/);
    expect(rollback).not.toMatch(/delete from public\.system_alert/);
  });
});

describe("overseer duty engine proof files", () => {
  it("exist, and the e-mail address of the test login is never stored in any of them", () => {
    const files = [
      "scripts/verify-overseer-duty-engine-sql.sh",
      "scripts/mutate-overseer-duty-engine-sql.sh",
      "supabase/tests/overseer_duty_engine/00_local_fixture.sql",
      "supabase/tests/overseer_duty_engine/01_local_seed.sql",
      "supabase/tests/overseer_duty_engine/03_local_behaviour.sql",
      "supabase/tests/overseer_duty_engine/10_live_before.sql",
      "supabase/tests/overseer_duty_engine/11_live_checks.sql",
      "supabase/tests/overseer_duty_engine/12_live_leftover_check.sql",
      "supabase/tests/overseer_duty_engine/20_live_dry_run_port.sql",
      "supabase/tests/overseer_duty_engine/assemble_live.sh",
      "docs/OVERSEER_DUTY_ENGINE.md",
    ];
    for (const f of files) {
      const t = fs.readFileSync(path.join(ROOT, f), "utf8");
      expect(t, f).not.toMatch(/aol\.com/i);
    }
  });

  it("the live batch ends in RAISE EXCEPTION so it can only ever roll back", () => {
    const checks = fs.readFileSync(path.join(ROOT, "supabase/tests/overseer_duty_engine/11_live_checks.sql"), "utf8");
    expect(checks).toContain("raise exception E'RESULT:");
    const before = fs.readFileSync(path.join(ROOT, "supabase/tests/overseer_duty_engine/10_live_before.sql"), "utf8");
    expect(/\bcommit\b/i.test(before.replace(/--.*$/gm, ""))).toBe(false);
    expect(/\bcommit\b/i.test(checks.replace(/--.*$/gm, ""))).toBe(false);
  });

  it("the live dry run is a single SELECT: no insert, update, delete, DDL or set_config", () => {
    const port = fs.readFileSync(path.join(ROOT, "supabase/tests/overseer_duty_engine/20_live_dry_run_port.sql"), "utf8").split("\n").map((l) => l.replace(/--.*$/, "")).join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/'(?:[^']|'')*'/g, "''").toLowerCase();
    expect(port).not.toMatch(/\b(insert|update|delete|create|drop|alter|truncate|grant|revoke|set_config|perform)\b/);
    expect(port.trim().startsWith("with")).toBe(true);
  });
});
