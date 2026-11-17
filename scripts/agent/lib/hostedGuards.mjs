import { trustedPath } from "./trust.mjs";
import { emptyDockerConfig } from "./dockerConfig.mjs";
// Preconditions for the hosted (GitHub Codespaces) investigation run. Pure: facts in, verdict out. The paid key is only ever used when
// EVERY one of these holds; there is no override flag. See docs/agent/HOSTED_PILOT.md.
export const LIMITS = { maxBudgetUsd: 1.5, maxTaskMinutes: 20, defaultRequests: 120, maxRequests: 300, hardDeadlineMin: 25, maxOutputTokens: 32000, maxTotalMb: 40, gatewayLifetimeMaxS: 1800 };
const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,}$/;

/**
 * The checks that need nothing but the environment and the task (no git, no docker): Codespace marker, key shape, task limits, the SHAPE of
 * --confirm-sha, request cap. Run FIRST, so a bad invocation is refused before any binary is looked up.
 * @returns { ok, problems: string[] }
 */
export function checkHostedStatic({ env, task, requests, confirmSha, stage = "investigate" }) {
  const p = [];
  if (env.CODESPACES !== "true" || !env.CODESPACE_NAME) p.push("not running inside a GitHub Codespace (the key exists only there); this wrapper has no local or CI mode");
  if (!KEY_RE.test(env.ANTHROPIC_API_KEY ?? "")) p.push("ANTHROPIC_API_KEY is missing or not shaped like an Anthropic key (add it as a Codespaces user secret for this repository)");
  if (!task || task.type === undefined) p.push("task unreadable");
  else {
    if (!(task.max_budget_usd <= LIMITS.maxBudgetUsd)) p.push(`task budget ${task.max_budget_usd} USD exceeds the hosted pilot limit ${LIMITS.maxBudgetUsd}`);
    if (!(task.timeout_minutes <= LIMITS.maxTaskMinutes)) p.push(`task timeout ${task.timeout_minutes} min exceeds the hosted pilot limit ${LIMITS.maxTaskMinutes}`);
    if (task.require_investigation === false) p.push(stage === "implement" ? "hosted implementation needs a task with require_investigation (an investigation of this commit must exist)" : "unexpected task shape for an investigation run");
    if (stage === "implement" && task.type !== "feature" && task.type !== "bugfix") p.push("unsupported task type for hosted implementation");
  }
  // Human confirmation: the owner copies the first 12 characters of the latest commit on main from GitHub (the merged PR), so running
  // a different commit needs a deliberate act. Not an override: it must equal HEAD, which must equal origin/main.
  if (!/^[0-9a-f]{12}$/.test(confirmSha ?? "")) p.push("--confirm-sha <first 12 characters of the commit you reviewed on GitHub> is missing or does not match HEAD");
  if (!Number.isInteger(requests) || requests < 5 || requests > LIMITS.maxRequests) p.push(`request limit must be an integer 5-${LIMITS.maxRequests}`);
  return { ok: p.length === 0, problems: p };
}

/** The checks that need git facts: branch main, HEAD == origin/main, clean tree, and HEAD equals what the owner confirmed. */
export function checkHostedGit({ git, confirmSha }) {
  const p = [];
  if (git.branch !== "main") p.push(`the codespace is on branch "${git.branch}", not main: the key may only meet merged, reviewed code`);
  if (!git.head || git.head !== git.originMain) p.push("HEAD is not exactly origin/main (pull main, or the codespace was created from another commit)");
  if (git.porcelain.trim()) p.push("the working tree is not clean (modified or untracked files): the key may only meet reviewed code");
  if (/^[0-9a-f]{12}$/.test(confirmSha ?? "") && !git.head?.startsWith(confirmSha)) p.push("--confirm-sha <first 12 characters of the commit you reviewed on GitHub> is missing or does not match HEAD");
  return { ok: p.length === 0, problems: p };
}

/**
 * Everything at once (the hosted wrappers, which have already resolved trusted binaries).
 * @param facts { env, git: { branch, head, originMain, porcelain }, task, requests, confirmSha, stage: "investigate" | "implement" }
 * @returns { ok, problems: string[] }
 */
export function checkHostedPreconditions({ env, git, task, requests, confirmSha, stage = "investigate" }) {
  const s = checkHostedStatic({ env, task, requests, confirmSha, stage }), g = checkHostedGit({ git, confirmSha });
  const problems = [...new Set([...s.problems, ...g.problems])];
  return { ok: problems.length === 0, problems };
}

/** The ONLY environment the paid child processes get: no GITHUB_TOKEN, no Codespaces tokens, no cloud or Supabase variables. */
export function childEnv(env, { withKey, requests, deadlineMin }) {
  const keep = ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "XDG_RUNTIME_DIR", "LANG", "TERM"];
  const out = Object.fromEntries(keep.filter((k) => env[k]).map((k) => [k, env[k]]));
  out.DOCKER_CONFIG = emptyDockerConfig();   // a fresh empty docker config: ~/.docker/cli-plugins and credential helpers must not run
  out.PATH = trustedPath();   // never the inherited PATH: a shim in ~/.local/bin, node_modules/.bin or the checkout cannot stand in for docker/git/node
  if (withKey) { out.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY; out.AGENT_MAX_REQUESTS = String(requests); out.AGENT_HARD_DEADLINE_MIN = String(deadlineMin); out.AGENT_MAX_OUTPUT_TOKENS = String(LIMITS.maxOutputTokens); out.AGENT_MAX_TOTAL_MB = String(LIMITS.maxTotalMb); }
  return out;
}

/** Remove terminal escape sequences and other control characters from text that came (even indirectly) from a model before printing it. */
export function stripTerminal(s) {
  return String(s ?? "")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")        // OSC (titles, hyperlinks, clipboard)
    .replace(/\u001b[P^_X][\s\S]*?(?:\u001b\\|$)/g, "")                    // DCS / PM / APC / SOS strings
    .replace(/\u001b\[[0-?]*[ -\/]*[@-~]/g, "")                             // CSI (colours, cursor movement, erase)
    .replace(/\u001b[@-Z\\-_]/g, "")                                          // other two-character escapes
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "");   // remaining C0/C1/bidi controls (\n and \t kept)
}

/** The run directory must be inside the launcher's own area under the temp root used by the child (which has no TMPDIR). */
export function runDirAllowed(runDir, tmpRoot = "/tmp") {
  const norm = (p) => String(p).replace(/\/+$/, "");
  const base = `${norm(tmpRoot)}/care-hub-agent/`;
  const resolved = String(runDir).replace(/\/\.\//g, "/");
  return resolved.startsWith(base) && !resolved.includes("..") && resolved.length > base.length;
}
