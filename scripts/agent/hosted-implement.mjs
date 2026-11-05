#!/usr/bin/env node
// Hosted IMPLEMENTATION run, started BY HAND in a GitHub Codespace on `main` (docs/agent/HOSTED_PILOT.md).
//   node scripts/agent/hosted-implement.mjs --investigation investigation-report/investigation.json --confirm-sha <12 hex> [task.json] [--requests 120]
// Order of events (every step must succeed for the next to run; there is NO publish step here, ever):
//   0. trust preflight: executables resolved from root-owned system directories only, no poisoned environment/.git/config/hooks
//   1. preconditions (Codespace, branch main == origin/main, clean tree, key present, task limits, --confirm-sha)
//   2. the investigation report is re-validated against THIS commit (same task, same type, same sha, status ready, no secrets)
//   3. the credential-free runtime test on this machine's Docker (no key in its environment); must be OVERALL PASS
//   4. the paid, capped implementation (scripts/agent/run-agent.mjs; key reaches only the gateway container)
//   5. independent verification + policy judgement of the patch in fresh no-network containers (publish.mjs DRY RUN, NO key, no push)
//   6. cleanup is verified; the run directory (patch, report, PR body) stays in /tmp/care-hub-agent for the separate hosted-publish step
// Every child runs in its own process group. SIGINT/SIGTERM/SIGHUP kill all of them (the paid run-agent included) BEFORE cleanup, so no
// orphan keeps the key; run-agent also exits by itself if this process dies without a chance to do so (SIGKILL).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkHostedStatic, checkHostedPreconditions, childEnv, LIMITS, stripTerminal, runDirAllowed } from "./lib/hostedGuards.mjs";
import { lineRedactor } from "./lib/lineRedactor.mjs";
import { verifiedCleanup } from "./lib/hostedCleanup.mjs";
import { revalidateReport } from "./lib/revalidate.mjs";
import { preflightTrust, gitEnv, trustedPath } from "./lib/trust.mjs";
import { makeSupervisor, installInterruptHandlers } from "./lib/supervisor.mjs";
import { validateTask } from "../../infra/agent/lib/task.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const KEY = process.env.ANTHROPIC_API_KEY ?? ""; delete process.env.ANTHROPIC_API_KEY;
const args = process.argv.slice(2);
const take = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args.splice(i, 2)[1]; };
const confirmSha = take("--confirm-sha"), reqArg = take("--requests"), invArg = take("--investigation") ?? "investigation-report/investigation.json";
const requests = reqArg === undefined ? LIMITS.defaultRequests : Number(reqArg);
const taskArg = args[0] ?? "docs/agent/tasks/transportation-rides-csv-export.task.json";
const say = (m) => console.log(`[hosted-implement] ${m}`);
const die = (m, code = 2) => { console.error(`[hosted-implement] REFUSED: ${m}`); process.exit(code); };


if (!/^docs\/agent\/tasks\/[a-z0-9-]+\.task\.json$/.test(taskArg)) die("the task must be a file under docs/agent/tasks/ (committed on main)");
// The report must be the exported one next to the checkout, or inside the launcher's own run area; nothing else.
const invFile = path.resolve(repoRoot, invArg);
if (invFile !== path.join(repoRoot, "investigation-report", "investigation.json") && !runDirAllowed(invFile)) die("--investigation must be investigation-report/investigation.json or a file inside /tmp/care-hub-agent/");
const taskFile = path.join(repoRoot, taskArg);
let task = null; try { const v = validateTask(JSON.parse(fs.readFileSync(taskFile, "utf8"))); task = v.ok ? v.task : null; } catch { /* handled by the checks */ }

// 1. Everything that needs only the environment and the task is checked BEFORE any binary is looked up or any git command runs.
{ const early = checkHostedStatic({ env: { ...process.env, ANTHROPIC_API_KEY: KEY }, task, requests, confirmSha, stage: "implement" });
  if (!early.ok) die(`\n - ${early.problems.join("\n - ")}`); }
const trust = preflightTrust({ env: process.env, repoRoot });
if (!trust.ok) die(`this Codespace is not in a trusted state:\n - ${trust.problems.join("\n - ")}\n\nSee "When an existing Codespace may be reused" in docs/agent/HOSTED_PILOT.md. If in doubt, delete it and create a new one on main.`);
const NODE = process.execPath;
process.env.PATH = trustedPath();   // from here on nothing in this process (or any child) looks anything up in the user's PATH
const g = (a) => spawnSync(trust.bin.git, a, { cwd: repoRoot, encoding: "utf8", env: gitEnv(process.env) });   // hooks/fsmonitor disabled
const fetched = g(["fetch", "origin", "main"]);
const facts = { env: { ...process.env, ANTHROPIC_API_KEY: KEY }, task, requests, confirmSha, stage: "implement", git: { branch: g(["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim(), head: g(["rev-parse", "HEAD"]).stdout.trim(), originMain: g(["rev-parse", "origin/main"]).stdout.trim(), porcelain: (() => { const st = g(["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]); return st.status === 0 ? st.stdout : "?? git status FAILED\n"; })() } };
const pre = checkHostedPreconditions(facts);
if (!pre.ok) die(`${fetched.status !== 0 ? `\n(git fetch origin main FAILED: ${String(fetched.stderr).trim().slice(0, 160)} -- origin/main below may be stale)` : ""}\n - ${pre.problems.join("\n - ")}\n\nHEAD is ${facts.git.head.slice(0, 12)}. Compare it with the latest commit on main at https://github.com/acts2man/facility-flow-desk/commits/main (the merged, reviewed change), then re-run with --confirm-sha <those 12 characters>.`);
if (fetched.status !== 0) die(`could not fetch origin/main (${String(fetched.stderr).trim().slice(0, 200)}); the HEAD == origin/main check would run on a stale value`);
const rv = revalidateReport({ reportFile: invFile, task, head: facts.git.head });
if (!rv.ok) die(`the investigation report cannot be used:\n - ${rv.problems.join("\n - ")}`);
if (spawnSync(trust.bin.docker, ["info"], { stdio: "ignore", env: childEnv(process.env, {}) }).status !== 0) die("Docker is not available in this Codespace (use the repository's .devcontainer, which enables it)");
const key = KEY;
say(`commit ${facts.git.head} on main; task ${task.id}; report revalidated for this commit; limits: ${requests} model requests, task budget ${task.max_budget_usd} USD, hard deadline ${LIMITS.hardDeadlineMin} min`);

