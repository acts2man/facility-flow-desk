import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { webcrypto } from "node:crypto";
import {
  AREAS, JOB_STATUSES, STATUS_INFO, STEPS, statusInfo, canCancel, canRetry, canApprovePlan, canApprovePublish, isTrustedPrUrl, formatUsd,
  workerStatus, planReview, verificationReview, generateWorkerToken, sha256Hex,
} from "@/lib/aiDeveloper";
import { AREA_SCOPES } from "../../../scripts/agent/lib/crmTask.mjs";
import { WORKER_TOKEN_RE } from "../../../scripts/agent/lib/crmQueue.mjs";

const ROOT = process.cwd();
const migration = (suffix) => fs.readFileSync(path.join(ROOT, "supabase/migrations", fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith(suffix))), "utf8");
const WORKER_SQL = migration("_ai_developer_worker_integration.sql");
const QUEUE_SQL = migration("_ai_developer_worker_queue.sql");
const quoted = (s) => [...s.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

describe("lists match the database and the worker", () => {
  it("areas = ai_developer_job_area_check = the worker's AREA_SCOPES", () => {
    const sql = quoted(/ai_developer_job_area_check\s+check \(area in \(([^)]*)\)/.exec(QUEUE_SQL)[1]);
    expect(AREAS.map((a) => a.value).sort()).toEqual(sql.sort());
    expect(Object.keys(AREA_SCOPES).sort()).toEqual(sql.sort());
    for (const a of AREAS) expect(AREA_SCOPES[a.value].label).toBe(a.label);
  });
  it("statuses = ai_developer_job_status_check", () => {
    const sql = quoted(/ai_developer_job_status_check check \(status in \(([\s\S]*?)\)\);/.exec(WORKER_SQL)[1]);
    expect([...JOB_STATUSES].sort()).toEqual(sql.sort());
  });
  it("cancellable statuses = ai_developer_cancel()", () => {
    const fn = /function public\.ai_developer_cancel[\s\S]*?status in \(([^)]*)\)/.exec(WORKER_SQL)[1];
    expect(JOB_STATUSES.filter(canCancel).sort()).toEqual(quoted(fn).sort());
  });
  it("retryable statuses = ai_developer_retry()", () => {
    const fn = /function public\.ai_developer_retry[\s\S]*?status in \(([^)]*)\)/.exec(WORKER_SQL)[1];
    expect(JOB_STATUSES.filter((s) => canRetry({ status: s })).sort()).toEqual(quoted(fn).sort());
  });
  it("the pull-request link rule = the database CHECK", () => {
    expect(WORKER_SQL).toContain("draft_pr_url ~ '^https://github\\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$'");
    expect(isTrustedPrUrl("https://github.com/acts2man/facility-flow-desk/pull/42")).toBe(true);
    for (const bad of ["https://github.com/acts2man/facility-flow-desk/pull/42/files", "http://github.com/acts2man/facility-flow-desk/pull/42", "https://github.com/other/facility-flow-desk/pull/42", "javascript:alert(1)", null]) expect(isTrustedPrUrl(bad)).toBe(false);
  });
  it("every status has a label and a valid step", () => {
    for (const s of JOB_STATUSES) { expect(STATUS_INFO[s].label.length).toBeGreaterThan(3); expect(STATUS_INFO[s].step === null || (STATUS_INFO[s].step >= 0 && STATUS_INFO[s].step <= STEPS.length)).toBe(true); }
    expect(statusInfo("weird").label).toBe("weird");
  });
});

describe("owner actions", () => {
  it("approve plan only with a stored task and hash", () => {
    expect(canApprovePlan({ status: "plan_ready", scoped_task: {}, scoped_task_sha256: "a".repeat(64) })).toBe(true);
    expect(canApprovePlan({ status: "plan_ready", scoped_task: {}, scoped_task_sha256: null })).toBe(false);
    expect(canApprovePlan({ status: "blocked", scoped_task: {}, scoped_task_sha256: "a".repeat(64) })).toBe(false);
  });
  it("approve publishing only for a verified tree", () => {
    expect(canApprovePublish({ status: "review_ready", verified_tree_sha: "b".repeat(40) })).toBe(true);
    expect(canApprovePublish({ status: "review_ready", verified_tree_sha: "" })).toBe(false);
    expect(canApprovePublish({ status: "verifying", verified_tree_sha: "b".repeat(40) })).toBe(false);
  });
  it("never retries a job that pushed a branch", () => {
    expect(canRetry({ status: "failed" })).toBe(true);
    expect(canRetry({ status: "failed", pr_branch: "agent/crm-1" })).toBe(false);
    expect(canRetry({ status: "pr_open" })).toBe(false);
  });
});

