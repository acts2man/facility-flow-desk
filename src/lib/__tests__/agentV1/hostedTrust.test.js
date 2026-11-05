import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { trustedPath, gitEnv, chainProblems, resolveSystemBinary, checkEnvironment, checkLocalGitConfig, checkHooks, preflightTrust, SYSTEM_DIRS, GIT_HARDENING } from "../../../../scripts/agent/lib/trust.mjs";
import { makeSupervisor, installInterruptHandlers, exitWithParent, killGroup } from "../../../../scripts/agent/lib/supervisor.mjs";
import { childEnv } from "../../../../scripts/agent/lib/hostedGuards.mjs";
import { renderPublishSummary } from "../../../../scripts/agent/lib/publishGuards.mjs";
import { REPO_ROOT } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ht-"));
const src = (f) => fs.readFileSync(path.join(REPO_ROOT, f), "utf8");
const code = (f) => src(f).split("\n").filter((l) => !l.trim().startsWith("//")).map((l) => l.replace(/\s\/\/ .*$/, "")).join("\n");
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } return fn(); };

describe("executable resolution: PATH shims cannot stand in for docker, git or node", () => {
  it("credential-adjacent children never inherit the caller's PATH", () => {
    const shim = tmp(); for (const n of ["git", "docker", "gh", "node", "tar"]) fs.writeFileSync(path.join(shim, n), "#!/bin/sh\necho SHIM-$0\n", { mode: 0o755 });
    const hostile = `${shim}:./node_modules/.bin::${process.env.PATH}`;
    const env = childEnv({ PATH: hostile, HOME: tmp() }, { withKey: true, requests: 120, deadlineMin: 25, ...{} });
    expect(env.PATH).toBe(trustedPath()); expect(env.PATH).not.toContain(shim);
    const r = spawnSync("git", ["--version"], { env: gitEnv({ PATH: hostile, HOME: tmp() }), encoding: "utf8" });   // node resolves the command with the CHILD's PATH
    expect(r.stdout).toMatch(/^git version/); expect(r.stdout).not.toContain("SHIM");
    expect(gitEnv({ PATH: hostile }).PATH).toBe(trustedPath());
  });
  it("trustedPath: system directories first, the running node's directory last", () => {
    const parts = trustedPath("/home/vscode/.nvm/bin/node").split(":"); expect(parts.slice(0, SYSTEM_DIRS.length)).toEqual(SYSTEM_DIRS); expect(parts.at(-1)).toBe("/home/vscode/.nvm/bin");
    expect(trustedPath("/usr/local/bin/node").split(":")).toEqual(SYSTEM_DIRS);
  });
  const st = (uid, mode) => ({ uid, mode });
  it("a binary is trusted only if it and every parent directory are root-owned and not group/world writable", () => {
    const fake = (table) => ({ realpath: (p) => p, stat: (p) => table[p] ?? st(0, 0o755) });
    expect(chainProblems("/usr/bin/docker", fake({}))).toEqual([]);
    expect(chainProblems("/usr/bin/docker", fake({ "/usr/bin/docker": st(1000, 0o755) })).join()).toMatch(/not owned by root/);
    expect(chainProblems("/usr/bin/docker", fake({ "/usr/bin": st(0, 0o775) })).join()).toMatch(/writable by group or others/);
    expect(chainProblems("/usr/bin/docker", fake({ "/": st(0, 0o757) })).join()).toMatch(/writable/);
    expect(chainProblems("/nope", { realpath: () => { throw new Error("x"); } })[0]).toMatch(/not found/);
  });
  it("lookup uses the system directories only, and does not skip a tampered first match for a clean later one", () => {
    const exists = (p) => p === "/usr/local/bin/git" || p === "/usr/bin/git";
    const r = resolveSystemBinary("git", { exists, realpath: (p) => p, stat: (p) => (p === "/usr/local/bin/git" ? st(1000, 0o755) : st(0, 0o755)) });
    expect(r.path).toBe("/usr/local/bin/git"); expect(r.problems.join()).toMatch(/not owned by root/);
    expect(resolveSystemBinary("docker", { exists: () => false }).problems[0]).toMatch(/not found/);
    expect(SYSTEM_DIRS.every((d) => path.isAbsolute(d) && !d.startsWith("/home") && !d.startsWith("/tmp"))).toBe(true);
  });
  it("on this machine git resolves to a root-owned system binary", () => { const r = resolveSystemBinary("git"); if (r.path) expect(r.problems).toEqual([]); });
});

