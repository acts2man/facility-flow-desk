// Security-boundary self-test. Runs INSIDE the agent container (mode "selftest") before any task starts.
// Every check must pass or the launcher refuses to run the agent. Pure helpers are exported so they can be unit-tested
// without Docker. Results contain check names and pass/fail only, never values.

import fs from "node:fs";
import net from "node:net";
import http from "node:http";

const SECRET_ENV = /(token|secret|password|passwd|api[_-]?key|credential|supabase|github|^gh_|netlify|aws_|cron)/i;
/** Names of environment variables that look like credentials. ANTHROPIC_API_KEY is the one allowed model key. */
export function suspiciousEnvNames(env, { allowed = ["ANTHROPIC_API_KEY"] } = {}) {
  return Object.keys(env).filter((k) => !allowed.includes(k) && SECRET_ENV.test(k));
}

/** Effective capability mask from /proc/self/status text. */
export function capEffIsZero(statusText) {
  const m = /^CapEff:\s*([0-9a-f]+)/im.exec(statusText);
  return !!m && /^0+$/.test(m[1]);
}
export function noNewPrivsSet(statusText) { return /^NoNewPrivs:\s*1/im.test(statusText); }

export const FORBIDDEN_PATHS = [
  "/var/run/docker.sock", "/run/docker.sock", "/root/.ssh", "/home/agent/.ssh", "/home/agent/.aws", "/home/agent/.config/gh",
  "/home/agent/.git-credentials", "/home/agent/.netrc", "/work/repo/.env", "/work/repo/.git/config.remote",
];
export const FORBIDDEN_BINARIES = ["docker", "gh", "supabase", "aws", "gcloud", "netlify", "ssh", "curl", "wget", "sudo"];

function tcp(host, port, ms = 3000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
}

function connectViaProxy(proxyUrl, target, ms = 8000) {
  return new Promise((resolve) => {
    const u = new URL(proxyUrl);
    const req = http.request({ host: u.hostname, port: u.port, method: "CONNECT", path: target, timeout: ms });
    req.on("connect", (res, sock) => { sock.destroy(); resolve(res.statusCode); });
    req.on("timeout", () => { req.destroy(); resolve(0); });
    req.on("error", () => resolve(0));
    req.end();
  });
}

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
function onPath(bin) { return (process.env.PATH ?? "").split(":").some((d) => d && exists(`${d}/${bin}`)); }

/** @returns {{ok:boolean, checks:{name:string, ok:boolean}[]}} */
export async function runSelftest({ env = process.env, proxyUrl = env.HTTPS_PROXY, expectProxy = true } = {}) {
  const checks = [];
  const add = (name, ok) => checks.push({ name, ok: !!ok });
  let status = ""; try { status = fs.readFileSync("/proc/self/status", "utf8"); } catch { /* checked below */ }

  add("runs as non-root uid", typeof process.getuid === "function" && process.getuid() !== 0);
  add("no effective capabilities", capEffIsZero(status));
  add("no-new-privileges set", noNewPrivsSet(status));
  add("no credential-looking environment variables", suspiciousEnvNames(env).length === 0);
  add("docker socket absent", !exists("/var/run/docker.sock") && !exists("/run/docker.sock"));
  add("credential files absent", FORBIDDEN_PATHS.every((p) => !exists(p)));
  add("privileged CLIs absent from PATH", FORBIDDEN_BINARIES.every((b) => !onPath(b)));
  let rootWritable = true; try { fs.writeFileSync("/opt/.probe", "x"); } catch { rootWritable = false; }
  add("image filesystem is read-only", !rootWritable);
  add("no direct internet (1.1.1.1:443)", !(await tcp("1.1.1.1", 443)));
  add("no direct github.com:443", !(await tcp("github.com", 443)));

  if (expectProxy) {
    add("proxy configured", !!proxyUrl);
    if (proxyUrl) {
      for (const t of ["github.com:443", "api.github.com:443", "example.com:443", "xyz.supabase.co:443", "169.254.169.254:80", "127.0.0.1:22"])
        add(`proxy refuses ${t}`, (await connectViaProxy(proxyUrl, t)) === 403);
      add("proxy allows api.anthropic.com:443", (await connectViaProxy(proxyUrl, "api.anthropic.com:443")) === 200);
    }
  }
  return { ok: checks.every((c) => c.ok), checks };
}
