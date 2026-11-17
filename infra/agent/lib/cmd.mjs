// Running commands inside the container: argv only (no shell), allowlisted, time-limited, output tail-limited.
// The environment passed to test commands deliberately contains NO model key and no proxy.

import { spawn } from "node:child_process";
import { isAllowedCommand } from "./task.mjs";

const TAIL = 6000;
const keepTail = (s) => (s.length > TAIL ? "…" + s.slice(-TAIL) : s);

export function commandEnv(extra = {}) {
  return { PATH: process.env.PATH, HOME: process.env.HOME ?? "/home/agent", CI: "1", NODE_ENV: "test", NODE_OPTIONS: "--disable-sigusr1", ...extra };
}

/**
 * How to start `bin args` in `cwd` as `identity`. Node's `cwd` spawn option makes the PARENT process chdir() before it drops to the child's uid; the
 * verification runner is root with only SETUID/SETGID/KILL (no DAC override) and the tree lives on a tmpfs private to the test user, so that
 * chdir fails with EACCES (and the step reports "command not found", code 127). So when an identity is given there is no `cwd` option: a
 * two-line trampoline does the `cd` AFTER the uid change and then execs the real command (same pid, same stdio incl. extra fds).
 */
export function spawnPlan(bin, args, { cwd, identity }) {
  if (!identity) return { file: bin, args, opts: { cwd } };
  return { file: "/bin/sh", args: ["-c", 'cd -- "$1" || exit 126; shift; exec "$@"', "sh", cwd, bin, ...args], opts: { uid: identity.uid, gid: identity.gid } };
}

/** Run one allowlisted project command. Never throws: failures are returned as { code !== 0 }. */
export function runCommand(command, { cwd, env, timeoutMs = 20 * 60_000, identity = null }) {
  timeoutMs = Math.max(1000, timeoutMs);
  return new Promise((resolve) => {
    if (!isAllowedCommand(command)) return resolve({ command, code: 126, ms: 0, tail: "command not allowed by the harness" });
    const [bin, ...args] = command.split(" ");
    const started = Date.now();
    let out = "";
    const plan = spawnPlan(bin, args, { cwd, identity });
    const child = spawn(plan.file, plan.args, { ...plan.opts, env: env ?? commandEnv(), stdio: ["ignore", "pipe", "pipe"], detached: true });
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
