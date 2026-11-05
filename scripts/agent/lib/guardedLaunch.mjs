// Shared guard for every entry point that can hand the model key to the launcher (investigate.mjs and run-agent.mjs).
// The key is never placed back into process.env by anything here.
import { spawnSync } from "node:child_process";
import { checkHostedStatic, checkHostedGit } from "./hostedGuards.mjs";
import { preflightTrust, gitEnv } from "./trust.mjs";
import { safeEnv } from "../../../infra/agent/lib/safeEnv.mjs";

const int = (env, name, lo, hi) => { const v = env[name]; if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name} must be an integer ${lo}-${hi}`); return n; };

/** Safe defaults for ANY direct run that uses a key; the hosted wrappers set tighter explicit values. */
export function resolveLimits(env) {
  return {
    maxRequests: int(env, "AGENT_MAX_REQUESTS", 5, 2000) ?? 150, hardMin: int(env, "AGENT_HARD_DEADLINE_MIN", 5, 120) ?? 30,
    maxOutputTokens: int(env, "AGENT_MAX_OUTPUT_TOKENS", 1000, 64000) ?? 32000, maxTotalMb: int(env, "AGENT_MAX_TOTAL_MB", 1, 200) ?? 64,
  };
}

/** Read-only git for the guard: hardened environment, and a failing git is never "clean" or "equal". */
export const defaultGit = (repoRoot) => (a) => { const r = spawnSync("git", a, { cwd: repoRoot, encoding: "utf8", env: gitEnv(safeEnv()) }); return r.status === 0 ? r.stdout.trim() : "GIT-FAILED"; };

/**
 * Inside a Codespace the user secret sits in every shell on every branch, so a direct run with a key applies the same trust checks as the
 * hosted wrapper. Outside a Codespace (a developer's own machine) nothing here widens or narrows what the launcher already enforces.
 * Order (each step refuses before the next one starts): 1. environment/task/confirmation SHAPE (no binaries needed); 2. git is a trusted
 * system binary and the checkout is clean main == origin/main == the confirmed commit; 3. explicit caps and --ref HEAD; 4. everything else the
 * run needs (docker) is trusted too. `git` and `preflight` can be injected by tests.
 */
export function guardKeyedRun({ env, key, task, limits, confirmSha, ref, stage, repoRoot, git = defaultGit(repoRoot), preflight = (needs) => preflightTrust({ env, repoRoot, needs }) }) {
  if (!key || env.CODESPACES !== "true") return;
  const fail = (what, probs) => { throw new Error(`${what}:\n - ${probs.join("\n - ")}`); };
  const st = checkHostedStatic({ env: { ...env, ANTHROPIC_API_KEY: key }, task, requests: limits.maxRequests, confirmSha, stage });
  if (!st.ok) fail("hosted preconditions failed", st.problems);
  const t1 = preflight(["git"]); if (!t1.ok) fail("this Codespace is not in a trusted state", t1.problems);
  const gt = checkHostedGit({ confirmSha, git: { branch: git(["rev-parse", "--abbrev-ref", "HEAD"]), head: git(["rev-parse", "HEAD"]), originMain: git(["rev-parse", "origin/main"]), porcelain: git(["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]) } });
  if (!gt.ok) fail("hosted preconditions failed", gt.problems);
  if (env.AGENT_MAX_REQUESTS === undefined || env.AGENT_HARD_DEADLINE_MIN === undefined) throw new Error("in a Codespace the request cap and deadline must be set explicitly (use the hosted wrapper script)");
  if (ref !== "HEAD") throw new Error("in a Codespace the run must use --ref HEAD (verified to be origin/main)");
  const t2 = preflight(["docker", "git"]); if (!t2.ok) fail("this Codespace is not in a trusted state", t2.problems);
}
