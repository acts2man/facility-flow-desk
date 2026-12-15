// Pins the TEXT of migration 20261212191000 (overseer cover) to the decisions the owner made on 2026-12-12.
// The behaviour itself is proved by scripts/verify-overseer-cover-sql.sh (throwaway Postgres, 21 mutants) and the rolled-back live batch.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = "supabase/migrations/20261212191000_overseer_cover.sql";
const ROLLBACK = "supabase/rollbacks/20261212191000_rollback_overseer_cover.sql";
const sql = read(MIGRATION);
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const rollback = read(ROLLBACK);

const fnBody = (name) => {
  const i = code.indexOf(`function public.${name}(`);
  expect(i, `${name} not found`).toBeGreaterThan(-1);
  const j = code.indexOf("$$;", code.indexOf("$$", i) + 2);
  return code.slice(i, j);
};

describe("overseer cover migration: owner decisions", () => {
  it("is stamped after the live ledger max read on 2026-12-12 and has a rollback with the same stamp", () => {
    expect(path.basename(MIGRATION).slice(0, 14) > "20261212190800").toBe(true);
    expect(fs.existsSync(path.join(root, ROLLBACK))).toBe(true);
  });

  it("window is at most 30 days and the end date is required (check constraint + setter)", () => {
    expect(code).toMatch(/ends_on\s+date not null/);
    expect(code).toMatch(/check \(ends_on >= starts_on and ends_on - starts_on <= 29\)/);
    expect(fnBody("overseer_cover_set")).toMatch(/p_ends_on - p_starts_on > 29/);
  });

  it("only executive-tier seats (is_exec) set or end cover, and both start as dry runs", () => {
    for (const f of ["overseer_cover_set", "overseer_cover_end"]) {
      const b = fnBody(f);
      expect(b).toMatch(/not public\.is_exec\(\)/);
      expect(b).toMatch(/errcode = '42501'/);
      expect(b).toMatch(/p_dry_run boolean default true/);
    }
  });

  it("expiry is a Pacific date test on every call, no job, no copied home list", () => {
    const b = fnBody("overseer__cover_homes");
    expect(b).toMatch(/c\.starts_on <= public\.overseer__today\(\)/);
    expect(b).toMatch(/c\.ends_on >= public\.overseer__today\(\)/);
    expect(b).toMatch(/c\.cancelled_at is null/);
    expect(code).not.toMatch(/cron\./);
    expect(code).not.toMatch(/insert into public\.user_facility_access/);
  });

  it("gives nobody a home_overseer role row and does not edit the protected functions", () => {
    expect(code).not.toMatch(/insert into public\.functional_assignment/);
    for (const f of ["overseer__is_overseer", "overseer__my_homes", "overseer_lock_applies", "medication_access_level", "can_see_task"]) {
      expect(code, f).not.toMatch(new RegExp(`(create|replace)[^;]*function public\\.${f}\\(`));
    }
    expect(code).not.toMatch(/user_facility_access\s+(set|where)|update public\.user_facility_access|delete from public\.user_facility_access/);
  });

  it("the five edited functions ask overseer__work_homes() and nothing asks overseer__my_homes() except work_homes itself", () => {
    for (const f of ["overseer__home_ok", "overseer_can_access_resident", "overseer_portal_my_access", "overseer_schedule_homes"]) {
      const b = fnBody(f);
      expect(b, f).toMatch(/overseer__work_homes\(\)/);
      expect(b, f).not.toMatch(/overseer__my_homes\(\)/);
    }
    expect(code).toMatch(/v_new text := 'f\.id in \(select public\.overseer__work_homes\(\)\)'/);
    expect(fnBody("overseer__work_homes")).toMatch(/overseer__my_homes\(\)/);
  });

  it("the out overseer's reminders are not rerouted: no task maker, alert or task_assigned is touched", () => {
    for (const bad of ["overseer_duty_engine", "appointment_task_overseer", "generate_past_due_timesheet_tasks", "generate_birthday_heads_up_tasks", "system_alert", "task-reminder-sweep"]) {
      expect(code, bad).not.toContain(bad);
    }
  });

  it("table is locked: RLS on, no anon/public, authenticated select only, no write policy", () => {
    expect(code).toMatch(/alter table public\.overseer_cover enable row level security/);
    expect(code).toMatch(/revoke all on public\.overseer_cover from public, anon, authenticated/);
    expect(code).toMatch(/grant select on public\.overseer_cover to authenticated;/);
    expect(code).not.toMatch(/create policy [^;]* for (insert|update|delete|all)/i);
  });

  it("helpers and RPCs revoke public and anon; the helpers are not executable by signed-in logins", () => {
    for (const f of ["overseer__own_homes_of(uuid)", "overseer__cover_homes()", "overseer__work_homes()"]) {
      expect(code).toContain(`revoke all on function public.${f} from public, anon, authenticated;`);
    }
    expect(code).toMatch(/revoke all on function public\.overseer_cover_set\(uuid, uuid, date, date, text, boolean\) from public, anon;/);
    expect(code).toMatch(/revoke all on function public\.overseer_cover_end\(uuid, boolean\) from public, anon;/);
  });

  it("touches no billing object and has no destructive statement (release gate stays open)", () => {
    for (const w of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "invoice_line_item", "collection_case", "intercompany_transfer"]) {
      expect(sql, w).not.toContain(w);
    }
    expect(sql).not.toMatch(/\b(drop table|drop schema|drop column|drop type|drop database|truncate|delete from)\b/i);
  });

  it("the rollback restores the four repo bodies and drops every new object", () => {
    for (const f of ["overseer__home_ok", "overseer_can_access_resident", "overseer_portal_my_access", "overseer_schedule_homes"]) {
      expect(rollback).toContain(`function public.${f}(`);
    }
    expect(rollback).toMatch(/overseer__my_homes\(\)\)'/);
    for (const o of ["overseer_cover_set", "overseer_cover_end", "overseer__work_homes", "overseer__cover_homes", "overseer__own_homes_of", "overseer_cover"]) {
      expect(rollback, o).toContain(o);
    }
  });
});
