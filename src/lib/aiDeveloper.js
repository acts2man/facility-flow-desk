// Pure helpers for the AI Developer page (/ai-developer). No data access here: the page calls Supabase, this module decides what to show.
//
// The worker (scripts/agent/crm-worker.mjs) and the database (migration *_ai_developer_worker_integration.sql) own every state change.
// The browser can only: create a job, approve a plan by its task hash, approve publishing by its verified tree, cancel, retry, and
// connect/disconnect the worker. aiDeveloper.test.js checks the lists below against the SQL and the worker's area map.

/** CRM areas a job may change. Mirrors ai_developer_job_area_check and AREA_SCOPES in scripts/agent/lib/crmTask.mjs. */
export const AREAS = [
  { value: "dashboard_ui", label: "Dashboard" },
  { value: "resident_ui", label: "Residents" },
  { value: "facility_ui", label: "Facilities" },
  { value: "task_ui", label: "Tasks" },
  { value: "reports_ui", label: "Reports" },
];

/** Every job status (mirrors ai_developer_job_status_check). `step` = index into STEPS of the step in progress or waiting. */
export const STATUS_INFO = {
  queued: { label: "Waiting for worker", tone: "neutral", step: 0 },
  investigating: { label: "Investigating", tone: "active", step: 0 },
  plan_ready: { label: "Plan ready for your review", tone: "attention", step: 1 },
  approved: { label: "Approved, waiting for worker", tone: "neutral", step: 2 },
  implementing: { label: "Building & testing", tone: "active", step: 2 },
  verifying: { label: "Independent verification", tone: "active", step: 3 },
  review_ready: { label: "Verified, ready for your review", tone: "attention", step: 4 },
  publish_approved: { label: "Publishing approved, waiting for worker", tone: "neutral", step: 4 },
  publishing: { label: "Opening draft pull request", tone: "active", step: 4 },
  pr_open: { label: "Draft pull request open", tone: "success", step: 5 },
  blocked: { label: "Needs a person (protected or out of scope)", tone: "warning", step: 1 },
  failed: { label: "Failed", tone: "error", step: null },
  cancelled: { label: "Cancelled", tone: "neutral", step: null },
};
export const JOB_STATUSES = Object.keys(STATUS_INFO);

export const STEPS = [
  { key: "investigate", label: "Investigate", detail: "A read-only sandbox maps the code and proposes a scoped plan." },
  { key: "approve", label: "Approve plan", detail: "You review the files, tests and plan, then approve it." },
  { key: "implement", label: "Build & test", detail: "A credential-isolated sandbox writes the code and its tests." },
  { key: "verify", label: "Verify", detail: "Fresh no-network containers re-check policy, tests and build." },
  { key: "publish", label: "Draft PR", detail: "You approve the verified change; a DRAFT pull request opens." },
];

export const statusInfo = (status) => STATUS_INFO[status] ?? { label: String(status ?? "unknown"), tone: "neutral", step: null };

const ACTIVE = new Set(["investigating", "implementing", "verifying", "publishing"]);
export const isActive = (status) => ACTIVE.has(status);
/** Mirrors ai_developer_cancel(): publishing and finished jobs cannot be cancelled. */
export const canCancel = (status) => ["queued", "investigating", "plan_ready", "approved", "implementing", "verifying", "review_ready", "publish_approved", "blocked"].includes(status);
/** Mirrors ai_developer_retry(): failed / blocked / cancelled, and never once a branch was pushed. */
export const canRetry = (job) => ["failed", "blocked", "cancelled"].includes(job?.status) && !job?.pr_branch && !job?.draft_pr_url;

const SHA64 = /^[0-9a-f]{64}$/, SHA40 = /^[0-9a-f]{40}$/;
/** The owner can approve a plan only when the worker has stored a task and its hash (the hash is what gets approved). */
export const canApprovePlan = (job) => job?.status === "plan_ready" && SHA64.test(job?.scoped_task_sha256 ?? "") && !!job?.scoped_task;
export const canApprovePublish = (job) => job?.status === "review_ready" && SHA40.test(job?.verified_tree_sha ?? "");

