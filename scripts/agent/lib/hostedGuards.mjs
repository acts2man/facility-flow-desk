// Preconditions for the hosted (GitHub Codespaces) investigation run. Pure: facts in, verdict out. The paid key is only ever used when
// EVERY one of these holds; there is no override flag. See docs/agent/HOSTED_PILOT.md.
export const LIMITS = { maxBudgetUsd: 1.5, maxTaskMinutes: 20, defaultRequests: 120, maxRequests: 300, hardDeadlineMin: 25 };
const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,}$/;

/**
 * @param facts { env, git: { branch, head, originMain, porcelain }, task, requests }
 * @returns { ok, problems: string[] }
 */
export function checkHostedPreconditions({ env, git, task, requests }) {
  const p = [];
  if (env.CODESPACES !== "true" || !env.CODESPACE_NAME) p.push("not running inside a GitHub Codespace (the key exists only there); this wrapper has no local or CI mode");
  if (!KEY_RE.test(env.ANTHROPIC_API_KEY ?? "")) p.push("ANTHROPIC_API_KEY is missing or not shaped like an Anthropic key (add it as a Codespaces user secret for this repository)");
  if (git.branch !== "main") p.push(`the codespace is on branch "${git.branch}", not main: the key may only meet merged, reviewed code`);
  if (!git.head || git.head !== git.originMain) p.push("HEAD is not exactly origin/main (pull main, or the codespace was created from another commit)");
  if (git.porcelain.trim()) p.push("the working tree is not clean (modified or untracked files): the key may only meet reviewed code");
  if (!task || task.type === undefined) p.push("task unreadable");
  else {
    if (!(task.max_budget_usd <= LIMITS.maxBudgetUsd)) p.push(`task budget ${task.max_budget_usd} USD exceeds the hosted pilot limit ${LIMITS.maxBudgetUsd}`);
    if (!(task.timeout_minutes <= LIMITS.maxTaskMinutes)) p.push(`task timeout ${task.timeout_minutes} min exceeds the hosted pilot limit ${LIMITS.maxTaskMinutes}`);
    if (task.require_investigation === false) p.push("unexpected task shape for an investigation run");
  }
  if (!Number.isInteger(requests) || requests < 5 || requests > LIMITS.maxRequests) p.push(`request limit must be an integer 5-${LIMITS.maxRequests}`);
  return { ok: p.length === 0, problems: p };
}

/** The ONLY environment the paid child processes get: no GITHUB_TOKEN, no Codespaces tokens, no cloud or Supabase variables. */
export function childEnv(env, { withKey, requests, deadlineMin }) {
  const keep = ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR", "LANG", "TERM"];
  const out = Object.fromEntries(keep.filter((k) => env[k]).map((k) => [k, env[k]]));
  if (withKey) { out.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY; out.AGENT_MAX_REQUESTS = String(requests); out.AGENT_HARD_DEADLINE_MIN = String(deadlineMin); }
  return out;
}
