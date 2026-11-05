#!/usr/bin/env node
// Usage: node scripts/agent/investigate.mjs <task.json> [--ref origin/main]
// Stage 1: READ-ONLY investigation in the same sandbox (no write tools, no credentials, model access only through the gateway).
// Produces <run-dir>/investigation.md for you to read and <run-dir>/investigation.json for the implementation stage. If a protected
// file must change, the report says so and the implementation stage will refuse to run: that is a decision for a person.
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { run, runAsync } from "./lib/exec.mjs";
import { safeEnv } from "../../infra/agent/lib/safeEnv.mjs";
import { checkHostedPreconditions, stripTerminal } from "./lib/hostedGuards.mjs";
import { launch } from "./lib/launcher.mjs";
import { exitWithParent } from "./lib/supervisor.mjs";
import { trustedPath, gitEnv, preflightTrust } from "./lib/trust.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const take = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args.splice(i, 2)[1]; };
  const watchParent = args.includes("--exit-with-parent"); if (watchParent) args.splice(args.indexOf("--exit-with-parent"), 1);
  if (watchParent) exitWithParent(process.stdin, () => process.kill(process.pid, "SIGTERM"));   // supervisor died: run the launcher's own cleanup
  const ref = take("--ref") ?? "origin/main", confirmSha = take("--confirm-sha");
  const taskFile = args[0];
  if (!taskFile) { console.error("usage: investigate.mjs <task.json> [--ref origin/main] [--confirm-sha <12 hex>]"); process.exit(64); }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  // The key is taken out of the process environment immediately: every git/docker/tar child below inherits NOTHING secret. It is handed
  // to the launcher explicitly, and the launcher gives it only to the gateway container's `docker run`.
  const key = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  if (key && process.env.CODESPACES === "true") process.env.PATH = trustedPath();   // docker/git/tar are looked up in system directories only
  const launchEnv = { ...process.env, ...(key ? { ANTHROPIC_API_KEY: key } : {}) };
  try {
    if (key && process.env.CODESPACES === "true") { const t = preflightTrust({ env: process.env, repoRoot }); if (!t.ok) throw new Error(`this Codespace is not in a trusted state:\n - ${t.problems.join("\n - ")}`); }   // same checks as the hosted wrappers
    const int = (name, lo, hi) => { const v = process.env[name]; if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name} must be an integer ${lo}-${hi}`); return n; };
    // Safe defaults for ANY direct run that uses a key (the hosted wrapper sets tighter ones).
    const maxRequests = int("AGENT_MAX_REQUESTS", 5, 2000) ?? 150, hardMin = int("AGENT_HARD_DEADLINE_MIN", 5, 120) ?? 30;
    const maxOutputTokens = int("AGENT_MAX_OUTPUT_TOKENS", 1000, 64000) ?? 32000, maxTotalMb = int("AGENT_MAX_TOTAL_MB", 1, 200) ?? 64;
    if (key && process.env.CODESPACES === "true") {
      // Inside a Codespace the user secret is in the environment of every shell on every branch: apply the same trust checks as the wrapper.
      const sh = (a) => { const r = spawnSync("git", a, { cwd: repoRoot, encoding: "utf8", env: gitEnv(safeEnv()) }); return r.status === 0 ? r.stdout.trim() : "GIT-FAILED"; };   // a failing git is never "clean"
      const pre = checkHostedPreconditions({ env: { ...process.env, ANTHROPIC_API_KEY: key }, requests: maxRequests, confirmSha,
        git: { branch: sh(["rev-parse", "--abbrev-ref", "HEAD"]), head: sh(["rev-parse", "HEAD"]), originMain: sh(["rev-parse", "origin/main"]), porcelain: sh(["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]) },
        task: JSON.parse(fs.readFileSync(path.resolve(taskFile), "utf8")) });
      if (!pre.ok) throw new Error(`hosted preconditions failed:\n - ${pre.problems.join("\n - ")}`);
      if (process.env.AGENT_MAX_REQUESTS === undefined || process.env.AGENT_HARD_DEADLINE_MIN === undefined) throw new Error("in a Codespace the request cap and deadline must be set explicitly (use scripts/agent/hosted-run.mjs)");
      if (ref !== "HEAD") throw new Error("in a Codespace the investigation must run on --ref HEAD (verified to be origin/main)");
    }
    if (ref === "origin/main") run("git", ["fetch", "origin", "main"], { cwd: repoRoot, env: gitEnv(safeEnv()) });   // snapshot the current main, not a stale local copy
    const r = await launch({ mode: "investigate", repoRoot, taskFile: path.resolve(taskFile), ref, env: launchEnv, run: runAsync, runSync: run, maxRequests, maxOutputTokens, maxTotalMb, hardDeadlineMs: hardMin * 60_000 });
    console.log(JSON.stringify({ run_dir: r.runDir, source_sha: r.sha, status: r.report?.status ?? r.result?.status, reason: r.result?.reason, attempts: r.result?.attempts, cost_usd: r.result?.cost_usd, elevated_reason: r.report?.elevated_reason || undefined, output_ok: r.outputOk, problems: r.problems,
      diagnosis: r.diagnosis ?? undefined, gateway: r.gateway ? { listening: r.gateway.listening, forwarded: r.gateway.forwarded, upstream_status: r.gateway.upstream_status, refused: r.gateway.refused } : undefined }, null, 2));
    if (r.report) console.log(`\nRead: ${path.join(r.runDir, "investigation.md")}`);
    if (r.report?.status === "ready") console.log(`Then: node scripts/agent/run-agent.mjs ${taskFile} --investigation ${path.join(r.runDir, "investigation.json")}`);
    process.exit(r.outputOk && r.report?.status === "ready" ? 0 : r.report?.status === "needs_elevated_review" ? 3 : 1);
  } catch (e) { console.error(`REFUSED: ${stripTerminal(e.message)}`); process.exit(2); }
}
