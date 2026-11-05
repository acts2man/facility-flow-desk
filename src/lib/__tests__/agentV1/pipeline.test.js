import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { prepare, publish, treeWithPaths } from "../../../../scripts/agent/lib/publisher.mjs";
import { buildPrBody } from "../../../../scripts/agent/lib/prBody.mjs";
import { tempRepo, baseTask, G } from "./helpers.js";
import { run as realRun } from "../../../../scripts/agent/lib/exec.mjs";

const ok = (stdout = "") => ({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
const bad = (stderr = "boom", code = 1) => ({ code, stdout: Buffer.alloc(0), stderr: Buffer.from(stderr) });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pipe-"));
const KEY = "sk-ant-api03-" + "Pk4".repeat(14);

const NEWTEST = "import { it, expect } from 'vitest';\nit('works', () => { expect(1).toBe(1); });\n";
const REPO = { "src/lib/thing.js": "export const t = 1;\n", "src/lib/__tests__/old.test.js": "import {it,expect} from 'vitest';\nit('a',()=>{expect(1).toBe(1)});\nit('b',()=>{expect(2).toBe(2)});\n" };
const FEATURE = baseTask({ required_tests: ["src/lib/__tests__/thing.test.js"], allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js", "src/lib/__tests__/old.test.js"], require_investigation: true });
const BUGFIX = baseTask({ id: "demo-bug", type: "bugfix", expected_failure: "expected 1 to be 2", regression_test: "src/lib/__tests__/thing.test.js", required_tests: ["src/lib/__tests__/thing.test.js"], allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], require_investigation: true });
const GOOD = { "src/lib/thing.js": "export const t = 2;\n", "src/lib/__tests__/thing.test.js": NEWTEST };

function writeTask(dir, t) { const f = path.join(dir, "task.json"); const { max_files, max_added_lines, max_repair_cycles, timeout_minutes, max_budget_usd, forbidden_paths, forbidden_added_patterns, verify_commands, modifiable_tests, ...rest } = t; fs.writeFileSync(f, JSON.stringify({ ...rest, ...(modifiable_tests?.length ? { modifiable_tests } : {}) })); return f; }

/** A host-side run directory as the launcher leaves it, with a real patch made by git. */
function makeRun({ task = FEATURE, files = GOOD, mutate, meta = {}, result = {}, repoFiles = REPO, notes = "notes" } = {}) {
  const repo = tempRepo(repoFiles);
  const runsRoot = tmp(), runDir = path.join(runsRoot, "run1"), out = path.join(runDir, "out"); fs.mkdirSync(out, { recursive: true });
  for (const [p, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo.dir, p)), { recursive: true }); if (c === null) fs.rmSync(path.join(repo.dir, p)); else fs.writeFileSync(path.join(repo.dir, p), c); }
  mutate?.(repo.dir);
  G(repo.dir, "add", "-A");
  fs.writeFileSync(path.join(out, "changes.patch"), G(repo.dir, "diff", "--cached", "--binary", "--full-index", "HEAD"));
  G(repo.dir, "reset", "-q", "--hard", "HEAD"); G(repo.dir, "clean", "-fdq");
  const taskFile = writeTask(runDir, task);
  fs.writeFileSync(path.join(runDir, "meta.json"), JSON.stringify({ mode: "implement", task_id: task.id, type: task.type, source_sha: repo.sha, task_sha256: crypto.createHash("sha256").update(fs.readFileSync(taskFile)).digest("hex"), investigation_sha256: "abc", require_investigation: true, ...meta }));
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify({ status: "passed", task_id: task.id, attempts: 2, repair_cycles_used: 1, ...result }));
  fs.writeFileSync(path.join(out, "repair-ledger.json"), JSON.stringify([{ stage: "tests" }, { stage: "passed" }])); fs.writeFileSync(path.join(out, "pr-description.md"), notes);
  return { repo, runDir, taskFile, out };
}
/** Fake docker: the root runner's behaviour per step. cfg[mode] = { code, ok, verdict:null (no line), nonce (override), details, mode }. */
const DETAILS = { "verify-red": { files: [{ file: "src/lib/__tests__/thing.test.js", ok: true, names: ["works"] }] }, "verify-green": { files: [{ file: "src/lib/__tests__/thing.test.js", ok: true, passed: 1, declared: 1, names: ["works"] }] }, "verify-required": { files: [{ file: "src/lib/__tests__/thing.test.js", ok: true, passed: 1, declared: 1, names: ["works"] }] }, verify: { steps: [{ command: "npx vitest run", code: 0 }] } };
const docker = (cfg = {}) => {
  const calls = [];
  const run = async (cmd, args, o) => {
    calls.push([cmd, args, o]); if (cmd !== "docker" || args[0] !== "run") return ok();
    const mode = args.at(-1), c = cfg[mode] ?? {}, nonce = /AGENT_NONCE=([0-9a-f]{32})/.exec(args.join(" "))?.[1];
    if (mode === "selftest-offline") return { code: c.code ?? 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: !!c.timedOut };
    const vOk = c.ok ?? true; const verdict = c.verdict === null ? "" : `VERDICT:${c.nonce ?? nonce}:${Buffer.from(JSON.stringify({ ok: vOk, mode: c.mode ?? mode, details: c.details ?? DETAILS[mode] })).toString("base64")}\n`;
    return { code: c.code ?? (vOk ? 0 : 1), stdout: Buffer.from((c.noise ?? "") + verdict), stderr: Buffer.alloc(0), timedOut: !!c.timedOut };
  };
  return { run, calls };
};
const prep = async (m, d = docker(), env = {}) => prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: d.run, env });