const cleanup = () => {
  const r = verifiedCleanup({ node: NODE, docker: trust.bin.docker, repoRoot, env: childEnv(facts.env, {}) });
  if (!r.ok) {
    console.error(`\n[hosted-implement] !!! CLEANUP FAILED !!!  containers/networks may remain (${r.remaining}).\n[hosted-implement] A leftover gateway holds the API key in its environment. DELETE THIS CODESPACE NOW (github.com/codespaces) and rotate the key.`);
    return false;
  }
  return true;
};
const supervisor = makeSupervisor();
installInterruptHandlers({ supervisor, cleanup, log: (m) => console.error(`[hosted-implement] ${m}`) });
let exitCode = 1;
const stop = (m, code = 2) => { throw Object.assign(new Error(m), { refuse: true, code }); };
const redact = (s) => stripTerminal(s.split(key).join("[redacted]"));
try {
  say("step 1/3: credential-free sandbox validation on this machine (no key is present)...");
  const rt = await supervisor.run(NODE, ["scripts/agent/runtime-test.mjs"], { cwd: repoRoot, env: childEnv(facts.env, {}), timeoutMs: 30 * 60_000, maxBytes: 64 * 1024 * 1024 });
  console.log(stripTerminal(rt.stdout.split("\n").filter((l) => /^(# OVERALL|## |FAIL )/.test(l)).join("\n")));
  if (rt.code !== 0 || !/# OVERALL: PASS/.test(rt.stdout)) stop("the sandbox validation did NOT pass on this machine; the key was not used.", 3);

  say("step 2/3: implementation (paid, capped)...");
  const errOut = lineRedactor({ secrets: [key], redact: stripTerminal, write: (t) => process.stderr.write(t) });
  const paid = await supervisor.run(NODE, ["scripts/agent/run-agent.mjs", taskArg, "--investigation", invFile, "--ref", "HEAD", "--confirm-sha", confirmSha, "--exit-with-parent"],
    { cwd: repoRoot, env: childEnv(facts.env, { withKey: true, requests, deadlineMin: LIMITS.hardDeadlineMin }), timeoutMs: (LIMITS.hardDeadlineMin + 2) * 60_000, maxBytes: 32 * 1024 * 1024, holdStdinOpen: true, onStderr: (d) => errOut.push(d) });
  errOut.end();
  const out = paid.stdout, code = paid.code;
  console.log(redact(out).split("\n").filter((l) => !/^\s*$/.test(l)).slice(0, 80).join("\n"));
  const m = /"run_dir":\s*"([^"]+)"/.exec(out);
  if (!m) stop(`no run was produced (run-agent exit ${code}${paid.timedOut ? ", hard deadline reached and the whole process group was killed" : ""})`, code || 1);
  const runDir = m[1];
  if (!runDirAllowed(path.resolve(runDir))) stop("unexpected run directory");
  if (code !== 0) stop(`the agent did not finish successfully (exit ${code}); nothing was verified or kept for publication`, code);

  // The key is not needed any more: verification runs with an environment that has none.
  say("step 3/3: independent verification and policy judgement (fresh no-network containers, NO key, nothing is pushed)...");
  const v = await supervisor.run(NODE, ["scripts/agent/publish.mjs", runDir, taskArg], { cwd: repoRoot, env: childEnv(facts.env, {}), timeoutMs: 3 * 60 * 60_000, maxBytes: 64 * 1024 * 1024 });
  console.log(stripTerminal(`${v.stdout}${v.stderr}`).slice(0, 4000));
  if (v.code !== 0) stop("independent verification did NOT pass; do not publish this run", v.code || 1);
  say(`VERIFIED. Run directory: ${runDir}`);
  say(`Review the change, then (separate step, your own decision):\n  node scripts/agent/hosted-publish.mjs ${runDir} ${taskArg}`);
  exitCode = 0;
} catch (e) {
  console.error(`[hosted-implement] ${e.refuse ? "REFUSED" : "ERROR"}: ${e.message}`); exitCode = e.code ?? 1;
} finally {
  supervisor.killAll();   // nothing may outlive this point
  const clean = cleanup();
  if (!clean) exitCode = exitCode || 5;
  say(clean ? "containers and networks verified removed." : "cleanup NOT verified (see above).");
  say("Check spend in the Anthropic console now. Delete this codespace after you have published (or decided not to) and rotate the key when the pilot ends.");
}
process.exit(exitCode);
