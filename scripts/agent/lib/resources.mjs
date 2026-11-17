import { gitSafeEnv } from "../../../infra/agent/lib/gitEnv.mjs";
import { dockerEnv } from "./exec.mjs";
// Everything the publisher (and anything else on the host) creates that must not outlive it: containers, worktrees, temp files.
// Registered BEFORE it is created, removed on normal exit, failure, timeout, SIGINT/SIGTERM/SIGHUP, uncaught errors and a hard overall
// deadline. Cleanup never throws and is idempotent. A host that is SIGKILLed or loses power cannot run any code, so containers also
// carry a label and a self-imposed deadline, and `node scripts/agent/cleanup.mjs` removes whatever such an event left behind.
import fs from "node:fs";

export function makeResources(runSync) {
  const containers = new Set(), paths = new Set(), worktrees = new Map(); let done = false;
  const swallow = (f) => { try { f(); } catch { /* keep going */ } };
  return {
    addContainer: (n) => { containers.add(n); }, addPath: (p) => { paths.add(p); }, addWorktree: (repoRoot, wt) => { worktrees.set(wt, repoRoot); },
    releaseContainer: (n) => { containers.delete(n); }, releasePath: (p) => { paths.delete(p); worktrees.delete(p); },
    pending: () => ({ containers: [...containers], paths: [...paths], worktrees: [...worktrees.keys()] }),
    cleanup() {
      for (const n of containers) swallow(() => runSync("docker", ["rm", "-f", n], { timeout: 30_000, env: dockerEnv() }));
      containers.clear();
      for (const [wt, repoRoot] of worktrees) swallow(() => runSync("git", ["worktree", "remove", "--force", wt], { cwd: repoRoot, env: gitSafeEnv() }));
      for (const p of [...worktrees.keys(), ...paths]) swallow(() => fs.rmSync(p, { recursive: true, force: true }));
      for (const repoRoot of new Set(worktrees.values())) swallow(() => runSync("git", ["worktree", "prune"], { cwd: repoRoot, env: gitSafeEnv() }));   // forget worktrees whose directory is gone
      worktrees.clear(); paths.clear(); done = true;
    },
    get cleaned() { return done; },
  };
}

/** Signals, uncaught errors and a hard deadline all funnel into cleanup + a non-zero exit. Returns an uninstall function. */
export function installGuards(resources, { exit = process.exit, proc = process, deadlineMs = 90 * 60_000, log = () => {} } = {}) {
  const bye = (code, why) => () => { log(why); try { resources.cleanup(); } finally { exit(code); } };
  const handlers = [["SIGINT", bye(130, "interrupted")], ["SIGTERM", bye(143, "terminated")], ["SIGHUP", bye(129, "hangup")],
    ["uncaughtException", bye(1, "uncaught exception")], ["unhandledRejection", bye(1, "unhandled rejection")]];
  for (const [ev, fn] of handlers) proc.on(ev, fn);
  const timer = setTimeout(bye(124, "hard deadline reached"), deadlineMs); timer.unref?.();
  return () => { clearTimeout(timer); for (const [ev, fn] of handlers) proc.removeListener(ev, fn); };
}
