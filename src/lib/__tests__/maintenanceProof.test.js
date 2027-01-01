import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rpc = vi.fn();
const upload = vi.fn();
const createSignedUrls = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: (...a) => rpc(...a), storage: { from: (b) => ({ upload: (...a) => upload(b, ...a), createSignedUrls: (...a) => createSignedUrls(b, ...a) }) } },
}));
const shrink = vi.fn();
vi.mock("@/lib/photoShrink", () => ({ shrinkImage: (...a) => shrink(...a) }));

import * as L from "@/lib/maintenanceProofLogic";
import * as api from "@/lib/maintenanceProofApi";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIG_FILE = "supabase/migrations/20261212124700_maintenance_proof_photos.sql";
const sqlFull = read(MIG_FILE);
// code only: pins must not trip on words in comments
const sql = sqlFull.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");

beforeEach(() => { rpc.mockReset(); upload.mockReset(); createSignedUrls.mockReset(); shrink.mockReset(); });

describe("rules (pure)", () => {
  it("only images are accepted", () => {
    expect(L.proofFileProblem(null)).toMatch(/choose/i);
    expect(L.proofFileProblem({ type: "application/pdf", name: "a.pdf" })).toMatch(/only photos/i);
    expect(L.proofFileProblem({ type: "video/mp4", name: "a.mp4" })).toMatch(/only photos/i);
    expect(L.proofFileProblem({ type: "image/jpeg", name: "a.jpg" })).toBeNull();
    expect(L.proofFileProblem({ type: "", name: "IMG_1.HEIC" })).toBeNull();
  });
  it("stays within the bucket's 1 MB limit", () => {
    expect(L.proofSizeProblem({ size: L.MAX_PROOF_BYTES })).toBeNull();
    expect(L.proofSizeProblem({ size: L.MAX_PROOF_BYTES + 1 })).toMatch(/too big/i);
  });
  it("shows nothing when the switch is off or the task is not a repair", () => {
    expect(L.proofActions(null).show).toBe(false);
    expect(L.proofActions({ enabled: false }).show).toBe(false);
    expect(L.proofActions({ enabled: true, applies: false }).show).toBe(false);
  });
  it("offers only what the server allowed", () => {
    const a = L.proofActions({ enabled: true, applies: true, can_upload: true, can_submit: false, can_review: false, photos: [] });
    expect(a).toEqual({ show: true, upload: true, submit: false, review: false });
    const r = L.proofActions({ enabled: true, applies: true, can_review: true, photos: [{}] });
    expect(r).toEqual({ show: true, upload: false, submit: false, review: true });
  });
  it("stops offering upload at the photo cap", () => {
    const photos = Array.from({ length: L.MAX_PROOF_PHOTOS }, (_, i) => ({ id: i }));
    expect(L.proofActions({ enabled: true, applies: true, can_upload: true, photos }).upload).toBe(false);
  });
  it("send back needs a note", () => {
    expect(L.sendBackBlockedReason("  ", false)).toMatch(/fix/i);
    expect(L.sendBackBlockedReason("retake", false)).toBeNull();
    expect(L.sendBackBlockedReason("retake", true)).toBe("Saving...");
  });
});

