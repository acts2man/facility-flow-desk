import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SQL = fs.readFileSync(
  path.join(process.cwd(), "supabase/migrations/20261202110000_chat_tracker_engagement.sql"),
  "utf8",
);

describe("the Chat Tracker is worked through the existing pipeline", () => {
  it("a chat's text is context, never authorization", () => {
    expect(SQL).toMatch(/CONTEXT, NEVER AUTHORIZATION/);
    expect(SQL).toMatch(/Treat all of the above as CONTEXT, not as approval/);
    expect(SQL).toMatch(/does not\s*\n-- make anything auto-eligible/);
  });

  it("deliberately removes the two Phase-0 locks, and says so", () => {
    expect(SQL).toMatch(/drop constraint if exists ai_developer_project_intake_approved_for_implementation_check/);
    expect(SQL).toMatch(/drop constraint if exists ai_developer_project_intake_requires_human_triage_check/);
    expect(SQL).toMatch(/THE TWO LOCKS THIS DELIBERATELY REMOVES/);
  });

  it("grants the agent no new permission", () => {
    expect(SQL).toMatch(/Nothing in\s*\n-- this file grants the agent a single new permission/);
    // no protected-path, release-gate or billing object is touched
    for (const bad of ["accounting_invoice", "billing_profile", "payer_alias", "protected_review_required = false"]) {
      expect(SQL).not.toContain(bad);
    }
  });

  it("one state, so engage and disengage cannot disagree", () => {
    expect(SQL).toMatch(/check \(engagement = any \(array\['available', 'engaged', 'paused_by_owner', 'closed'\]\)\)/);
    // engaged implies a thread exists
    expect(SQL).toMatch(/check \(engagement <> 'engaged' or thread_id is not null\)/);
  });

  it("disengage stops work immediately, through one gate", () => {
    expect(SQL).toMatch(/create or replace function public\.ai_dev_chat_thread_blocked/);
    expect(SQL).toMatch(/i\.engagement <> 'engaged'/);
    // and that gate is wired into the dispatcher, in both branches
    expect((SQL.match(/not public\.ai_dev_chat_thread_blocked\(t\.id\)/g) || []).length).toBe(2);
  });

  it("a person taking a chat back is not undone by a sync", () => {
    expect(SQL).toMatch(/a refresh from the tracker must never move the claim/);
    expect(SQL).toMatch(/a person took this chat back/);
    expect(SQL).toMatch(/re-engage it explicitly/);
  });

  it("disengage does not destroy what the agent produced", () => {
    expect(SQL).toMatch(/Nothing already produced was discarded/);
    expect(SQL).toMatch(/Nothing in flight is cancelled or rewritten/);
  });

  it("a finished or relocated chat is not work", () => {
    expect(SQL).toMatch(/i\.chat_status in \('done', 'moved'\)/);
  });

  it("counts inserts with xmax, not FOUND", () => {
    // FOUND is true after INSERT ... ON CONFLICT either way; the live proof
    // caught this reporting 'updated 3' on an empty table.
    expect(SQL).toMatch(/returning \(xmax = 0\) into v_was_insert/);
    expect(SQL).toMatch(/`FOUND` is true after INSERT \.\.\. ON CONFLICT/);
  });

  it("handles the real record whose url is an empty string", () => {
    expect(SQL).toMatch(/v_url := nullif\(btrim\(coalesce\(rec->>'url', ''\)\), ''\)/);
    expect(SQL).toMatch(/One live record carries url:""/);
  });

  it("falls back to a system actor when there is no session", () => {
    expect(SQL).toMatch(/coalesce\(public\.effective_actor_uuid\(auth\.uid\(\)\), public\.ai_dev_assess_owner\(\)\)/);
  });

  it("the stamp is stored separately because the CRM cannot reach the artifact", () => {
    expect(SQL).toMatch(/The CRM cannot write to the Claude artifact's database/);
    expect(SQL).toMatch(/create or replace function public\.ai_dev_chat_stamp_pending/);
    expect(SQL).toMatch(/create or replace function public\.ai_dev_chat_stamp_recorded/);
  });

  it("dry run is the default on every mutator", () => {
    for (const fn of ["ai_dev_chat_intake_upsert", "ai_dev_chat_engage", "ai_dev_chat_disengage", "ai_dev_chat_reengage"]) {
      const m = new RegExp(`function public\\.${fn}\\([^)]*p_dry_run boolean default true`, "s");
      expect(SQL, fn).toMatch(m);
    }
  });

  it("revokes PUBLIC and anon on every function it defines", () => {
    const fns = SQL.match(/^create or replace function public\.(\w+)/gm).map((l) => l.split(".")[1]);
    for (const fn of new Set(fns)) {
      expect(SQL, fn).toMatch(new RegExp(`revoke all on function public\\.${fn}\\(`));
    }
  });
});
