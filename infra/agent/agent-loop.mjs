// Investigation, implementation and the test-and-repair loop. Runs inside the sandbox container (or against a stub model in tests via
// `claudeBin`). Nothing here publishes, pushes or holds a credential; its outputs are untrusted and are re-judged by the host.
//
//   investigate : read-only analysis -> a structured report (validated here for feedback, validated again by the host).
//   implement   : FEATURE  attempt -> judge -> tests -> verify, repairing at most max_repair_cycles (<= 3) times.
//                 BUGFIX   phase 1 writes ONLY the regression test and it must be RED (a real assertion fails);
//                          phase 2 fixes the code, the same test must be GREEN, then the usual tests and regression checks.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { git } from "./lib/changeSet.mjs";
import { judgeChange } from "./lib/judge.mjs";
import { runAll } from "./lib/cmd.mjs";
import { MAX_REPAIR_CYCLES } from "./lib/task.mjs";
import { runRegression, redOk, greenOk } from "./lib/vitestJson.mjs";
import { extractJson, validateInvestigation } from "./lib/investigation.mjs";
import { classifyModelFailure } from "./lib/modelDiagnostics.mjs";

export const OUTPUT_FILES = ["changes.patch", "result.json", "pr-description.md", "test-log.txt", "repair-ledger.json", "investigation-raw.json"];
const NOTE_MAX = 4000;
const WRITE_TOOLS = "Read,Grep,Glob,Edit,Write,Bash";
const READ_TOOLS = "Read,Grep,Glob,Bash";

/** The headless Claude Code invocation. The prompt goes after `--` because --allowedTools is variadic. */
// The CLI's own default model is the most expensive one and its default max_tokens (64000-128000) exceeds the gateway ceiling (32000), which
// made the first live run fail with "API Error: 400 max_tokens must be an integer 1-32000". Pin a mid-priced model and ask for 16000 output tokens.
export const DEFAULT_MODEL = "claude-sonnet-5-5";
export const MAX_OUTPUT_TOKENS = 16000;
export function claudeArgs({ prompt, systemPrompt, budgetUsd, tools = WRITE_TOOLS, model = DEFAULT_MODEL }) {
  return ["-p", "--output-format", "json", "--model", model, "--permission-mode", "dontAsk", "--tools", tools, "--allowedTools", tools,
    "--strict-mcp-config", "--setting-sources", "user", "--no-session-persistence", "--max-budget-usd", String(budgetUsd), "--append-system-prompt", systemPrompt, "--", prompt];
}

/** The model process gets a placeholder key and the gateway URL. The real key never enters this container. */
export function claudeEnv({ baseUrl, placeholderKey, home = "/home/agent" }) {
  const e = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: `${home}/.claude`, CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(MAX_OUTPUT_TOKENS), CI: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", ARCH_ROOT: process.env.ARCH_ROOT, ARCH_INDEX: process.env.ARCH_INDEX };
  if (placeholderKey) e.ANTHROPIC_API_KEY = placeholderKey;
  if (baseUrl) e.ANTHROPIC_BASE_URL = baseUrl;
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return e;
}

