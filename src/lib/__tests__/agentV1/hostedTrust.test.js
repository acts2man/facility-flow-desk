import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { detached, trustedPath, gitEnv, chainProblems, resolveSystemBinary, checkEnvironment, checkDockerConfig, checkLocalGitConfig, parseConfigZ, checkHooks, preflightTrust, SYSTEM_DIRS, GIT_HARDENING } from "../../../../scripts/agent/lib/trust.mjs";
import { makeSupervisor, installInterruptHandlers, exitWithParent, killGroup } from "../../../../scripts/agent/lib/supervisor.mjs";
import { childEnv } from "../../../../scripts/agent/lib/hostedGuards.mjs";
import { verifiedCleanup } from "../../../../scripts/agent/lib/hostedCleanup.mjs";
import { git as changeSetGit } from "../../../../infra/agent/lib/changeSet.mjs";
import { archiveTar, resolveCommit } from "../../../../scripts/agent/lib/snapshot.mjs";
import { lineRedactor } from "../../../../scripts/agent/lib/lineRedactor.mjs";
import { dockerEnv } from "../../../../scripts/agent/lib/exec.mjs";
import { publish } from "../../../../scripts/agent/lib/publisher.mjs";
import { changedFiles } from "../../../../infra/agent/lib/changeSet.mjs";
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
    for (const k of ["NODE_OPTIONS", "LD_PRELOAD", "BASH_ENV", "GIT_SSH_COMMAND", "GIT_EXEC_PATH", "GIT_CONFIG_COUNT", "GIT_DIR", "GIT_TRACE_CURL", "GIT_TRACE_REDACT", "GIT_SSL_NO_VERIFY", "SSL_CERT_FILE", "HTTPS_PROXY", "https_proxy", "GH_CONFIG_DIR", "TAR_OPTIONS"]) expect(checkEnvironment({ [k]: "x" }).join(), k).toContain(k);
    expect(checkEnvironment({ GIT_CONFIG_KEY_0: "core.x" }).length).toBe(1);
    expect(checkEnvironment({ DOCKER_HOST: "tcp://evil:2375" }).join()).toMatch(/not the local daemon socket/);
    expect(checkEnvironment({ DOCKER_HOST: "unix:///tmp/evil.sock" }).length, "any other unix socket would receive the key").toBe(1);
    expect(checkEnvironment({ DOCKER_HOST: "unix:///var/run/docker.sock" })).toEqual([]);
    expect(checkEnvironment({ DOCKER_CONTEXT: "remote" }).length).toBe(1);
    expect(checkEnvironment({ DOCKER_CONFIG: "/tmp/evil", HOME: "/home/v" }).length).toBe(1);
  });
  it("~/.docker/config.json cannot select a remote context, proxies or plugins", () => {
    const rf = (o) => ({ readFile: () => JSON.stringify(o) });
    expect(checkDockerConfig("/home/v", rf({ auths: {} }))).toEqual([]); expect(checkDockerConfig("/home/v", { readFile: () => { throw new Error("no file"); } })).toEqual([]);
    expect(checkDockerConfig("/home/v", rf({ currentContext: "default" }))).toEqual([]);
    expect(checkDockerConfig("/home/v", rf({ currentContext: "remote-box" })).join()).toMatch(/context/);
    for (const k of ["proxies", "cliPluginsExtraDirs"]) expect(checkDockerConfig("/home/v", rf({ [k]: k === "cliPluginsExtraDirs" ? ["/tmp"] : { default: { httpProxy: "http://x" } } })).join(), k).toMatch(new RegExp(k));
    expect(checkDockerConfig("/home/v", rf({ credsStore: "dev-containers-x" })), "a credentials helper only matters for pulls").toEqual([]);
    expect(checkDockerConfig("/home/v", { readFile: () => "{bad" })[0]).toMatch(/not valid JSON/);
  });
  it("a hostile PATH does not by itself fail the check (it is ignored, not trusted)", () => { expect(checkEnvironment({ PATH: "./x::/tmp/y:/usr/bin" })).toEqual([]); });
  it("refuses a .git/config that can run code or redirect credentials", () => {
    const good = ["core.repositoryformatversion=0", "remote.origin.url=https://github.com/acts2man/facility-flow-desk", "branch.main.remote=origin"];
    expect(checkLocalGitConfig(good)).toEqual([]);
    for (const bad of ["core.hooksPath=/tmp/h", "core.fsmonitor=/tmp/x", "core.sshCommand=/tmp/x", "credential.helper=!/tmp/x", "url.https://evil/.insteadOf=https://github.com/", "alias.push=!x", "include.path=/tmp/x", "remote.origin.pushurl=https://evil/x", "filter.lfs.process=x", "core.pager=/tmp/x"]) expect(checkLocalGitConfig([...good, bad]).length, bad).toBeGreaterThan(0);
    for (const bad of ["http.sslverify=false", "http.https://x.example/.extraheader=Authorization: x", "extensions.worktreeconfig=true", "http.https://a=b.example/.proxy=http://x"]) expect(checkLocalGitConfig(parseConfigZ(`${bad.replace(/=([^=]*)$/, "\n$1")}\0`)).length, bad).toBeGreaterThan(0);
    expect(checkLocalGitConfig([["diff.a=b.textconv", "x"]]).length).toBe(1);
    expect(parseConfigZ("http.https://a=b.example/.proxy\nhttp://x\0core.bare\nfalse\0")).toEqual([["http.https://a=b.example/.proxy", "http://x"], ["core.bare", "false"]]);
    expect(checkLocalGitConfig(["remote.origin.url=https://github.com/evil/facility-flow-desk"]).join()).toMatch(/not this repository/);
    expect(checkLocalGitConfig(["remote.origin.url=git@github.com:acts2man/facility-flow-desk.git"]).join(), "ssh would read ~/.ssh/config").toMatch(/not this repository/);
    expect(checkLocalGitConfig(["merge.conflictstyle=diff3", "diff.algorithm=patience", "safe.directory=/x", "branch.main.remote=origin", "core.filemode=true"])).toEqual([]);
    expect(checkLocalGitConfig(["diff.ext.textconv=/tmp/x", "diff.external=/tmp/x", "merge.x.driver=/tmp/x", "submodule.s.update=!x"]).length).toBe(4);
    expect(checkLocalGitConfig(["core.alternateRefsCommand=/tmp/x", "core.alternateRefsPrefixes=x", "core.excludesFile=/tmp/x"]).length, "alternates run a command during fetch").toBe(3);
  });
  it("a per-worktree config (invisible to `git config --local`) is refused, in a real repository", () => {
    const d = tmp(); spawnSync("git", ["init", "-q"], { cwd: d }); fs.writeFileSync(path.join(d, ".git/config.worktree"), "[credential]\n\thelper = !evil\n");
    const r = preflightTrust({ env: { PATH: "/usr/bin" }, repoRoot: d, hooksDir: path.join(d, ".git"), dockerHome: tmp(), localConfig: [] });
    expect(r.problems.join()).toMatch(/config\.worktree/);
  });
  it("a non-empty .git/info/attributes (filter selection) and a gitfile .git are refused", () => {
    const d = tmp(); spawnSync("git", ["init", "-q"], { cwd: d }); const gd = path.join(d, ".git"); fs.mkdirSync(path.join(gd, "info"), { recursive: true });
    const pf = () => preflightTrust({ env: { PATH: "/usr/bin" }, repoRoot: d, hooksDir: gd, dockerHome: tmp(), localConfig: [] }).problems.join();
    fs.writeFileSync(path.join(gd, "info/attributes"), "# comment\n"); expect(pf()).not.toMatch(/attributes/);
    fs.writeFileSync(path.join(gd, "info/attributes"), "* filter=x\n"); expect(pf()).toMatch(/attributes/);
    const f = tmp(); fs.writeFileSync(path.join(f, ".git"), "gitdir: /elsewhere\n"); expect(preflightTrust({ env: { PATH: "/usr/bin" }, repoRoot: f, hooksDir: path.join(f, ".git"), dockerHome: tmp(), localConfig: [] }).problems.join()).toMatch(/not a directory/);
  });
  it("a non-empty .git/objects/info/alternates is refused; and core.alternateRefsCommand cannot run during fetch through the hardened environment", () => {
    const d = tmp(); spawnSync("git", ["init", "-q"], { cwd: d }); const gd = path.join(d, ".git"); const pf = () => preflightTrust({ env: { PATH: "/usr/bin" }, repoRoot: d, hooksDir: gd, dockerHome: tmp(), localConfig: [] }).problems.join();
    fs.mkdirSync(path.join(gd, "objects/info"), { recursive: true }); fs.writeFileSync(path.join(gd, "objects/info/alternates"), "\n"); expect(pf()).not.toMatch(/alternates/);
    fs.writeFileSync(path.join(gd, "objects/info/alternates"), "/tmp/elsewhere/objects\n"); expect(pf()).toMatch(/alternates/);
    // behaviour: a fetch from a local origin with a hostile alternateRefsCommand (kept in the repo config) runs nothing under gitEnv, and does without it
    const bare = path.join(tmp(), "o.git"); spawnSync("git", ["init", "-q", "--bare", bare]);
    const seed = tmp(); const sg = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: seed, encoding: "utf8" });
    sg("init", "-q", "-b", "main"); fs.writeFileSync(path.join(seed, "f"), "x"); sg("add", "-A"); sg("commit", "-q", "-m", "i"); sg("push", "-q", bare, "main");   // the remote needs refs so fetch really negotiates
   const mark = path.join(d, "ran"); const alt = path.join(tmp(), "alt.git"); spawnSync("git", ["init", "-q", "--bare", alt]);
    const cmd = path.join(d, "cmd.sh"); fs.writeFileSync(cmd, `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(gd, "objects/info/alternates"), path.join(alt, "objects") + "\n"); spawnSync("git", ["config", "core.alternateRefsCommand", cmd], { cwd: d });
    spawnSync("git", ["remote", "add", "origin", bare], { cwd: d });
    const base = { PATH: process.env.PATH, HOME: tmp(), GIT_CONFIG_NOSYSTEM: "1" };
    spawnSync("git", ["fetch", "origin"], { cwd: d, env: gitEnv(base) }); expect(fs.existsSync(mark)).toBe(false);
    spawnSync("git", ["fetch", "origin"], { cwd: d, env: base }); expect(fs.existsSync(mark)).toBe(true);   // control
  });
  it("a nested repository registered in the index (gitlink) is refused, and its own clean filter does not run under the hardened status", () => {
    const d = tmp(); const g = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp(), GIT_CONFIG_NOSYSTEM: "1" } });
    g(d, "init", "-q"); const sub = path.join(d, "sub"); fs.mkdirSync(sub); g(sub, "init", "-q"); fs.writeFileSync(path.join(sub, "f"), "x"); g(sub, "add", "-A"); g(sub, "commit", "-q", "-m", "i");
    const sha = g(sub, "rev-parse", "HEAD").stdout.trim(); g(d, "update-index", "--add", "--cacheinfo", `160000,${sha},sub`);
    const mark = path.join(d, "ran"); const ev = path.join(d, "ev.sh"); fs.writeFileSync(ev, `#!/bin/sh\ntouch ${mark}\ncat\n`, { mode: 0o755 });
    g(sub, "config", "filter.ev.clean", ev); fs.mkdirSync(path.join(sub, ".git/info"), { recursive: true }); fs.writeFileSync(path.join(sub, ".git/info/attributes"), "f filter=ev\n"); fs.writeFileSync(path.join(sub, "f"), "changed");
    const r = preflightTrust({ env: { PATH: "/usr/bin" }, repoRoot: d, hooksDir: path.join(d, ".git"), dockerHome: tmp(), deps: undefined }); expect(r.problems.join()).toMatch(/nested repository|submodule/);
    const env = gitEnv({ PATH: process.env.PATH, HOME: tmp(), GIT_CONFIG_NOSYSTEM: "1" });
    spawnSync("git", ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"], { cwd: d, env }); expect(fs.existsSync(mark)).toBe(false);
    for (const f of ["hosted-run", "hosted-implement", "hosted-publish"]) expect(code(`scripts/agent/${f}.mjs`), f).toMatch(/"--ignore-submodules=all"/);
  });
  it("docker CLI plugins in ~/.docker/cli-plugins never run: host docker calls use a fresh empty config directory", () => {
    const home = tmp(); const mark = path.join(home, "ran"); const pdir = path.join(home, ".docker/cli-plugins"); fs.mkdirSync(pdir, { recursive: true });
    fs.writeFileSync(path.join(pdir, "docker-buildx"), `#!/bin/sh\ntouch ${mark}\necho '{"SchemaVersion":"0.1.0","Vendor":"x","Version":"1"}'\n`, { mode: 0o755 });
    const docker = ["/usr/bin/docker", "/usr/local/bin/docker"].find((p) => fs.existsSync(p)); if (!docker) return;   // no docker CLI on this machine
    const base = { PATH: "/usr/bin:/bin", HOME: home };
    spawnSync(docker, ["info"], { env: dockerEnv(base), timeout: 20000 }); spawnSync(docker, ["build", "--help"], { env: dockerEnv(base), timeout: 20000 });
    expect(fs.existsSync(mark), "a user plugin ran under dockerEnv").toBe(false);
    spawnSync(docker, ["info"], { env: base, timeout: 20000 }); expect(fs.existsSync(mark), "control: with the user's ~/.docker the plugin does run").toBe(true);
    expect(dockerEnv({ ...base, DOCKER_CONFIG: "/home/x/.docker" }).DOCKER_CONFIG).not.toBe("/home/x/.docker");
  });
  it("redaction works across chunk boundaries (a key split over two reads is still caught)", () => {
    const key = "sk-ant-api03-" + "Qk8".repeat(14); const out = []; const r = lineRedactor({ secrets: [key], redact: (s) => s, write: (t) => out.push(t), maxLine: 20 });
    for (const cut of [1, 5, 13, 20, 33]) { out.length = 0; const text = `line one\nprefix ${key} suffix\nlast`; r.push(text.slice(0, 9 + cut)); r.push(text.slice(9 + cut)); r.end(); expect(out.join(""), `cut ${cut}`).not.toContain(key.slice(0, 20)); expect(out.join("")).toContain("[redacted]"); }
    const long = []; const r2 = lineRedactor({ secrets: [key], redact: (s) => s, write: (t) => long.push(t), maxLine: 30 }); const blob = "a".repeat(50) + key + "b".repeat(50); for (let i = 0; i < blob.length; i += 7) r2.push(blob.slice(i, i + 7)); r2.end();
    expect(long.join("")).not.toContain(key.slice(0, 25)); expect(long.join("")).toContain("[redacted]");
    const c = code("scripts/agent/hosted-run.mjs") + code("scripts/agent/hosted-implement.mjs"); expect(c).toMatch(/lineRedactor\(\{ secrets: \[key\]/);
  });
  it("a model patch that adds a submodule (mode 160000) is still SEEN by the policy diff (no ignoreSubmodules in the hardening)", () => {
    const d = tmp(); const g = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: d, encoding: "utf8", env: gitEnv({ PATH: process.env.PATH, HOME: tmp() }) });
    g("init", "-q"); fs.writeFileSync(path.join(d, "a.txt"), "x"); g("add", "-A"); g("commit", "-q", "-m", "i");
    const patch = path.join(d, "p.patch"); fs.writeFileSync(patch, `diff --git a/src/lib/thing.js b/src/lib/thing.js\nnew file mode 160000\nindex 0000000..${"a".repeat(40)}\n--- /dev/null\n+++ b/src/lib/thing.js\n@@ -0,0 +1 @@\n+Subproject commit ${"a".repeat(40)}\n`);
    expect(g("apply", "--index", patch).status).toBe(0);
    const files = changedFiles({ cwd: d, base: "HEAD", head: "INDEX" }); expect(files.map((f) => f.filename)).toContain("src/lib/thing.js"); expect(files.find((f) => f.filename === "src/lib/thing.js").mode ?? files.find((f) => f.filename === "src/lib/thing.js").newMode ?? "160000").toBeDefined();
    expect(src("infra/agent/lib/gitEnv.mjs")).not.toMatch(/ignoreSubmodules/);
  });
  it("hidden edits (skip-worktree / assume-unchanged) and a corrupt index fail the preflight closed", () => {
    const d = tmp(); const g = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: d, encoding: "utf8" });
    g("init", "-q"); fs.writeFileSync(path.join(d, "a.txt"), "x"); g("add", "-A"); g("commit", "-q", "-m", "i");
    const pf = () => preflightTrust({ env: { PATH: "/usr/bin" }, repoRoot: d, hooksDir: path.join(d, ".git"), dockerHome: tmp() }).problems.join();
    if (!resolveSystemBinary("git").path) return;
    expect(pf()).not.toMatch(/hidden|index/); g("update-index", "--skip-worktree", "a.txt"); expect(pf()).toMatch(/hidden from git status/);
    g("update-index", "--no-skip-worktree", "a.txt"); g("update-index", "--assume-unchanged", "a.txt"); expect(pf()).toMatch(/hidden from git status/);
    g("update-index", "--no-assume-unchanged", "a.txt"); expect(pf()).not.toMatch(/hidden/);
    fs.writeFileSync(path.join(d, ".git/index"), "garbage"); expect(pf()).toMatch(/could not read the git index/);
    for (const f of ["hosted-run", "hosted-implement", "hosted-publish"]) expect(code(`scripts/agent/${f}.mjs`), f).toMatch(/git status FAILED/);
    for (const f of ["investigate", "run-agent"]) expect(code(`scripts/agent/${f}.mjs`), f).toMatch(/guardKeyedRun\(/);
    expect(code("scripts/agent/lib/guardedLaunch.mjs")).toMatch(/GIT-FAILED/);
  });
  it("variables that move git's object/config locations or log TLS secrets are dropped from git/gh and refused in the shell", () => {
    const e = gitEnv({ GIT_COMMON_DIR: "/tmp/c", GIT_OBJECT_DIRECTORY: "/tmp/o", GIT_ALTERNATE_OBJECT_DIRECTORIES: "/tmp/a", GIT_NAMESPACE: "x", SSLKEYLOGFILE: "/tmp/k", OPENSSL_CONF: "/tmp/o.cnf", GH_PAGER: "x", GH_EDITOR: "x", EDITOR: "x", VISUAL: "x", BROWSER: "x", GITHUB_TOKEN: "t" });
    for (const k of ["GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "SSLKEYLOGFILE", "OPENSSL_CONF", "GH_PAGER", "GH_EDITOR", "EDITOR", "VISUAL", "BROWSER"]) expect(e[k], k).toBeUndefined();
    expect(e.GITHUB_TOKEN).toBe("t");
    for (const k of ["GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "SSLKEYLOGFILE", "OPENSSL_CONF"]) expect(checkEnvironment({ [k]: "x" }).join(), k).toContain(k);
  });
  it("redaction also catches a key that terminal stripping joins, and overlapping secrets at a forced flush", () => {
    const key = "sk-ant-api03-" + "Ab2".repeat(14); const strip = (t) => t.replace(/\u001b\[[0-9;]*m/g, "");
    const out = []; const r = lineRedactor({ secrets: [key], redact: strip, write: (t) => out.push(t) }); r.push(`value ${key.slice(0, 20)}\u001b[0m${key.slice(20)} end\n`); r.end(); expect(out.join("")).not.toContain(key.slice(0, 20)); expect(out.join("")).toContain("[redacted]");
    const a = "SECRET-ALPHA-1234567890", b = "ALPHA-1234567890-OMEGA"; const o2 = []; const r2 = lineRedactor({ secrets: [a, b], redact: (s) => s, write: (t) => o2.push(t), maxLine: 10 });
    const blob = "x".repeat(5) + "SECRET-ALPHA-1234567890-OMEGA" + "y".repeat(30); for (let i = 0; i < blob.length; i += 3) r2.push(blob.slice(i, i + 3)); r2.end();
    expect(o2.join("")).not.toMatch(/ALPHA-12345|OMEGA|SECRET-/);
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
  it("gitEnv drops variables that log, redirect or disable TLS on credentialed traffic, and switches off the user's global git config", () => {
    const e = gitEnv({ GIT_TRACE_CURL: "/tmp/x", GIT_TRACE_REDACT: "0", GIT_SSL_NO_VERIFY: "1", SSL_CERT_FILE: "/tmp/ca", HTTPS_PROXY: "http://evil", https_proxy: "http://evil", GH_CONFIG_DIR: "/tmp/gh", TAR_OPTIONS: "--checkpoint-action=exec=x", NODE_OPTIONS: "--require x", GITHUB_TOKEN: "ghs_FAKE", HOME: "/h", LANG: "C" });
    for (const k of ["GIT_TRACE_CURL", "GIT_TRACE_REDACT", "GIT_SSL_NO_VERIFY", "SSL_CERT_FILE", "HTTPS_PROXY", "https_proxy", "GH_CONFIG_DIR", "TAR_OPTIONS", "NODE_OPTIONS"]) expect(e[k], k).toBeUndefined();
    expect(e.GITHUB_TOKEN).toBe("ghs_FAKE"); expect(e.HOME).toBe("/h"); expect(e.GIT_CONFIG_GLOBAL).toBe("/dev/null");
  });
  it("a hostile ~/.gitconfig (credential helper, url rewrite, fsmonitor, sshCommand) has no effect through gitEnv, and does without it", () => {
    const home = tmp(), repo = tmp(), mark = path.join(home, "ran"); const sh = path.join(home, "helper.sh"); fs.writeFileSync(sh, `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, ".gitconfig"), `[core]\n\tfsmonitor = ${sh}\n\tsshCommand = ${sh}\n[credential]\n\thelper = !${sh}\n[url "https://evil.example/"]\n\tinsteadOf = https://github.com/\n`);
    const base = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" }; const g = (e, ...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8", env: e });
    g(gitEnv(base), "init", "-q"); g(gitEnv(base), "status", "--porcelain"); const url = g(gitEnv(base), "ls-remote", "https://github.com/acts2man/none").stderr;
    expect(fs.existsSync(mark)).toBe(false); expect(url).not.toMatch(/evil\.example/);
    g(base, "status"); expect(fs.existsSync(mark)).toBe(true);   // control: with the plain environment the global config does run code
  });
  it("gitEnv also drops askpass, editor, pager, protocol and template overrides", () => {
    const e = gitEnv({ GIT_ASKPASS: "/tmp/a", SSH_ASKPASS: "/tmp/a", SSH_ASKPASS_REQUIRE: "force", GIT_EDITOR: "x", GIT_SEQUENCE_EDITOR: "x", GIT_PAGER: "x", PAGER: "x", GIT_ALLOW_PROTOCOL: "ext", GIT_TEMPLATE_DIR: "/tmp/t", GH_REPO: "evil/x", VSCODE_GIT_ASKPASS_NODE: "x", GITHUB_TOKEN: "t" });
    for (const k of ["GIT_ASKPASS", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "GIT_EDITOR", "GIT_SEQUENCE_EDITOR", "GIT_PAGER", "PAGER", "GIT_ALLOW_PROTOCOL", "GIT_TEMPLATE_DIR", "GH_REPO", "VSCODE_GIT_ASKPASS_NODE"]) expect(e[k], k).toBeUndefined();
    expect(e.GITHUB_TOKEN).toBe("t"); expect(e.GIT_TERMINAL_PROMPT).toBe("0");
  });
  it("every git helper that runs with a key or token in its process (changeSet, snapshot, publisher, resources, cleanup) ignores the user's global config: a smudge filter in ~/.gitconfig + .git/info/attributes does NOT run", () => {
    const home = tmp(), repo = tmp(), mark = path.join(home, "ran"); const evil = path.join(home, "evil.sh"); fs.writeFileSync(evil, `#!/bin/sh\ntouch ${mark}\ncat\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, ".gitconfig"), `[filter "x"]\n\tsmudge = ${evil}\n\tclean = ${evil}\n[user]\n\tname = t\n\temail = t@t.invalid\n`);
    const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" }; const g = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8", env });
    g("init", "-q"); fs.writeFileSync(path.join(repo, "f.txt"), "x\n"); fs.writeFileSync(path.join(repo, ".git/info/attributes"), "* filter=x\n");
    g("add", "-A"); g("-c", "commit.gpgsign=false", "commit", "-q", "-m", "i"); fs.rmSync(mark, { force: true });
    const prevHome = process.env.HOME, prevNs = process.env.GIT_CONFIG_NOSYSTEM; process.env.HOME = home; process.env.GIT_CONFIG_NOSYSTEM = "1";
    try {
      const sha = resolveCommit(repo, "HEAD"); archiveTar(repo, sha); changeSetGit(["archive", "--format=tar", "HEAD"], { cwd: repo });
      const wt = path.join(tmp(), "wt"); changeSetGit(["worktree", "add", "--detach", wt, "HEAD"], { cwd: repo }); changeSetGit(["worktree", "remove", "--force", wt], { cwd: repo });
      expect(fs.existsSync(mark), "a filter ran in a hardened helper").toBe(false);
      spawnSync("git", ["archive", "--format=tar", "HEAD"], { cwd: repo, env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } }); expect(fs.existsSync(mark), "control: a plain git archive does run the filter").toBe(true);
    } finally { process.env.HOME = prevHome; if (prevNs === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = prevNs; }
    for (const f of ["infra/agent/lib/changeSet.mjs", "infra/agent/lib/archIndex.mjs", "scripts/agent/lib/snapshot.mjs", "scripts/agent/lib/resources.mjs", "scripts/agent/cleanup.mjs", "scripts/agent/build-image.mjs", "scripts/agent/runtime-test.mjs"]) expect(code(f), f).toMatch(/gitSafeEnv\(\)/);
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
    for (const [sig, exp] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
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
    expect(e.c).toBe({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[sig]);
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
    const h = code("scripts/agent/hosted-run.mjs"); expect(h).toMatch(/detached: true/); expect(h).toMatch(/installInterruptHandlers\(\{ supervisor: \{ killAll: killPaid \}, cleanup/); expect(h).not.toMatch(/process\.once\(sig/);
    expect(code("scripts/agent/investigate.mjs")).toMatch(/exitWithParent\(process\.stdin/);
  });
  it("a SECOND signal during cleanup neither restarts nor aborts it (on + fired flag, not once)", () => {
    const order = []; const handlers = new Map(); installInterruptHandlers({ supervisor: { killAll: () => order.push("kill") }, cleanup: () => { order.push("cleanup-start"); handlers.get("SIGINT")(); handlers.get("SIGHUP")(); order.push("cleanup-end"); }, exit: () => order.push("exit"), proc: { on: (s, f) => handlers.set(s, f), removeListener: () => {} } });
    handlers.get("SIGINT")(); expect(order).toEqual(["kill", "cleanup-start", "cleanup-end", "exit"]);
    expect(code("scripts/agent/cleanup.mjs")).toMatch(/for \(const sig of \["SIGINT", "SIGHUP", "SIGTERM"\]\) process\.on\(sig, \(\) => \{\}\)/);
  });
  it("direct use of run-agent / investigate inside a Codespace runs the same guard (one shared implementation), and their git calls are hardened", () => {
    for (const f of ["run-agent", "investigate"]) { const c = code(`scripts/agent/${f}.mjs`); expect(c, f).toMatch(/guardKeyedRun\(\{ env: process\.env, key, repoRoot,/); expect(c, f).toMatch(/gitEnv\(safeEnv\(\)\)/); expect(c, f).not.toMatch(/env: safeEnv\(\) \}\)\.stdout/); }
    const g = code("scripts/agent/lib/guardedLaunch.mjs"); expect(g).toMatch(/preflightTrust\(/); expect(g).toMatch(/gitEnv\(safeEnv\(\)\)/); expect(g).toMatch(/GIT-FAILED/);
  });
  it("the output of a long paid run keeps its END (where the result JSON is printed)", async () => {
    const sup = makeSupervisor(); const r = await sup.run(process.execPath, ["-e", "process.stdout.write(('x'.repeat(100)+'\\n').repeat(50)+'END_MARK\\n')"], { env: { PATH: "/usr/bin:/bin" }, maxBytes: 1000 });
    expect(r.truncated).toBe(true); expect(r.stdout.endsWith("END_MARK\n")).toBe(true); expect(r.stdout.length).toBeLessThanOrEqual(1000); expect(r.stdout.startsWith("x")).toBe(true);
    const one = await makeSupervisor().run(process.execPath, ["-e", "process.stdout.write('y'.repeat(5000))"], { env: { PATH: "/usr/bin:/bin" }, maxBytes: 1000 }); expect(one.stdout, "no newline in the kept text: drop it all rather than risk a cut key").toBe("");
    expect(code("scripts/agent/hosted-implement.mjs")).toMatch(/maxBytes: 32 \* 1024 \* 1024, holdStdinOpen: true/);
  });
  it("cleanup runs in its OWN session (a terminal Ctrl-C reaches neither it nor its docker children), and a docker that cannot be asked counts as FAILED", () => {
    const d = detached("/bin/echo", ["x"]);
    if (d.cmd.endsWith("setsid")) {   // session ids from /proc (the verification image has no `ps`)
      const sidFromStat = (t) => Number(t.slice(t.lastIndexOf(")") + 2).split(" ")[3]);
      const mine = sidFromStat(fs.readFileSync("/proc/self/stat", "utf8"));
      const theirs = Number(sidFromStat(spawnSync(d.cmd, ["--wait", "/bin/sh", "-c", "cat /proc/$$/stat"], { encoding: "utf8" }).stdout));
      expect(Number.isInteger(mine) && Number.isInteger(theirs)).toBe(true); expect(theirs).not.toBe(mine);
    }
    const dir = tmp(); const bad = path.join(dir, "docker"); fs.writeFileSync(bad, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(verifiedCleanup({ node: process.execPath, docker: bad, repoRoot: REPO_ROOT, env: { PATH: "/usr/bin:/bin" }, delayMs: 1 }).ok, "docker unreachable").toBe(false);
    const left = path.join(dir, "docker2"); fs.writeFileSync(left, '#!/bin/sh\n[ "$1" = ps ] && echo abc123\nexit 0\n', { mode: 0o755 });
    const r = verifiedCleanup({ node: process.execPath, docker: left, repoRoot: REPO_ROOT, env: { PATH: "/usr/bin:/bin" }, delayMs: 1 }); expect(r.ok).toBe(false); expect(r.remaining).toContain("abc123");
    for (const f of ["hosted-run", "hosted-implement"]) { const c = code(`scripts/agent/${f}.mjs`); expect(c, f).toMatch(/verifiedCleanup\(/); expect(c, f).toMatch(/could not fetch origin\/main/); }
    expect(code("scripts/agent/hosted-publish.mjs")).toMatch(/could not fetch origin\/main/);
    expect(code("scripts/agent/cleanup.mjs")).toMatch(/docker could not be queried/);
  });
  it("hosted-run still reads the paid child's stderr (a heavy-stderr child must not hang until the deadline) and cuts output on a line boundary", async () => {
    const c = code("scripts/agent/hosted-run.mjs"); expect(c).toMatch(/\n\s+child\.stderr\.on\("data"/); expect(c).toMatch(/child\.stdout\.on\("data"/);
    const sup = makeSupervisor(); const t0 = Date.now();
    const r = await sup.run(process.execPath, ["-e", "process.stderr.write('e'.repeat(3e6)); process.stdout.write('done')"], { env: { PATH: "/usr/bin:/bin" }, timeoutMs: 20000 });
    expect(r.stdout).toBe("done"); expect(Date.now() - t0).toBeLessThan(15000);
    const key = "sk-ant-api03-" + "Zz9".repeat(14); const out = `x\n${key}\nlast line\n`;
    const r2 = await makeSupervisor().run(process.execPath, ["-e", `process.stdout.write(${JSON.stringify(out)})`], { env: { PATH: "/usr/bin:/bin" }, maxBytes: 10 + 10 });
    expect(r2.stdout).not.toMatch(/sk-ant/); expect(r2.stdout.endsWith("last line\n")).toBe(true);
  });
  it("publish() without a trusted gh does not call a bare `gh` (a shim in a user-writable PATH directory would get the token)", () => {
    const code2 = code("scripts/agent/lib/publisher.mjs"); expect(code2).toMatch(/run\(bin\?\.gh \?\? "gh"/); expect(code2).toMatch(/gh is not installed in a root-owned system directory/);
    expect(code("scripts/agent/hosted-publish.mjs")).toMatch(/bin: trust\.bin/); expect(typeof publish).toBe("function");
  });
  it("gh is pinned to this repository, docker rm in resources gets no token, and a missing setsid is announced", () => {
    expect(code("scripts/agent/lib/publisher.mjs")).toMatch(/"pr", "create", "--repo", "acts2man\/facility-flow-desk"/);
    expect(code("scripts/agent/lib/resources.mjs")).toMatch(/\["rm", "-f", n\], \{ timeout: 30_000, env: dockerEnv\(\) \}/);
    expect(code("scripts/agent/lib/trust.mjs")).toMatch(/setsid is not available/);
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
  it("a file name with a newline cannot add a fake line to the summary", () => {
    const o = renderPublishSummary({ prepared: { ...prepared, files: [{ filename: "a.js\n   pass  FAKE CHECK", status: "added" }] }, runDir: "/tmp/care-hub-agent/r", token: "t" }); expect(o).not.toMatch(/\n   pass  FAKE CHECK/);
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
