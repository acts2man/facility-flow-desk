import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const MIG_PATH = "supabase/migrations/20261212115000_notes_insert_stamp.sql";
const MIG = read(MIG_PATH);
const SQL = MIG.replace(/^\s*--.*$/gm, ""); // code only

function body(name) {
  const re = new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$function\\$;`, "i");
  const m = SQL.match(re);
  if (!m) throw new Error(`function ${name} not found in migration`);
  return m[0];
}

describe("notes insert stamp: the direct-insert test", () => {
  for (const fn of ["resident_note_stamp_insert", "note_follow_up_stamp_insert"]) {
    it(`${fn}: SECURITY INVOKER trigger function that passes through anything but a direct signed-in insert`, () => {
      const b = body(fn);
      expect(b).not.toMatch(/security definer/i); // a definer function would hide current_user = 'authenticated'
      expect(b).toMatch(/returns trigger/i);
      expect(b).toMatch(/current_user is distinct from 'authenticated'/);
      expect(b).toMatch(/auth\.uid\(\) is null/);
      expect(b).toMatch(/get diagnostics v_ctx = pg_context/);
      expect(b).toMatch(/position\(E'\\n' in btrim\(v_ctx, E'\\n'\)\) > 0/);
    });
  }
  it("uses the REAL login, never effective_actor_uuid", () => {
    expect(SQL).not.toMatch(/effective_actor_uuid/);
    expect(body("resident_note_stamp_insert")).toMatch(/new\.author_user_id := auth\.uid\(\)/);
    expect(body("note_follow_up_stamp_insert")).toMatch(/new\.assigned_by_user_id := auth\.uid\(\)/);
  });
});

describe("notes insert stamp: resident_note", () => {
  const b = () => body("resident_note_stamp_insert");
  it("stamps the role through the bridge and resets every server-owned column", () => {
    expect(b()).toMatch(/new\.author_role := public\.note_insert_author_role\(new\.note_type\)/);
    for (const col of ["deleted_at", "edited_at", "edited_by_user_id", "source_task_id"]) {
      expect(b()).toMatch(new RegExp(`new\\.${col} := null`));
    }
    expect(b()).toMatch(/new\.edit_history := '\[\]'::jsonb/);
    expect(b()).toMatch(/new\.thread := '\[\]'::jsonb/);
    expect(b()).toMatch(/new\.created_at := now\(\)/);
    expect(b()).toMatch(/new\.updated_at := now\(\)/);
  });
  it("keeps pinned, body, attachments and llc_id as sent", () => {
    for (const col of ["pinned", "body", "attachments", "llc_id", "note_type", "resident_id"]) {
      expect(b()).not.toMatch(new RegExp(`new\\.${col} :=`));
    }
  });
});

describe("notes insert stamp: the role bridge", () => {
  const b = () => body("note_insert_author_role");
  it("is a definer that returns the caller's own role or raises 42501", () => {
    expect(b()).toMatch(/security definer/i);
    expect(b()).toMatch(/set search_path = public, pg_temp/i);
    expect(b()).toMatch(/public\.note_actor_role\(\)/);
    expect(b()).toMatch(/public\.note_type_allowed\(v_role, p_note_type\)/);
    expect(b()).toMatch(/errcode = '42501'/);
  });
  it("is executable by signed-in logins only; the internal helpers stay closed", () => {
    expect(SQL).toContain("revoke all on function public.note_insert_author_role(text) from public, anon;");
    expect(SQL).toContain("grant execute on function public.note_insert_author_role(text) to authenticated;");
    expect(SQL).toMatch(/revoke all on function public\.resident_note_stamp_insert\(\) from public, anon, authenticated;/);
    expect(SQL).toMatch(/revoke all on function public\.note_follow_up_stamp_insert\(\) from public, anon, authenticated;/);
    expect(SQL).not.toMatch(/grant execute on function public\.note_actor_role/);
    expect(SQL).not.toMatch(/grant execute on function public\.note_type_allowed/);
  });
});

describe("notes insert stamp: note_follow_up", () => {
  const b = () => body("note_follow_up_stamp_insert");
  it("forces the lifecycle columns", () => {
    expect(b()).toMatch(/new\.status := 'open'/);
    for (const col of ["completed_at", "completed_by", "deleted_at", "cancelled_reason"]) {
      expect(b()).toMatch(new RegExp(`new\\.${col} := null`));
    }
    expect(b()).toMatch(/new\.snooze_count := 0/);
    expect(b()).toMatch(/new\.snooze_history := '\[\]'::jsonb/);
    for (const col of ["manager_approval_granted", "approval_requested", "escalation_notified"]) {
      expect(b()).toMatch(new RegExp(`new\\.${col} := false`));
    }
  });
  it("requires a visible note for the same resident and an active assignee", () => {
    expect(b()).toMatch(/new\.note_id is null/);
    expect(b()).toMatch(/from public\.resident_note n where n\.id = new\.note_id/);
    expect(b()).toMatch(/new\.resident_id is distinct from v_note_resident/);
    expect(b()).toMatch(/user_profile up where up\.id = new\.assigned_to_user_id and coalesce\(up\.is_active, true\)/);
  });
  it("does not require assigned_to = caller and does not enforce llc_id", () => {
    expect(b()).not.toMatch(/assigned_to_user_id\s*(is distinct from|<>|!=|=)\s*auth\.uid\(\)/);
    expect(b()).not.toMatch(/llc_id/);
  });
});

describe("notes insert stamp: scope", () => {
  it("creates exactly two triggers, BEFORE INSERT, on resident_note and note_follow_up", () => {
    const triggers = SQL.match(/create or replace trigger \w+/gi) || [];
    expect(triggers).toHaveLength(2);
    expect(SQL).toMatch(/trg_resident_note_stamp_insert\s+before insert on public\.resident_note\s+for each row/i);
    expect(SQL).toMatch(/trg_note_follow_up_stamp_insert\s+before insert on public\.note_follow_up\s+for each row/i);
  });
  it("leaves care_note, policies, grants on the tables, UPDATE and DELETE alone", () => {
    expect(SQL).not.toMatch(/care_note/);
    expect(SQL).not.toMatch(/create policy|drop policy|alter policy/i);
    expect(SQL).not.toMatch(/on (table )?public\.(resident_note|note_follow_up|care_note)\s+(to|from)/i);
    expect(SQL).not.toMatch(/\bdrop\b/i);
    expect(SQL).not.toMatch(/\b(update|delete from)\s+public\./i);
  });
  it("ends with the schema reload", () => {
    expect(SQL.trim().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
  it("has a rollback file that removes what it adds", () => {
    const r = read("supabase/rollbacks/20261212115000_rollback_notes_insert_stamp.sql");
    expect(r).toMatch(/drop trigger if exists trg_resident_note_stamp_insert/i);
    expect(r).toMatch(/drop trigger if exists trg_note_follow_up_stamp_insert/i);
    for (const fn of ["note_insert_author_role", "resident_note_stamp_insert", "note_follow_up_stamp_insert"]) {
      expect(r).toMatch(new RegExp(`drop function if exists public\\.${fn}`, "i"));
    }
  });
});
