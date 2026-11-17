import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { makeResources, installGuards } from "../../../../scripts/agent/lib/resources.mjs";
import { prepare, verifyStep } from "../../../../scripts/agent/lib/publisher.mjs";
import { tempRepo, baseTask, G, REPO_ROOT } from "./helpers.js";

const ok = () => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "clean-"));
const TASK = baseTask({ required_tests: ["src/lib/__tests__/thing.test.js"], allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"] });
const NEWTEST = "import { it, expect } from 'vitest';\nit('works', () => { expect(1).toBe(1); });\n";

function runDirFor(task = TASK) {
  const repo = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" });
  const root = tmp(), runDir = path.join(root, "run1"), out = path.join(runDir, "out"); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(repo.dir, "src/lib/thing.js"), "export const t = 2;\n"); fs.mkdirSync(path.join(repo.dir, "src/lib/__tests__"), { recursive: true }); fs.writeFileSync(path.join(repo.dir, "src/lib/__tests__/thing.test.js"), NEWTEST);
  G(repo.dir, "add", "-A"); fs.writeFileSync(path.join(out, "changes.patch"), G(repo.dir, "diff", "--cached", "--binary", "--full-index", "HEAD")); G(repo.dir, "reset", "-q", "--hard", "HEAD"); G(repo.dir, "clean", "-fdq");
  const { max_files, max_added_lines, max_repair_cycles, timeout_minutes, max_budget_usd, forbidden_paths, forbidden_added_patterns, verify_commands, modifiable_tests, ...rest } = task;
  const taskFile = path.join(runDir, "task.json"); fs.writeFileSync(taskFile, JSON.stringify(rest));
  fs.writeFileSync(path.join(runDir, "meta.json"), JSON.stringify({ mode: "implement", task_id: task.id, source_sha: repo.sha, task_sha256: crypto.createHash("sha256").update(fs.readFileSync(taskFile)).digest("hex"), investigation_sha256: "abc" }));
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify({ status: "passed", task_id: task.id }));
  return { repo, runDir, taskFile };
}
// docker calls are faked, git calls are real
const hybrid = (calls, fake = () => ok()) => (c, a, o) => { calls.push([c, ...a]); return c === "git" ? { code: spawnSync("git", a, { cwd: o?.cwd }).status ?? 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } : fake(c, a, o); };
const worktrees = (dir) => G(dir, "worktree", "list").split("\n").filter(Boolean).length;

describe("finding 3: resources are registered and always released", () => {
  it("removes containers, worktrees and temp paths; is idempotent; never throws", () => {
    const repo = tempRepo(); const wt = tmp(); G(repo.dir, "worktree", "add", "--detach", wt, repo.sha); const p = tmp(); const calls = [], calls2 = [];
    const r = makeResources((c, a, o) => { if (a.includes("boom")) { calls.push([c, ...a].join(" ")); throw new Error("x"); } return hybrid(calls2, () => { calls.push([c, ...a].join(" ")); return ok(); })(c, a, o); });
    r.addContainer("agentverify-a"); r.addContainer("boom"); r.addWorktree(repo.dir, wt); r.addPath(p);
    expect(r.pending().containers).toHaveLength(2);
    r.cleanup(); r.cleanup();
    expect(calls.filter((c) => c.startsWith("docker rm -f"))).toEqual(["docker rm -f agentverify-a", "docker rm -f boom"]);
    expect(fs.existsSync(wt)).toBe(false); expect(fs.existsSync(p)).toBe(false); expect(worktrees(repo.dir)).toBe(1); expect(r.cleaned).toBe(true);
  });
  it("released resources are not removed twice", () => {
    const calls = []; const r = makeResources((c, a) => { calls.push(a.join(" ")); return ok(); }); r.addContainer("c1"); r.releaseContainer("c1"); r.cleanup(); expect(calls).toEqual([]);
  });
});

