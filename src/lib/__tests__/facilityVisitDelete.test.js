import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";

const state = { rpc: null, removed: null, rmError: null };
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: vi.fn(async (name, args) => { state.rpcCall = { name, args }; return { data: state.rpc, error: null }; }),
    storage: { from: () => ({ remove: vi.fn(async (paths) => { state.removed = paths; return { data: state.rmError ? null : paths.map(p => ({ name: p })), error: state.rmError }; }) }) },
  },
}));
const { deleteVisit, sortVisitsByDate } = await import("@/lib/facilityVisitsApi");

describe("deleteVisit", () => {
  beforeEach(() => { state.removed = null; state.rmError = null; });
  it("calls facility_visit_delete and then removes the returned files", async () => {
    state.rpc = { ok: true, tasks_cancelled: 3, documents_removed: 1, storage_paths: ["f/licensing_visit/a.pdf"] };
    const r = await deleteVisit("v1");
    expect(state.rpcCall).toEqual({ name: "facility_visit_delete", args: { p_visit: "v1" } });
    expect(state.removed).toEqual(["f/licensing_visit/a.pdf"]);
    expect(r.files_left).toBe(0);
  });
  it("a refusal removes no file", async () => {
    state.rpc = { ok: false, error: "This visit has a civil penalty that accounting is paying or has paid, so it cannot be deleted." };
    const r = await deleteVisit("v1");
    expect(r.ok).toBe(false);
    expect(state.removed).toBeNull();
  });
  it("a storage failure is reported, not hidden", async () => {
    state.rpc = { ok: true, storage_paths: ["a", "b"] };
    state.rmError = { message: "nope" };
    const r = await deleteVisit("v1");
    expect(r.ok).toBe(true);
    expect(r.files_left).toBe(2);
  });
});

describe("sortVisitsByDate", () => {
  it("newest visit date first, then the newer entry", () => {
    const out = sortVisitsByDate([
      { id: "a", visit_date: "2025-01-01", created_at: "2026-01-01" },
      { id: "b", visit_date: "2025-06-01", created_at: "2026-01-01" },
      { id: "c", visit_date: "2025-06-01", created_at: "2026-02-01" },
    ]);
    expect(out.map(v => v.id)).toEqual(["c", "b", "a"]);
  });
});

describe("facility_visit_delete migration", () => {
  const sql = fs.readFileSync("supabase/migrations/20261230161700_facility_visit_delete.sql", "utf8");
  it("is gated, revoked from anon and refuses a penalty being paid", () => {
    expect(sql).toMatch(/is_facility_licensing_access\(\)/);
    expect(sql).toMatch(/overseer_lock_applies\(\)/);
    expect(sql).toMatch(/revoke all on function public\.facility_visit_delete\(uuid\) from public, anon/i);
    expect(sql).toMatch(/ready_to_pay/);
    expect(sql).toMatch(/search_path = public, pg_temp/);
  });
  it("the one-off test-visit cleanup is pinned to that exact visit and refuses if anything is attached", () => {
    const d = fs.readFileSync("supabase/migrations/20261230161800_delete_test_visit_home27.sql", "utf8");
    expect(d).toContain("c62f33f0-64e3-4e91-b91f-0a325f6de86f");
    expect(d).toMatch(/task_id is not null/i);
  });
});
