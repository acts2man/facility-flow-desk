import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { managerRoleFor, SNOOZE_APPROVAL_ALWAYS_ROLES } from "@/lib/snoozeLadder";
import { NOTE_RPC_ERROR_TEXT } from "@/lib/noteRpcResult";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../../supabase/migrations/20261216010000_note_snooze_manager_approval.sql"), "utf8");

function sqlManagerMap() {
  const body = MIGRATION.split("create or replace function public.note_snooze_manager_role")[1].split("$function$;")[0];
  const map = {};
  for (const m of body.matchAll(/when '([a-z_]+)' then '([a-z_]+)'/g)) map[m[1]] = m[2];
  const fallback = /else '([a-z_]+)'/.exec(body)[1];
  return { map, fallback };
}

describe("snooze approval: SQL and screen agree on who approves", () => {
  const { map, fallback } = sqlManagerMap();
  it("every role in the SQL map routes the same in managerRoleFor", () => {
    expect(Object.keys(map).length).toBeGreaterThan(5);
    for (const [role, mgr] of Object.entries(map)) expect(managerRoleFor(role)).toBe(mgr);
  });
  it("the fallback is the same", () => {
    expect(managerRoleFor("placement_agent")).toBe(fallback);
    expect(managerRoleFor(null)).toBe(fallback);
  });
  it("the executive tier always decides, in both", () => {
    for (const r of SNOOZE_APPROVAL_ALWAYS_ROLES) expect(MIGRATION).toContain(`'${r}'`);
    expect(MIGRATION).toMatch(/'executive_director', 'app_manager',\s*public\.note_snooze_manager_role/);
  });
});

describe("snooze approval: migration safety properties", () => {
  it("every snooze past the fourth needs an approval, which covers one snooze", () => {
    expect(MIGRATION).toContain("if r.snooze_count >= 4 and coalesce(r.manager_approval_granted,false) = false then");
    expect(MIGRATION).toContain("manager_approval_granted = case when r.snooze_count >= 4 then false else manager_approval_granted end");
    expect(MIGRATION).not.toContain("'max_snoozes'");
  });
  it("the requester can never decide their own request", () => {
    expect(MIGRATION).toContain("if public.note_snooze_requester(fu.id) is not distinct from v_uid then return false; end if;");
  });
  it("deciding requires the approver check, an open follow-up and a waiting request", () => {
    expect(MIGRATION).toContain("if not public.note_snooze_can_decide(fu.id) then return jsonb_build_object('error','not_authorized'); end if;");
    expect(MIGRATION).toContain("where id = p_follow_up_id and status = 'open' and approval_requested is true;");
  });
  it("every new function pins search_path with pg_temp last and keeps anon out", () => {
    const defs = [...MIGRATION.matchAll(/create or replace function public\.(\w+)\(/g)].map((m) => m[1]);
    expect(defs.length).toBe(9);
    for (const name of defs) {
      const block = MIGRATION.split(`create or replace function public.${name}(`)[1].split("$function$")[0];
      expect(block, name).toContain("set search_path = public, pg_temp");
      expect(MIGRATION, name).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`));
    }
  });
  it("helpers have no client grant", () => {
    for (const h of ["note_snooze_manager_role", "note_user_primary_role", "note_snooze_approver_roles",
      "note_snooze_requester", "note_snooze_can_decide"]) {
      expect(MIGRATION).not.toMatch(new RegExp(`grant execute on function public\\.${h}\\(`));
    }
  });
  it("every error code the new functions return has screen text", () => {
    const codes = new Set([...MIGRATION.matchAll(/'error','([a-z_]+)'/g)].map((m) => m[1]));
    for (const c of codes) expect(NOTE_RPC_ERROR_TEXT[c], c).toBeTruthy();
  });
});
