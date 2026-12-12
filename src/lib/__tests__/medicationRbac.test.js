// Holds the screen and migration 20261212120200 (medication RBAC, PR C) to one contract.
//
// What this exists to catch: the delete error text names roles by hand in SQL, the role lists live in SQL, and the screen's labels live in permissions.js.
// If a label is renamed (ROLE_LABELS), a role is added to the edit list, or the rollback forgets an object the migration creates, this fails.
// The real behaviour is proved on a throwaway Postgres by scripts/verify-medication-rbac-sql.sh (650 cells + 29 checks); this file pins the TEXT.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { roleDisplayName } from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = "supabase/migrations/20261212120200_medication_rbac_policies.sql";
const ROLLBACK = "supabase/rollbacks/20261212120200_rollback_medication_rbac_policies.sql";
const sql = read(MIGRATION);
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");   // the migration without its comment header
const rollback = read(ROLLBACK);

// The six seats that may edit AND delete (owner decisions 2026-12-02 / 2026-12-03), in the order the error message names them.
const EDIT_ROLES = ["executive_director", "app_manager", "home_director", "compliance_manager", "resident_services_coordinator", "office_manager"];

describe("medication RBAC migration vs the screen's role labels", () => {
  it("the delete error names the six edit roles by the CRM's own labels (roleDisplayName)", () => {
    const m = sql.match(/raise exception '(Only an [^']+)'\s+using errcode = '42501'/);
    expect(m, "the delete gate message was not found").toBeTruthy();
    const labels = EDIT_ROLES.map((r) => roleDisplayName(r));
    expect(m[1]).toBe(
      `Only an ${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]} can delete a medication or an administration log. To stop a medication, set its status to Discontinued.`,
    );
    // the labels the owner sees today (a rename in ROLE_LABELS must be a deliberate change to this migration too)
    expect(labels).toEqual(["Executive Director", "App Manager", "Home Director", "Team Lead", "Resident Services Coordinator", "Office Manager"]);
  });

  it("the edit list in medication_access_level() is exactly those six roles; the view list is home_admin and caregiver", () => {
    const edit = sql.match(/when exists \(select 1 from held where r = any \(array\[([^\]]+)\]/);
    expect(edit).toBeTruthy();
    expect(edit[1].split(",").map((x) => x.trim().replace(/'/g, ""))).toEqual(EDIT_ROLES);
    const view = sql.match(/when exists \(select 1 from held where r = any \(array\['home_admin', 'caregiver'\]\)\) then 'view'/);
    expect(view).toBeTruthy();
  });

  it("the home arms use the PRIMARY role only, exact tokens (no legacy care_home_* anywhere)", () => {
    expect(sql).toMatch(/case public\.medication__primary_role\(\)\s+when 'home_admin' then[\s\S]*when 'caregiver' then/);
    expect(code).not.toMatch(/care_home_(staff|admin|director)/);
  });

  it("the block message and the log rules are in place", () => {
    expect(sql).toContain("This medication has administration logs, so it cannot be deleted. Set its status to Discontinued to stop it.");
    expect(sql).toMatch(/errcode = '23001'/);
    expect(sql).toContain("(m.status = 'active' or m.status is null)");
    // the active rule is on INSERT only; the UPDATE policy keeps the plain same-resident tie
    const upd = sql.slice(sql.indexOf("create policy medication_log_update"), sql.indexOf("drop policy if exists medication_log_delete"));
    expect(upd).not.toContain("m.status");
  });

  it("delete is allowed to the edit level only, in policy and in both triggers; no policy grants delete to anyone else", () => {
    const deletePolicies = [...sql.matchAll(/create policy (\w+) on public\.(\w+) for delete to authenticated\s+using \(([^;]+)\);/g)];
    expect(deletePolicies.map((m) => m[1]).sort()).toEqual(["medication_delete", "medication_log_delete"]);
    for (const m of deletePolicies) expect(m[3].replace(/\s+/g, " ")).toBe("(select public.medication_access_level()) = 'edit'");
    expect(sql).toMatch(/create trigger trg_medication_delete_gate before delete on public\.medication\s+for each statement/);
    expect(sql).toMatch(/create trigger trg_medication_log_delete_gate before delete on public\.medication_log\s+for each statement/);
    expect(sql).toMatch(/create trigger trg_medication_delete_block_logs before delete on public\.medication\s+for each row/);
    // both guards skip service_role and the owner: they act only for authenticated / anon
    expect(sql.match(/current_user in \('authenticated', 'anon'\)/g)?.length).toBe(2);
  });

  it("TRUNCATE / REFERENCES / TRIGGER are revoked from authenticated on both tables; anon has nothing", () => {
    expect(sql).toContain("revoke truncate, references, trigger on public.medication from authenticated;");
    expect(sql).toContain("revoke truncate, references, trigger on public.medication_log from authenticated;");
    expect(sql).toContain("revoke all on public.medication from anon;");
    expect(sql).toContain("revoke all on public.medication_log from anon;");
  });

  it("every SECURITY DEFINER function revokes PUBLIC and anon in the same file (secure by default)", () => {
    const defs = [...sql.matchAll(/create or replace function public\.(\w+)\(([^)]*)\)[\s\S]*?security definer/g)].map((m) => m[1]);
    expect(defs.sort()).toEqual(["medication__primary_role", "medication__resident_home_ok", "medication__resident_left", "medication_access_level", "medication_can_log", "medication_can_manage"]);
    for (const name of defs) {
      expect(sql, `${name} has no revoke from public`).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public`));
      // either "from public, anon, ..." in one statement or a separate revoke from anon
      const anon = new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from (public, anon|anon)`);
      expect(sql, `${name} has no revoke from anon`).toMatch(anon);
    }
    // the three internals are for the policy wrappers only: no client role may execute them
    for (const n of ["medication__primary_role", "medication__resident_home_ok", "medication__resident_left"]) {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${n}\\([^)]*\\) from public, anon, authenticated`));
    }
  });

  it("the screen's home rules are copied exactly: email rows, active-else-latest assignment, terminal statuses", () => {
    expect(sql).toContain("order by start_date desc nulls last limit 1");
    expect(sql).toContain("'discharged', 'voluntary_left', 'evicted', 'deceased', 'archived'");
    expect(sql).toContain("public.user_facility_access u join me on lower(u.user_email) = lower(me.email)");
    expect(code).not.toMatch(/facility_type\s*=\s*'main'|f\.status\s*=\s*'active'/);   // no main-type or active-home filter (owner decision 2026-12-03)
  });

  it("the rollback drops every function, trigger and policy the migration creates, and restores authenticated_all", () => {
    const fns = [...sql.matchAll(/create or replace function public\.(\w+)\(([^)]*)\)/g)].map((m) => m[1]);
    for (const f of new Set(fns)) expect(rollback, `rollback does not drop function ${f}`).toMatch(new RegExp(`drop function if exists public\\.${f}\\(`));
    for (const t of [...sql.matchAll(/create trigger (\w+) /g)].map((m) => m[1])) expect(rollback, `rollback does not drop trigger ${t}`).toContain(`drop trigger if exists ${t} `);
    for (const p of [...sql.matchAll(/create policy (\w+) on /g)].map((m) => m[1])) expect(rollback, `rollback does not drop policy ${p}`).toContain(`drop policy if exists ${p} on`);
    expect(rollback).toContain("create policy authenticated_all on public.medication as permissive for all to authenticated using (true) with check (true);");
    expect(rollback).toContain("create policy authenticated_all on public.medication_log as permissive for all to authenticated using (true) with check (true);");
  });

  it("the migration refuses to run without the overseer portal and never edits its objects", () => {
    expect(sql).toContain("to_regprocedure('public.overseer_can_access_resident(text)') is null");
    expect(code).not.toMatch(/create (or replace )?function public\.overseer/);
    expect(code).not.toMatch(/overseer_home_lock/);
  });
});
