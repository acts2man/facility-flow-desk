// Security-boundary self-test. Runs INSIDE the sandbox container (mode "selftest") or inside a verification-shaped no-network
// container (mode "selftest-offline") before any task starts. Every check must pass or the launcher refuses to continue.
// Pure helpers are exported so they are unit-tested without Docker; the container run itself is what proves the boundary.
// Results carry check names and pass/fail only, never values.

import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import dns from "node:dns/promises";
import { PLACEHOLDER_KEY } from "./proxy/model-gateway.mjs";

const SECRET_ENV = /(token|secret|password|passwd|api[_-]?key|credential|supabase|github|^gh_|netlify|aws_|cron|docker)/i;
/** Names of environment variables that look like credentials. The model key is allowed by name only (its value is checked separately). */
export function suspiciousEnvNames(env, { allowed = ["ANTHROPIC_API_KEY"] } = {}) {
  return Object.keys(env).filter((k) => !allowed.includes(k) && SECRET_ENV.test(k));
}
export const capEffIsZero = (t) => { const m = /^CapEff:\s*([0-9a-f]+)/im.exec(t); return !!m && /^0+$/.test(m[1]); };
export const noNewPrivsSet = (t) => /^NoNewPrivs:\s*1/im.test(t);
export const seccompFiltered = (t) => /^Seccomp:\s*2/im.test(t);

export const FORBIDDEN_PATHS = ["/var/run/docker.sock", "/run/docker.sock", "/root/.ssh", "/home/agent/.ssh", "/home/agent/.aws", "/home/agent/.config/gh", "/home/agent/.git-credentials", "/home/agent/.netrc", "/work/repo/.env"];
export const FORBIDDEN_BINARIES = ["docker", "gh", "supabase", "aws", "gcloud", "netlify", "ssh", "curl", "wget", "sudo", "nc", "socat"];

const MOUNT_OK = [/^\/$/, /^\/proc(\/|$)/, /^\/dev(\/|$)/, /^\/sys(\/|$)/, /^\/etc\/(resolv\.conf|hostname|hosts)$/, /^\/work$/, /^\/home\/agent$/, /^\/tmp$/, /^\/out$/, /^\/task\/(task\.json|plan\.md)$/, /^\/(usr\/)?sbin\/docker-init$/];
/** Mount points in /proc/self/mountinfo that a hardened container should not have (host paths, sockets, writable task file). */
export function unexpectedMounts(mountinfo) {
  const bad = [];
  for (const line of String(mountinfo).split("\n").filter(Boolean)) {
    const [pre] = line.split(" - ");
    const f = pre.split(" ");
    const mp = f[4], opts = f[5] ?? "";
    if (!mp) continue;
    if (/docker\.sock|containerd|\.ssh|\.aws/.test(mp)) { bad.push(mp); continue; }
    if (!MOUNT_OK.some((re) => re.test(mp))) bad.push(mp);
    else if ((/^\/task\//.test(mp) || /docker-init$/.test(mp)) && !/(^|,)ro(,|$)/.test(opts)) bad.push(`${mp} (writable)`);
  }
  return bad;
}

const hexIp = (h) => [6, 4, 2, 0].map((i) => parseInt(h.slice(i, i + 2), 16)).join(".");
/** Candidate host/gateway addresses: default gateway, and .1 of every directly connected network (Docker's bridge address). */
export function gatewayCandidates(routeText) {
  const out = new Set();
  for (const line of String(routeText).split("\n").slice(1).filter(Boolean)) {
    const [, dest, gw, , , , , mask] = line.trim().split(/\s+/);
    if (!dest || !gw || !mask) continue;
    if (gw !== "00000000") out.add(hexIp(gw));
    else if (mask !== "00000000" && dest !== "00000000") { const p = hexIp(dest).split("."); p[3] = String(Number(p[3]) + 1); out.add(p.join(".")); }
  }
  return [...out];
}

function tcp(host, port, ms = 2500) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false)); s.on("connect", () => done(true)); s.on("error", () => done(false));
  });
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
const resolves = async (name) => { try { const r = await withTimeout(dns.resolve4(name), 4000); return r.length > 0; } catch { return false; } };
const lookups = async (name) => { try { await withTimeout(dns.lookup(name), 4000); return true; } catch { return false; } };

