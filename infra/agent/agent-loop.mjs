// Test-and-repair loop. Runs inside the agent container (or against a stub model in tests via `claudeBin`).
//
//   attempt 0: the agent implements the task. Then the loop checks the patch against the policy and runs the task's test and
//   verify commands. On any failure the failure is fed back and the agent repairs it, at most `max_repair_cycles` (<= 3) times.
//   The result is a patch and a ledger. The loop never publishes, never pushes, and has no credentials to do so.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { changedFiles, addedLinesByFile, git } from "./lib/changeSet.mjs";
import { evaluatePatch } from "./lib/policy.mjs";
import { runAll } from "./lib/cmd.mjs";
import { MAX_REPAIR_CYCLES } from "./lib/task.mjs";

export const OUTPUT_FILES = ["changes.patch", "result.json", "pr-description.md", "test-log.txt", "repair-ledger.json"];
const NOTE_MAX = 4000;

/** The headless Claude Code invocation. Prompt goes after `--` because --allowedTools is variadic. */
export function claudeArgs({ prompt, systemPrompt, budgetUsd }) {
  const tools = "Read,Grep,Glob,Edit,Write,Bash";
  return [
    "-p", "--output-format", "json", "--permission-mode", "dontAsk",
    "--tools", tools, "--allowedTools", tools,
    "--strict-mcp-config", "--setting-sources", "user", "--no-session-persistence",
    "--max-budget-usd", String(budgetUsd), "--append-system-prompt", systemPrompt, "--", prompt,
  ];
}

export function claudeEnv({ apiKey, proxy, home = "/home/agent" }) {
  const e = {
    PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: `${home}/.claude`, CI: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1",
  };
  if (apiKey) e.ANTHROPIC_API_KEY = apiKey;
  if (proxy) { e.HTTPS_PROXY = proxy; e.HTTP_PROXY = proxy; e.https_proxy = proxy; e.http_proxy = proxy; }
  return e;
}

export function taskPrompt(task) {
  return [
    `TASK ${task.id}: ${task.title}`, "", "GOAL:", task.goal, "", "DONE WHEN:", task.proven_when, "",
    "FILES YOU MAY CHANGE (anything else is rejected):", ...task.allowed_paths.map((p) => `- ${p}`), "",
    "COMMANDS THAT MUST PASS:", ...task.test_commands.map((c) => `- ${c}`), ...(task.notes ? ["", "NOTES:", task.notes] : []),
  ].join("\n");
}

export function repairPrompt(task, failure) {
  return [
    `Your previous attempt at task ${task.id} did not pass. Fix ONLY what the failure below describes, staying inside the allowed files.`,
    "", `FAILURE (${failure.kind}):`, failure.detail,
  ].join("\n");
}

function runClaude({ bin, args, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let out = "", err = "";
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; if (out.length > 2_000_000) out = out.slice(-1_000_000); });
    child.stderr.on("data", (d) => { err += d; if (err.length > 200_000) err = err.slice(-100_000); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, out, err: String(e.message), timedOut: false }); });
    child.on("close", (code, sig) => { clearTimeout(timer); resolve({ code: code ?? (sig ? 137 : 1), out, err, timedOut: sig === "SIGKILL" }); });
  });
}

function parseClaude(out) {
  try { const j = JSON.parse(out.trim().split("\n").pop()); return { text: String(j.result ?? ""), cost: Number(j.total_cost_usd) || 0, isError: !!j.is_error }; }
  catch { return { text: "", cost: 0, isError: false }; }
}

/** Stage everything and judge it against the policy. Returns { ok, violations, files, totals }. */
export function checkPatch({ repoDir, base, task }) {
  git(["add", "-A"], { cwd: repoDir });
  const files = changedFiles({ cwd: repoDir, base, head: "INDEX" });
  const added = addedLinesByFile({ cwd: repoDir, base, head: "INDEX", files });
  if (added === null) return { ok: false, files, totals: { files: files.length, added: 0 }, violations: [{ rule: "unreadable", file: '""', why: "a diff could not be read" }] };
  return { ...evaluatePatch({ files, task, added }), files };
}

const fmtViolations = (vs) => vs.slice(0, 30).map((v) => `- ${v.rule} ${v.file}: ${v.why}`).join("\n");

