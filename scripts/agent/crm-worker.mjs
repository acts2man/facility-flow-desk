#!/usr/bin/env node
// CRM-connected worker for the AI Developer page (/ai-developer). Started BY HAND in a GitHub Codespace created on `main`
// (docs/agent/CRM_WORKER.md), exactly like the hosted pilot scripts:
//   node scripts/agent/crm-worker.mjs --confirm-sha <first 12 characters of the latest commit on main> [--once] [--poll-seconds 30]
//
// It turns the CRM queue into runs of the EXISTING harness. Nothing about the harness is relaxed:
//   queued            -> investigating -> plan_ready (owner reviews in the CRM) | blocked (protected code / outside the area) | failed
//   approved (owner)  -> implementing  -> verifying  -> review_ready (owner reviews the verified change in the CRM) | failed
//   publish_approved  -> publishing    -> pr_open (DRAFT pull request) | failed
// Per stage, in order, each step gating the next (same as hosted-run.mjs / hosted-implement.mjs / hosted-publish.mjs):
//   * Codespace, branch main == origin/main == the commit the owner confirmed, clean tree, trusted root-owned binaries (re-checked before
//     every job; if main moved the worker pauses and asks to be restarted with the new commit);
//   * the credential-free sandbox validation (runtime-test.mjs, no key in its environment) must be OVERALL PASS before every paid stage;
//   * the paid stage runs investigate.mjs / run-agent.mjs with the hosted caps (1.50 USD task budget, request cap, 25-minute hard deadline);
//     the key reaches only the gateway container; children get an allowlisted environment (no worker token, no GitHub token);
//   * implementation needs the plan the owner approved, bound by sha256 of the exact task, and the host-validated investigation of the
//     SAME commit; the change is then verified independently with NO key in fresh no-network containers (publish.mjs dry run);
//   * publication re-runs that verification and pushes ONLY if the re-verified tree equals the tree the owner approved in the CRM. That
//     CRM approval (an authenticated platform admin, enforced by the database) replaces hosted-publish's typed terminal token. Branch
//     agent/<task-id>, never overwritten, DRAFT pull request. Nothing is merged or deployed, ever;
//   * containers and networks are verified removed after every stage; if not, the worker stops and says so in the CRM.
// The worker's CRM credential (AI_DEV_WORKER_TOKEN) can only call the ai_dev_worker_* RPCs. It cannot approve anything.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkHostedStatic, checkHostedPreconditions, checkHostedGit, childEnv, LIMITS, stripTerminal, runDirAllowed } from "./lib/hostedGuards.mjs";
import { preflightTrust, gitEnv, trustedPath } from "./lib/trust.mjs";
import { makeSupervisor, installInterruptHandlers } from "./lib/supervisor.mjs";
import { verifiedCleanup } from "./lib/hostedCleanup.mjs";
import { lineRedactor } from "./lib/lineRedactor.mjs";
import { revalidateReport } from "./lib/revalidate.mjs";
import { run, runAsync } from "./lib/exec.mjs";
import { makeResources } from "./lib/resources.mjs";
import { prepare, publish, assertToolingMatchesMain } from "./lib/publisher.mjs";
import { validateTask } from "../../infra/agent/lib/task.mjs";
import { makeQueue, readPublicSupabaseConfig, WORKER_TOKEN_RE } from "./lib/crmQueue.mjs";
import {
  CRM_TASK_LIMITS, buildInvestigationTask, buildImplementationTask, checkAreaScope, canonicalJson, taskSha256, sanitizeForCrm, safeForCrm,
  parseRunOutput, stageCost, verificationForCrm, planSummaryFor, parseVerifiedSummary, refusalLine, PR_URL_RE,
} from "./lib/crmTask.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Both secrets leave the process environment at once: nothing spawned below inherits them. The key is handed only to the paid child
// (which hands it only to the gateway container); the token is used only by this process for the queue RPCs.
const KEY = process.env.ANTHROPIC_API_KEY ?? ""; delete process.env.ANTHROPIC_API_KEY;
const TOKEN = process.env.AI_DEV_WORKER_TOKEN ?? ""; delete process.env.AI_DEV_WORKER_TOKEN;
const SECRETS = [KEY, TOKEN];
const args = process.argv.slice(2);
const take = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args.splice(i, 2)[1]; };
const confirmSha = take("--confirm-sha"), pollArg = take("--poll-seconds"), reqArg = take("--requests");
const once = args.includes("--once");
const pollMs = Math.min(600, Math.max(15, Number(pollArg ?? 30) || 30)) * 1000;
const requests = reqArg === undefined ? LIMITS.defaultRequests : Number(reqArg);
const say = (m) => console.log(`[crm-worker] ${stripTerminal(m)}`);
const die = (m, code = 2) => { console.error(`[crm-worker] REFUSED: ${stripTerminal(m)}`); process.exit(code); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (m, max) => sanitizeForCrm(m, { secrets: SECRETS, max });

// 1. Environment, key, token, limits and the SHAPE of --confirm-sha: before any binary is looked up.
{
  const limitTask = { type: "feature", require_investigation: true, max_budget_usd: CRM_TASK_LIMITS.max_budget_usd, timeout_minutes: CRM_TASK_LIMITS.timeout_minutes };
  const early = checkHostedStatic({ env: { ...process.env, ANTHROPIC_API_KEY: KEY }, task: limitTask, requests, confirmSha, stage: "implement" });
  const problems = [...early.problems];
  if (!WORKER_TOKEN_RE.test(TOKEN)) problems.push("AI_DEV_WORKER_TOKEN is missing or malformed: create one with 'Connect worker' on the CRM's AI Developer page and add it as a Codespaces user secret for this repository");
  if (problems.length) die(`\n - ${problems.join("\n - ")}`);
}
// 2. Trusted binaries only, clean environment / .git (gh is needed for the draft PR; without it the push still happens and the CRM says so).
const trust = preflightTrust({ env: process.env, repoRoot, needs: ["docker", "git"], optional: ["gh"] });
if (!trust.ok) die(`this Codespace is not in a trusted state:\n - ${trust.problems.join("\n - ")}\n\nSee "When an existing Codespace may be reused" in docs/agent/HOSTED_PILOT.md. If in doubt, delete it and create a new one on main.`);
const NODE = process.execPath;
process.env.PATH = trustedPath();
const g = (a) => spawnSync(trust.bin.git, a, { cwd: repoRoot, encoding: "utf8", env: gitEnv(process.env) });
const gitFacts = () => {
  const fetched = g(["fetch", "origin", "main"]).status === 0;
  const st = g(["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]);
  return { fetched, branch: g(["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim(), head: g(["rev-parse", "HEAD"]).stdout.trim(), originMain: g(["rev-parse", "origin/main"]).stdout.trim(), porcelain: st.status === 0 ? st.stdout : "?? git status FAILED\n" };
};
const keyEnv = { ...process.env, ANTHROPIC_API_KEY: KEY };
{
  const f = gitFacts();
  const pre = checkHostedPreconditions({ env: keyEnv, task: { type: "feature", require_investigation: true, max_budget_usd: CRM_TASK_LIMITS.max_budget_usd, timeout_minutes: CRM_TASK_LIMITS.timeout_minutes }, requests, confirmSha, stage: "implement", git: f });
  if (!pre.ok) die(`\n - ${pre.problems.join("\n - ")}\n\nHEAD is ${f.head.slice(0, 12)}. Compare it with the latest commit on main at https://github.com/acts2man/facility-flow-desk/commits/main, then re-run with --confirm-sha <those 12 characters>.`);
  if (!f.fetched) die("could not fetch origin/main; the HEAD == origin/main check would run on a stale value");
}
if (spawnSync(trust.bin.docker, ["info"], { stdio: "ignore", env: childEnv(process.env, {}) }).status !== 0) die("Docker is not available in this Codespace (use the repository's .devcontainer, which enables it)");
let queue;
try { queue = makeQueue({ ...readPublicSupabaseConfig(repoRoot), token: TOKEN }); } catch (e) { die(e.message); }

// Local record of each job's run files. They never leave this machine; the CRM holds only the host-validated summaries.
const STATE_DIR = "/tmp/care-hub-agent/crm";
fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 }); fs.chmodSync(STATE_DIR, 0o700);
const stateFile = path.join(STATE_DIR, "jobs.json");
const loadState = () => { try { const s = JSON.parse(fs.readFileSync(stateFile, "utf8")); return s && typeof s === "object" ? s : {}; } catch { return {}; } };
const saveJob = (id, patch) => { const s = loadState(); s[id] = { ...(s[id] ?? {}), ...patch }; fs.writeFileSync(stateFile, JSON.stringify(s, null, 1), { mode: 0o600 }); };
const jobFile = (id, name) => { const d = path.join(STATE_DIR, id); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return path.join(d, name); };
const localFile = (p) => typeof p === "string" && runDirAllowed(path.resolve(p)) && fs.existsSync(p) ? p : null;

const supervisor = makeSupervisor();
const cleanupNow = () => verifiedCleanup({ node: NODE, docker: trust.bin.docker, repoRoot, env: childEnv(process.env, {}) });
installInterruptHandlers({ supervisor, cleanup: () => { const r = cleanupNow(); if (!r.ok) console.error(`[crm-worker] !!! CLEANUP FAILED (${r.remaining}). DELETE THIS CODESPACE NOW and rotate the key.`); }, log: (m) => console.error(`[crm-worker] ${m}`) });

const ev = async (job, stage, status, message) => { say(`${job.id.slice(0, 8)} ${stage}/${status}: ${message}`); try { await queue.event({ jobId: job.id, stage, status, message: clean(message) }); } catch (e) { say(`(could not record event: ${e.message})`); } };
const move = async (job, from, to, fields = {}) => { await queue.transition({ jobId: job.id, from, to, fields }); job.status = to; };
const failJob = async (job, from, message, fields = {}) => {
  await ev(job, "worker", "failed", message);
  try { await move(job, from, "failed", { error_summary: clean(message, 1400), ...fields }); } catch (e) { say(`(could not mark the job failed: ${e.message})`); }
};
const blockJob = async (job, message, fields) => { await ev(job, "investigate", "blocked", message); await move(job, "investigating", "blocked", { error_summary: clean(message, 1400), ...fields }); };
const recordCost = async (job, stage, out, refusedBeforeRun) => {
  const c = refusedBeforeRun ? { usd: 0, estimated: false } : stageCost(out);
  try { await queue.addCost({ jobId: job.id, usd: c.usd, stage, note: c.estimated ? "usage not reported: the whole stage budget is counted" : "" }); } catch (e) { say(`(could not record cost: ${e.message})`); }
  return c;
};

/** Renews the lease and watches for the owner cancelling the job. Cancelling kills the running stage (and its containers). */
function watch(job) {
  let cancelled = false;
  const timer = setInterval(async () => {
    try {
      const st = await queue.poll({ jobId: job.id, expected: job.status });
      // Only a cancel (or a lease that already expired) stops the stage. A poll that raced with this worker's own transition
      // (e.g. implementing -> verifying) returns the previous status and must not look like a cancel.
      if (st === "cancelled" || st === "failed") { cancelled = true; say(`job ${job.id.slice(0, 8)} is now ${st}; stopping the stage`); supervisor.killAll(); }
      await queue.heartbeat({ state: "working", headSha: head, jobId: job.id, message: clean(`${job.status}: ${String(job.title).slice(0, 80)}`, 200) });
    } catch (e) { say(`(lease renewal failed: ${e.message})`); }
  }, 45_000);
  return { stop: () => clearInterval(timer), cancelled: () => cancelled };
}

async function sandboxValidation(job, stage) {
  await ev(job, stage, "running", "Checking the sandbox on this worker before any paid step (no key present).");
  const rt = await supervisor.run(NODE, ["scripts/agent/runtime-test.mjs"], { cwd: repoRoot, env: childEnv(process.env, {}), timeoutMs: 30 * 60_000, maxBytes: 64 * 1024 * 1024 });
  const ok = rt.code === 0 && /# OVERALL: PASS/.test(rt.stdout);
  console.log(stripTerminal(rt.stdout.split("\n").filter((l) => /^(# OVERALL|FAIL )/.test(l)).join("\n")));
  if (ok) await ev(job, stage, "passed", "Sandbox validation passed (isolation, network, secrets, cleanup).");
  return ok;
}

async function paid(scriptArgs) {
  const errOut = lineRedactor({ secrets: SECRETS.filter(Boolean), redact: stripTerminal, write: (t) => process.stderr.write(t) });
  const r = await supervisor.run(NODE, scriptArgs, { cwd: repoRoot, env: childEnv(keyEnv, { withKey: true, requests, deadlineMin: LIMITS.hardDeadlineMin }), timeoutMs: (LIMITS.hardDeadlineMin + 2) * 60_000, maxBytes: 32 * 1024 * 1024, holdStdinOpen: true, onStderr: (d) => errOut.push(d) });
  errOut.end();
  return { ...r, out: parseRunOutput(r.stdout), refusedBeforeRun: r.code === 2 && /REFUSED/.test(r.stderr) && !/"run_dir"/.test(r.stdout) };
}

const describeFailure = (out, r) => {
  const bits = [];
  if (out?.reason) bits.push(String(out.reason));
  if (out?.diagnosis?.category) bits.push(`diagnosis: ${out.diagnosis.category}`);
  if (Array.isArray(out?.problems) && out.problems.length) bits.push(out.problems.slice(0, 3).join("; "));
  if (r?.timedOut) bits.push("hard deadline reached");
  if (!bits.length) bits.push(refusalLine(r?.stderr) || `exit code ${r?.code}`);
  return bits.join(" | ");
};

let head = "";

async function investigate(job) {
  const built = buildInvestigationTask(job);
  if (!built.ok) return failJob(job, "investigating", `This request cannot be turned into a valid task: ${built.errors.slice(0, 4).join("; ")}`);
  const taskFile = jobFile(job.id, "investigate.task.json"); fs.writeFileSync(taskFile, JSON.stringify(built.task, null, 2), { mode: 0o600 });
  if (!(await sandboxValidation(job, "investigate"))) return failJob(job, "investigating", "The sandbox validation did not pass on the worker; nothing paid ran. Check the worker terminal.");
  await ev(job, "investigate", "running", `Investigation started: read-only sandbox, budget $${CRM_TASK_LIMITS.max_budget_usd.toFixed(2)}, ${LIMITS.hardDeadlineMin}-minute limit.`);
  const r = await paid(["scripts/agent/investigate.mjs", taskFile, "--ref", "HEAD", "--confirm-sha", confirmSha, "--exit-with-parent"]);
  const cost = await recordCost(job, "investigate", r.out, r.refusedBeforeRun);
  if (w.cancelled()) return ev(job, "investigate", "cancelled", "Stopped because the job was cancelled.");
  await ev(job, "investigate", r.out ? "finished" : "failed", `Investigation finished (${r.out?.status ?? "no report"}), model spend $${cost.usd.toFixed(4)}${cost.estimated ? " (estimated: usage not reported)" : ""}.`);
  const runDir = r.out?.run_dir && runDirAllowed(path.resolve(r.out.run_dir)) ? path.resolve(r.out.run_dir) : null;
  const reportFile = runDir && localFile(path.join(runDir, "investigation.json"));
  if (!reportFile) return failJob(job, "investigating", `The investigation produced no valid report: ${describeFailure(r.out, r)}`);
  const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  if (report.source_sha !== head || report.task_id !== built.task.id) return failJob(job, "investigating", "The report does not match this job and commit.");
  if (!safeForCrm(report, SECRETS)) return failJob(job, "investigating", "The report contained secret-shaped text, so it was not stored in the CRM. See the worker terminal.");
  const shared = { investigation: report, plan_summary: planSummaryFor(report), investigation_source_sha: head };
  if (report.status !== "ready") return blockJob(job, `Needs elevated review: ${report.elevated_reason || "a protected area must change"}. The AI Developer never changes protected code; a person has to make or approve that change.`, shared);
  const impl = buildImplementationTask({ job, report, sourceSha: head });
  if (!impl.ok) return blockJob(job, `The proposed change does not fit the safe scope for this area: ${impl.errors.slice(0, 5).join("; ")}`, shared);
  saveJob(job.id, { investigationFile: reportFile, investigationSha: head });
  await move(job, "investigating", "plan_ready", { ...shared, scoped_task: impl.task, scoped_task_sha256: taskSha256(impl.task) });
  await ev(job, "plan", "ready", `Plan ready for your review: ${impl.task.allowed_paths.length} file(s), required test ${impl.task.required_tests[0]}.`);
}

async function implement(job) {
  const task = job.scoped_task, sha = task ? taskSha256(task) : "";
  if (!sha || sha !== job.approved_task_sha256 || sha !== job.scoped_task_sha256) return failJob(job, "implementing", "The task does not match the plan you approved; nothing ran.");
  const v = validateTask(task); const scope = checkAreaScope(task, job.area);
  if (!v.ok || !scope.ok) return failJob(job, "implementing", `The approved task no longer passes the harness rules: ${[...v.errors, ...scope.problems].slice(0, 4).join("; ")}`);
  if (job.investigation_source_sha !== head) return failJob(job, "implementing", `main changed since the investigation (it was ${String(job.investigation_source_sha).slice(0, 12)}, now ${head.slice(0, 12)}). Use Retry to investigate again on the current main.`);
  const reportFile = localFile(loadState()[job.id]?.investigationFile);
  if (!reportFile) return failJob(job, "implementing", "The investigation files are not on this worker any more (the Codespace was recreated). Use Retry to investigate again.");
  const rv = revalidateReport({ reportFile, task: v.task, head });
  if (!rv.ok) return failJob(job, "implementing", `The investigation cannot be used: ${rv.problems.slice(0, 3).join("; ")}`);
  const taskFile = jobFile(job.id, "implement.task.json"); fs.writeFileSync(taskFile, canonicalJson(task), { mode: 0o600 });
  if (!(await sandboxValidation(job, "implement"))) return failJob(job, "implementing", "The sandbox validation did not pass on the worker; nothing paid ran. Check the worker terminal.");
  await ev(job, "implement", "running", `Implementation started: sandboxed, budget $${CRM_TASK_LIMITS.max_budget_usd.toFixed(2)}, up to ${task.max_repair_cycles} repair cycles, ${LIMITS.hardDeadlineMin}-minute limit.`);
  const r = await paid(["scripts/agent/run-agent.mjs", taskFile, "--investigation", reportFile, "--ref", "HEAD", "--confirm-sha", confirmSha, "--exit-with-parent"]);
  const cost = await recordCost(job, "implement", r.out, r.refusedBeforeRun);
  if (w.cancelled()) return ev(job, "implement", "cancelled", "Stopped because the job was cancelled.");
  await ev(job, "implement", r.out?.status === "passed" ? "finished" : "failed", `Implementation ${r.out?.status ?? "did not finish"} after ${Number(r.out?.attempts) || 0} attempt(s); model spend $${cost.usd.toFixed(4)}${cost.estimated ? " (estimated)" : ""}.`);
  const runDir = r.out?.run_dir && runDirAllowed(path.resolve(r.out.run_dir)) ? path.resolve(r.out.run_dir) : null;
  if (r.code !== 0 || !runDir || r.out?.status !== "passed") return failJob(job, "implementing", `The agent did not produce a passing change: ${describeFailure(r.out, r)}`);
  await move(job, "implementing", "verifying");
  await ev(job, "verify", "running", "Independent verification: policy judgement of the change, then tests and build in fresh no-network containers with no key.");
  const vr = await supervisor.run(NODE, ["scripts/agent/publish.mjs", runDir, taskFile, "--json-summary"], { cwd: repoRoot, env: childEnv(process.env, {}), timeoutMs: 3 * 60 * 60_000, maxBytes: 64 * 1024 * 1024 });
  if (w.cancelled()) return ev(job, "verify", "cancelled", "Stopped because the job was cancelled.");
  const summary = vr.code === 0 ? parseVerifiedSummary(vr.stdout) : null;
  if (!summary || summary.source_sha !== head) return failJob(job, "verifying", `Independent verification did not pass: ${refusalLine(vr.stderr) || `exit code ${vr.code}`}`);
  saveJob(job.id, { implementRunDir: runDir, implementTaskFile: taskFile });
  await move(job, "verifying", "review_ready", { verified_tree_sha: summary.tree, verification: verificationForCrm({ ...summary, sourceSha: summary.source_sha }) });
  await ev(job, "verify", "passed", `Verified: ${summary.totals.files} file(s), +${summary.totals.added} lines. Review the change, then approve publishing a draft pull request.`);
}

async function publishJob(job) {
  const st = loadState()[job.id] ?? {};
  const runDir = localFile(st.implementRunDir), taskFile = localFile(st.implementTaskFile);
  if (!runDir || !taskFile) return failJob(job, "publishing", "The verified change is not on this worker any more (the Codespace was recreated). Use Retry to start again.");
  let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(runDir, "meta.json"), "utf8")); } catch { /* checked below */ }
  if (meta?.source_sha !== head) return failJob(job, "publishing", `main changed since verification (now ${head.slice(0, 12)}). Use Retry to start again on the current main.`);
  if (taskSha256(JSON.parse(fs.readFileSync(taskFile, "utf8"))) !== job.approved_task_sha256) return failJob(job, "publishing", "The task file does not match the approved plan; nothing was published.");
  if (!job.publish_approved_tree_sha || job.publish_approved_tree_sha !== job.verified_tree_sha) return failJob(job, "publishing", "Publication was not approved for the verified change; nothing was published.");
  await ev(job, "publish", "running", "Re-verifying the approved change before publishing (no key).");
  const resources = makeResources(run);
  const mixed = (cmd, a, o) => (cmd === "docker" ? runAsync(cmd, a, o) : run(cmd, a, o));
  let p;
  try { assertToolingMatchesMain({ repoRoot, run }); p = await prepare({ repoRoot, runDir, hostTaskFile: taskFile, run: mixed, resources }); }
  catch (e) { resources.cleanup(); return failJob(job, "publishing", `Re-verification refused: ${e.message}`); }
  try {
    if (w.cancelled()) return ev(job, "publish", "cancelled", "Stopped because the job was cancelled.");
    if (!p.ok) return failJob(job, "publishing", `Re-verification failed at ${p.stage}: ${p.why}`);
    if (p.tree !== job.publish_approved_tree_sha) return failJob(job, "publishing", "The re-verified change differs from the one you approved; nothing was published.");
    await ev(job, "publish", "running", `Pushing ${p.branch} (one commit, the verified tree) and opening a DRAFT pull request.`);
    let out;
    try { out = publish({ repoRoot, prepared: p, run, bin: trust.bin }); }
    catch (e) {
      const pushed = /gh pr create|gh is not installed/.test(e.message);
      return failJob(job, "publishing", `${e.message}${pushed ? ` The branch was pushed; open the draft yourself: https://github.com/acts2man/facility-flow-desk/compare/main...${p.branch}?expand=1` : ""}`, pushed ? { pr_branch: p.branch } : {});
    }
    const url = PR_URL_RE.exec(String(out))?.[0];
    if (!url) return failJob(job, "publishing", "The branch was pushed but the pull request link was not recognised. Check GitHub.", { pr_branch: p.branch });
    await move(job, "publishing", "pr_open", { draft_pr_url: url, pr_branch: p.branch });
    await ev(job, "publish", "done", `Draft pull request opened: ${url}. Review it and its Netlify preview on GitHub; merging is your decision.`);
  } finally { resources.cleanup(); }
}

let w = { stop: () => {}, cancelled: () => false };
const STAGES = { investigating: investigate, implementing: implement, publishing: publishJob };
say(`ready; limits: ${requests} model requests per stage, $${CRM_TASK_LIMITS.max_budget_usd.toFixed(2)} per paid stage, ${LIMITS.hardDeadlineMin}-minute deadline. Polling every ${pollMs / 1000}s.`);
let exitCode = 0;
for (let handled = 0; ;) {
  const f = gitFacts(); head = f.head;
  const gate = checkHostedGit({ git: f, confirmSha });
  if (!f.fetched || !gate.ok) {
    const why = !f.fetched ? "could not fetch origin/main" : gate.problems.join("; ");
    say(`PAUSED: ${why}. Pull main, check the new commit on GitHub, and restart with --confirm-sha <new 12 characters>.`);
    try { await queue.heartbeat({ state: "paused", headSha: head, message: clean(`Paused: ${why}. Restart the worker on the new main commit.`, 400) }); } catch { /* best effort */ }
    exitCode = 6; break;
  }
  let job = null;
  try { job = await queue.claim({ headSha: head }); } catch (e) { say(`claim failed: ${e.message}`); }
  if (!job) {
    if (once && handled) break;
    try { await queue.heartbeat({ state: "idle", headSha: head, message: "Waiting for assignments." }); } catch (e) { say(`heartbeat failed: ${e.message}`); }
    await sleep(pollMs); continue;
  }
  handled++;
  say(`claimed ${job.id.slice(0, 8)} (${job.status}): ${String(job.title).slice(0, 80)}`);
  try { await queue.heartbeat({ state: "working", headSha: head, jobId: job.id, message: clean(`${job.status}: ${String(job.title).slice(0, 80)}`, 200) }); } catch { /* lease poll retries */ }
  const stage = STAGES[job.status];
  w = watch(job);
  try {
    if (!stage) await failJob(job, job.status, `The worker does not handle status ${job.status}.`);
    else await stage(job);
  } catch (e) {
    await failJob(job, job.status, `Worker error: ${e.message}`);
  } finally {
    w.stop(); supervisor.killAll();
    const c = cleanupNow();
    if (!c.ok) {
      const m = `CLEANUP FAILED: containers or networks may remain (${c.remaining}). A leftover gateway holds the API key. Delete the Codespace now and rotate the key.`;
      console.error(`[crm-worker] !!! ${m}`);
      await ev(job, "worker", "critical", m);
      try { await queue.heartbeat({ state: "stopped", headSha: head, message: m.slice(0, 400) }); } catch { /* best effort */ }
      exitCode = 5;
    }
  }
  if (exitCode || once) break;
}
if (exitCode === 0) { try { await queue.heartbeat({ state: "stopped", headSha: head, message: "Worker stopped." }); } catch { /* best effort */ } }
process.exit(exitCode);
