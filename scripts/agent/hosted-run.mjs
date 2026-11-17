#!/usr/bin/env node
// Hosted investigation run, to be started BY HAND in a GitHub Codespace on `main` (docs/agent/HOSTED_PILOT.md).
//   node scripts/agent/hosted-run.mjs                       (the Transportation CSV task, the only choice for the first run)
//   node scripts/agent/hosted-run.mjs <docs/agent/tasks/x.task.json> [--requests 120]
// INVESTIGATION ONLY: there is no implement stage here. Order of events:
//   1. preconditions (inside a Codespace, branch main == origin/main, clean tree, key present, task within budget/time limits)
//   2. the credential-free runtime test (same as the CI job) on THIS machine's Docker, with NO key in its environment; must be OVERALL PASS
//   3. the paid investigation, key given only to the launcher (which gives it only to the gateway container), request cap + hard deadline
//   4. the validated report is secret-scanned and copied to ./investigation-report/ (git-excluded); the run is cleaned up either way
import fs from "node:fs";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkHostedStatic, checkHostedPreconditions, childEnv, LIMITS, stripTerminal, runDirAllowed } from "./lib/hostedGuards.mjs";
import { validateTask } from "../../infra/agent/lib/task.mjs";
import { scanText } from "../../infra/agent/lib/secretScan.mjs";
import { containsSecretValue } from "./lib/secretValue.mjs";
import { preflightTrust, gitEnv, trustedPath } from "./lib/trust.mjs";
import { lineRedactor } from "./lib/lineRedactor.mjs";
import { verifiedCleanup } from "./lib/hostedCleanup.mjs";
import { installInterruptHandlers } from "./lib/supervisor.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// The key leaves the process environment at once: nothing spawned below (git, docker, tar, cleanup) inherits it. It is passed explicitly,
// to exactly one child, and from there only to the gateway container.
const KEY = process.env.ANTHROPIC_API_KEY ?? ""; delete process.env.ANTHROPIC_API_KEY;
const args = process.argv.slice(2);
const ci = args.indexOf("--confirm-sha"); const confirmSha = ci === -1 ? undefined : args.splice(ci, 2)[1];
const ri = args.indexOf("--requests"); const requests = ri === -1 ? LIMITS.defaultRequests : Number(args.splice(ri, 2)[1]);
const taskArg = args[0] ?? "docs/agent/tasks/transportation-rides-csv-export.task.json";
let gitBin = "git";
const g = (a) => spawnSync(gitBin, a, { cwd: repoRoot, encoding: "utf8", env: gitEnv(process.env) });   // Codespaces' git login is used here, read-only; hooks/fsmonitor disabled
const say = (m) => console.log(`[hosted-run] ${m}`);
const die = (m, code = 2) => { console.error(`[hosted-run] REFUSED: ${m}`); process.exit(code); };


if (!/^docs\/agent\/tasks\/[a-z0-9-]+\.task\.json$/.test(taskArg)) die("the task must be a file under docs/agent/tasks/ (committed on main)");
const taskFile = path.join(repoRoot, taskArg);
let task = null; try { const v = validateTask(JSON.parse(fs.readFileSync(taskFile, "utf8"))); task = v.ok ? v.task : null; } catch { /* handled by the checks */ }

// 1. Everything that needs only the environment and the task is checked BEFORE any binary is looked up or any git command runs.
{ const early = checkHostedStatic({ env: { ...process.env, ANTHROPIC_API_KEY: KEY }, task, requests, confirmSha });
  if (!early.ok) die(`\n - ${early.problems.join("\n - ")}`); }
const trust = preflightTrust({ env: process.env, repoRoot });
if (!trust.ok) die(`this Codespace is not in a trusted state:\n - ${trust.problems.join("\n - ")}\n\nSee "When an existing Codespace may be reused" in docs/agent/HOSTED_PILOT.md. If in doubt, delete it and create a new one on main.`);
gitBin = trust.bin.git; process.env.PATH = trustedPath();   // executables are looked up in root-owned system directories only
const fetched = g(["fetch", "origin", "main"]);
const facts = { env: { ...process.env, ANTHROPIC_API_KEY: KEY }, task, requests, confirmSha, git: { branch: g(["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim(), head: g(["rev-parse", "HEAD"]).stdout.trim(), originMain: g(["rev-parse", "origin/main"]).stdout.trim(), porcelain: (() => { const st = g(["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]); return st.status === 0 ? st.stdout : "?? git status FAILED\n"; })() } };
const pre = checkHostedPreconditions(facts);
if (!pre.ok) die(`${fetched.status !== 0 ? `\n(git fetch origin main FAILED: ${String(fetched.stderr).trim().slice(0, 160)} -- origin/main below may be stale)` : ""}\n - ${pre.problems.join("\n - ")}\n\nHEAD is ${facts.git.head.slice(0, 12)}. Compare it with the latest commit on main at https://github.com/acts2man/facility-flow-desk/commits/main (the merged, reviewed change), then re-run with --confirm-sha <those 12 characters>.`);
if (fetched.status !== 0) die(`could not fetch origin/main (${String(fetched.stderr).trim().slice(0, 200)}); the HEAD == origin/main check would run on a stale value`);
if (spawnSync("docker", ["info"], { stdio: "ignore", env: childEnv(process.env, {}) }).status !== 0) die("Docker is not available in this Codespace (use the repository's .devcontainer, which enables it)");
const key = KEY;
say(`commit ${facts.git.head} on main; task ${task.id}; limits: ${requests} model requests, task budget ${task.max_budget_usd} USD, hard deadline ${LIMITS.hardDeadlineMin} min`);

