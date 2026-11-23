import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { evaluatePatch, unusualPathReason, matchesGlob, HARD_DENY_GLOBS, matchesAny } from "../../../../infra/agent/lib/policy.mjs";
import { changedFiles, addedLinesByFile, parseRawZ } from "../../../../infra/agent/lib/changeSet.mjs";
import { tempRepo, G, baseTask } from "./helpers.js";

const f = (filename, over = {}) => ({ filename, status: "modified", mode: "100644", old_mode: "100644", added: 5, deleted: 1, binary: false, ...over });
const rules = (r) => r.violations.map((v) => v.rule);

describe("patch policy (pure)", () => {
  const task = baseTask();
  it("accepts an in-scope ordinary change", () => {
    expect(evaluatePatch({ files: [f("src/lib/thing.js"), f("src/lib/__tests__/thing.test.js", { status: "added", old_mode: "000000" })], task, testContents: { "src/lib/__tests__/thing.test.js": { old: "", next: "it('x',()=>{expect(1).toBe(1)})" } } }).ok).toBe(true);
  });
  it("refuses an empty patch", () => { expect(rules(evaluatePatch({ files: [], task }))).toContain("empty"); });
  it.each([
    [".github/workflows/ci.yml", "hard-deny"], ["supabase/migrations/20261105000000_x.sql", "hard-deny"], ["package.json", "hard-deny"],
    ["src/lib/payoutThing.js", "hard-deny"], ["src/lib/permissions.js", "hard-deny"], ["infra/agent/lib/policy.mjs", "hard-deny"], ["scripts/agent/publish.mjs", "hard-deny"],
    ["src/components/payments/X.jsx", "hard-deny"], [".env.local", "hard-deny"], ["src/lib/thing/token.js", "name-deny"],
  ])("refuses %s (%s)", (p, rule) => {
    const t = baseTask({ allowed_paths: [p.includes("/") ? p : "src/lib/x.js"] });
    expect(rules(evaluatePatch({ files: [f(p)], task: t }))).toContain(rule);
  });
  it("refuses a path outside the task allowlist", () => { expect(rules(evaluatePatch({ files: [f("src/lib/other.js")], task }))).toContain("not-allowed"); });
  it("refuses deletes, symlinks, submodules, mode changes, binaries, new executables", () => {
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js", { status: "removed" })], task }))).toContain("deletion");
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js", { mode: "120000", old_mode: "000000", status: "added" })], task }))).toContain("symlink");
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js", { mode: "160000", old_mode: "000000", status: "added" })], task }))).toContain("submodule");
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js", { mode: "100755" })], task }))).toContain("mode-change");
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js", { status: "added", mode: "100755", old_mode: "000000" })], task }))).toContain("mode");
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js", { binary: true })], task }))).toContain("binary");
  });
  it("enforces file and line caps", () => {
    const t = baseTask({ max_files: 1, max_added_lines: 10 });
    const r = evaluatePatch({ files: [f("src/lib/thing.js", { added: 8 }), f("src/lib/__tests__/thing.test.js", { added: 8 })], task: t });
    expect(rules(r)).toEqual(expect.arrayContaining(["too-many-files", "too-many-lines"]));
  });
  it.each(["a\nb.js", "a b.js", "a‮b.js", "a​b.js", "src/../x.js", "src//x.js", "/abs.js", "a\\b.js", "src/.git/x", "src/\u0000x.js", "src/a�.js"])("flags unusual path %j", (p) => {
    expect(unusualPathReason(p)).not.toBeNull();
    expect(rules(evaluatePatch({ files: [f(p)], task }))).toContain("unusual-path");
  });
  it("scans added lines for forbidden code, task patterns and secrets", () => {
    const t = baseTask({ forbidden_added_patterns: ["supabase"] });
    const jwt = "eyJhbGciOiJIUzI1NiJ9." + Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url").padEnd(12, "x") + ".abcdefghijklmnop";
    const added = { "src/lib/thing.js": [{ line: 1, text: "eval(x)" }, { line: 2, text: "import s from 'supabase'" }, { line: 3, text: "child_process" }, { line: 4, text: `const k = "${jwt}"` }, { line: 5, text: "const t = 'sk-ant-api03-" + "a".repeat(30) + "'" }] };
    const r = evaluatePatch({ files: [f("src/lib/thing.js")], task: t, added });
    expect(r.violations.filter((v) => v.rule === "forbidden-content").length).toBeGreaterThanOrEqual(3);
    expect(rules(r)).toContain("secret");
    expect(JSON.stringify(r)).not.toContain("sk-ant-api03");
  });
  it("hard-deny list covers the sensitive areas named in the brief", () => {
    for (const p of ["supabase/migrations/x.sql", ".github/workflows/a.yml", "src/lib/payments.js", "src/lib/payrollRun.js", "src/pages/Payments.jsx", "src/lib/permissions.js", "src/api/supabaseEntities.js", "CLAUDE.md", "package-lock.json", "netlify.toml", "a/b/c.sql", "x/node_modules/y.js"]) expect(matchesAny(HARD_DENY_GLOBS, p), p).toBe(true);
  });
  it("globs: ** crosses directories, * does not, regex metacharacters are literal", () => {
    expect(matchesGlob("src/lib/**", "src/lib/a/b.js")).toBe(true);
    expect(matchesGlob("src/lib/*.js", "src/lib/a/b.js")).toBe(false);
    expect(matchesGlob("src/a.b.js", "src/aXb.js")).toBe(false);
    expect(matchesGlob("src/**", "src/a b/c.js")).toBe(true);
  });
});

