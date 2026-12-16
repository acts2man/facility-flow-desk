// Pins 20261204018000_birthday_heads_up_overseers.sql.
// The behaviour is proven by `bash scripts/verify-birthday-heads-up-sql.sh` (throwaway Postgres, 39 behaviour checks plus the
// assembled live batch) and in a rolled-back run on live. This file keeps the properties that matter from being edited away:
// separate task type and key, no alert or message path, no change to the existing report, locked grants, an inactive cron job.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const VER = "20261204018000";
const sql = fs.readFileSync(path.join(ROOT, `supabase/migrations/${VER}_birthday_heads_up_overseers.sql`), "utf8");
const rollback = fs.readFileSync(path.join(ROOT, `supabase/rollbacks/${VER}_rollback_birthday_heads_up_overseers.sql`), "utf8");
// Executable text only: header comments and trailing "-- ..." remarks are not code.
const code = sql
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");
const codeLower = code.toLowerCase();

describe("birthday heads-up migration", () => {
  it("is a separate task type with its own key, never the report's", () => {
    expect(code).toContain("'birthday_heads_up'");
    expect(code).toContain("md5('birthday_heads_up:' || v_week::text)::uuid");
    expect(codeLower).not.toContain("'birthday_report'");
    expect(code).not.toContain("birthday_report_sibling");
  });

  it("is made safe to run twice by a unique index on (source_entity_id, assigned_to) for its own type", () => {
    expect(codeLower).toMatch(
      /create unique index if not exists uq_task_birthday_heads_up_once\s+on public\.task \(source_entity_id, assigned_to\)\s+where task_type = 'birthday_heads_up'/,
    );
    expect(codeLower).toContain("on conflict do nothing");
  });

  it("defaults to a dry run and only acts on Mondays", () => {
    expect(code).toMatch(/p_dry_run boolean default true/);
    expect(code).toContain("extract(isodow from v_today) <> 1");
  });

  it("writes only the task table: no alert, event, thread, message or e-mail path", () => {
    const writes = [...codeLower.matchAll(/\b(insert into|update|delete from)\s+(public\.)?([a-z_\.]+)/g)].map((m) => m[3]);
    const allowed = new Set(["task", "public.task"]);
    for (const w of writes) expect(allowed.has(w)).toBe(true);
    for (const forbidden of ["system_alert", "task_event", "communication_thread", "communication_message", "send-alert-task-emails"]) {
      expect(codeLower).not.toContain(forbidden);
    }
  });

  it("keeps resident names out of the title and the done-when line", () => {
    expect(code).toContain("v_title  constant text := 'Birthday heads-up for next week at your homes'");
    expect(code).toMatch(/v_ac\s+constant text := 'You have looked at next week''s birthdays at your homes and planned for them\.'/);
  });

  it("reuses the report's rules and her homes instead of copying them", () => {
    expect(code).toContain("public.weekly_birthday_rows(p_week_start)");
    expect(code).toContain("public.overseer__my_homes()");
    expect(codeLower).not.toContain("birthday_in_week");
    expect(codeLower).not.toContain("bed_lease");
    expect(codeLower).not.toContain("room_and_board");
  });

  it("skips logins excluded from task assignment and leaves out a shared home number", () => {
    expect(code).toContain("coalesce(up.exclude_from_task_assignment, false) as excluded");
    expect(code).toContain("'skipped: excluded from task assignment'");
    expect(code).toContain("and not h.shared_number");
  });

  it("does not redefine, drop or alter anything of the existing report", () => {
    // The migration may CALL weekly_birthday_rows (that is the reuse); it must never create, replace, alter or drop any of them.
    for (const name of [
      "generate_birthday_report_tasks",
      "weekly_birthday_rows",
      "get_weekly_birthdays",
      "can_view_birthday_report",
      "task_close_birthday_report_siblings",
    ]) {
      expect(codeLower).not.toMatch(new RegExp(`(create|alter|drop)\\s+(or replace\\s+)?function\\s+(if exists\\s+)?(public\\.)?${name}\\b`));
    }
    for (const name of ["uq_task_birthday_report_once", "birthday-report-tasks-daily", "generate_birthday_report_tasks"]) {
      expect(codeLower).not.toContain(name);
    }
    expect(codeLower).not.toMatch(/\b(create|alter) (or replace )?trigger\b/);
    expect(codeLower).not.toMatch(/\bapp_config\b/);
  });

  it("contains no destructive or billing words the release gate holds a migration for", () => {
    for (const word of ["drop table", "drop schema", "drop column", "drop type", "drop database", "truncate", "delete from", "alter column"]) {
      expect(codeLower).not.toContain(word);
    }
    for (const billing of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "invoice_line_item", "collection_case", "intercompany_transfer"]) {
      expect(codeLower).not.toContain(billing);
    }
  });

  it("revokes every new function from public, anon and authenticated", () => {
    for (const sig of [
      "birthday_heads_up_homes(uuid)",
      "birthday_heads_up_line(text, text, date, integer)",
      "birthday_heads_up_lines(uuid, date)",
      "generate_birthday_heads_up_tasks(boolean, date)",
    ]) {
      expect(code).toContain(`revoke all on function public.${sig} from public, anon, authenticated;`);
    }
    expect(codeLower).not.toMatch(/grant\s+execute/);
  });

  it("registers its daily job INACTIVE and never switches an existing job back off or on", () => {
    expect(code).toContain("cron.schedule('birthday-heads-up-daily', '22 15 * * *'");
    expect(code).toContain("'select public.generate_birthday_heads_up_tasks(false);'");
    expect(code).toContain("cron.alter_job(v_jobid, active := false)");
    expect(code).toMatch(/if exists \(select 1 from cron\.job where jobname = 'birthday-heads-up-daily'\) then\s+return;/);
  });

  it("puts the borrowed sign-in claim back", () => {
    expect(code).toContain("set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true)");
    expect(code).toContain("set_config('request.jwt.claims', coalesce(v_claims, ''), true)");
  });

  it("has a rollback outside supabase/migrations that removes only its own objects", () => {
    const r = rollback.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
    expect(r).toContain("birthday-heads-up-daily");
    expect(r).toContain("drop index if exists public.uq_task_birthday_heads_up_once");
    expect(r).not.toContain("birthday_report");
    expect(r).not.toMatch(/delete from|truncate/);
  });
});
