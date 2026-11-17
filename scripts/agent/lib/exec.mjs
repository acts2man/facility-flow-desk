// Thin argv-only process wrappers (never a shell). `run` is synchronous (cleanup, publisher); `runAsync` is for long container runs so
// signals can be handled while they are in flight. Both are injected into the launcher and publisher so tests can fake them.
import { spawn, spawnSync } from "node:child_process";
import { emptyDockerConfig } from "./dockerConfig.mjs";

export function run(cmd, args, { input, env, cwd, maxBuffer = 512 * 1024 * 1024, timeout } = {}) {
  const r = spawnSync(cmd, args, { input, env, cwd, maxBuffer, timeout, stdio: ["pipe", "pipe", "pipe"] });
  return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? Buffer.alloc(0), stderr: r.stderr ?? Buffer.alloc(0), error: r.error, timedOut: r.error?.code === "ETIMEDOUT" };
}

/** Async run with an output cap (the process is killed past it) and a hard timeout (SIGKILL to the client). */
export function runAsync(cmd, args, { input, env, cwd, timeout, maxBuffer = 24 * 1024 * 1024, onChild } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
    onChild?.(child);
    const out = [], err = []; let outN = 0, truncated = false, timedOut = false;
    const timer = timeout ? setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeout) : null;
    child.stdout.on("data", (d) => { outN += d.length; if (outN > maxBuffer) { truncated = true; child.kill("SIGKILL"); } else out.push(d); });
    child.stderr.on("data", (d) => { if (err.reduce((n, b) => n + b.length, 0) < 1_000_000) err.push(d); });
    child.stdin.on("error", () => {});
    child.on("error", (e) => { if (timer) clearTimeout(timer); resolve({ code: 127, stdout: Buffer.concat(out), stderr: Buffer.from(String(e.message)), timedOut, truncated }); });
    child.on("close", (code, sig) => { if (timer) clearTimeout(timer); resolve({ code: truncated || timedOut ? 137 : (code ?? (sig ? 137 : 1)), stdout: Buffer.concat(out), stderr: Buffer.concat(err), timedOut, truncated }); });
    child.stdin.end(input);
  });
}

export const text = (b) => (Buffer.isBuffer(b) ? b.toString("utf8") : String(b ?? ""));

/** The only environment variables the docker CLI needs. The model key is added by the caller for the gateway start and nowhere else. */
export const dockerEnv = (env = process.env) => ({ ...Object.fromEntries(["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "XDG_RUNTIME_DIR"].filter((k) => env[k]).map((k) => [k, env[k]])), DOCKER_CONFIG: emptyDockerConfig() });   // never the user's ~/.docker (cli-plugins run code)
