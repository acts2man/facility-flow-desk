import { describe, it, expect, vi, beforeEach } from "vitest";

const rpc = vi.fn();
const upload = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: (...a) => rpc(...a), storage: { from: () => ({ upload: (...a) => upload(...a) }) } },
}));

import * as api from "@/lib/overseerMaintenanceApi";
import * as L from "@/lib/overseerMaintenanceLogic";

beforeEach(() => { rpc.mockReset(); upload.mockReset(); });

describe("logic", () => {
  it("only members act", () => {
    expect(L.canActOnRepairs({ is_maintenance_member: true })).toBe(true);
    expect(L.canActOnRepairs({ is_leadership: true })).toBe(false);
    expect(L.canActOnRepairs(null)).toBe(false);
  });
  it("close button follows the photo setting", () => {
    const base = { note: "Fixed it", busy: false };
    expect(L.closeEnabled({ ...base, setting: "optional", hasPhoto: false })).toBe(true);
    expect(L.closeEnabled({ ...base, setting: "required", hasPhoto: false })).toBe(false);
    expect(L.closeEnabled({ ...base, setting: "required", hasPhoto: true })).toBe(true);
    expect(L.closeEnabled({ ...base, setting: "weird", hasPhoto: false })).toBe(true);
    expect(L.closeEnabled({ note: "  ", setting: "optional", hasPhoto: true })).toBe(false);
    expect(L.closeEnabled({ ...base, setting: "optional", hasPhoto: true, busy: true })).toBe(false);
    expect(L.closeBlockedReason({ ...base, setting: "required", hasPhoto: false })).toMatch(/photo/i);
    expect(L.photoLabel("optional")).toBe("Photo of the finished fix (optional)");
  });
  it("on-it chip", () => {
    expect(L.onItChip({ on_it_at: null })).toEqual({ tone: "warn", label: "Not acknowledged yet" });
    const c = L.onItChip({ on_it_at: "x" }, () => "9:00 AM");
    expect(c.label).toBe("On it since 9:00 AM");
  });
  it("primary guards", () => {
    const ms = [{ user_id: "a", is_primary: true, active: true }, { user_id: "b", is_primary: false, active: true },
      { user_id: "c", is_primary: false, active: false }];
    expect(L.removeGuard(ms, "a").ok).toBe(false);
    expect(L.removeGuard(ms, "b").ok).toBe(true);
    expect(L.removeGuard(ms, "zz").ok).toBe(false);
    expect(L.removeGuard([ms[0]], "a").ok).toBe(false);
    expect(L.setPrimaryGuard(ms, "a").ok).toBe(false);
    expect(L.setPrimaryGuard(ms, "c").ok).toBe(false);
    expect(L.setPrimaryGuard(ms, "b").ok).toBe(true);
  });
  it("sorts members and repairs, filters picker", () => {
    expect(L.sortMembers([{ user_id: "b", name: "B" }, { user_id: "a", name: "A", is_primary: true }])[0].user_id).toBe("a");
    expect(L.sortRepairs([{ task_id: 1, due_date: "2026-12-01" }, { task_id: 2, urgent: true, due_date: "2026-12-09" }])[0].task_id).toBe(2);
    const users = [{ id: "1", email: "x@y.z", first_name: "Pat", last_name: "Lee" }, { id: "2", email: "m@y.z", first_name: "Sam" },
      { id: "3", email: "off@y.z", is_active: false }];
    expect(L.pickerCandidates(users, [{ user_id: "2" }], "").map((u) => u.id)).toEqual(["1"]);
    expect(L.pickerCandidates(users, [], "sam").map((u) => u.id)).toEqual(["2"]);
  });
});

describe("api", () => {
  it("passes contract argument names", async () => {
    rpc.mockResolvedValue({ data: { ok: true }, error: null });
    await api.closeRepair("t1", "done", "t1/p.jpg");
    expect(rpc).toHaveBeenCalledWith("maintenance_close", { p_task_id: "t1", p_note: "done", p_photo_path: "t1/p.jpg" });
    await api.listRepairs();
    expect(rpc).toHaveBeenCalledWith("maintenance_repair_list", { p_status: "open" });
    await api.setPrimary("u");
    expect(rpc).toHaveBeenCalledWith("maintenance_member_set_primary", { p_user_id: "u" });
  });
  it("missing rpc -> Not available yet, never throws", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await api.listMembers()).toEqual({ ok: false, error: "Not available yet.", notAvailable: true });
    rpc.mockRejectedValue(new Error("boom"));
    expect((await api.listMembers()).ok).toBe(false);
  });
  it("normalises refusals and permission errors", async () => {
    rpc.mockResolvedValue({ data: { ok: false, error: "Photo needed." }, error: null });
    expect(await api.closeRepair("t", "n")).toEqual({ ok: false, error: "Photo needed." });
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "x" } });
    expect((await api.markOnIt("t")).error).toBe("You do not have access to this.");
  });
  it("uploads closing photo under <task>/<uuid>.jpg and rejects big files", async () => {
    upload.mockResolvedValue({ error: null });
    const r = await api.uploadClosingPhoto("t1", { size: 1000, type: "image/jpeg" });
    expect(r.ok).toBe(true);
    expect(r.path).toMatch(/^t1\/.+\.jpg$/);
    expect((await api.uploadClosingPhoto("t1", { size: 2 * 1024 * 1024 })).ok).toBe(false);
    expect((await api.uploadClosingPhoto("t1", null)).ok).toBe(false);
  });
});
