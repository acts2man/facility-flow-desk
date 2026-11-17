// Red/green evidence for bug fixes. Runs ONE test file with vitest's JSON reporter and reads the counts from the reporter output
// captured by the trusted runner (never from a file the test code could have written).

import { spawn } from "node:child_process";
import { isAllowedCommand } from "./task.mjs";
import { commandEnv } from "./cmd.mjs";

export function parseVitestJson(out) {
  const s = String(out ?? ""), a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a === -1 || b < a) return null;
  let j; try { j = JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  if (typeof j.numFailedTests !== "number" || typeof j.numPassedTests !== "number") return null;
  const names = { failed: [], passed: [] };
  for (const f of j.testResults ?? []) for (const t of f.assertionResults ?? []) (t.status === "passed" ? names.passed : t.status === "failed" ? names.failed : []).push(t.fullName ?? t.title);
  return { failed: j.numFailedTests, passed: j.numPassedTests, total: j.numTotalTests, failedSuites: j.numFailedTestSuites ?? 0, names };
}

/** RED: the test ran and at least one real assertion failed (an import error or syntax error is NOT a reproduction). */
export const isRed = (r) => !!r && r.failed >= 1;
/** GREEN: it ran, something passed, nothing failed and no suite errored. */
export const isGreen = (r) => !!r && r.failed === 0 && r.passed >= 1 && r.failedSuites === 0;

export function runRegression({ file, cwd, timeoutMs = 10 * 60_000 }) {
  const command = `npx vitest run ${file} --reporter=json`;
  return new Promise((resolve) => {
    if (!isAllowedCommand(command)) return resolve({ code: 126, result: null });
    const [bin, ...args] = command.split(" ");
    let out = "";
    const child = spawn(bin, args, { cwd, env: commandEnv(), stdio: ["ignore", "pipe", "ignore"], detached: true });
    const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; if (out.length > 8_000_000) out = out.slice(-4_000_000); });
    child.on("error", () => { clearTimeout(timer); resolve({ code: 127, result: null }); });
    child.on("close", (code) => { clearTimeout(timer); try { process.kill(-child.pid, "SIGKILL"); } catch { /* none left */ } resolve({ code: code ?? 1, result: parseVitestJson(out) }); });
  });
}

/** Both the reporter output AND the process exit code must agree (stdout alone can be forged by test code). */
export const redOk = (run) => !!run && run.code !== 0 && isRed(run.result);
export const greenOk = (run) => !!run && run.code === 0 && isGreen(run.result);