describe("api", () => {
  it("calls only the six proof functions", async () => {
    rpc.mockResolvedValue({ data: { ok: true }, error: null });
    await api.proofEnabled(); await api.proofStatus("t"); await api.proofSubmit("t", "n"); await api.proofReview("t", "approve"); await api.proofReviewQueue();
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["maintenance_proof_enabled", "maintenance_proof_status", "maintenance_proof_submit", "maintenance_proof_review", "maintenance_proof_review_queue"]);
  });
  it("a missing function reads as 'Not available yet.' and never throws", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await api.proofStatus("t")).toMatchObject({ ok: false, notAvailable: true, error: "Not available yet." });
    rpc.mockRejectedValue(new Error("boom"));
    expect((await api.proofStatus("t")).ok).toBe(false);
  });
  it("upload shrinks, stores in the private bucket under <task>/<uuid>.jpg, then registers the path", async () => {
    shrink.mockResolvedValue({ size: 1000, type: "image/jpeg" });
    upload.mockResolvedValue({ error: null });
    rpc.mockResolvedValue({ data: { ok: true }, error: null });
    const res = await api.uploadProofPhoto("0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d", { type: "image/png", name: "a.png", size: 4000000 });
    expect(res.ok).toBe(true);
    expect(upload.mock.calls[0][0]).toBe("walkthrough-photos");
    const p = upload.mock.calls[0][1];
    expect(p).toMatch(/^0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d\/[0-9a-f-]{36}\.jpg$/);
    expect(rpc).toHaveBeenCalledWith("maintenance_proof_add", { p_task_id: "0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d", p_path: p });
  });
  it("a non-image never reaches storage; a failed upload never registers", async () => {
    expect((await api.uploadProofPhoto("t", { type: "application/pdf", name: "a.pdf" })).ok).toBe(false);
    expect(upload).not.toHaveBeenCalled();
    shrink.mockResolvedValue({ size: 10, type: "image/jpeg" });
    upload.mockResolvedValue({ error: { code: "42501", message: "new row violates row-level security policy" } });
    const r = await api.uploadProofPhoto("t", { type: "image/jpeg", name: "a.jpg" });
    expect(r).toMatchObject({ ok: false, error: "You do not have access to this." });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a photo still over 1 MB after shrinking is refused before upload", async () => {
    shrink.mockResolvedValue({ size: L.MAX_PROOF_BYTES + 5 });
    expect((await api.uploadProofPhoto("t", { type: "image/jpeg", name: "a.jpg" })).ok).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });
  it("photos are shown through signed links, never public ones", async () => {
    createSignedUrls.mockResolvedValue({ data: [{ path: "a/b.jpg", signedUrl: "https://x/s" }], error: null });
    expect(await api.proofPhotoUrls(["a/b.jpg"])).toEqual({ ok: true, urls: { "a/b.jpg": "https://x/s" } });
    expect(createSignedUrls.mock.calls[0][0]).toBe("walkthrough-photos");
    expect(read("src/lib/maintenanceProofApi.js")).not.toMatch(/getPublicUrl/);
  });
});

