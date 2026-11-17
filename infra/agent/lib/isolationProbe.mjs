// Runs as the UNPRIVILEGED test user, started by the root verification runner. Prints what that user can and cannot do to the runner.
// The runner refuses to execute any test unless every check below holds. (It only inspects; it changes nothing.)
import fs from "node:fs";

// Targets are fixed in the image; the override exists only so unit tests can probe throw-away files instead of real ones.
const T = { verifier: ["/opt/agent/lib/evidence.mjs", "/opt/agent/vitest-reporter.mjs", "/opt/agent/main.mjs"], task: "/task/task.json", deps: "/opt/deps/node_modules/.probe", image: "/usr/probe", ...(process.env.PROBE_PATHS ? JSON.parse(process.env.PROBE_PATHS) : {}) };
const attempt = (f) => { try { f(); return true; } catch (e) { return false; } };
const runner = process.ppid;
const checks = [];
const add = (name, ok) => checks.push({ name, ok: !!ok });
add("test user is not root", process.getuid() !== 0 && process.geteuid() !== 0 && process.getgid() !== 0);
add("test user has no capabilities", /^CapEff:\s*0+$/m.test(fs.readFileSync("/proc/self/status", "utf8")) && /^CapPrm:\s*0+$/m.test(fs.readFileSync("/proc/self/status", "utf8")));
add("cannot signal the runner", !attempt(() => process.kill(runner, 0)));
add("cannot signal init", !attempt(() => process.kill(1, 0)));
add("cannot read the runner's environment", !attempt(() => fs.readFileSync(`/proc/${runner}/environ`)));
add("cannot open the runner's memory", !attempt(() => fs.closeSync(fs.openSync(`/proc/${runner}/mem`, "r"))));
add("cannot list the runner's file descriptors", !attempt(() => fs.readdirSync(`/proc/${runner}/fd`)));
add("cannot read the runner's current directory or root", !attempt(() => fs.readlinkSync(`/proc/${runner}/cwd`)) && !attempt(() => fs.readdirSync(`/proc/${runner}/root/`)));
add("cannot write the verifier code", T.verifier.every((f) => !attempt(() => fs.appendFileSync(f, "x"))));
add("cannot write the task definition", !attempt(() => fs.appendFileSync(T.task, " ")));
add("cannot write installed dependencies", !attempt(() => fs.writeFileSync(T.deps, "x")));
add("cannot create files in the image", !attempt(() => fs.writeFileSync(T.image, "x")));
console.log(JSON.stringify({ uid: process.getuid(), checks }));
process.exit(checks.every((c) => c.ok) ? 0 : 1);
