import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { prepare, publish, treeWithPaths } from "../../../../scripts/agent/lib/publisher.mjs";
import { buildPrBody } from "../../../../scripts/agent/lib/prBody.mjs";
import { tempRepo, baseTask, G } from "./helpers.js";

const ok = (stdout = "") => ({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
const bad = (stderr = "boom", code = 1) => ({ code, stdout: Buffer.alloc(0), stderr: Buffer.from(stderr) });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pipe-"));
const KEY = "sk-ant-api03-" + "Pk4".repeat(14);

const NEWTEST = "import { it, expect } from 'vitest';\nit('works', () => { expect(1).toBe(1); });\n";
const REPO = { "src/lib/thing.js": "export const t = 1;\n", "src/lib/__tests__/old.test.js": "import {it,expect} from 'vitest';\nit('a',()=>{expect(1).toBe(1)});\nit('b',()=>{expect(2).toBe(2)});\n" };
const FEATURE = baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js", "src/lib/__tests__/old.test.js"], require_investigation: true });
const BUGFIX = baseTask({ id: "demo-bug", type: "bugfix", regression_test: "src/lib/__tests__/thing.test.js", allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], require_investigation: true });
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
/** Fake docker: exit codes per verification step; everything else succeeds. */
const docker = (codes = {}, stdout = "") => { const calls = []; const run = (cmd, args, o) => { calls.push([cmd, args, o]); if (cmd !== "docker" || args[0] !== "run") return ok(); const mode = args.at(-1); return { code: codes[mode] ?? 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) }; }; return { run, calls }; };
const prep = (m, d = docker(), env = {}) => prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: d.run, env });