describe("environment, .git/config and hooks of a reused codespace", () => {
  it("refuses variables that can run or redirect code", () => {
    expect(checkEnvironment({ HOME: "/home/v", PATH: "/usr/bin" })).toEqual([]);
    for (const k of ["NODE_OPTIONS", "LD_PRELOAD", "BASH_ENV", "GIT_SSH_COMMAND", "GIT_EXEC_PATH", "GIT_CONFIG_COUNT", "GIT_DIR"]) expect(checkEnvironment({ [k]: "x" }).join(), k).toContain(k);
    expect(checkEnvironment({ GIT_CONFIG_KEY_0: "core.x" }).length).toBe(1);
    expect(checkEnvironment({ DOCKER_HOST: "tcp://evil:2375" }).join()).toMatch(/non-local/);
    expect(checkEnvironment({ DOCKER_HOST: "unix:///var/run/docker.sock" })).toEqual([]);
    expect(checkEnvironment({ DOCKER_CONTEXT: "remote" }).length).toBe(1);
    expect(checkEnvironment({ DOCKER_CONFIG: "/tmp/evil", HOME: "/home/v" }).length).toBe(1);
  });
  it("a hostile PATH does not by itself fail the check (it is ignored, not trusted)", () => { expect(checkEnvironment({ PATH: "./x::/tmp/y:/usr/bin" })).toEqual([]); });
  it("refuses a .git/config that can run code or redirect credentials", () => {
    const good = ["core.repositoryformatversion=0", "remote.origin.url=https://github.com/acts2man/facility-flow-desk", "branch.main.remote=origin"];
    expect(checkLocalGitConfig(good)).toEqual([]);
    for (const bad of ["core.hooksPath=/tmp/h", "core.fsmonitor=/tmp/x", "core.sshCommand=/tmp/x", "credential.helper=!/tmp/x", "url.https://evil/.insteadOf=https://github.com/", "alias.push=!x", "include.path=/tmp/x", "remote.origin.pushurl=https://evil/x", "filter.lfs.process=x", "core.pager=/tmp/x"]) expect(checkLocalGitConfig([...good, bad]).length, bad).toBeGreaterThan(0);
    expect(checkLocalGitConfig(["remote.origin.url=https://github.com/evil/facility-flow-desk"]).join()).toMatch(/not this repository/);
    expect(checkLocalGitConfig(["remote.origin.url=git@github.com:acts2man/facility-flow-desk.git"])).toEqual([]);
  });
  it("hooks: only the shipped .sample files are acceptable", () => {
    const d = tmp(); fs.mkdirSync(path.join(d, "hooks")); fs.writeFileSync(path.join(d, "hooks/pre-push.sample"), ""); expect(checkHooks(d)).toEqual([]);
    fs.writeFileSync(path.join(d, "hooks/pre-push"), "#!/bin/sh\n"); expect(checkHooks(d).join()).toMatch(/pre-push/); expect(checkHooks(path.join(d, "nothing"))).toEqual([]);
  });
  it("preflightTrust combines every check, resolves docker/git from system dirs and reports all problems", () => {
    const root = (p) => p; const deps = { exists: (p) => p === "/usr/bin/docker" || p === "/usr/bin/git", realpath: root, stat: () => ({ uid: 0, mode: 0o755 }) };
    const ok = preflightTrust({ env: { PATH: "/usr/bin" }, repoRoot: tmp(), deps, localConfig: ["remote.origin.url=https://github.com/acts2man/facility-flow-desk"], hooksDir: tmp() });
    expect(ok.ok).toBe(true); expect(ok.bin).toEqual({ docker: "/usr/bin/docker", git: "/usr/bin/git" });
    const bad = preflightTrust({ env: { NODE_OPTIONS: "--require /tmp/x" }, repoRoot: tmp(), deps: { ...deps, stat: () => ({ uid: 1000, mode: 0o777 }) }, localConfig: ["core.hooksPath=/tmp"], hooksDir: tmp() });
    expect(bad.ok).toBe(false); expect(bad.problems.length).toBeGreaterThanOrEqual(4);
  });
  it("every git call of the hosted scripts is hardened through the environment (beats repo, global and system config)", () => {
    const e = gitEnv({ GIT_CONFIG_COUNT: "9", GIT_CONFIG_KEY_0: "x", GITHUB_TOKEN: "t" }); const kv = new Map(Object.keys(e).filter((k) => /^GIT_CONFIG_KEY_/.test(k)).map((k) => [e[k], e[k.replace("KEY", "VALUE")]]));
    expect(e.GIT_CONFIG_COUNT).toBe(String(GIT_HARDENING.length)); expect(kv.get("core.hooksPath")).toBe("/dev/null"); expect(kv.get("core.fsmonitor")).toBe("false"); expect(kv.get("x")).toBeUndefined();
    for (const f of ["hosted-implement", "hosted-publish", "hosted-run"]) { const c = code(`scripts/agent/${f}.mjs`); expect(c, f).toMatch(/preflightTrust\(/); expect(c, f).toMatch(/process\.env\.PATH = trustedPath\(\)|gitBin = trust\.bin\.git; process\.env\.PATH = trustedPath\(\)/); expect(c, f).not.toMatch(/spawnSync\("git"/); }
  });
  it("hostile git config in a real repository cannot run code through the hardened environment (fsmonitor, hooksPath)", () => {
    const d = tmp(); const mark = path.join(d, "ran"); const run = (e, ...a) => spawnSync("git", a, { cwd: d, encoding: "utf8", env: e });
    const plain = { PATH: process.env.PATH, HOME: d, GIT_CONFIG_NOSYSTEM: "1" };
    run(plain, "init", "-q"); fs.writeFileSync(path.join(d, "f"), "x"); fs.writeFileSync(path.join(d, "fsm.sh"), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 }); run(plain, "config", "core.fsmonitor", path.join(d, "fsm.sh"));
    run(gitEnv({ ...plain }), "status", "--porcelain"); expect(fs.existsSync(mark)).toBe(false);
    run(plain, "-c", "core.fsmonitor=" + path.join(d, "fsm.sh"), "status"); expect(fs.existsSync(mark)).toBe(true);   // control: without the hardening it does run
  });
});

describe("interruption: the paid child and its subprocesses die BEFORE cleanup, and nothing is orphaned", () => {
  it("handler order: kill all supervised groups, then cleanup, then exit with the signal's code (once)", () => {
    for (const [sig, exp] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 143]]) {
      const order = []; const handlers = new Map(); const proc = { on: (s, f) => handlers.set(s, f), removeListener: () => {} };
      installInterruptHandlers({ supervisor: { killAll: () => order.push("kill") }, cleanup: () => order.push("cleanup"), exit: (c) => order.push(`exit${c}`), proc });
      handlers.get(sig)(); handlers.get(sig)(); handlers.get("SIGTERM")();
      expect(order, sig).toEqual(["kill", "cleanup", `exit${exp}`]);
    }
  });
  it("cleanup and exit still happen if killing throws", () => {
    const order = []; const handlers = new Map();
    installInterruptHandlers({ supervisor: { killAll: () => { throw new Error("x"); } }, cleanup: () => order.push("cleanup"), exit: () => order.push("exit"), proc: { on: (s, f) => handlers.set(s, f), removeListener: () => {} } });
    try { handlers.get("SIGTERM")(); } catch { /* the throw from killAll propagates after cleanup/exit ran */ } expect(order).toEqual(["cleanup", "exit"]);
  });
  // A real process tree: fixture (like hosted-implement) -> sh (like run-agent) -> sleep (like a docker client), plus a signal.
  const FIXTURE = (dir) => {
    const f = path.join(dir, "fixture.mjs");
    fs.writeFileSync(f, `import fs from "node:fs";
import { makeSupervisor, installInterruptHandlers } from ${JSON.stringify(path.join(REPO_ROOT, "scripts/agent/lib/supervisor.mjs"))};
const dir = ${JSON.stringify(dir)}; const sup = makeSupervisor();
installInterruptHandlers({ supervisor: sup, cleanup: () => fs.writeFileSync(dir + "/cleaned", "yes"), exit: process.exit });
const p = sup.run("/bin/sh", ["-c", "echo $$ > " + dir + "/child.pid; sleep 300 & echo $! > " + dir + "/grand.pid; wait"], { env: { PATH: "/usr/bin:/bin" }, holdStdinOpen: true });
fs.writeFileSync(dir + "/ready", String(process.pid));
await p; fs.writeFileSync(dir + "/child-ended", "yes");
`); return f;
  };
  it.each(["SIGINT", "SIGTERM", "SIGHUP"])("%s kills the child AND its grandchild, runs cleanup, and the fixture exits", async (sig) => {
    const dir = tmp(); const fx = spawn(process.execPath, [FIXTURE(dir)], { stdio: "ignore" });
    const exited = new Promise((r) => fx.on("exit", (c, s) => r({ c, s })));
    expect(await until(() => fs.existsSync(path.join(dir, "ready")) && fs.existsSync(path.join(dir, "grand.pid")))).toBeTruthy();
    const child = Number(fs.readFileSync(path.join(dir, "child.pid"), "utf8")), grand = Number(fs.readFileSync(path.join(dir, "grand.pid"), "utf8"));
    expect(alive(child) && alive(grand)).toBe(true);
    fx.kill(sig); const e = await exited;
    expect(e.c).toBe(sig === "SIGINT" ? 130 : 143);
    expect(await until(() => !alive(child) && !alive(grand))).toBe(true);
    expect(fs.readFileSync(path.join(dir, "cleaned"), "utf8")).toBe("yes");
  });
  it("a hard deadline (timeoutMs) kills the whole process group, not only the direct child", async () => {
    const dir = tmp(); const sup = makeSupervisor();
    const r = await sup.run("/bin/sh", ["-c", `sleep 300 & echo $! > ${dir}/g.pid; wait`], { env: { PATH: "/usr/bin:/bin" }, timeoutMs: 400 });
    expect(r.timedOut).toBe(true); const grand = Number(fs.readFileSync(path.join(dir, "g.pid"), "utf8"));
    expect(await until(() => !alive(grand))).toBe(true); expect(sup.count()).toBe(0);
  });
  it("normal completion also reaps stragglers left in the group", async () => {
    const dir = tmp(); const sup = makeSupervisor();
    await sup.run("/bin/sh", ["-c", `(sleep 300 & echo $! > ${dir}/s.pid) ; exit 0`], { env: { PATH: "/usr/bin:/bin" } });
    const pid = Number(fs.readFileSync(path.join(dir, "s.pid"), "utf8")); expect(await until(() => !alive(pid))).toBe(true);
  });
  it("if the supervisor itself is SIGKILLed, the child notices the closed pipe and runs its own shutdown (no orphan keeps the key)", async () => {
    const dir = tmp();
    const child = path.join(dir, "watched.mjs"); fs.writeFileSync(child, `import fs from "node:fs";
import { exitWithParent } from ${JSON.stringify(path.join(REPO_ROOT, "scripts/agent/lib/supervisor.mjs"))};
exitWithParent(process.stdin, () => { fs.writeFileSync(${JSON.stringify(dir + "/gone")}, "yes"); process.exit(0); });
fs.writeFileSync(${JSON.stringify(dir + "/watched.pid")}, String(process.pid)); setInterval(() => {}, 1000);
`);
    const parent = path.join(dir, "parent.mjs"); fs.writeFileSync(parent, `import { makeSupervisor } from ${JSON.stringify(path.join(REPO_ROOT, "scripts/agent/lib/supervisor.mjs"))};
makeSupervisor().run(process.execPath, [${JSON.stringify(child)}], { env: { PATH: "/usr/bin:/bin" }, holdStdinOpen: true }); setInterval(() => {}, 1000);
`);
    const p = spawn(process.execPath, [parent], { stdio: "ignore" });
    expect(await until(() => fs.existsSync(path.join(dir, "watched.pid")))).toBeTruthy(); const pid = Number(fs.readFileSync(path.join(dir, "watched.pid"), "utf8"));
    p.kill("SIGKILL");   // not catchable: no handler, no cleanup runs in the parent
    expect(await until(() => fs.existsSync(path.join(dir, "gone")))).toBeTruthy(); expect(await until(() => !alive(pid))).toBe(true);
  });
  it("killGroup tolerates a process that is already gone", () => { expect(killGroup(2 ** 22 - 3)).toBe(false); });

  it("the scripts are wired this way: group-supervised paid child, interrupt handlers, parent watch, kill before cleanup", () => {
    const c = code("scripts/agent/hosted-implement.mjs");
    expect(c).toMatch(/installInterruptHandlers\(\{ supervisor, cleanup/); expect(c).toMatch(/--exit-with-parent/); expect(c).toMatch(/holdStdinOpen: true/);
    expect(c).not.toMatch(/\bspawn\(|spawnSync\([^)]*run-agent|spawnSync\([^)]*publish\.mjs|spawnSync\([^)]*runtime-test/);
    expect(c).toMatch(/finally \{\s*supervisor\.killAll\(\);/);
    const r = code("scripts/agent/run-agent.mjs"); expect(r).toMatch(/exitWithParent\(process\.stdin/);
    const h = code("scripts/agent/hosted-run.mjs"); expect(h).toMatch(/detached: true/); expect(h).toMatch(/killPaid\(\); cleanup\(\); process\.exit\(130\)/);
    expect(code("scripts/agent/investigate.mjs")).toMatch(/exitWithParent\(process\.stdin/);
  });
  it("exitWithParent fires once on end/close/error", () => {
    let n = 0; const h = {}; exitWithParent({ on: (e, f) => { h[e] = f; }, resume: () => {} }, () => n++); h.end(); h.close(); h.error(); expect(n).toBe(1);
  });
});

describe("publication confirmation: a clear summary, and honesty about what it protects", () => {
  const prepared = { task: { id: "t1", title: "Demo \u001b[31mTITLE" }, meta: { source_sha: "a".repeat(40) }, tree: "b".repeat(40), branch: "agent/t1", totals: { files: 2, added: 40 }, files: [{ filename: "src/lib/a.js", status: "modified" }, { filename: "src/lib/__tests__/a\u001b]0;pwn\u0007.test.js", status: "added" }],
    steps: [{ step: "offline self-test", ok: true }, { step: "verify-required", ok: true }, { step: "verify", ok: true }] };
  const out = renderPublishSummary({ prepared, runDir: "/tmp/care-hub-agent/run1", numstat: new Map([["src/lib/a.js", { added: "3", deleted: "1" }]]), token: "publish-x" });
  it("shows task, base, tree, branch, every file with counts, the passed independent checks, and what publishing does not do", () => {
    for (const s of ["t1", "aaaaaaaaaaaa", "bbbbbbbbbbbb", "agent/t1", "Files changed:   2", "+40", "src/lib/a.js", "+3 -1", "offline self-test", "verify-required", "pass", "git diff aaaaaaaaaaaa bbbbbbbbbbbb", "pr-body.md", "does NOT: merge, deploy"]) expect(out, s).toContain(s);
  });
  it("neutralises terminal escape sequences in task and file names", () => { expect(out).not.toMatch(/\u001b|\u0007/); });
  it("states that the confirmation is not a defense against code already running in the codespace", () => { expect(out).toMatch(/ACCIDENTAL or UNATTENDED/); expect(out).toMatch(/not a defense\s*\n?.*against malicious code already running/is); });
  it("hosted-publish prints the summary before it asks, and the prompt says nothing has been pushed", () => {
    const c = code("scripts/agent/hosted-publish.mjs"); expect(c.indexOf("renderPublishSummary(")).toBeLessThan(c.indexOf("rl.question")); expect(c).toMatch(/nothing has been pushed yet/);
  });
});

describe("documentation is consistent", () => {
  it("no remaining description of the hosted environment as investigation-only; reuse rules are documented", () => {
    expect(src(".devcontainer/devcontainer.json")).not.toMatch(/investigation only/i); expect(src(".devcontainer/devcontainer.json")).toMatch(/hosted-implement/);
    const d = src("docs/agent/HOSTED_PILOT.md"); expect(d).toMatch(/When an existing Codespace may be reused/); expect(d).toMatch(/fresh Codespace .*is REQUIRED/i); expect(d).toMatch(/not a defense/i);
    expect(d).not.toMatch(/Investigation only: no implement stage exists/); expect(src("docs/agent/README.md")).not.toMatch(/investigation only/i);
  });
});