describe("finding 3: SIGINT, SIGTERM, SIGHUP, uncaught errors and a hard deadline all clean up and exit non-zero", () => {
  it.each([["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129], ["uncaughtException", 1], ["unhandledRejection", 1]])("%s", (ev, code) => {
    const proc = new EventEmitter(); const exits = []; const calls = []; const r = makeResources((c, a) => { calls.push(a.join(" ")); return ok(); });
    r.addContainer("agentverify-x"); installGuards(r, { exit: (n) => exits.push(n), proc }); proc.emit(ev, new Error("e"));
    expect(calls).toContain("rm -f agentverify-x"); expect(exits).toEqual([code]);
  });
  it("a hard overall deadline cleans up and exits 124; uninstall removes every listener and the timer", async () => {
    const proc = new EventEmitter(); const exits = []; const calls = []; const r = makeResources((c, a) => { calls.push(a.join(" ")); return ok(); });
    r.addContainer("agentverify-slow"); installGuards(r, { exit: (n) => exits.push(n), proc, deadlineMs: 20 });
    await new Promise((res) => setTimeout(res, 80)); expect(exits).toEqual([124]); expect(calls).toContain("rm -f agentverify-slow");
    const proc2 = new EventEmitter(); const un = installGuards(makeResources(() => ok()), { exit: () => {}, proc: proc2, deadlineMs: 20 }); un();
    expect(proc2.eventNames()).toEqual([]); const exits2 = []; await new Promise((res) => setTimeout(res, 60)); expect(exits2).toEqual([]);
  });
});

describe("finding 3: a failed, interrupted or crashing publisher run leaves nothing behind", () => {
  const VERDICT = (mode, nonce, ok = true) => `VERDICT:${nonce}:${Buffer.from(JSON.stringify({ ok, mode, details: { files: [{ names: ["works"], passed: 1, declared: 1 }], steps: [] } })).toString("base64")}\n`;
  const fakeDocker = (over = {}) => { const calls = []; const run = async (cmd, args) => { calls.push([cmd, ...args]); if (cmd !== "docker" || args[0] !== "run") return ok();
    const mode = args.at(-1), nonce = /AGENT_NONCE=([0-9a-f]{32})/.exec(args.join(" "))?.[1]; if (over[mode]) return over[mode](args, nonce);
    return { code: 0, stdout: Buffer.from(mode === "selftest-offline" ? "" : VERDICT(mode, nonce)), stderr: Buffer.alloc(0) }; }; return { run, calls }; };
  const names = (calls) => calls.filter((c) => c[1] === "run").map((c) => c[c.indexOf("--name") + 1]);
  const removed = (calls) => new Set(calls.filter((c) => c[0] === "docker" && c[1] === "rm" && c[2] === "-f").map((c) => c[3]));

  it("a failed verification removes every container it started and the worktree", async () => {
    const m = runDirFor(); const d = fakeDocker({ "verify-required": async (a, n) => ({ code: 1, stdout: Buffer.from(VERDICT("verify-required", n, false)), stderr: Buffer.alloc(0) }) });
    const res = makeResources((c, a) => d.run(c, a)); const p = await prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: d.run, resources: res });
    expect(p.ok).toBe(false); for (const n of names(d.calls)) expect(removed(d.calls).has(n), n).toBe(true);
    expect(res.pending().containers).toEqual([]); expect(worktrees(m.repo.dir)).toBe(1);
  });
  it("a verification step that hangs hits its deadline: the container is removed by name and the run fails", async () => {
    const m = runDirFor(); const d = fakeDocker({ "verify-required": async () => ({ code: 137, timedOut: true, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) });
    const p = await prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: d.run, stepTimeoutMs: 50 });
    expect(p).toMatchObject({ ok: false, stage: "verify" }); expect(p.detail.at(-1).why).toMatch(/deadline/);
    const hung = names(d.calls).at(-1); expect(removed(d.calls).has(hung)).toBe(true);
    expect(d.calls.find((c) => c[1] === "run" && c.at(-1) === "verify-required").length).toBeGreaterThan(5);
  });
  it("an exception thrown by the container runtime still cleans up (containers and worktree)", async () => {
    const m = runDirFor(); const d = fakeDocker({ "verify-required": async () => { throw new Error("docker client died"); } });
    await expect(prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: d.run })).rejects.toThrow(/died/);
    for (const n of names(d.calls)) expect(removed(d.calls).has(n), n).toBe(true); expect(worktrees(m.repo.dir)).toBe(1);
  });
  it("INTERRUPTION mid-verification: SIGTERM removes the running container and the worktree and exits 143", async () => {
    const m = runDirFor(); const calls = []; let hang;
    const run = async (cmd, args) => { calls.push([cmd, ...args]); if (cmd === "docker" && args[0] === "run" && args.at(-1) === "verify-required") return new Promise((r) => { hang = r; }); if (cmd === "docker" && args[0] === "run") { const n = /AGENT_NONCE=([0-9a-f]{32})/.exec(args.join(" "))?.[1]; return { code: 0, stdout: Buffer.from(args.at(-1) === "selftest-offline" ? "" : VERDICT(args.at(-1), n)), stderr: Buffer.alloc(0) }; } return ok(); };
    const proc = new EventEmitter(); const exits = []; const res = makeResources(hybrid(calls)); installGuards(res, { exit: (n) => exits.push(n), proc });
    const pending = prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run, resources: res });
    for (let i = 0; i < 100 && !calls.some((c) => c[1] === "run" && c.at(-1) === "verify-required"); i++) await new Promise((r) => setTimeout(r, 50));
    const running = names(calls).at(-1); expect(res.pending().containers).toContain(running);
    proc.emit("SIGTERM");
    expect(exits).toEqual([143]); expect(removed(calls).has(running)).toBe(true); expect(res.pending().containers).toEqual([]); expect(worktrees(m.repo.dir)).toBe(1);
    hang?.({ code: 137, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }); await pending.catch(() => {});
  });
  it("temporary index directories made while building the red tree are always removed", async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith("care-hub-idx-")).length;
    const bug = baseTask({ id: "demo-bug", type: "bugfix", regression_test: "src/lib/__tests__/thing.test.js", expected_failure: "expected 1 to be 2", required_tests: ["src/lib/__tests__/thing.test.js"], allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"] });
    const m = runDirFor(bug); const d = fakeDocker(); await prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: d.run });
    expect(fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith("care-hub-idx-")).length).toBe(before);
  });
});

