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
import { stripTerminal } from "./lib/hostedGuards.mjs";
import { launch } from "./lib/launcher.mjs";
import { exitWithParent } from "./lib/supervisor.mjs";
import { trustedPath, gitEnv } from "./lib/trust.mjs";
import { resolveLimits, guardKeyedRun } from "./lib/guardedLaunch.mjs";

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
    const limits = resolveLimits(process.env);   // safe defaults for ANY direct run that uses a key (the hosted wrapper sets tighter ones)
    const maxRequests = limits.maxRequests, hardMin = limits.hardMin, maxOutputTokens = limits.maxOutputTokens, maxTotalMb = limits.maxTotalMb;
    // Inside a Codespace the user secret is in the environment of every shell on every branch: same trust checks as the wrapper, in the same order.
    guardKeyedRun({ env: process.env, key, repoRoot, task: JSON.parse(fs.readFileSync(path.resolve(taskFile), "utf8")), limits, confirmSha, ref, stage: "investigate" });
    if (ref === "origin/main") run("git", ["fetch", "origin", "main"], { cwd: repoRoot, env: gitEnv(safeEnv()) });   // snapshot the current main, not a stale local copy
    const r = await launch({ mode: "investigate", repoRoot, taskFile: path.resolve(taskFile), ref, env: launchEnv, run: runAsync, runSync: run, maxRequests, maxOutputTokens, maxTotalMb, hardDeadlineMs: hardMin * 60_000 });
    console.log(JSON.stringify({ run_dir: r.runDir, source_sha: r.sha, status: r.report?.status ?? r.result?.status, reason: r.result?.reason, attempts: r.result?.attempts, cost_usd: r.result?.cost_usd, elevated_reason: r.report?.elevated_reason || undefined, output_ok: r.outputOk, problems: r.problems,
      diagnosis: r.diagnosis ?? undefined, gateway: r.gateway ? { listening: r.gateway.listening, forwarded: r.gateway.forwarded, upstream_status: r.gateway.upstream_status, refused: r.gateway.refused } : undefined }, null, 2));
    if (r.report) console.log(`\nRead: ${path.join(r.runDir, "investigation.md")}`);
    if (r.report?.status === "ready") console.log(`Then: node scripts/agent/run-agent.mjs ${taskFile} --investigation ${path.join(r.runDir, "investigation.json")}`);
    process.exit(r.outputOk && r.report?.status === "ready" ? 0 : r.report?.status === "needs_elevated_review" ? 3 : 1);
  } catch (e) { console.error(`REFUSED: ${stripTerminal(e.message)}`); process.exit(2); }
}