describe("worker status", () => {
  const now = Date.parse("2026-11-05T20:00:00Z");
  it.each([
    [null, false, "Not connected"],
    [{ state: "idle", last_seen_at: "2026-11-05T19:59:30Z" }, true, "Online"],
    [{ state: "working", last_seen_at: "2026-11-05T19:59:30Z" }, true, "Working"],
    [{ state: "idle", last_seen_at: "2026-11-05T19:50:00Z" }, false, "Offline"],
    [{ state: "stopped", last_seen_at: "2026-11-05T19:59:59Z" }, false, "Offline"],
    [{ state: "paused", last_seen_at: "2026-11-05T19:59:59Z", message: "main changed" }, false, "Paused"],
  ])("%j", (state, online, label) => { const s = workerStatus(state, now); expect(s.online).toBe(online); expect(s.label).toBe(label); });
});

describe("review summaries tolerate missing data", () => {
  it("plan", () => {
    expect(planReview({}).files).toEqual([]);
    const r = planReview({ plan_summary: "x", scoped_task_sha256: "c".repeat(64), scoped_task: { allowed_paths: ["a"], max_budget_usd: 1.5 }, investigation: { affected: [{ path: "p", reason: "r", exists: false }], computed: { protected_hits: [{ path: "q" }] } } });
    expect(r).toMatchObject({ summary: "x", taskHash: "c".repeat(12), allowedPaths: ["a"], budget: 1.5, protectedHits: ["q"] });
    expect(r.files[0]).toEqual({ path: "p", reason: "r", isNew: true });
  });
  it("verification", () => {
    expect(verificationReview({}).files).toEqual([]);
    const v = verificationReview({ verified_tree_sha: "d".repeat(40), verification: { totals: { files: 1, added: 3 }, files: [{ path: "f", status: "added", added: 3 }], checks: [{ step: "verify", ok: true }] } });
    expect(v.totals).toEqual({ files: 1, added: 3, deleted: 0 });
    expect(v.checks).toEqual([{ step: "verify", ok: true }]);
  });
  it("money", () => { expect(formatUsd(1.2345)).toBe("$1.23"); expect(formatUsd(null)).toBe("$0.00"); });
});

describe("worker token", () => {
  it("is 64 base64url characters accepted by the worker and the database", () => {
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
      const t = generateWorkerToken(webcrypto);
      expect(t).toMatch(/^[A-Za-z0-9_-]{64}$/); expect(WORKER_TOKEN_RE.test(t)).toBe(true); seen.add(t);
    }
    expect(seen.size).toBe(50);
    expect(WORKER_SQL).toContain("p_token !~ '^[A-Za-z0-9_-]{43,128}$'");
  });
  it("is hashed with SHA-256 exactly like the database (encode(sha256(convert_to(token,'UTF8')),'hex'))", async () => {
    expect(await sha256Hex("abc", webcrypto)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(WORKER_SQL).toContain("encode(sha256(convert_to(p_token, 'UTF8')), 'hex')");
  });
});

describe("the AI Developer dashboard", () => {
  const page = fs.readFileSync(path.join(ROOT, "src/pages/AIDeveloper.jsx"), "utf8");
  it("uses the current ticket dispatcher and engineering queue", () => {
    expect(page).toContain("<RunEligibleTickets");
    expect(page).toContain("<LiveTicketProgress");
    expect(page).toContain("<EngineeringQueue");
    expect(page).not.toMatch(/ai_developer_job|ai_developer_approve_(plan|publish)|ai_developer_register_worker|ai_developer_register_session/);
    expect(page).not.toMatch(/\.(insert|update|delete)\(/);
  });
  it("opens imported tracker context as an assignment draft", () => {
    expect(page).toContain('setTab("queue")');
    expect(page).toContain("assignmentDraft={assignmentDraft}");
    expect(page).not.toMatch(/ai_developer_create_assignment|\.mutate\(/);
  });
  it("keeps credentials out of the dashboard", () => {
    expect(page).not.toMatch(/service_role|ANTHROPIC|GITHUB_TOKEN|sk-ant-|p_token_sha256|localStorage|sessionStorage/);
  });
  it("blocks impersonation and non-admins", () => {
    expect(page).toMatch(/if \(isImpersonating \|\| actualUser\?\.role !== "admin"\)/);
  });
});
