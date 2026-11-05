// Shared guard for every entry point that can hand the model key to the launcher (investigate.mjs logic, reused by run-agent.mjs).
// Pure-ish: facts in, config or a thrown Error out. The key is returned separately and is never placed back into process.env.
import { checkHostedPreconditions } from "./hostedGuards.mjs";

const int = (env, name, lo, hi) => { const v = env[name]; if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name} must be an integer ${lo}-${hi}`); return n; };

/** Safe defaults for ANY direct run that uses a key; the hosted wrappers set tighter explicit values. */
export function resolveLimits(env) {
  return {
    maxRequests: int(env, "AGENT_MAX_REQUESTS", 5, 2000) ?? 150, hardMin: int(env, "AGENT_HARD_DEADLINE_MIN", 5, 120) ?? 30,
    maxOutputTokens: int(env, "AGENT_MAX_OUTPUT_TOKENS", 1000, 64000) ?? 32000, maxTotalMb: int(env, "AGENT_MAX_TOTAL_MB", 1, 200) ?? 64,
  };
}

/**
 * Inside a Codespace the user secret sits in every shell on every branch, so a direct run with a key applies the same trust checks as the
 * hosted wrapper. Outside a Codespace (a developer's own machine) nothing here widens or narrows what the launcher already enforces.
 * @param git function (args[]) => string  (read-only git)
 */
export function guardKeyedRun({ env, key, git, task, limits, confirmSha, ref, stage }) {
  if (!key || env.CODESPACES !== "true") return;
  const pre = checkHostedPreconditions({ env: { ...env, ANTHROPIC_API_KEY: key }, requests: limits.maxRequests, confirmSha, stage,
    git: { branch: git(["rev-parse", "--abbrev-ref", "HEAD"]), head: git(["rev-parse", "HEAD"]), originMain: git(["rev-parse", "origin/main"]), porcelain: git(["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]) }, task });
  if (!pre.ok) throw new Error(`hosted preconditions failed:\n - ${pre.problems.join("\n - ")}`);
  if (env.AGENT_MAX_REQUESTS === undefined || env.AGENT_HARD_DEADLINE_MIN === undefined) throw new Error("in a Codespace the request cap and deadline must be set explicitly (use the hosted wrapper script)");
  if (ref !== "HEAD") throw new Error("in a Codespace the run must use --ref HEAD (verified to be origin/main)");
}
