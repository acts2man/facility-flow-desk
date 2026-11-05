// The trusted verification runner. In the real container it runs as ROOT with exactly three capabilities (SETUID, SETGID, KILL) and
// starts EVERY piece of agent-authored code as an unprivileged user (uid/gid 10002). That separation is what makes the verdict
// trustworthy: the test user cannot signal, ptrace, read the memory/environment/descriptors of, or write to anything of the runner, the
// verifier code, the task definition or the dependencies. If the separation cannot be proven before the first test starts, nothing runs.
//
// Modes (one per fresh container):
//   verify-required  every required test file ran and every declared case passed        (FEATURE; also useful for BUGFIX)
//   verify-red       the regression test FAILED on the original code, with an assertion containing the task's expected_failure text
//   verify-green     the regression test ran and passed on the fixed code
//   verify           the task's test and verify commands exit 0
// The verdict is printed by this process only (the test user cannot reach its stdout) with the publisher's nonce.

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { commandEnv, runAll, spawnPlan } from "./cmd.mjs";
import { parseEvidence, evaluatePassed, evaluateRed } from "./evidence.mjs";

export const TEST_IDENTITY = { uid: 10002, gid: 10002 };
const CAP_KILL = 1n << 5n, CAP_SETGID = 1n << 6n, CAP_SETUID = 1n << 7n;
export const RUNNER_CAPS = CAP_KILL | CAP_SETGID | CAP_SETUID;

/** Pure: is this /proc/self/status the privileged runner we expect (root, exactly SETUID+SETGID+KILL, no-new-privs, seccomp)? */
export function checkRunnerStatus(status, { uid = 0 } = {}) {
  const why = [];
  if (uid !== 0) why.push("runner must be root so that the test user is a different user");
  const cap = /^CapEff:\s*([0-9a-f]+)/im.exec(status)?.[1];
  if (cap === undefined) why.push("cannot read capabilities"); else if (BigInt("0x" + cap) !== RUNNER_CAPS) why.push(`runner capabilities are not exactly SETUID+SETGID+KILL (${cap})`);
  if (!/^NoNewPrivs:\s*1/im.test(status)) why.push("no-new-privileges is not set");
  if (!/^Seccomp:\s*2/im.test(status)) why.push("seccomp filter is not active");
  return { ok: why.length === 0, why };
}

const spawnAs = (identity, cmd, args, opts = {}) => spawnSync(cmd, args, { ...opts, ...(identity ? { uid: identity.uid, gid: identity.gid } : {}) });

/** Run the isolation probe as the test user. Returns { ok, checks }. Fail closed on any problem. */
export function proveIsolation({ identity, probe = "/opt/agent/lib/isolationProbe.mjs", env = commandEnv(), probePaths }) {
  const r = spawnAs(identity, process.execPath, [probe], { env: probePaths ? { ...env, PROBE_PATHS: JSON.stringify(probePaths) } : env, encoding: "utf8", timeout: 20_000 });
  try { const d = JSON.parse(r.stdout); return { ok: r.status === 0 && d.checks.every((c) => c.ok) && d.uid === identity.uid, checks: d.checks }; }
  catch { return { ok: false, checks: [{ name: "isolation probe produced no result", ok: false }] }; }
}

/** One vitest run with the trusted reporter. The nonce travels on fd 3; the process is killed as a group when it ends or times out. */
export function runVitestEvidence({ files, cwd, identity, vitestBin = "/opt/deps/node_modules/vitest/vitest.mjs", reporter = "/opt/agent/vitest-reporter.mjs", timeoutMs = 15 * 60_000, nonce, env = commandEnv() }) {
  return new Promise((resolve) => {
    const args = [vitestBin, "run", ...files, `--reporter=${reporter}`, "--pool=forks", "--no-color", "--passWithNoTests=false"];
    const plan = spawnPlan(process.execPath, args, { cwd, identity });   // see spawnPlan: no cwd option when dropping privileges
    const child = spawn(plan.file, plan.args, { ...plan.opts, env, stdio: ["ignore", "pipe", "pipe", "pipe"], detached: true });
    let out = ""; let killed = false;
    const killGroup = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } };
    const timer = setTimeout(() => { killed = true; killGroup(); }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; if (out.length > 16_000_000) out = out.slice(-8_000_000); });
    child.stderr.on("data", () => {});
    child.stdio[3].on("error", () => {}); child.stdio[3].end(nonce);
    child.on("error", () => { clearTimeout(timer); resolve({ code: 127, evidence: null, killed }); });
    child.on("close", (code) => { clearTimeout(timer); killGroup(); resolve({ code: code ?? 1, evidence: parseEvidence(out, nonce), killed }); });
  });
}