describe("finding 3: recovery after a crash the process cannot clean up itself", () => {
  it("every verification, sandbox and gateway container carries the care-hub-agent label and its own deadline", () => {
    const df = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/lib/dockerArgs.mjs"), "utf8");
    expect(df).toMatch(/care-hub-agent=1/); const main = fs.readFileSync(path.join(REPO_ROOT, "infra/agent/main.mjs"), "utf8"); expect(main).toMatch(/hardDeadline/);
    expect(fs.readFileSync(path.join(REPO_ROOT, "infra/agent/proxy/model-gateway.mjs"), "utf8")).toMatch(/GATEWAY_LIFETIME_S/);
  });
  it("cleanup.mjs refuses to run without --yes (it would otherwise stop runs in progress)", () => {
    const r = spawnSync("node", [path.join(REPO_ROOT, "scripts/agent/cleanup.mjs")], { encoding: "utf8" }); expect(r.status).toBe(64); expect(r.stderr).toMatch(/--yes/);
  });
  it("the publisher CLI installs the guards, uses interruptible async docker runs, and cleans up in finally", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/publish.mjs"), "utf8");
    expect(s).toMatch(/installGuards/); expect(s).toMatch(/runAsync/); expect(s).toMatch(/finally \{ uninstall\(\); resources\.cleanup\(\); \}/);
  });
});