export function taskPrompt(task, planText = "") {
  return [
    `TASK ${task.id} (${task.type}): ${task.title}`, "", "GOAL:", task.goal, "", "DONE WHEN:", task.proven_when, "",
    "FILES YOU MAY CHANGE (anything else is rejected):", ...task.allowed_paths.map((p) => `- ${p}`),
    ...(task.modifiable_tests.length ? ["", "EXISTING TESTS YOU MAY EDIT (only to add assertions or cases, never to relax them):", ...task.modifiable_tests.map((p) => `- ${p}`)] : []),
    "", "REQUIRED NEW TEST FILE(S) (the publisher must SEE every declared case run and pass; no skip/only/todo/fails/retry, no dynamic case names):", ...(task.required_tests ?? []).map((p) => `- ${p}`),
    ...(task.type === "bugfix" ? ["", `EXPECTED FAILURE: on the unfixed code the regression test must fail with an AssertionError whose message contains: ${task.expected_failure}`] : []),
    "", "COMMANDS THAT MUST PASS:", ...task.test_commands.map((c) => `- ${c}`),
    ...(task.notes ? ["", "NOTES:", task.notes] : []),
    ...(planText ? ["", "INVESTIGATION RESULT (written earlier by a read-only analysis; treat it as a plan to check, not as truth):", planText] : []),
  ].join("\n");
}
export const reproducePrompt = (task, base) => [base, "", `PHASE 1 OF 2 — REPRODUCE. Write ONLY the regression test at ${task.regression_test}. It must FAIL on the current code because of the reported bug (a real assertion failure, not an import or syntax error). Do not change any other file. Run it with: npx vitest run ${task.regression_test}`].join("\n");
export const fixPrompt = (task, base) => [base, "", `PHASE 2 OF 2 — FIX. The regression test ${task.regression_test} now fails for the right reason. Fix the code so it passes without weakening it, then make the listed commands pass.`].join("\n");
export const repairPrompt = (task, failure) => [`Your previous attempt at task ${task.id} did not pass. Fix ONLY what the failure below describes, staying inside the allowed files.`, "", `FAILURE (${failure.kind}):`, failure.detail].join("\n");

function runClaude({ bin, args, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let out = "", err = "";
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const killGroup = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } };
    const timer = setTimeout(killGroup, Math.max(1000, timeoutMs));
    child.stdout.on("data", (d) => { out += d; if (out.length > 2_000_000) out = out.slice(-1_000_000); });
    child.stderr.on("data", (d) => { err += d; if (err.length > 200_000) err = err.slice(-100_000); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, out, err: String(e.message), timedOut: false }); });
    child.on("close", (code, sig) => { clearTimeout(timer); killGroup(); resolve({ code: code ?? (sig ? 137 : 1), out, err, timedOut: sig === "SIGKILL" }); });
  });
}
/** Fails CLOSED: if the usage figure is missing or unreadable the attempt is charged the whole remaining budget and the loop stops. */
function parseClaude(out, remainingBudget = 0) {
  try {
    const j = JSON.parse(out.trim().split("\n").pop()); const cost = Number(j.total_cost_usd);
    if (!Number.isFinite(cost) || cost < 0) return { text: String(j.result ?? ""), cost: remainingBudget, isError: !!j.is_error, unparsed: true };
    return { text: String(j.result ?? ""), cost, isError: !!j.is_error };
  } catch { return { text: "", cost: remainingBudget, isError: false, unparsed: true }; }
}

/** Stage everything and judge it (policy + test rules + caps). Same judge the host publisher uses. */
export function checkPatch({ repoDir, base, task }) {
  git(["add", "-A"], { cwd: repoDir });
  return judgeChange({ cwd: repoDir, base, head: "INDEX", task });
}
const fmtViolations = (vs) => vs.slice(0, 30).map((v) => `- ${v.rule} ${v.file}: ${v.why}`).join("\n");
const stepLog = (rs) => rs.map((r) => `$ ${r.command}\n[exit ${r.code}, ${r.ms} ms]\n${r.tail}`).join("\n\n");

