// Process supervision for the hosted scripts. Every child is started in its OWN process group (detached), so an interrupt can kill the child
// AND everything it spawned (run-agent -> docker CLI clients, runtime-test, publish.mjs) before cleanup runs. A child that is still alive
// would otherwise keep the model key in its memory/environment after its parent is gone.
import { spawn } from "node:child_process";

export const killGroup = (pid, sig = "SIGKILL") => { try { process.kill(-pid, sig); return true; } catch { return false; } };

export function makeSupervisor() {
  const live = new Set();
  return {
    count: () => live.size,
    /** Kill every active process group (child + descendants). */
    killAll(sig = "SIGKILL") { for (const pid of [...live]) killGroup(pid, sig); live.clear(); },
    /** @returns Promise<{code, signal, timedOut, stdout, stderr, truncated}> */
    run(cmd, args, { env, cwd, timeoutMs, maxBytes = 8 * 1024 * 1024, onStdout, onStderr, holdStdinOpen = false } = {}) {
      return new Promise((resolve) => {
        const child = spawn(cmd, args, { env, cwd, detached: true, stdio: [holdStdinOpen ? "pipe" : "ignore", "pipe", "pipe"] });
        if (child.pid) live.add(child.pid);
        let out = "", err = "", truncated = false, timedOut = false;
        const add = (cur, d) => { const n = cur + d; if (n.length <= maxBytes) return n; truncated = true; const t = n.slice(n.length - maxBytes); const nl = t.indexOf("\n"); return nl === -1 ? "" : t.slice(nl + 1); };   // keep the END: the result JSON is printed last
        child.stdout.on("data", (d) => { out = add(out, String(d)); onStdout?.(String(d)); });
        child.stderr.on("data", (d) => { err = add(err, String(d)); onStderr?.(String(d)); });
        const timer = timeoutMs ? setTimeout(() => { timedOut = true; killGroup(child.pid); }, timeoutMs) : null;
        const finish = (code, signal) => { if (timer) clearTimeout(timer); if (child.pid) { killGroup(child.pid); live.delete(child.pid); } resolve({ code: code ?? (signal ? 137 : 1), signal, timedOut, stdout: out, stderr: err, truncated }); };
        child.on("exit", () => { if (child.pid) killGroup(child.pid); });   // stragglers holding the output pipes open would otherwise delay "close" until the deadline
        child.on("error", (e) => { err += String(e.message); finish(127, null); });
        child.on("close", finish);
      });
    },
  };
}

/** SIGINT/SIGTERM/SIGHUP: kill all supervised groups FIRST, then run cleanup, then exit. Idempotent. */
export function installInterruptHandlers({ supervisor, cleanup, exit = process.exit, proc = process, log = () => {} }) {
  let fired = false;
  const h = (sig) => () => {
    if (fired) return; fired = true;
    log(`${sig}: stopping child processes, then cleaning up`);
    try { supervisor.killAll(); } finally { try { cleanup(); } finally { exit({ SIGINT: 130, SIGHUP: 129, SIGTERM: 143 }[sig]); } }
  };
  const hs = ["SIGINT", "SIGTERM", "SIGHUP"].map((s) => [s, h(s)]);
  for (const [s, fn] of hs) proc.on(s, fn);
  return () => { for (const [s, fn] of hs) proc.removeListener(s, fn); };
}

/** In a supervised child: when the parent's pipe closes (parent exited or was killed, even with SIGKILL) run onGone. */
export function exitWithParent(stdin, onGone) {
  let done = false; const fire = () => { if (!done) { done = true; onGone(); } };
  stdin.on("end", fire); stdin.on("close", fire); stdin.on("error", fire); stdin.resume();
}