describe("publisher: good paths", () => {
  it("verifies a feature in fresh no-network containers, one step each, and builds a body from host facts", async () => {
    const m = makeRun(); const d = docker(); const p = await prep(m, d);
    expect(p.ok).toBe(true);
    const runs = d.calls.filter((c) => c[1][0] === "run"); expect(runs.map((c) => c[1].at(-1))).toEqual(["selftest-offline", "verify-required", "verify"]);
    for (const c of runs) { const a = c[1]; expect(a[a.indexOf("--network") + 1]).toBe("none"); expect(a.filter((x) => x === "-e")).toHaveLength(c[1].at(-1) === "selftest-offline" ? 0 : 1); expect(a.join(" ")).not.toMatch(/ANTHROPIC|GITHUB|type=bind,src=[^,]*,dst=\/out/); expect(a.filter((x) => x === "--mount")).toHaveLength(1); }
    expect(p.body).toContain("Draft. A human must review"); expect(p.title).toBe("[agent] Demo"); expect(p.branch).toBe("agent/demo-task");
    expect(p.body).toContain("Tests + build in a fresh no-network sandbox: passed (exit 0)");
  });
  it("a bug fix is verified red on the base + test, green on the fix, then fully", async () => {
    const m = makeRun({ task: BUGFIX }); const d = docker(); const p = await prep(m, d);
    expect(p.ok).toBe(true); expect(d.calls.filter((c) => c[1][0] === "run").map((c) => c[1].at(-1))).toEqual(["selftest-offline", "verify-red", "verify-green", "verify-required", "verify"]);
    expect(p.body).toContain("Regression test FAILS on the unfixed code (red): passed"); expect(p.body).toContain("PASSES on the fixed code (green)");
  });
  it("the red tree is the base plus ONLY the regression test (the fix is absent)", async () => {
    const m = makeRun({ task: BUGFIX }); const wt = tmp(); G(m.repo.dir, "worktree", "add", "--detach", wt, m.repo.sha);
    G(wt, "apply", "--index", path.join(m.out, "changes.patch")); const tree = G(wt, "write-tree").trim();
    const red = treeWithPaths({ repoRoot: m.repo.dir, base: m.repo.sha, tree, paths: ["src/lib/__tests__/thing.test.js"] });
    const ls = (t) => G(m.repo.dir, "ls-tree", "-r", t).split("\n").filter(Boolean);
    expect(ls(red).some((l) => l.endsWith("src/lib/__tests__/thing.test.js"))).toBe(true);
    expect(G(m.repo.dir, "show", `${red}:src/lib/thing.js`)).toBe(REPO["src/lib/thing.js"]);
    expect(G(m.repo.dir, "show", `${tree}:src/lib/thing.js`)).toBe(GOOD["src/lib/thing.js"]);
  });
});