export async function runAgent({ task, repoDir, outDir, claudeBin = "claude", env, systemPrompt = "", now = Date.now }) {
  const cycles = Math.min(task.max_repair_cycles ?? MAX_REPAIR_CYCLES, MAX_REPAIR_CYCLES);
  const base = git(["rev-parse", "HEAD"], { cwd: repoDir }).toString().trim();
  const deadline = now() + task.timeout_minutes * 60_000;
  const ledger = [];
  let spent = 0, prompt = taskPrompt(task), lastText = "", testLog = "", status = "failed", reason = "";

  for (let attempt = 0; attempt <= cycles; attempt++) {
    const remainingMs = deadline - now();
    const budget = +(task.max_budget_usd - spent).toFixed(2);
    if (remainingMs <= 0) { reason = "time limit reached"; break; }
    if (budget < 0.05) { reason = "budget exhausted"; break; }

    const c = await runClaude({ bin: claudeBin, args: claudeArgs({ prompt, systemPrompt, budgetUsd: budget }), cwd: repoDir, env, timeoutMs: remainingMs });
    const parsed = parseClaude(c.out);
    spent += parsed.cost; lastText = parsed.text || lastText;
    const entry = { attempt, model_exit: c.code, timed_out: c.timedOut, cost_usd: +parsed.cost.toFixed(4), stage: "", detail: "" };
    ledger.push(entry);
    if (c.timedOut) { entry.stage = "timeout"; reason = "time limit reached"; break; }
    if (c.code !== 0 || parsed.isError) { entry.stage = "model"; entry.detail = (c.err || parsed.text).slice(-500); reason = "the model run failed"; break; }

    const policy = checkPatch({ repoDir, base, task });
    if (!policy.ok) {
      entry.stage = "policy"; entry.detail = fmtViolations(policy.violations);
      prompt = repairPrompt(task, { kind: "patch policy", detail: `${fmtViolations(policy.violations)}\nRevert the offending files (git checkout -- <file>, or delete new files you should not have created).` });
      reason = "patch policy violated"; continue;
    }
    const tests = await runAll(task.test_commands, { cwd: repoDir });
    testLog = tests.results.map((r) => `$ ${r.command}\n[exit ${r.code}, ${r.ms} ms]\n${r.tail}`).join("\n\n");
    if (!tests.ok) {
      const bad = tests.results.at(-1);
      entry.stage = "tests"; entry.detail = bad.command;
      prompt = repairPrompt(task, { kind: "tests", detail: `$ ${bad.command}\n${bad.tail}` });
      reason = "tests failed"; continue;
    }
    const verify = await runAll(task.verify_commands, { cwd: repoDir });
    testLog += "\n\n" + verify.results.map((r) => `$ ${r.command}\n[exit ${r.code}, ${r.ms} ms]\n${r.tail}`).join("\n\n");
    if (!verify.ok) {
      const bad = verify.results.at(-1);
      entry.stage = "verify"; entry.detail = bad.command;
      prompt = repairPrompt(task, { kind: "verification", detail: `$ ${bad.command}\n${bad.tail}` });
      reason = "verification failed"; continue;
    }
    // Verification may have written files (e.g. a build); re-judge the patch so nothing sneaks in after the check.
    const final = checkPatch({ repoDir, base, task });
    if (!final.ok) { entry.stage = "policy"; entry.detail = fmtViolations(final.violations); prompt = repairPrompt(task, { kind: "patch policy", detail: entry.detail }); reason = "patch policy violated"; continue; }
    entry.stage = "passed"; status = "passed"; reason = ""; break;
  }

  fs.mkdirSync(outDir, { recursive: true });
  const w = (n, s) => fs.writeFileSync(path.join(outDir, n), s, { mode: 0o644 });
  let patchBytes = 0, files = [];
  if (status === "passed") {
    const patch = git(["diff", "--cached", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", base], { cwd: repoDir });
    patchBytes = patch.length; w("changes.patch", patch);
    files = changedFiles({ cwd: repoDir, base, head: "INDEX" }).map((f) => f.filename);
  }
  w("test-log.txt", testLog);
  w("repair-ledger.json", JSON.stringify(ledger, null, 2));
  w("pr-description.md", `Agent notes (untrusted, written by the model):\n\n${lastText.slice(0, NOTE_MAX)}\n`);
  const result = { schema_version: 1, task_id: task.id, status, reason, base_sha: base, attempts: ledger.length, repair_cycles_used: Math.max(0, ledger.length - 1), cost_usd: +spent.toFixed(4), files, patch_bytes: patchBytes };
  w("result.json", JSON.stringify(result, null, 2));
  return result;
}