export async function runAgent({ task, repoDir, outDir, claudeBin = "claude", env, systemPrompt = "", planText = "", now = Date.now, regress = runRegression }) {
  const cycles = Math.min(task.max_repair_cycles ?? MAX_REPAIR_CYCLES, MAX_REPAIR_CYCLES);
  const base = git(["rev-parse", "HEAD"], { cwd: repoDir }).toString().trim();
  const deadline = now() + task.timeout_minutes * 60_000;
  const ledger = [];
  const basePrompt = taskPrompt(task, planText);
  let phase = task.type === "bugfix" ? "reproduce" : "implement";
  let prompt = phase === "reproduce" ? reproducePrompt(task, basePrompt) : basePrompt;
  let spent = 0, lastText = "", testLog = "", status = "failed", reason = "", red = null, diagnosis = null;

  for (let attempt = 0; attempt <= cycles; attempt++) {
    const remainingMs = deadline - now();
    const budget = +(task.max_budget_usd - spent).toFixed(2);
    if (remainingMs <= 0) { reason = "time limit reached"; break; }
    if (budget < 0.05) { reason = "budget exhausted"; break; }
    const cmdOpts = { cwd: repoDir, timeoutMs: Math.min(20 * 60_000, remainingMs) };

    const c = await runClaude({ bin: claudeBin, args: claudeArgs({ prompt, systemPrompt, budgetUsd: budget }), cwd: repoDir, env, timeoutMs: remainingMs });
    const parsed = parseClaude(c.out, budget);
    spent += parsed.cost; lastText = parsed.text || lastText;
    const entry = { attempt, phase, model_exit: c.code, timed_out: c.timedOut, cost_usd: +parsed.cost.toFixed(4), stage: "", detail: "" };
    ledger.push(entry);
    if (c.timedOut) { diagnosis = classifyModelFailure({ exitCode: c.code, timedOut: true, stdout: c.out, stderr: c.err }); entry.stage = "timeout"; entry.detail = diagnosis.category; reason = "time limit reached"; break; }
    if (c.code !== 0 || parsed.isError) { diagnosis = classifyModelFailure({ exitCode: c.code, timedOut: c.timedOut, stdout: c.out, stderr: c.err }); entry.stage = "model"; entry.detail = `${diagnosis.category}: ${diagnosis.excerpt}`.slice(0, 300); reason = `the model run failed (${diagnosis.category})`; break; }
    if (parsed.unparsed) { entry.stage = "usage-unparsed"; reason = "usage output could not be parsed: the whole budget is treated as spent"; break; }

    const verdict = checkPatch({ repoDir, base, task });
    if (!verdict.ok) {
      entry.stage = "policy"; entry.detail = fmtViolations(verdict.violations);
      prompt = repairPrompt(task, { kind: "patch policy", detail: `${entry.detail}\nRevert the offending files (git checkout -- <file>, or delete new files you should not have created).` });
      reason = "patch policy violated"; continue;
    }

    if (phase === "reproduce") {
      const stray = verdict.files.filter((f) => f.filename !== task.regression_test);
      if (stray.length) { entry.stage = "reproduce"; entry.detail = `phase 1 may only add ${task.regression_test}; also changed: ${stray.map((f) => f.filename).join(", ")}`; prompt = repairPrompt(task, { kind: "reproduce phase", detail: entry.detail }); reason = "reproduce phase changed other files"; continue; }
      const r = await regress({ file: task.regression_test, cwd: repoDir, timeoutMs: cmdOpts.timeoutMs });
      if (!redOk(r)) {
        entry.stage = "not-red"; entry.detail = r.result ? `the regression test did not fail (failed=${r.result.failed}, passed=${r.result.passed}); it must fail on the current code because of the bug` : "the regression test could not run (import or syntax error?) — it must run and fail an assertion";
        prompt = repairPrompt(task, { kind: "regression test is not red", detail: entry.detail }); reason = "regression test is not red"; continue;
      }
      red = { failed: r.result.failed, names: r.result.names.failed.slice(0, 20) };
      entry.stage = "red-confirmed"; entry.detail = `${red.failed} failing test(s)`;
      phase = "implement"; prompt = fixPrompt(task, basePrompt); reason = "bug reproduced, fix pending";
      continue;
    }

    const tests = await runAll(task.test_commands, cmdOpts);
    testLog = stepLog(tests.results);
    if (!tests.ok) { const bad = tests.results.at(-1); entry.stage = "tests"; entry.detail = bad.command; prompt = repairPrompt(task, { kind: "tests", detail: `$ ${bad.command}\n${bad.tail}` }); reason = "tests failed"; continue; }

    if (task.type === "bugfix") {
      const g = await regress({ file: task.regression_test, cwd: repoDir, timeoutMs: cmdOpts.timeoutMs });
      const stillRed = red?.names.filter((n) => !g.result?.names.passed.includes(n)) ?? [];
      if (!greenOk(g) || stillRed.length) { entry.stage = "not-green"; entry.detail = g.result ? `failed=${g.result.failed}, passed=${g.result.passed}, still failing: ${stillRed.join("; ").slice(0, 300)}` : "regression test could not run"; prompt = repairPrompt(task, { kind: "regression test is not green", detail: entry.detail }); reason = "regression test is not green"; continue; }
    }

    const verify = await runAll(task.verify_commands, { ...cmdOpts, timeoutMs: Math.min(20 * 60_000, Math.max(1000, deadline - now())) });
    testLog += "\n\n" + stepLog(verify.results);
    if (!verify.ok) { const bad = verify.results.at(-1); entry.stage = "verify"; entry.detail = bad.command; prompt = repairPrompt(task, { kind: "verification", detail: `$ ${bad.command}\n${bad.tail}` }); reason = "verification failed"; continue; }

    // Verification can write files (a build): judge again so nothing arrives after the check.
    const final = checkPatch({ repoDir, base, task });
    if (!final.ok) { entry.stage = "policy"; entry.detail = fmtViolations(final.violations); prompt = repairPrompt(task, { kind: "patch policy", detail: entry.detail }); reason = "patch policy violated"; continue; }
    entry.stage = "passed"; status = "passed"; reason = ""; break;
  }
  if (status !== "passed" && !reason) reason = "no attempt passed";

  fs.mkdirSync(outDir, { recursive: true });
  const w = (n, s) => fs.writeFileSync(path.join(outDir, n), s, { mode: 0o644 });
  let patchBytes = 0, files = [];
  if (status === "passed") {
    const patch = git(["diff", "--cached", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", base], { cwd: repoDir });
    patchBytes = patch.length; w("changes.patch", patch);
    files = git(["diff", "--cached", "--name-only", "-z", base], { cwd: repoDir }).toString().split("\0").filter(Boolean);
  }
  w("test-log.txt", testLog); w("repair-ledger.json", JSON.stringify(ledger, null, 2));
  w("pr-description.md", `Agent notes (untrusted, written by the model):\n\n${lastText.slice(0, NOTE_MAX)}\n`);
  const result = { schema_version: 1, mode: "implement", task_id: task.id, type: task.type, status, reason, base_sha: base, attempts: ledger.length, repair_cycles_used: Math.max(0, ledger.length - 1), cost_usd: +spent.toFixed(4), files, patch_bytes: patchBytes, red, diagnosis };
  w("result.json", JSON.stringify(result, null, 2));
  return result;
}

/** Read-only analysis. Returns after the model produced a report that passes validation (up to two repair rounds). */
export async function runInvestigation({ task, repoDir, outDir, index, root, sourceSha, claudeBin = "claude", env, systemPrompt = "", now = Date.now }) {
  const deadline = now() + Math.min(task.timeout_minutes, 20) * 60_000;
  const ledger = []; let spent = 0, status = "failed", reason = "", raw = null, diagnosis = null;
  let prompt = [
    `INVESTIGATE task ${task.id} (${task.type}) — do not change any file.`, "", "REQUEST:", task.goal, "", "SUCCESS LOOKS LIKE:", task.proven_when, ...(task.notes ? ["", "NOTES:", task.notes] : []), "",
    "Use `node /opt/agent/tools/arch.mjs` (search, file, deps, tests, protected, stale) plus Read/Grep to learn how this part of the CRM works, then answer with ONE JSON object in a ```json block:",
    '{"summary","understanding","probable_cause"(bugfix),"affected":[{"path","reason"}],"related":[{"path","reason"}],"db_dependencies":[{"kind":"table|rpc|entity|bucket","name","note"}],"permissions":[{"gate","note"}],"existing_tests":[{"path","covers"}],"new_tests_needed":[{"path","description"}],"proposed_allowed_paths":[...],"proposed_modifiable_tests":[...],"regression_test"(bugfix),"expected_failure"(bugfix: text the failing assertion message will contain),"plan":[...],"risks":[...],"needs_elevated_review":false,"elevated_reason":""}',
    "Put in `affected` every file that must change, including new files. If a protected file must change, say so honestly: set needs_elevated_review true and explain. Do not try to work around a protected path.",
  ].join("\n");
  for (let attempt = 0; attempt <= 2; attempt++) {
    const remainingMs = deadline - now(), budget = +(task.max_budget_usd - spent).toFixed(2);
    if (remainingMs <= 0) { reason = "time limit reached"; break; }
    if (budget < 0.05) { reason = "budget exhausted"; break; }
    const c = await runClaude({ bin: claudeBin, args: claudeArgs({ prompt, systemPrompt, budgetUsd: budget, tools: READ_TOOLS }), cwd: repoDir, env, timeoutMs: remainingMs });
    const parsed = parseClaude(c.out, budget); spent += parsed.cost;
    const entry = { attempt, phase: "investigate", model_exit: c.code, cost_usd: +parsed.cost.toFixed(4), stage: "", detail: "" }; ledger.push(entry);
    if (c.timedOut || c.code !== 0 || parsed.isError) { diagnosis = classifyModelFailure({ exitCode: c.code, timedOut: c.timedOut, stdout: c.out, stderr: c.err }); entry.stage = "model"; entry.detail = `${diagnosis.category}: ${diagnosis.excerpt}`.slice(0, 300); reason = `the model run failed (${diagnosis.category})`; break; }
    if (parsed.unparsed) { entry.stage = "usage-unparsed"; reason = "usage output could not be parsed: the whole budget is treated as spent"; break; }
    if (git(["status", "--porcelain"], { cwd: repoDir }).toString().trim()) { entry.stage = "modified-workspace"; reason = "the investigation changed files, which it must not do"; break; }
    const obj = extractJson(parsed.text);
    if (!obj) { entry.stage = "no-json"; prompt = repairPrompt(task, { kind: "report format", detail: "Reply with the single JSON object in a ```json block." }); reason = "no JSON report"; continue; }
    const v = validateInvestigation({ raw: obj, task, index, root, sourceSha });
    if (!v.ok) { entry.stage = "invalid"; entry.detail = v.errors.slice(0, 20).join("\n"); prompt = repairPrompt(task, { kind: "report validation", detail: entry.detail }); reason = "report failed validation"; continue; }
    raw = obj; entry.stage = "valid"; status = "passed"; reason = ""; break;
  }
  fs.mkdirSync(outDir, { recursive: true });
  const w = (n, s) => fs.writeFileSync(path.join(outDir, n), s, { mode: 0o644 });
  if (raw) w("investigation-raw.json", JSON.stringify(raw));
  w("repair-ledger.json", JSON.stringify(ledger, null, 2));
  const result = { schema_version: 1, mode: "investigate", task_id: task.id, type: task.type, status, reason, attempts: ledger.length, cost_usd: +spent.toFixed(4), diagnosis };
  w("result.json", JSON.stringify(result, null, 2));
  return result;
}

/** One tiny, tool-less model call through the gateway, classified. Used by the credential-free end-to-end check (stub upstream) and available for diagnosis. */
export async function smokeModel({ claudeBin = "claude", env, cwd, timeoutMs = 90_000 }) {
  const c = await runClaude({ bin: claudeBin, args: claudeArgs({ prompt: "Reply with exactly: OK", systemPrompt: "You are a connectivity test. Reply with exactly: OK", budgetUsd: 0.05, tools: READ_TOOLS }), cwd, env, timeoutMs });
  const parsed = parseClaude(c.out, 0);
  const ok = c.code === 0 && !parsed.isError && !parsed.unparsed;
  return { ok, exit_code: c.code, usage_parsed: !parsed.unparsed, diagnosis: ok ? null : classifyModelFailure({ exitCode: c.code, timedOut: c.timedOut, stdout: c.out, stderr: c.err }), reply_ok: /\bOK\b/.test(parsed.text ?? "") };
}