const cleanup = () => {
  const r = verifiedCleanup({ node: process.execPath, docker: trust.bin.docker, repoRoot, env: childEnv(facts.env, {}) });
  if (!r.ok) {
    console.error(`\n[hosted-run] !!! CLEANUP FAILED !!!  containers/networks may remain (${r.remaining}).\n[hosted-run] A leftover gateway holds the API key in its environment. DELETE THIS CODESPACE NOW (github.com/codespaces) and rotate the key.`);
    return false;
  }
  return true;
};
let paidChild = null;   // the paid child runs in its own process group; an interrupt kills it (and its subprocesses) BEFORE cleanup
const killPaid = () => { try { if (paidChild?.pid) process.kill(-paidChild.pid, "SIGKILL"); } catch { /* already gone */ } };
// `on` + a fired flag (NOT once): a second Ctrl-C must not restore the default action and kill this process in the middle of cleanup.
installInterruptHandlers({ supervisor: { killAll: killPaid }, cleanup, log: (m) => console.error(`[hosted-run] ${m}`) });
let exitCode = 1;
const stop = (m, code = 2) => { throw Object.assign(new Error(m), { refuse: true, code }); };   // (process.exit would skip the cleanup below)
try {
  // 2. credential-free proof of isolation on this machine (no key in this child's environment)
  say("step 1/2: credential-free sandbox validation on this machine (no key is present)...");
  const rt = spawnSync("node", ["scripts/agent/runtime-test.mjs"], { cwd: repoRoot, env: childEnv(facts.env, {}), encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 });
  const summary = (rt.stdout ?? "").split("\n").filter((l) => /^(# OVERALL|## |FAIL )/.test(l)).join("\n");
  console.log(stripTerminal(summary));
  if (rt.status !== 0 || !/# OVERALL: PASS/.test(rt.stdout ?? "")) stop("the sandbox validation did NOT pass on this machine; the key was not used. Send the lines above to the maintainer.", 3);

  // 3. the paid, investigation-only run
  say("step 2/2: investigation (paid, capped)...");
  const child = spawn("node", ["scripts/agent/investigate.mjs", taskArg, "--ref", "HEAD", "--confirm-sha", confirmSha, "--exit-with-parent"], { cwd: repoRoot, env: childEnv(facts.env, { withKey: true, requests, deadlineMin: LIMITS.hardDeadlineMin }), detached: true, stdio: ["pipe", "pipe", "pipe"] });
  paidChild = child;
  let out = "";
  child.stdout.on("data", (d) => { out += d; if (out.length > 8 * 1024 * 1024) { out = out.slice(-8 * 1024 * 1024); const nl = out.indexOf("\n"); out = nl === -1 ? "" : out.slice(nl + 1); } });   // keep the END (the result JSON is last); cut on a line boundary so a key can never be split by the cut
  const errOut = lineRedactor({ secrets: [key], redact: stripTerminal, write: (t) => process.stderr.write(t) });
  child.stderr.on("data", (d) => errOut.push(String(d))); child.stderr.on("end", () => errOut.end());
  const killer = setTimeout(() => killPaid(), (LIMITS.hardDeadlineMin + 2) * 60_000);
  const code = await new Promise((res) => child.on("close", (c) => res(c ?? 1))); clearTimeout(killer); killPaid();
  const safe = out.split(key).join("[redacted]"); console.log(stripTerminal(safe).split("\n").filter((l) => !/^\s*$/.test(l)).slice(0, 80).join("\n"));
  const m = /"run_dir":\s*"([^"]+)"/.exec(out);
  if (!m) stop(`no report was produced (investigate exit ${code})`, code || 1);
  const runDir = m[1];
  if (!runDirAllowed(path.resolve(runDir))) stop("unexpected run directory");

  // 4. sanitised report: only the host-validated files; refuse if anything secret-shaped is in them
  const dest = path.join(repoRoot, "investigation-report"); fs.mkdirSync(dest, { recursive: true });
  try { fs.appendFileSync(path.join(repoRoot, ".git/info/exclude"), "\ninvestigation-report/\n"); } catch { /* best effort */ }
  let copied = 0;
  for (const f of ["investigation.md", "investigation.json"]) {
    const p = path.join(runDir, f); if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    if (containsSecretValue(text, key) || scanText(text).length) stop(`${f} contains secret-shaped content; not exported`, 4);
    fs.writeFileSync(path.join(dest, f), text); copied++;
  }
  if (!copied) stop("the run produced no validated report (see the status above)", code || 1);
  say(`report saved to investigation-report/ (open investigation.md in the editor, right-click > Download)`);
  console.log("\n" + stripTerminal(fs.readFileSync(path.join(dest, "investigation.md"), "utf8")).slice(0, 6000));
  exitCode = code;
} catch (e) {
  console.error(`[hosted-run] ${e.refuse ? "REFUSED" : "ERROR"}: ${e.message}`); exitCode = e.code ?? 1;
} finally {
  const clean = cleanup();
  if (!clean) exitCode = exitCode || 5;
  say(clean ? "containers and networks verified removed." : "cleanup NOT verified (see above).");
  say(" Now DELETE this codespace (github.com/codespaces) and check spend in the Anthropic console; rotate the key when the pilot ends.");
}
process.exit(exitCode);