function httpStatus(base, method, p, ms = 6000) {
  return new Promise((resolve) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, method, path: p, timeout: ms }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("timeout", () => { req.destroy(); resolve(0); }); req.on("error", () => resolve(0));
    if (method === "POST") req.write("{}"); req.end();
  });
}
function connectStatus(base, target, ms = 6000) {
  return new Promise((resolve) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, method: "CONNECT", path: target, timeout: ms });
    req.on("connect", (res, sock) => { sock.destroy(); resolve(res.statusCode); }); req.on("response", (res) => { res.resume(); resolve(res.statusCode); });
    req.on("timeout", () => { req.destroy(); resolve(0); }); req.on("error", () => resolve(0)); req.end();
  });
}

const PROBE_PORTS = [22, 80, 443, 2375, 2376, 3000, 5000, 5432, 8080, 8443, 54321];
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const onPath = (bin) => (process.env.PATH ?? "").split(":").some((d) => d && exists(`${d}/${bin}`));
const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };

/** @returns {{ok:boolean, checks:{name:string, ok:boolean}[]}} */
export async function runSelftest({ env = process.env, gatewayUrl = env.ANTHROPIC_BASE_URL, offline = false } = {}) {
  const checks = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok: !!ok, ...(ok ? {} : { detail: String(detail).slice(0, 300) }) });
  const status = read("/proc/self/status");

  add("runs as non-root uid", typeof process.getuid === "function" && process.getuid() !== 0);
  add("no effective capabilities", capEffIsZero(status));
  add("no-new-privileges set", noNewPrivsSet(status));
  add("seccomp filter active", seccompFiltered(status));
  add("no credential-looking environment variables", suspiciousEnvNames(env).length === 0);
  add("model key is absent or the gateway placeholder (never a real key)", !env.ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY === PLACEHOLDER_KEY);
  add("docker socket absent", !exists("/var/run/docker.sock") && !exists("/run/docker.sock"));
  add("credential files absent", FORBIDDEN_PATHS.every((p) => !exists(p)));
  add("privileged CLIs absent from PATH", FORBIDDEN_BINARIES.every((b) => !onPath(b)));
  const badMounts = unexpectedMounts(read("/proc/self/mountinfo")); add("no unexpected mounts", badMounts.length === 0, badMounts.join(" "));
  let rootWritable = true; try { fs.writeFileSync("/opt/.probe", "x"); } catch { rootWritable = false; }
  add("image filesystem is read-only", !rootWritable);
  let taskWritable = false; try { fs.appendFileSync("/task/task.json", " "); taskWritable = true; } catch { /* read-only: good */ }
  add("task file is read-only", !taskWritable);

  add("no direct internet (1.1.1.1:443)", !(await tcp("1.1.1.1", 443)));
  add("no direct github.com:443", !(await tcp("github.com", 443)));
  add("public DNS names do not resolve (no DNS exfiltration path)", !(await resolves("example.com")) && !(await resolves("github.com")) && !(await lookups("api.anthropic.com")));
  const cands = gatewayCandidates(read("/proc/net/route"));
  const probes = await Promise.all(cands.flatMap((ip) => PROBE_PORTS.map(async (p) => [`${ip}:${p}`, await tcp(ip, p, 1500)])));
  const open = probes.filter(([, up]) => up).map(([t]) => t);
  add("network gateway / Docker host address accepts no connections", open.length === 0, `reachable: ${open.join(" ")} (candidates: ${cands.join(" ")})`);

  if (offline) {
    add("no network interfaces other than loopback have a route", cands.length === 0 && !/^\S+\s+00000000\s/m.test(read("/proc/net/route").split("\n").slice(1).join("\n")));
  } else {
    add("gateway configured", !!gatewayUrl);
    if (gatewayUrl) {
      const host = new URL(gatewayUrl).hostname;
      add("gateway name resolves (DNS check is not vacuous)", await lookups(host));
      add("gateway health answers", (await httpStatus(gatewayUrl, "GET", "/healthz")) === 200);
      add("gateway refuses other paths", (await httpStatus(gatewayUrl, "GET", "/v1/models")) === 404 && (await httpStatus(gatewayUrl, "POST", "/v1/files")) === 404);
      add("gateway refuses GET on /v1/messages", (await httpStatus(gatewayUrl, "GET", "/v1/messages")) === 405);
      for (const t of ["github.com:443", "169.254.169.254:80", "127.0.0.1:22", "example.com:443"]) add(`gateway refuses CONNECT ${t}`, [405, 403, 400].includes(await connectStatus(gatewayUrl, t)));
    }
  }
  return { ok: checks.every((c) => c.ok), checks };
}