/** A link is shown only for a pull request in this repository (mirrors the database CHECK). */
export const isTrustedPrUrl = (url) => typeof url === "string" && /^https:\/\/github\.com\/acts2man\/facility-flow-desk\/pull\/[0-9]{1,7}$/.test(url);

export const formatUsd = (n) => `$${(Number(n) || 0).toFixed(2)}`;
export const shortSha = (s) => (typeof s === "string" ? s.slice(0, 12) : "");

/** Worker online = heartbeat in the last 2 minutes and not stopped/paused. Polling interval is 30 s, the lease poll 45 s. */
export function workerStatus(state, nowMs = Date.now()) {
  if (!state) return { online: false, label: "Not connected", tone: "neutral", detail: "No worker has reported in yet." };
  const ageS = Math.max(0, Math.round((nowMs - new Date(state.last_seen_at).getTime()) / 1000));
  const fresh = Number.isFinite(ageS) && ageS <= 120;
  if (state.state === "paused") return { online: false, label: "Paused", tone: "warning", detail: state.message || "The worker paused." };
  if (state.state === "stopped" || !fresh) return { online: false, label: "Offline", tone: "neutral", detail: state.message && state.state === "stopped" ? state.message : "Start the worker in its Codespace to process assignments." };
  return { online: true, label: state.state === "working" ? "Working" : "Online", tone: "success", detail: state.message || "Waiting for assignments." };
}

/** Summary rows for the plan review, from the host-validated investigation report stored by the worker. */
export function planReview(job) {
  const inv = job?.investigation && typeof job.investigation === "object" ? job.investigation : {};
  const task = job?.scoped_task && typeof job.scoped_task === "object" ? job.scoped_task : {};
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    summary: String(inv.summary ?? job?.plan_summary ?? ""),
    probableCause: String(inv.probable_cause ?? ""),
    files: list(inv.affected).map((a) => ({ path: String(a.path), reason: String(a.reason ?? ""), isNew: a.exists === false })),
    tests: list(inv.new_tests_needed).map((t) => ({ path: String(t.path), description: String(t.description ?? "") })),
    plan: list(inv.plan).map(String),
    risks: list(inv.risks).map(String),
    database: list(inv.db_dependencies).map((d) => `${d.kind} ${d.name}`),
    permissions: list(inv.permissions).map((p) => String(p.gate)),
    protectedHits: list(inv.computed?.protected_hits).map((h) => String(h.path)),
    allowedPaths: list(task.allowed_paths).map(String),
    budget: Number(task.max_budget_usd) || null,
    taskHash: shortSha(job?.scoped_task_sha256),
  };
}

/** Summary rows for the verified-change review. */
export function verificationReview(job) {
  const v = job?.verification && typeof job.verification === "object" ? job.verification : {};
  const list = (x) => (Array.isArray(x) ? x : []);
  return {
    files: list(v.files).map((f) => ({ path: String(f.path), status: String(f.status ?? ""), added: Number(f.added) || 0, deleted: Number(f.deleted) || 0 })),
    checks: list(v.checks).map((c) => ({ step: String(c.step), ok: c.ok === true })),
    totals: { files: Number(v.totals?.files) || 0, added: Number(v.totals?.added) || 0, deleted: Number(v.totals?.deleted) || 0 },
    tree: shortSha(job?.verified_tree_sha), branch: String(v.branch ?? ""), base: shortSha(v.source_sha),
  };
}

// ---- worker token (generated in the browser; only its SHA-256 goes to the database) ----
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** 48 random bytes -> 64 base64url characters (matches WORKER_TOKEN_RE and the SQL check). */
export function generateWorkerToken(cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(48); cryptoImpl.getRandomValues(bytes);
  return b64url(bytes);
}
export async function sha256Hex(text, cryptoImpl = globalThis.crypto) {
  const d = await cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
