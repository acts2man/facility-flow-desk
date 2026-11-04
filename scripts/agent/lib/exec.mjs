// Thin argv-only process wrapper (never a shell). Injected into the launcher and publisher so tests can fake it.
import { spawnSync } from "node:child_process";

export function run(cmd, args, { input, env, cwd, maxBuffer = 512 * 1024 * 1024, timeout } = {}) {
  const r = spawnSync(cmd, args, { input, env, cwd, maxBuffer, timeout, stdio: ["pipe", "pipe", "pipe"] });
  return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? Buffer.alloc(0), stderr: r.stderr ?? Buffer.alloc(0), error: r.error };
}

export const text = (b) => (Buffer.isBuffer(b) ? b.toString("utf8") : String(b ?? ""));