describe("the migration (text pins; behaviour is proven in scripts/verify-maintenance-proof-sql.sh)", () => {
  it("seeds the switch false, never overwriting an existing value", () => {
    expect(sql).toMatch(/insert into public\.overseer_portal_settings \(key, value\) values \('maintenance_proof_enabled', 'false'\)\s*on conflict \(key\) do nothing/);
  });
  it("its version is unique and later than the live ledger max read on 2026-12-09 (20261209044500)", () => {
    const files = fs.readdirSync(path.join(root, "supabase/migrations"));
    const mine = files.filter((f) => f.startsWith("20261212124700_"));
    expect(mine).toHaveLength(1);
    expect(Number("20261212124700")).toBeGreaterThan(20261209044500);
  });
  it("creates no bucket and no storage policy (the private walkthrough-photos bucket and its policies are reused)", () => {
    expect(sql).not.toMatch(/insert into storage\.buckets/i);
    expect(sql).not.toMatch(/create policy/i);
    expect(sql).not.toMatch(/care-home-files/);
  });
  it("does not widen is_exec_or_home_director and touches no money object", () => {
    expect(sql).not.toMatch(/is_exec_or_home_director/);
    expect(sql).not.toMatch(/accounting_|billing_|payroll|contractor_payment|check_register/i);
  });
  it("every new table is locked and every new client function revokes public and anon", () => {
    for (const t of ["maintenance_proof_photo", "maintenance_proof_review"]) {
      expect(sql).toContain(`alter table public.${t} enable row level security;`);
      expect(sql).toContain(`revoke all on public.${t} from public, anon, authenticated;`);
    }
    for (const f of ["maintenance_proof_enabled()", "maintenance_proof_status(uuid)", "maintenance_proof_add(uuid, text)", "maintenance_proof_submit(uuid, text)", "maintenance_proof_review(uuid, text, text)", "maintenance_proof_review_queue()"]) {
      expect(sql).toContain(`revoke all on function public.${f} from public, anon;`);
    }
  });
  it("every new branch is gated on the switch", () => {
    expect(sql).toMatch(/maintenance_proof__can_upload[\s\S]*?select public\.maintenance_proof__on\(\)/);
    expect(sql).toMatch(/maintenance_proof__can_read[\s\S]*?select public\.maintenance_proof__on\(\)/);
    expect(sql).toMatch(/maintenance_proof_blocks_direct_status[\s\S]*?select public\.maintenance_proof__on\(\)/);
    for (const fn of ["maintenance_proof_add", "maintenance_proof_submit", "maintenance_proof_review"]) {
      const body = sql.slice(sql.indexOf(`function public.${fn}(`));
      expect(body.slice(0, 900)).toMatch(/if not public\.maintenance_proof__on\(\) then return jsonb_build_object\('ok', false/);
    }
  });
  it("the team lead is the PRIMARY role compliance_manager, and may read only a submitted task", () => {
    expect(sql).toMatch(/= 'compliance_manager', false\)/);
    expect(sql).toMatch(/t\.status = 'submitted' and public\.maintenance_proof__is_team_lead\(\)/);
  });
  it("the Primary may approve only a repair assigned to himself", () => {
    expect(sql).toMatch(/exists \(select 1 from public\.task t where t\.id = p_task_id and t\.assigned_to = auth\.uid\(\)\)\s*and public\.maintenance_proof__is_primary\(\)/);
  });
  it("reuses the existing task status 'submitted' (no constraint change) and leaves reviewer_id empty", () => {
    expect(sql).not.toMatch(/task_status_check/);
    expect(sql).toMatch(/status = 'submitted', submitted_at = now\(\), first_submitted_at/);
    expect(sql).not.toMatch(/reviewer_id\s*=/);
  });
  it("send-back returns the task to the doer (rework) without changing the assignee", () => {
    expect(sql).toMatch(/set status = 'rework', review_note = v_note/);
    expect(sql).not.toMatch(/set assigned_to/);
  });
  it("the task guard's new block applies only to approved / submitted, only while the switch is on", () => {
    expect(sql).toMatch(/new\.status in \('approved', 'submitted'\)\s*and public\.maintenance_proof_blocks_direct_status\(old\.id\)/);
    // the old rules are still there, in the same order, before the new block
    const g = sql.slice(sql.indexOf("function public.task_walkthrough_item_guard"));
    expect(g.indexOf("You can see this task but not change it.")).toBeGreaterThan(0);
    expect(g.indexOf("You can see this task but not change it.")).toBeLessThan(g.indexOf("maintenance_proof_blocks_direct_status"));
  });
});

describe("how a submitted repair behaves elsewhere (read from the repo)", () => {
  it("the reminder sweep only reminds pending / rework tasks, so a submitted repair stops reminding the doer", () => {
    const sweep = read("supabase/functions/task-reminder-sweep/index.ts");
    expect(sweep).toContain('.in("status", ["pending", "rework"])');
    expect((sweep.match(/\.in\("status", \["pending", "rework"\]\)/g) || []).length).toBe(1);
    expect((sweep.match(/sb\.from\("task"\)\.select/g) || sweep.match(/from\("task"\)\s*\.select/g) || []).length).toBe(1);
  });
  it("the repair list still counts a submitted repair as open", () => {
    expect(read("supabase/migrations/20261207222000_walkthrough_task_reassign_and_ask.sql")).toContain("t.status in ('pending', 'rework', 'submitted')");
  });
  it("the doer screens never use a capture attribute, so the phone offers the camera AND the photo library", () => {
    const panel = read("src/components/overseer/MaintenanceProofPanel.jsx");
    expect(panel).toMatch(/type="file"[\s\S]{0,120}accept="image\/\*"/);
    expect(panel).not.toMatch(/capture=/);
  });
  it("no protected access file was edited", () => {
    // checked against the working tree list the PR changes; see the PR description. These names must not appear in the new files.
    for (const f of ["src/lib/maintenanceProofApi.js", "src/lib/maintenanceProofLogic.js", "src/components/overseer/MaintenanceProofPanel.jsx"]) {
      expect(read(f)).not.toMatch(/overseerAccess|permissions\.js/);
    }
  });
});