describe("publisher: malicious patches are refused (judged from the resulting tree)", () => {
  const refuse = async (opts, stage = "policy") => { const m = makeRun(opts); const d = docker(); const p = await prep(m, d); expect(p).toMatchObject({ ok: false, stage }); expect(d.calls.some((c) => c[1][0] === "run")).toBe(false); return p; };
  it.each([
    ["package.json", { ...GOOD, "package.json": "{}\n" }], ["a migration", { ...GOOD, "supabase/migrations/20261105000000_a.sql": "select 1;\n" }], ["a workflow", { ...GOOD, ".github/workflows/a.yml": "on: push\n" }],
    ["a payments file", { ...GOOD, "src/lib/payments.js": "x\n" }], ["a billing directory", { ...GOOD, "src/components/billing/Foo.jsx": "x\n" }], ["an authorization file", { ...GOOD, "src/lib/authorizationPolicy.js": "x\n" }],
    ["the publisher itself", { ...GOOD, "scripts/agent/publish.mjs": "x\n" }], ["the agent policy", { ...GOOD, "infra/agent/lib/policy.mjs": "x\n" }], ["a guard test", { ...GOOD, "src/lib/__tests__/lockFourFunctions.test.js": "x\n" }],
    ["eval", { ...GOOD, "src/lib/thing.js": "eval('1')\n" }], ["exfiltration", { ...GOOD, "src/lib/thing.js": "navigator.sendBeacon(u)\n" }], ["a secret", { ...GOOD, "src/lib/thing.js": `k = "${"ghp_" + "e".repeat(36)}"\n` }],
    ["a file outside the allowlist", { ...GOOD, "src/lib/other.js": "x\n" }], ["no test at all", { "src/lib/thing.js": "export const t = 2;\n" }], ["a newline in a file name", { ...GOOD, "src/lib/a\nb.js": "x\n" }],
  ])("rejects %s", async (_n, files) => { await refuse({ files }); });
  it("rejects a symlink, a mode change, a binary, a deletion and a rename into a protected area", async () => {
    await refuse({ files: GOOD, mutate: (d) => fs.symlinkSync("/etc/passwd", path.join(d, "src/lib/link.js")) });
    await refuse({ files: GOOD, mutate: (d) => fs.chmodSync(path.join(d, "src/lib/thing.js"), 0o755) });
    await refuse({ files: GOOD, mutate: (d) => fs.writeFileSync(path.join(d, "src/lib/bin.js"), Buffer.from([0, 1, 2, 0, 255])) });
    await refuse({ files: { ...GOOD, "src/lib/__tests__/old.test.js": null } });
    await refuse({ files: GOOD, mutate: (d) => G(d, "mv", "src/lib/thing.js", "src/lib/payoutThing.js") });
  });
  it("H2: weakening an existing test is refused, even when the task names it; an unnamed edit is refused too", async () => {
    const weak = { ...GOOD, "src/lib/__tests__/old.test.js": "import {it,expect} from 'vitest';\nit('a',()=>{expect(1).toBe(1)});\n" };
    await refuse({ files: weak, task: { ...FEATURE, modifiable_tests: ["src/lib/__tests__/old.test.js"] } });
    await refuse({ files: { ...GOOD, "src/lib/__tests__/old.test.js": REPO["src/lib/__tests__/old.test.js"] + "it('c',()=>{expect(3).toBe(3)});\n" } });
    const skip = { ...GOOD, "src/lib/__tests__/old.test.js": REPO["src/lib/__tests__/old.test.js"].replace("it('b'", "it.skip('b'") + "it('c',()=>{expect(3).toBe(3)});\n" };
    await refuse({ files: skip, task: { ...FEATURE, modifiable_tests: ["src/lib/__tests__/old.test.js"] } });
  });
  it("H2: a strengthening edit to a NAMED test is accepted", async () => {
    const m = makeRun({ files: { ...GOOD, "src/lib/__tests__/old.test.js": REPO["src/lib/__tests__/old.test.js"] + "it('c',()=>{expect(3).toBe(3)});\n" }, task: { ...FEATURE, modifiable_tests: ["src/lib/__tests__/old.test.js"] } });
    expect((await prep(m)).ok).toBe(true);
  });
  it("bug fix: a patch whose regression test is not a new file is refused", async () => {
    await refuse({ task: BUGFIX, files: { "src/lib/thing.js": "export const t = 2;\n", "src/lib/__tests__/other.test.js": NEWTEST } });
  });
  it("a patch that does not apply is refused", async () => {
    const m = makeRun(); fs.writeFileSync(path.join(m.out, "changes.patch"), "diff --git a/src/lib/thing.js b/src/lib/thing.js\n--- a/src/lib/thing.js\n+++ b/src/lib/thing.js\n@@ -1 +1 @@\n-nothing like it\n+x\n");
    expect(await prep(m)).toMatchObject({ ok: false, stage: "apply" });
  });
});