const clip = (s, n) => String(s).slice(0, n);

/**
 * @param opts.workDir     the extracted tree
 * @param opts.task        validated task
 * @param opts.identity    unprivileged identity for ALL agent-authored code (null only in unit tests, with enforce=false)
 * @param opts.enforce     require proven separation (always true in the container)
 * @returns { ok, mode, details }
 */
export async function runVerification({ mode, task, workDir, identity, enforce = true, status, uid, probe, probePaths, vitestBin, reporter, timeoutMs, nonceFn }) {
  const fail = (why, details = {}) => ({ ok: false, mode, details: { why: clip(why, 300), ...details } });
  if (enforce) {
    if (!identity) return fail("no unprivileged test identity: refusing to run agent-authored code as the runner");
    const rs = checkRunnerStatus(status ?? fs.readFileSync("/proc/self/status", "utf8"), { uid: uid ?? process.getuid() });
    if (!rs.ok) return fail(`runner privileges: ${rs.why.join("; ")}`);
    const iso = proveIsolation({ identity, probe, probePaths });
    if (!iso.ok) return fail(`isolation not proven: ${iso.checks.filter((c) => !c.ok).map((c) => c.name).join("; ")}`);
  }
  const testEnv = commandEnv({ HOME: "/tmp" });
  const nonce = (nonceFn ?? (() => crypto.randomBytes(24).toString("hex")))();
  const read = (rel) => fs.readFileSync(path.join(workDir, rel), "utf8");   // read BEFORE any agent code runs

  if (mode === "verify") {
    const r = await runAll([...task.test_commands, ...task.verify_commands], { cwd: workDir, env: testEnv, timeoutMs: timeoutMs ?? 20 * 60_000, identity });
    return { ok: r.ok, mode, details: { steps: r.results.map((x) => ({ command: x.command, code: x.code })) } };
  }
  const files = mode === "verify-required" ? task.required_tests : [task.regression_test];
  if (!files?.length || files.some((f) => !f)) return fail("task names no required test");
  let texts; try { texts = Object.fromEntries(files.map((f) => [f, read(f)])); } catch { return fail("a required test file is missing from the tree"); }
  const run = await runVitestEvidence({ files, cwd: workDir, identity, vitestBin, reporter, timeoutMs: timeoutMs ?? 15 * 60_000, nonce, env: testEnv });
  if (run.killed) return fail("the test run hit its deadline");
  if (!run.evidence) return fail("no trusted evidence from the test run");

  const per = [];
  for (const f of files) {
    const v = mode === "verify-red" ? evaluateRed({ evidence: run.evidence, file: f, expectedFailure: task.expected_failure }) : evaluatePassed({ evidence: run.evidence, file: f, text: texts[f] });
    per.push({ file: f, ok: v.ok, why: v.why?.slice(0, 3), passed: v.passed, declared: v.declared, names: (v.names ?? v.failedNames ?? []).slice(0, 20).map((n) => clip(n, 120)) });
  }
  // exit code agreement: red needs a failing run, the others a passing run
  const codeOk = mode === "verify-red" ? run.code !== 0 : run.code === 0;
  return { ok: per.every((p) => p.ok) && codeOk, mode, details: { files: per, exit_code_consistent: codeOk } };
}