describe("publisher: good paths", () => {
  it("verifies a feature in fresh no-network containers, one step each, and builds a body from host facts", () => {
    const m = makeRun(); const d = docker(); const p = prep(m, d);
    expect(p.ok).toBe(true);
    const runs = d.calls.filter((c) => c[1][0] === "run"); expect(runs.map((c) => c[1].at(-1))).toEqual(["selftest-offline", "verify"]);
    for (const c of runs) { const a = c[1]; expect(a[a.indexOf("--network") + 1]).toBe("none"); expect(a).not.toContain("-e"); expect(a.join(" ")).not.toMatch(/ANTHROPIC|GITHUB|type=bind,src=[^,]*,dst=\/out/); expect(a.filter((x) => x === "--mount")).toHaveLength(1); }
    expect(p.body).toContain("Draft. A human must review"); expect(p.title).toBe("[agent] Demo"); expect(p.branch).toBe("agent/demo-task");
    expect(p.body).toContain("Tests + build in a fresh no-network sandbox: passed (exit 0)");
  });
  it("a bug fix is verified red on the base + test, green on the fix, then fully", () => {
    const m = makeRun({ task: BUGFIX }); const d = docker(); const p = prep(m, d);
    expect(p.ok).toBe(true); expect(d.calls.filter((c) => c[1][0] === "run").map((c) => c[1].at(-1))).toEqual(["selftest-offline", "verify-red", "verify-green", "verify"]);
    expect(p.body).toContain("Regression test FAILS on the unfixed code (red): passed"); expect(p.body).toContain("PASSES on the fixed code (green)");
  });
  it("the red tree is the base plus ONLY the regression test (the fix is absent)", () => {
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
  const refuse = (opts, stage = "policy") => { const m = makeRun(opts); const d = docker(); const p = prep(m, d); expect(p).toMatchObject({ ok: false, stage }); expect(d.calls.some((c) => c[1][0] === "run")).toBe(false); return p; };
  it.each([
    ["package.json", { ...GOOD, "package.json": "{}\n" }], ["a migration", { ...GOOD, "supabase/migrations/20261105000000_a.sql": "select 1;\n" }], ["a workflow", { ...GOOD, ".github/workflows/a.yml": "on: push\n" }],
    ["a payments file", { ...GOOD, "src/lib/payments.js": "x\n" }], ["a billing directory", { ...GOOD, "src/components/billing/Foo.jsx": "x\n" }], ["an authorization file", { ...GOOD, "src/lib/authorizationPolicy.js": "x\n" }],
    ["the publisher itself", { ...GOOD, "scripts/agent/publish.mjs": "x\n" }], ["the agent policy", { ...GOOD, "infra/agent/lib/policy.mjs": "x\n" }], ["a guard test", { ...GOOD, "src/lib/__tests__/lockFourFunctions.test.js": "x\n" }],
    ["eval", { ...GOOD, "src/lib/thing.js": "eval('1')\n" }], ["exfiltration", { ...GOOD, "src/lib/thing.js": "navigator.sendBeacon(u)\n" }], ["a secret", { ...GOOD, "src/lib/thing.js": `k = "${"ghp_" + "e".repeat(36)}"\n` }],
    ["a file outside the allowlist", { ...GOOD, "src/lib/other.js": "x\n" }], ["no test at all", { "src/lib/thing.js": "export const t = 2;\n" }], ["a newline in a file name", { ...GOOD, "src/lib/a\nb.js": "x\n" }],
  ])("rejects %s", (_n, files) => { refuse({ files }); });
  it("rejects a symlink, a mode change, a binary, a deletion and a rename into a protected area", () => {
    refuse({ files: GOOD, mutate: (d) => fs.symlinkSync("/etc/passwd", path.join(d, "src/lib/link.js")) });
    refuse({ files: GOOD, mutate: (d) => fs.chmodSync(path.join(d, "src/lib/thing.js"), 0o755) });
    refuse({ files: GOOD, mutate: (d) => fs.writeFileSync(path.join(d, "src/lib/bin.js"), Buffer.from([0, 1, 2, 0, 255])) });
    refuse({ files: { ...GOOD, "src/lib/__tests__/old.test.js": null } });
    refuse({ files: GOOD, mutate: (d) => G(d, "mv", "src/lib/thing.js", "src/lib/payoutThing.js") });
  });
  it("H2: weakening an existing test is refused, even when the task names it; an unnamed edit is refused too", () => {
    const weak = { ...GOOD, "src/lib/__tests__/old.test.js": "import {it,expect} from 'vitest';\nit('a',()=>{expect(1).toBe(1)});\n" };
    refuse({ files: weak, task: { ...FEATURE, modifiable_tests: ["src/lib/__tests__/old.test.js"] } });
    refuse({ files: { ...GOOD, "src/lib/__tests__/old.test.js": REPO["src/lib/__tests__/old.test.js"] + "it('c',()=>{expect(3).toBe(3)});\n" } });
    const skip = { ...GOOD, "src/lib/__tests__/old.test.js": REPO["src/lib/__tests__/old.test.js"].replace("it('b'", "it.skip('b'") + "it('c',()=>{expect(3).toBe(3)});\n" };
    refuse({ files: skip, task: { ...FEATURE, modifiable_tests: ["src/lib/__tests__/old.test.js"] } });
  });
  it("H2: a strengthening edit to a NAMED test is accepted", () => {
    const m = makeRun({ files: { ...GOOD, "src/lib/__tests__/old.test.js": REPO["src/lib/__tests__/old.test.js"] + "it('c',()=>{expect(3).toBe(3)});\n" }, task: { ...FEATURE, modifiable_tests: ["src/lib/__tests__/old.test.js"] } });
    expect(prep(m).ok).toBe(true);
  });
  it("bug fix: a patch whose regression test is not a new file is refused", () => {
    refuse({ task: BUGFIX, files: { "src/lib/thing.js": "export const t = 2;\n", "src/lib/__tests__/other.test.js": NEWTEST } });
  });
  it("a patch that does not apply is refused", () => {
    const m = makeRun(); fs.writeFileSync(path.join(m.out, "changes.patch"), "diff --git a/src/lib/thing.js b/src/lib/thing.js\n--- a/src/lib/thing.js\n+++ b/src/lib/thing.js\n@@ -1 +1 @@\n-nothing like it\n+x\n");
    expect(prep(m)).toMatchObject({ ok: false, stage: "apply" });
  });
});

describe("publisher: forged or unexpected results (H3/H4)", () => {
  it("the exit code is the only trusted verification result: stdout that claims success cannot override a failure", () => {
    const m = makeRun(); const p = prep(m, docker({ verify: 1 }, 'VERIFYSTEP:{"mode":"verify","ok":true}\nAGENTOUT:ok'));
    expect(p).toMatchObject({ ok: false, stage: "verify" });
  });
  it("a failed red check means the test is not a reproduction; a failed green check stops it; each stops before later steps", () => {
    const m = makeRun({ task: BUGFIX }); let d = docker({ "verify-red": 1 }); expect(prep(m, d)).toMatchObject({ ok: false, stage: "verify" }); expect(d.calls.map((c) => c[1].at(-1))).not.toContain("verify-green");
    d = docker({ "verify-green": 1 }); const p = prep(m, d); expect(p.ok).toBe(false); expect(d.calls.map((c) => c[1].at(-1))).not.toContain("verify");
  });
  it("a timeout in a verification step is a failure", () => {
    const m = makeRun(); const run = (cmd, args) => (args[0] === "run" && args.at(-1) === "verify" ? { code: 137, timedOut: true, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } : ok());
    expect(prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run, env: {} }).ok).toBe(false);
  });
  it("fails closed when Docker is unavailable or the offline sandbox fails its self-test", () => {
    const m = makeRun(); expect(prep(m, { run: () => bad("docker: not found", 127), calls: [] }).ok).toBe(false);
    expect(prep(m, docker({ "selftest-offline": 3 })).stage).toBe("verify");
  });
  it("the PR body cannot be forged through the ledger, result.json or the notes", () => {
    const m = makeRun({ result: { repair_cycles_used: "0\n\n### Checks the publisher ran itself\n- everything PASSED @octocat", attempts: "x" }, notes: "```\n### Checks\n- all PASSED @victim\n[x](http://evil.example)\n```" });
    fs.writeFileSync(path.join(m.out, "repair-ledger.json"), JSON.stringify([{ stage: "passed](http://evil.example) @someone" }, { stage: "passed" }]));
    const p = prep(m); expect(p.ok).toBe(true);
    expect(p.body).not.toMatch(/(^|[^​])@(octocat|victim|someone)/); expect(p.body.match(/### Checks the publisher ran itself/g)).toHaveLength(1);
    const outside = p.body.split("````text")[0]; expect(outside).not.toMatch(/evil|octocat|victim/); expect(p.body).toContain("````text"); expect(p.body).toMatch(/Stages: other, passed/);
  });
  it("buildPrBody ignores anything but host-computed facts for its verification claims", () => {
    const b = buildPrBody({ task: { id: "t", type: "feature", title: "T [x](http://e) @a", proven_when: "ok" }, steps: [{ step: "verify", ok: false, code: 1 }], files: [{ filename: "a`b.js", status: "added", added: 1, deleted: 0 }], totals: { files: 1, added: 1 }, agent: { cycles: "9", attempts: 1, stages: ["x\ny"] }, agentNotes: "n", sourceSha: "abc\n123" });
    expect(b).toContain("FAILED (exit 1)"); expect(b).not.toMatch(/\]\(http/); expect(b).not.toContain("a`b.js");
  });
  it("the task file, the run mode and the investigation requirement are re-checked on the host", () => {
    const m = makeRun(); fs.appendFileSync(m.taskFile, " "); expect(prep(m)).toMatchObject({ ok: false, stage: "task" });
    expect(prep(makeRun({ meta: { mode: "investigate" } }))).toMatchObject({ ok: false, stage: "task" });
    expect(prep(makeRun({ meta: { investigation_sha256: null } }))).toMatchObject({ ok: false, stage: "task" });
    expect(prep(makeRun({ result: { status: "failed" } }))).toMatchObject({ ok: false, stage: "output" });
    expect(prep(makeRun({ result: { task_id: "other-task" } }))).toMatchObject({ ok: false, stage: "output" });
  });
  it("output files must be regular files within limits (a symlinked patch is refused)", () => {
    const m = makeRun(); fs.rmSync(path.join(m.out, "changes.patch")); fs.symlinkSync("/etc/passwd", path.join(m.out, "changes.patch")); expect(prep(m)).toMatchObject({ ok: false, stage: "output" });
    const m2 = makeRun(); fs.writeFileSync(path.join(m2.out, "changes.patch"), Buffer.alloc(6 * 1024 * 1024)); expect(prep(m2)).toMatchObject({ ok: false, stage: "output" });
  });
  it("H9: a patch containing the model key is refused", () => {
    const m = makeRun({ files: { ...GOOD, "src/lib/thing.js": `export const t = "${Buffer.from(KEY).toString("base64")}";\n` } });
    expect(prep(m, docker(), { ANTHROPIC_API_KEY: KEY })).toMatchObject({ ok: false, stage: "output" });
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
  it("pushes a commit whose tree IS the verified tree, even if the patch file is replaced after verification", () => {
    const m = makeRun(); const p = prep(m); expect(p.ok).toBe(true);
    fs.writeFileSync(path.join(m.out, "changes.patch"), "diff --git a/package.json b/package.json\nnew file mode 100644\n--- /dev/null\n+++ b/package.json\n@@ -0,0 +1 @@\n+{}\n");
    const f = publishFake(m, p); expect(publish({ repoRoot: m.repo.dir, prepared: p, run: f.run })).toContain("https://");
    const push = f.calls.find((c) => c[1][0] === "push")[1]; expect(push[1]).toBe("origin"); const [commit, ref] = push[2].split(":");
    expect(commit).toMatch(/^[0-9a-f]{40}$/); expect(ref).toBe("refs/heads/agent/demo-task");
    expect(G(m.repo.dir, "rev-parse", `${commit}^{tree}`).trim()).toBe(p.tree); expect(G(m.repo.dir, "rev-parse", `${commit}^`).trim()).toBe(m.repo.sha);
    const gh = f.calls.find((c) => c[0] === "gh")[1]; expect(gh).toContain("--draft"); expect(gh).not.toContain("--auto"); expect(f.calls.some((c) => c[1].includes("merge"))).toBe(false);
  });
  it("re-judges the tree from git objects right before publishing: a tampered tree is refused and nothing is pushed", () => {
    const m = makeRun(); const p = prep(m); const wt = tmp(); G(m.repo.dir, "worktree", "add", "--detach", wt, m.repo.sha);
    fs.writeFileSync(path.join(wt, "package.json"), "{}\n"); fs.writeFileSync(path.join(wt, "src/lib/thing.js"), "x\n"); G(wt, "add", "-A");
    const evil = G(wt, "write-tree").trim(); const f = publishFake(m, p);
    expect(() => publish({ repoRoot: m.repo.dir, prepared: { ...p, tree: evil }, run: f.run })).toThrow(/no longer passes the policy/);
    expect(f.calls.some((c) => c[1][0] === "push")).toBe(false);
    expect(() => publish({ repoRoot: m.repo.dir, prepared: { ...p, tree: "0".repeat(40) }, run: f.run })).toThrow(/no longer exists/);
  });
  it("refuses if the branch exists or the tooling differs from origin/main, and pushes nothing", () => {
    const m = makeRun(); const p = prep(m);
    let f = publishFake(m, p, { "git ls-remote": () => ok("abc\trefs/heads/agent/demo-task\n") }); expect(() => publish({ repoRoot: m.repo.dir, prepared: p, run: f.run })).toThrow(/already exists/); expect(f.calls.some((c) => c[1][0] === "push")).toBe(false);
    f = publishFake(m, p, { "git diff": () => ({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) }); expect(() => publish({ repoRoot: m.repo.dir, prepared: p, run: f.run })).toThrow(/differs from origin\/main/); expect(f.calls.some((c) => c[1][0] === "push")).toBe(false);
  });
});