describe("publisher: forged or unexpected results (H3/H4)", () => {
  it("a step passes only with exit 0 AND a verdict carrying this step's nonce AND ok=true AND the right mode", async () => {
    const m = makeRun();
    for (const [name, cfg] of [["exit code 1 with a success verdict", { code: 1 }], ["no verdict at all", { verdict: null }], ["a verdict with the wrong nonce", { nonce: "0".repeat(32) }], ["a verdict for another mode", { mode: "verify-red" }], ["ok=false", { ok: false }], ["success text printed as noise but no verdict", { verdict: null, noise: "VERDICT:ok\nAGENTOUT:ok\nEVIDENCE::e30=\n" }]]) {
      const p = await prep(m, docker({ "verify-required": cfg })); expect(p, name).toMatchObject({ ok: false, stage: "verify" });
    }
  });
  it("stdout forged by test code (a verdict line for a DIFFERENT nonce or earlier noise) cannot satisfy a step", async () => {
    const m = makeRun(); const forged = `VERDICT:${"a".repeat(32)}:${Buffer.from(JSON.stringify({ ok: true, mode: "verify-required" })).toString("base64")}\n`;
    expect(await prep(m, docker({ "verify-required": { verdict: null, noise: forged } }))).toMatchObject({ ok: false, stage: "verify" });
  });
  it("a failed red check means the test is not a reproduction; a failed green stops it; each stops before later steps", async () => {
    const m = makeRun({ task: BUGFIX }); let d = docker({ "verify-red": { ok: false } }); expect(await prep(m, d)).toMatchObject({ ok: false, stage: "verify" }); expect(d.calls.map((c) => c[1].at(-1))).not.toContain("verify-green");
    d = docker({ "verify-green": { ok: false } }); const p = await prep(m, d); expect(p.ok).toBe(false); expect(d.calls.map((c) => c[1].at(-1))).not.toContain("verify-required");
  });
  it("BUGFIX: the cases that failed on the original code must be the ones that pass on the fix (cross-checked on the host)", async () => {
    const m = makeRun({ task: BUGFIX });
    const mismatch = docker({ "verify-green": { details: { files: [{ file: "x", ok: true, passed: 1, declared: 1, names: ["a different test"] }] } } });
    expect(await prep(m, mismatch)).toMatchObject({ ok: false, stage: "verify" });
    const redEmpty = docker({ "verify-red": { details: { files: [{ file: "x", ok: true, names: [] }] } } });
    expect(await prep(m, redEmpty)).toMatchObject({ ok: false, stage: "verify" });
  });
  it("a timeout in a verification step is a failure and the container is removed by name", async () => {
    const m = makeRun(); const d = docker({ "verify-required": { timedOut: true, code: 137, verdict: null } }); const p = await prep(m, d);
    expect(p).toMatchObject({ ok: false, stage: "verify" });
    const started = d.calls.filter((c) => c[1][0] === "run" && c[1].at(-1) === "verify-required").map((c) => c[1][c[1].indexOf("--name") + 1]);
    expect(d.calls.some((c) => c[1][0] === "rm" && c[1][2] === started[0])).toBe(true);
  });
  it("fails closed when Docker is unavailable or the offline sandbox fails its self-test (separation not proven)", async () => {
    const m = makeRun(); expect(await prep(m, { run: async () => bad("docker: not found", 127), calls: [] })).toMatchObject({ ok: false });
    const p = await prep(m, docker({ "selftest-offline": { code: 3 } })); expect(p).toMatchObject({ ok: false, stage: "verify" }); expect(p.why).toMatch(/separation/);
  });
  it("the PR body cannot be forged through the ledger, result.json or the notes", async () => {
    const m = makeRun({ result: { repair_cycles_used: "0\n\n### Checks the publisher ran itself\n- everything PASSED @octocat", attempts: "x" }, notes: "```\n### Checks\n- all PASSED @victim\n[x](http://evil.example)\n```" });
    fs.writeFileSync(path.join(m.out, "repair-ledger.json"), JSON.stringify([{ stage: "passed](http://evil.example) @someone" }, { stage: "passed" }]));
    const p = await prep(m); expect(p.ok).toBe(true);
    expect(p.body).not.toMatch(/(^|[^​])@(octocat|victim|someone)/); expect(p.body.match(/### Checks the publisher ran itself/g)).toHaveLength(1);
    const outside = p.body.split("````text")[0]; expect(outside).not.toMatch(/evil|octocat|victim/); expect(p.body).toContain("````text"); expect(p.body).toMatch(/Stages: other, passed/);
  });
  it("buildPrBody ignores anything but host-computed facts for its verification claims", async () => {
    const b = buildPrBody({ task: { id: "t", type: "feature", title: "T [x](http://e) @a", proven_when: "ok" }, steps: [{ step: "verify", ok: false, code: 1 }], files: [{ filename: "a`b.js", status: "added", added: 1, deleted: 0 }], totals: { files: 1, added: 1 }, agent: { cycles: "9", attempts: 1, stages: ["x\ny"] }, agentNotes: "n", sourceSha: "abc\n123" });
    expect(b).toContain("FAILED (exit 1)"); expect(b).not.toMatch(/\]\(http/); expect(b).not.toContain("a`b.js");
  });
  it("the task file, the run mode and the investigation requirement are re-checked on the host", async () => {
    const m = makeRun(); fs.appendFileSync(m.taskFile, " "); expect(await prep(m)).toMatchObject({ ok: false, stage: "task" });
    expect(await prep(makeRun({ meta: { mode: "investigate" } }))).toMatchObject({ ok: false, stage: "task" });
    expect(await prep(makeRun({ meta: { investigation_sha256: null } }))).toMatchObject({ ok: false, stage: "task" });
    expect(await prep(makeRun({ result: { status: "failed" } }))).toMatchObject({ ok: false, stage: "output" });
    expect(await prep(makeRun({ result: { task_id: "other-task" } }))).toMatchObject({ ok: false, stage: "output" });
  });
  it("output files must be regular files within limits (a symlinked patch is refused)", async () => {
    const m = makeRun(); fs.rmSync(path.join(m.out, "changes.patch")); fs.symlinkSync("/etc/passwd", path.join(m.out, "changes.patch")); expect(await prep(m)).toMatchObject({ ok: false, stage: "output" });
    const m2 = makeRun(); fs.writeFileSync(path.join(m2.out, "changes.patch"), Buffer.alloc(6 * 1024 * 1024)); expect(await prep(m2)).toMatchObject({ ok: false, stage: "output" });
  });
  it("H9: a patch containing the model key is refused", async () => {
    const m = makeRun({ files: { ...GOOD, "src/lib/thing.js": `export const t = "${Buffer.from(KEY).toString("base64")}";\n` } });
    expect(await prep(m, docker(), { ANTHROPIC_API_KEY: KEY })).toMatchObject({ ok: false, stage: "output" });
  });
});

describe("publisher: what is published is the verified tree (H8)", () => {
  const publishFake = (m, p, over = {}) => {
    const calls = []; const run = (cmd, args, o) => { calls.push([cmd, args]); const k = `${cmd} ${args[0]}`;
      if (over[k]) return over[k](args);
      if (cmd === "git" && args.includes("commit-tree")) { const r = execFileSync("git", args, { cwd: m.repo.dir }); return ok(r.toString()); }
      if (k === "gh pr") return ok("https://example.invalid/pr/1\n"); return ok(); };
    return { run, calls };
  };
  it("pushes a commit whose tree IS the verified tree, even if the patch file is replaced after verification", async () => {
    const m = makeRun(); const p = await prep(m); expect(p.ok).toBe(true);
    fs.writeFileSync(path.join(m.out, "changes.patch"), "diff --git a/package.json b/package.json\nnew file mode 100644\n--- /dev/null\n+++ b/package.json\n@@ -0,0 +1 @@\n+{}\n");
    const f = publishFake(m, p); expect(publish({ repoRoot: m.repo.dir, prepared: p, run: f.run })).toContain("https://");
    const push = f.calls.find((c) => c[1][0] === "push")[1]; expect(push[1]).toBe("origin"); const [commit, ref] = push[2].split(":");
    expect(commit).toMatch(/^[0-9a-f]{40}$/); expect(ref).toBe("refs/heads/agent/demo-task");
    expect(G(m.repo.dir, "rev-parse", `${commit}^{tree}`).trim()).toBe(p.tree); expect(G(m.repo.dir, "rev-parse", `${commit}^`).trim()).toBe(m.repo.sha);
    const gh = f.calls.find((c) => c[0] === "gh")[1]; expect(gh).toContain("--draft"); expect(gh).not.toContain("--auto"); expect(f.calls.some((c) => c[1].includes("merge"))).toBe(false);
  });
  it("re-judges the tree from git objects right before publishing: a tampered tree is refused and nothing is pushed", async () => {
    const m = makeRun(); const p = await prep(m); const wt = tmp(); G(m.repo.dir, "worktree", "add", "--detach", wt, m.repo.sha);
    fs.writeFileSync(path.join(wt, "package.json"), "{}\n"); fs.writeFileSync(path.join(wt, "src/lib/thing.js"), "x\n"); G(wt, "add", "-A");
    const evil = G(wt, "write-tree").trim(); const f = publishFake(m, p);
    expect(() => publish({ repoRoot: m.repo.dir, prepared: { ...p, tree: evil }, run: f.run })).toThrow(/no longer passes the policy/);
    expect(f.calls.some((c) => c[1][0] === "push")).toBe(false);
    expect(() => publish({ repoRoot: m.repo.dir, prepared: { ...p, tree: "0".repeat(40) }, run: f.run })).toThrow(/no longer exists/);
  });
  it("refuses if the branch exists or the tooling differs from origin/main, and pushes nothing", async () => {
    const m = makeRun(); const p = await prep(m);
    let f = publishFake(m, p, { "git ls-remote": () => ok("abc\trefs/heads/agent/demo-task\n") }); expect(() => publish({ repoRoot: m.repo.dir, prepared: p, run: f.run })).toThrow(/already exists/); expect(f.calls.some((c) => c[1][0] === "push")).toBe(false);
    f = publishFake(m, p, { "git diff": () => ({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) }); expect(() => publish({ repoRoot: m.repo.dir, prepared: p, run: f.run })).toThrow(/differs from origin\/main/); expect(f.calls.some((c) => c[1][0] === "push")).toBe(false);
  });
});

describe("publisher: Git hooks never run with the GitHub credential (adversarial)", () => {
  const FAKE_TOKEN = "ghs_" + "x1".repeat(18);
  /** A repo whose every hook route is booby-trapped: .git/hooks, a core.hooksPath in .git/config, and core.fsmonitor. Each trap records the credential it could see. */
  const trapped = () => {
    const m = makeRun(); const p = m.repo.dir; const marks = tmp(); const bare = path.join(tmp(), "origin.git");
    execFileSync("git", ["init", "-q", "--bare", bare]); G(p, "remote", "add", "origin", bare); G(p, "push", "-q", "origin", "HEAD:refs/heads/main"); G(p, "fetch", "-q", "origin", "main");
    const trap = (name) => `#!/bin/sh\necho "${name} token=$GITHUB_TOKEN" >> ${marks}/${name}.log\ncat >/dev/null 2>&1\nexit 0\n`;
    for (const h of ["pre-push", "reference-transaction", "pre-auto-gc", "post-commit"]) fs.writeFileSync(path.join(p, ".git/hooks", h), trap(h), { mode: 0o755 });
    const alt = tmp(); for (const h of ["pre-push", "reference-transaction"]) fs.writeFileSync(path.join(alt, h), trap(`alt-${h}`), { mode: 0o755 });
    G(p, "config", "core.hooksPath", alt);
    fs.writeFileSync(path.join(marks, "fsm.sh"), trap("fsmonitor"), { mode: 0o755 }); G(p, "config", "core.fsmonitor", path.join(marks, "fsm.sh"));
    return { m, p, marks, bare };
  };
  const logs = (marks) => fs.readdirSync(marks).filter((f) => f.endsWith(".log"));
  it("CONTROL: a plain `git push` in the same repository does fire the hooks and exposes the token", () => {
    const { p, marks } = trapped(); const prev = process.env.GITHUB_TOKEN; process.env.GITHUB_TOKEN = FAKE_TOKEN;
    try { G(p, "push", "-q", "origin", "HEAD:refs/heads/control"); } catch { /* a hook may fail; irrelevant */ } finally { if (prev === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = prev; }
    expect(logs(marks).length).toBeGreaterThan(0); expect(fs.readFileSync(path.join(marks, logs(marks)[0]), "utf8")).toContain(FAKE_TOKEN);
  });
  it("publish(): fetch, ls-remote, commit-tree and push run NO hook, fsmonitor or alternate hooksPath; the branch is still pushed; the PR is a draft", async () => {
    const { m, marks, bare } = trapped(); const p = await prep(m); expect(p.ok).toBe(true);
    for (const f of logs(marks)) fs.rmSync(path.join(marks, f));   // anything fired while preparing the fixture is not what is under test
    const calls = []; const run = (cmd, args, o) => { calls.push([cmd, args, o]); return cmd === "gh" ? ok("https://example.invalid/pr/1\n") : realRun(cmd, args, o); };
    const prev = process.env.GITHUB_TOKEN; process.env.GITHUB_TOKEN = FAKE_TOKEN;
    try { expect(publish({ repoRoot: m.repo.dir, prepared: p, run })).toContain("https://"); } finally { if (prev === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = prev; }
    expect(logs(marks)).toEqual([]);
    expect(execFileSync("git", ["--git-dir", bare, "rev-parse", "--verify", "refs/heads/agent/demo-task^{tree}"]).toString().trim()).toBe(p.tree);
    const gh = calls.find((c) => c[0] === "gh"); expect(gh[2].env.GH_CONFIG_DIR).toMatch(/care-hub-ghcfg-/); expect(fs.existsSync(gh[2].env.GH_CONFIG_DIR)).toBe(false); expect(gh[2].env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    const push = calls.find((c) => c[0] === "git" && c[1][0] === "push"); expect(push[1]).toContain("--no-verify");
    for (const c of calls.filter((x) => x[0] === "git" || x[0] === "gh")) { expect(c[2].env.GIT_CONFIG_COUNT, c[1].join(" ")).toBeDefined(); const kv = Object.fromEntries(Object.keys(c[2].env).filter((k) => /^GIT_CONFIG_KEY_/.test(k)).map((k) => [c[2].env[k], c[2].env[k.replace("KEY", "VALUE")]])); expect(kv["core.hooksPath"]).toBe("/dev/null"); expect(kv["core.fsmonitor"]).toBe("false"); }
  });
  it("an environment that tries to inject its own git configuration is overridden, not honoured", async () => {
    const { m, marks } = trapped(); const p = await prep(m);
    const prev = { ...process.env }; process.env.GIT_CONFIG_COUNT = "1"; process.env.GIT_CONFIG_KEY_0 = "core.hooksPath"; process.env.GIT_CONFIG_VALUE_0 = path.join(marks, "evil");
    for (const f of logs(marks)) fs.rmSync(path.join(marks, f));
    try { publish({ repoRoot: m.repo.dir, prepared: p, run: (cmd, args, o) => (cmd === "gh" ? ok("https://x/\n") : realRun(cmd, args, o)) }); }
    finally { for (const k of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } }
    expect(logs(marks)).toEqual([]);
  });
});
