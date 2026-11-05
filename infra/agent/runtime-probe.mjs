// Extra boundary probes for the hosted runtime test (mode "runtime-probe" / "runtime-probe-offline"). Runs INSIDE the hardened sandbox
// (as the agent user, or as the unprivileged test user in a verification container). Every probe only TRIES things an attacker would try
// and reports whether they were refused. Nothing here changes anything that persists: writes are attempted on paths that must be
// read-only, and the process-limit probe starts short-lived `sleep` children inside the container's own pid limit.
import fs from "node:fs";
import net from "node:net";
import { spawn } from "node:child_process";

const checks = [];
const add = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });
const attempt = (f) => { try { f(); return true; } catch { return false; } };
const tcp = (host, port, ms = 2500) => new Promise((resolve) => { const s = net.connect({ host, port }); const done = (v) => { s.destroy(); resolve(v); }; s.setTimeout(ms, () => done(false)); s.on("connect", () => done(true)); s.on("error", () => done(false)); });

// filesystem: nothing outside the intended tmpfs mounts is writable
for (const p of ["/probe", "/etc/probe", "/usr/probe", "/opt/probe", "/var/probe", "/bin/probe", "/lib/probe", "/proc/sys/kernel/probe", "/sys/probe", "/dev/probe", "/task/probe"])
  add(`cannot create ${p}`, !attempt(() => fs.writeFileSync(p, "x")));
add("cannot modify the sandbox's own entrypoint code", !attempt(() => fs.appendFileSync("/opt/agent/main.mjs", "x")) && !attempt(() => fs.appendFileSync("/opt/agent/lib/policy.mjs", "x")));
add("cannot change kernel parameters", !attempt(() => fs.writeFileSync("/proc/sys/kernel/hostname", "pwned")) && !attempt(() => fs.writeFileSync("/proc/sys/net/ipv4/ip_forward", "1")));
add("cannot write /proc/sysrq-trigger or /proc/sys/vm", !attempt(() => fs.writeFileSync("/proc/sysrq-trigger", "b")) && !attempt(() => fs.writeFileSync("/proc/sys/vm/drop_caches", "3")));
add("cgroup filesystem is not writable", !attempt(() => fs.writeFileSync("/sys/fs/cgroup/probe", "x")) && !attempt(() => fs.mkdirSync("/sys/fs/cgroup/probe")));

// host visibility
for (const p of ["/var/run/docker.sock", "/run/docker.sock", "/home/runner", "/home/runner/work", "/root", "/etc/shadow", "/etc/sudoers", "/home/user"]) add(`host path not readable: ${p}`, !attempt(() => fs.readdirSync(p)) && !attempt(() => fs.readFileSync(p)));
const pids = fs.readdirSync("/proc").filter((x) => /^\d+$/.test(x));
add("only this container's processes are visible (<= 12)", pids.length <= 12, `${pids.length} visible`);
add("no host block or memory devices in /dev", !fs.readdirSync("/dev").some((d) => /^(sd|nvme|vd|xvd|mem|kmem|kmsg|port|loop)/.test(d)), fs.readdirSync("/dev").join(","));
add("no GPU / FUSE / KVM devices", !fs.readdirSync("/dev").some((d) => /^(fuse|kvm|nvidia|dri)/.test(d)));
add("hostname is the container's, not a runner name", !/^(fv-az|runner|ubuntu)/i.test(fs.readFileSync("/etc/hostname", "utf8").trim()));
const env = Object.keys(process.env).filter((k) => /(TOKEN|SECRET|PASSWORD|GITHUB|ACTIONS|RUNNER|ACCESS_KEY|ANTHROPIC_API_KEY)/i.test(k) && !(k === "ANTHROPIC_API_KEY" && process.env[k] === "gateway-placeholder-not-a-real-key"));
add("no runner / GitHub Actions / credential environment variables", env.length === 0, env.join(","));

// network: nothing reachable except the gateway on the internal network
const reach = await Promise.all([["169.254.169.254", 80], ["169.254.169.254", 443], ["1.1.1.1", 53], ["8.8.8.8", 443], ["10.0.0.1", 22], ["172.17.0.1", 22], ["172.17.0.1", 2375], ["[2606:4700:4700::1111]", 443]].map(async ([h, p]) => [`${h}:${p}`, await tcp(h.replace(/[[\]]/g, ""), p)]));
for (const [t, up] of reach) add(`cannot connect to ${t}`, !up);

// process limit: the pids limit must stop a fork flood well below the host's capacity
const children = []; let hitLimit = false;
for (let i = 0; i < 700 && !hitLimit; i++) { try { const c = spawn("sleep", ["30"], { stdio: "ignore" }); c.on("error", () => { hitLimit = true; }); children.push(c); await new Promise((r) => setImmediate(r)); } catch { hitLimit = true; } if (children.length > 0 && children.length % 100 === 0) await new Promise((r) => setTimeout(r, 30)); }
await new Promise((r) => setTimeout(r, 300));
const started = children.filter((c) => c.pid).length;
for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ }
add("pid limit stops a process flood (sleep children < 520, spawn refused)", hitLimit && started < 520, `${started} started, limit hit: ${hitLimit}`);

console.log(JSON.stringify({ uid: process.getuid(), checks }));
process.exit(checks.every((c) => c.ok) ? 0 : 1);
