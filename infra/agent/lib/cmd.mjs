// Running commands inside the container: argv only (no shell), allowlisted, time-limited, output tail-limited.
// The environment passed to test commands deliberately contains NO model key and no proxy.

import { spawn } from "node:child_process";
import { isAllowedCommand } from "./task.mjs";

const TAIL = 6000;
const keepTail = (s) => (s.length > TAIL ? "…" + s.slice(-TAIL) : s);

export function commandEnv(extra = {}) {
  return { PATH: process.env.PATH, HOME: process.env.HOME ?? "/home/agent", CI: "1", NODE_ENV: "test", NODE_OPTIONS: "--disable-sigusr1", ...extra };
}

/** Run one allowlisted project command. Never throws: failures are returned as { code !== 0 }. */
export function runCommand(command, { cwd, env, timeoutMs = 20 * 60_000, identity = null }) {
  timeoutMs = Math.max(1000, timeoutMs);
  return new Promise((resolve) => {
    if (!isAllowedCommand(command)) return resolve({ command, code: 126, ms: 0, tail: "command not allowed by the harness" });
    const [bin, ...args] = command.split(" ");
    const started = Date.now();
    let out = "";
    const child = spawn(bin, args, { cwd, env: env ?? commandEnv(), stdio: ["ignore", "pipe", "pipe"], detached: true, ...(identity ? { uid: identity.uid, gid: identity.gid } : {}) });
    const add = (d) => { out += d; if (out.length > TAIL * 4) out = out.slice(-TAIL * 2); };
    child.stdout.on("data", add); child.stderr.on("data", add);
    const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } add(`\n[harness] killed after ${Math.round(timeoutMs / 1000)}s\n`); }, timeoutMs);
    child.on("error", (err) => { clearTimeout(timer); resolve({ command, code: 127, ms: Date.now() - started, tail: String(err.message) }); });
    child.on("close", (code, signal) => { clearTimeout(timer); try { process.kill(-child.pid, "SIGKILL"); } catch { /* none left */ } resolve({ command, code: code ?? (signal ? 137 : 1), ms: Date.now() - started, tail: keepTail(out) }); });
  });
}

/** Run commands in order and stop at the first failure. */
export async function runAll(commands, opts) {
  const results = [];
  for (const c of commands) {
    const r = await runCommand(c, opts);
    results.push(r);
    if (r.code !== 0) break;
  }
  return { ok: results.length === commands.length && results.every((r) => r.code === 0), results };
}