describe("change set from real git repos", () => {
  const task = baseTask({ allowed_paths: ["src/lib/**", "src/components/x/Thing.jsx"].map((p) => p), max_files: 15 });
  it("sees a 3,100-file change (no file-count cap) and refuses it by the file cap", () => {
    const { dir, sha } = tempRepo();
    for (let i = 0; i < 3100; i++) fs.writeFileSync(path.join(dir, "src", `f${i}.js`), `export const v${i} = ${i};\n`);
    G(dir, "add", "-A");
    const files = changedFiles({ cwd: dir, base: sha, head: "INDEX" });
    expect(files.length).toBe(3100);
    expect(rules(evaluatePatch({ files, task }))).toContain("too-many-files");
  });
  it("handles a newline in a file name (NUL-delimited) and flags it", () => {
    const { dir, sha } = tempRepo();
    fs.writeFileSync(path.join(dir, "src", "a\nb.js"), "x\n"); G(dir, "add", "-A");
    const files = changedFiles({ cwd: dir, base: sha, head: "INDEX" });
    expect(files.map((x) => x.filename)).toContain("src/a\nb.js");
    expect(rules(evaluatePatch({ files, task }))).toContain("unusual-path");
  });
  it("detects symlinks, mode changes, binaries, deletes and treats a rename as delete + add", () => {
    const { dir, sha } = tempRepo({ "src/lib/a.js": "a\n", "src/lib/b.js": "b\n", "src/lib/c.js": "c\n" });
    fs.symlinkSync("/etc/passwd", path.join(dir, "src/lib/link.js"));
    fs.chmodSync(path.join(dir, "src/lib/a.js"), 0o755);
    fs.writeFileSync(path.join(dir, "src/lib/bin.js"), Buffer.from([0, 1, 2, 0, 255, 0]));
    fs.rmSync(path.join(dir, "src/lib/b.js"));
    G(dir, "mv", "src/lib/c.js", "src/lib/c2.js");
    G(dir, "add", "-A");
    const files = changedFiles({ cwd: dir, base: sha, head: "INDEX" });
    const r = evaluatePatch({ files, task });
    expect(rules(r)).toEqual(expect.arrayContaining(["symlink", "mode-change", "binary", "deletion"]));
    expect(files.some((x) => x.filename === "src/lib/c.js" && x.status === "removed")).toBe(true);
    expect(files.some((x) => x.filename === "src/lib/c2.js" && x.status === "added")).toBe(true);
  });
  it("refuses a change outside the allowlist and returns added lines with numbers", () => {
    const { dir, sha } = tempRepo({ "src/lib/a.js": "one\n" });
    fs.writeFileSync(path.join(dir, "src/lib/a.js"), "one\ntwo\n"); fs.mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
    fs.writeFileSync(path.join(dir, "supabase/migrations/x.sql"), "select 1;\n"); G(dir, "add", "-A");
    const files = changedFiles({ cwd: dir, base: sha, head: "INDEX" });
    const added = addedLinesByFile({ cwd: dir, base: sha, head: "INDEX", files });
    expect(added["src/lib/a.js"]).toEqual([{ line: 2, text: "two" }]);
    expect(rules(evaluatePatch({ files, task, added }))).toEqual(expect.arrayContaining(["hard-deny", "not-allowed"]));
  });
  it("rejects malformed raw output", () => {
    expect(() => parseRawZ("garbage\0")).toThrow();
    expect(() => parseRawZ(":100644 100644 a b X\0p\0")).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// FILE STATUS IS LOAD-BEARING (verified 2026-11-23, after the first controlled pilot).
//
// The policy judges "added a new test" and "edited an existing test" by completely different rules, so a change list
// that loses each file's status makes a legitimate patch unjudgeable. During the pilot an ad-hoc verdict script built
// its list from `git diff --numstat` alone; the new test file then looked like an EDIT of an existing test and the
// patch was refused with `test-modification` + `no-new-test`. The production harness does not have that bug - it
// parses `git diff --raw -z`, which carries the status letter - and these cases pin both halves: the real path accepts
// the patch, and the lossy path fails CLOSED rather than open.
describe("the change list must carry each file's status", () => {
  const task = {
    id: "pilot", allowed_paths: ["src/lib/residentMatch.js", "src/lib/__tests__/residentMatch.test.js"],
    max_files: 4, max_added_lines: 400,
  };
  const SOURCE = "export const f = (x) => x + 1;\n";
  const TEST = 'import { it, expect } from "vitest";\nit("adds one", () => { expect(f(1)).toBe(2); });\n';
  const files = (status) => [
    { filename: "src/lib/residentMatch.js", status: "modified", added: 10, deleted: 2, additions: 10 },
    { filename: "src/lib/__tests__/residentMatch.test.js", status, added: 20, deleted: 0, additions: 20 },
  ];
  const added = {
    "src/lib/residentMatch.js": SOURCE,
    "src/lib/__tests__/residentMatch.test.js": TEST,
  };
  const contents = (status) => ({
    "src/lib/__tests__/residentMatch.test.js": { old: status === "added" ? null : TEST, next: TEST },
  });

  it("parses the status letter out of git's own raw output", () => {
    // :mode mode sha sha STATUS\0path\0 - A, M and D become added / modified / removed.
    const out = [
      ":000000 100644 0000000 1111111 A", "src/lib/__tests__/residentMatch.test.js",
      ":100644 100644 2222222 3333333 M", "src/lib/residentMatch.js",
      ":100644 000000 4444444 0000000 D", "src/lib/gone.js", "",
    ].join("\0");
    expect(parseRawZ(out).map((f) => [f.filename, f.status])).toEqual([
      ["src/lib/__tests__/residentMatch.test.js", "added"],
      ["src/lib/residentMatch.js", "modified"],
      ["src/lib/gone.js", "removed"],
    ]);
  });

  it("refuses a malformed record instead of guessing a status", () => {
    expect(() => parseRawZ("not a raw record\0path\0")).toThrow(/malformed/);
    expect(() => parseRawZ(":100644 100644 aaa bbb M\0")).toThrow(/odd token count/);
  });

  it("ALLOWS the pilot's patch when the status is present", () => {
    const v = evaluatePatch({ files: files("added"), task, added, testContents: contents("added") });
    expect(v.violations).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it("REFUSES the same patch when the status is lost, so the failure is closed and not open", () => {
    const v = evaluatePatch({ files: files("modified"), task, added, testContents: contents("modified") });
    expect(v.ok).toBe(false);
    const rules = v.violations.map((x) => x.rule);
    expect(rules).toContain("test-modification");
    expect(rules).toContain("no-new-test");
    // and it is refused for the metadata, not because anything about the change is unsafe
    expect(rules).not.toContain("hard-deny");
    expect(rules).not.toContain("not-allowed");
  });

  it("still refuses a patch whose only 'test' is empty, however the status reads", () => {
    const v = evaluatePatch({
      files: files("added"), task, added,
      testContents: { "src/lib/__tests__/residentMatch.test.js": { old: null, next: "// nothing here\n" } },
    });
    expect(v.ok).toBe(false);
    expect(v.violations.map((x) => x.rule)).toContain("empty-test");
  });
});
