import { describe, it, expect } from "vitest";
import fs from "node:fs";

const sql = fs.readFileSync("supabase/migrations/20261227060000_email_inbox_row_access.sql", "utf8");
const rollback = fs.readFileSync("supabase/rollbacks/20261227060000_rollback_email_inbox_row_access.sql", "utf8");
const panel = fs.readFileSync("src/components/communications/GHLContactPanel.jsx", "utf8");

describe("email inbox row access (Q41)", () => {
  it("replaces authenticated_all with one policy per command on the three tables", () => {
    for (const t of ["thread", "message", "attachment"]) {
      expect(sql).toContain(`drop policy if exists authenticated_all on public.communication_${t}`);
      for (const c of ["select", "insert", "update", "delete"]) {
        expect(sql).toContain(`create policy comm_${t}_${c} on public.communication_${t} for ${c} to authenticated`);
      }
    }
  });
  it("mirrors the screen rules: supervisor, internal participants, personal assignee, team departments, workforce", () => {
    expect(sql).toContain("email_recipient_access()");
    expect(sql).toContain("p_source_channel = 'internal'");
    expect(sql).toContain("participant_ids");
    expect(sql).toContain("p_department_key = 'workforce'");
    expect(sql).toContain("(p_scope -> 'depts') ? p_department_key");
  });
  it("keeps the role gate and does not touch communication_contact", () => {
    expect(sql).toContain("public.can_file_incident_report()");
    expect(sql).not.toMatch(/on public\.communication_contact/);
  });
  it("definer functions set pg_temp last and revoke public/anon", () => {
    for (const f of ["email_my_scope()", "email_thread_id_visible(text, jsonb)", "email_message_id_visible(text, jsonb)", "communication_thread_reassign(uuid, text)"]) {
      expect(sql).toContain(`revoke all on function public.${f} from public, anon`);
    }
    expect(sql.match(/security definer set search_path = public, pg_temp/g).length).toBeGreaterThanOrEqual(4);
  });
  it("stamps created_by so creates that read back still work", () => {
    expect(sql).toContain("comm_thread_stamp_created_by");
    expect(sql).toContain("p_created_by = p_scope ->> 'uid'");
  });
  it("the reassign screen calls the database function, not a direct update", () => {
    expect(panel).toContain('supabase.rpc("communication_thread_reassign"');
    expect(panel).not.toMatch(/CommunicationThread\.update\(thread\.id, \{\s*assigned_to/);
  });
  it("rollback restores the single gate policy and drops the new objects", () => {
    expect(rollback).toContain("create policy authenticated_all");
    expect(rollback).toContain("drop function if exists public.communication_thread_reassign");
  });
});
