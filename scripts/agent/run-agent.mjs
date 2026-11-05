#!/usr/bin/env node
// Usage: node scripts/agent/run-agent.mjs <task.json> --investigation <run-dir>/investigation.json [--ref origin/main] [--confirm-sha <12 hex>]
// Implementation stage. Needs a running Docker daemon, the image (build-image.mjs) and ANTHROPIC_API_KEY (spend-capped, held only by the
// gateway container). Refuses to start without a fresh, ready investigation of the same commit when the task requires one.
// In a Codespace it applies the same trust checks as the hosted wrapper (scripts/agent/hosted-implement.mjs, which is the intended entry).
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { run, runAsync } from "./lib/exec.mjs";
import { safeEnv } from "../../infra/agent/lib/safeEnv.mjs";
import { stripTerminal } from "./lib/hostedGuards.mjs";
import { resolveLimits, guardKeyedRun } from "./lib/guardedLaunch.mjs";
import { launch } from "./lib/launcher.mjs";
import { exitWithParent } from "./lib/supervisor.mjs";
import { trustedPath, gitEnv, preflightTrust } from "./lib/trust.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const take = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args.splice(i, 2)[1]; };
  const watchParent = args.includes("--exit-with-parent"); if (watchParent) args.splice(args.indexOf("--exit-with-parent"), 1);
  const ref = take("--ref") ?? "origin/main", investigationFile = take("--investigation"), confirmSha = take("--confirm-sha");
  const taskFile = args[0];
  if (!taskFile) { console.error("usage: run-agent.mjs <task.json> [--investigation <investigation.json>] [--ref origin/main] [--confirm-sha <12 hex>]"); process.exit(64); }
  // Started by hosted-implement: if the supervisor dies (even by SIGKILL) its pipe closes and this process runs the launcher's own SIGTERM
  // cleanup (containers removed, key gone) instead of carrying on alone.
  if (watchParent) exitWithParent(process.stdin, () => process.kill(process.pid, "SIGTERM"));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  // The key leaves the process environment at once; only the launcher (and from it only the gateway container) receives it.
  const key = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  if (key && process.env.CODESPACES === "true") process.env.PATH = trustedPath();   // docker/git/tar are looked up in system directories only
  const launchEnv = { ...process.env, ...(key ? { ANTHROPIC_API_KEY: key } : {}) };
  try {
    if (key && process.env.CODESPACES === "true") { const t = preflightTrust({ env: process.env, repoRoot }); if (!t.ok) throw new Error(`this Codespace is not in a trusted state:\n - ${t.problems.join("\n - ")}`); }   // same checks as the hosted wrappers
    const limits = resolveLimits(process.env);
    const git = (a) => { const r = spawnSync("git", a, { cwd: repoRoot, encoding: "utf8", env: gitEnv(safeEnv()) }); return r.status === 0 ? r.stdout.trim() : "GIT-FAILED"; };   // a failing git is never "clean"
    guardKeyedRun({ env: process.env, key, git, task: JSON.parse(fs.readFileSync(path.resolve(taskFile), "utf8")), limits, confirmSha, ref, stage: "implement" });
    if (ref === "origin/main") run("git", ["fetch", "origin", "main"], { cwd: repoRoot, env: gitEnv(safeEnv()) });   // snapshot the current main, not a stale local copy
    const r = await launch({ mode: "implement", repoRoot, taskFile: path.resolve(taskFile), investigationFile: investigationFile && path.resolve(investigationFile), ref, env: launchEnv, run: runAsync, runSync: run,
      maxRequests: limits.maxRequests, maxOutputTokens: limits.maxOutputTokens, maxTotalMb: limits.maxTotalMb, hardDeadlineMs: limits.hardMin * 60_000 });
    console.log(JSON.stringify({ run_dir: r.runDir, source_sha: r.sha, status: r.result?.status, reason: r.result?.reason, attempts: r.result?.attempts, cost_usd: r.result?.cost_usd, agent_exit: r.agentExit, timed_out: r.timedOut, output_ok: r.outputOk, problems: r.problems,
      diagnosis: r.diagnosis ?? undefined, gateway: r.gateway ? { listening: r.gateway.listening, forwarded: r.gateway.forwarded, upstream_status: r.gateway.upstream_status, refused: r.gateway.refused } : undefined }, null, 2));
    console.log(`\nNext: node scripts/agent/publish.mjs ${r.runDir} ${taskFile}   (dry run: independent verification, nothing is pushed)`);
    process.exit(r.result?.status === "passed" && r.outputOk ? 0 : 1);
  } catch (e) { console.error(`REFUSED: ${stripTerminal(e.message)}`); process.exit(2); }
}
