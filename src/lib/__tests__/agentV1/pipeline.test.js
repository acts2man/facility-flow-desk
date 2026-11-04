import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { launch } from "../../../../scripts/agent/lib/launcher.mjs";
import { prepare, publish } from "../../../../scripts/agent/lib/publisher.mjs";
import { buildPrBody } from "../../../../scripts/agent/lib/prBody.mjs";
import { tempRepo, baseTask, G } from "./helpers.js";

const ok = (stdout = "") => ({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
const bad = (stderr = "boom") => ({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(stderr) });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pipe-"));

const TASK = baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], test_commands: ["npx vitest run"], verify_commands: ["npm run build"] });
function writeTask(dir, t = TASK) { const f = path.join(dir, "task.json"); const { max_files, max_added_lines, max_repair_cycles, timeout_minutes, max_budget_usd, forbidden_paths, forbidden_added_patterns, verify_commands, ...rest } = t; fs.writeFileSync(f, JSON.stringify({ ...rest, verify_commands, forbidden_paths: undefined })); return f; }

describe("launcher fails closed", () => {
  let repo, taskFile, calls, runsDir;
  const env = { ANTHROPIC_API_KEY: "test-key-not-real", PATH: process.env.PATH };
  const mkRun = (over = {}) => (cmd, args, o) => { calls.push([cmd, args, o]); const key = args.slice(0, 2).join(" "); if (over[key]) return over[key](args, o); return ok(); };
  beforeEach(() => { repo = tempRepo(); const d = tmp(); taskFile = writeTask(d); calls = []; runsDir = tmp(); });
  const go = (over, e = env) => launch({ repoRoot: repo.dir, taskFile, ref: "HEAD", env: e, run: mkRun(over), log: () => {}, runsDir, waitMs: 0 });

  it("refuses without a model key, and never touches Docker", async () => {
    await expect(go({}, { PATH: env.PATH })).rejects.toThrow(/ANTHROPIC_API_KEY/);
    expect(calls).toHaveLength(0);
  });
  it("refuses when the Docker daemon is unavailable (no fallback)", async () => {
    await expect(go({ "version --format": () => bad("Cannot connect to the Docker daemon") })).rejects.toThrow(/Docker daemon/);
    expect(calls.every((c) => c[1][0] === "version")).toBe(true);
  });
  it("refuses when the image is missing", async () => { await expect(go({ "image inspect": () => bad("no such image") })).rejects.toThrow(/image/); });
  it("refuses an invalid task before anything starts", async () => {
    fs.writeFileSync(taskFile, JSON.stringify({ schema_version: 1, id: "x" }));
    await expect(go({})).rejects.toThrow(/invalid task/); expect(calls).toHaveLength(0);
  });
  it("refuses when the snapshot contains a secret", async () => {
    const r = tempRepo({ "src/a.js": `x = "${"ghp_" + "d".repeat(36)}"\n` }); repo = r;
    await expect(go({})).rejects.toThrow(/secret scan/); expect(calls.some((c) => c[1][0] === "run")).toBe(false);
  });
  it("does not start the agent if the self-test fails, and always cleans up", async () => {
    await expect(go({ "run --name": (a) => (a.some((x) => String(x).startsWith("agentself-")) ? { code: 3, stdout: Buffer.from("{}"), stderr: Buffer.alloc(0) } : ok()) })).rejects.toThrow(/self-test FAILED/);
    const runs = calls.filter((c) => c[1][0] === "run");
    expect(runs.some((c) => c[1].includes("agent") && c[1].some((x) => String(x).startsWith("agent-")))).toBe(false);
    expect(calls.some((c) => c[1][0] === "network" && c[1][1] === "rm")).toBe(true);
    expect(calls.some((c) => c[1][0] === "rm" && c[1][1] === "-f")).toBe(true);
  });
  it("happy path: internal network, proxy, self-test, then a hardened agent run whose argv has no key value", async () => {
    const r = await go({});
    const seq = calls.map((c) => c[1].slice(0, 2).join(" "));
    expect(seq.findIndex((s) => s === "network create")).toBeLessThan(seq.findIndex((s) => s.startsWith("run -d")));
    expect(calls.find((c) => c[1][0] === "network" && c[1][1] === "create")[1]).toContain("--internal");
    const agent = calls.find((c) => c[1][0] === "run" && c[1].includes("-i"));
    expect(agent[1].join(" ")).not.toContain("test-key-not-real");
    expect(agent[2].env.ANTHROPIC_API_KEY).toBe("test-key-not-real");
    expect(Buffer.isBuffer(agent[2].input) && agent[2].input.length > 0).toBe(true);
    expect(r.sha).toBe(repo.sha);
    const meta = JSON.parse(fs.readFileSync(path.join(r.runDir, "meta.json"), "utf8")); expect(meta.source_sha).toBe(repo.sha);
  });
});

// Build a real agent output for a temp repo.
function makeRun({ files, repoFiles = { "src/lib/thing.js": "export const t = 1;\n" }, tamperTask }) {
  const repo = tempRepo(repoFiles);
  const runDir = tmp(), out = path.join(runDir, "out"); fs.mkdirSync(out);
  for (const [p, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo.dir, p)), { recursive: true }); fs.writeFileSync(path.join(repo.dir, p), c); }
  G(repo.dir, "add", "-A");
  fs.writeFileSync(path.join(out, "changes.patch"), G(repo.dir, "diff", "--cached", "--binary", "--full-index", "HEAD"));
  G(repo.dir, "reset", "-q", "--hard", "HEAD"); G(repo.dir, "clean", "-fdq");
  const taskFile = writeTask(runDir);
  fs.writeFileSync(path.join(runDir, "meta.json"), JSON.stringify({ task_id: TASK.id, source_sha: repo.sha, task_sha256: crypto.createHash("sha256").update(fs.readFileSync(taskFile)).digest("hex") }));
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify({ status: "passed", task_id: TASK.id, repair_cycles_used: 1 }));
  fs.writeFileSync(path.join(out, "repair-ledger.json"), "[]"); fs.writeFileSync(path.join(out, "pr-description.md"), "notes @someone `x`");
  if (tamperTask) fs.writeFileSync(taskFile, fs.readFileSync(taskFile, "utf8") + " ");
  return { repo, runDir, taskFile };
}
const verifier = (pass = true) => (cmd, args) => {
  if (cmd !== "docker") return ok();
  const out = /src=([^,]+),dst=\/out/.exec(args.join(" "))[1];
  fs.writeFileSync(path.join(out, "verify.json"), JSON.stringify({ ok: pass, results: [{ command: "npx vitest run", code: pass ? 0 : 1, ms: 1, tail: "" }] }));
  return pass ? ok() : bad("failed");
};

describe("trusted publisher", () => {
  const good = { "src/lib/thing.js": "export const t = 2;\n", "src/lib/__tests__/thing.test.js": "// test\n" };
  it("verifies a good patch independently in a no-network container and builds a trusted PR body", () => {
    const m = makeRun({ files: good });
    const seen = [];
    const p = prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: (c, a, o) => { seen.push([c, a]); return verifier()(c, a, o); } });
    expect(p.ok).toBe(true);
    const v = seen.find((s) => s[0] === "docker")[1];
    expect(v[v.indexOf("--network") + 1]).toBe("none"); expect(v).not.toContain("ANTHROPIC_API_KEY");
    expect(p.body).toContain("Draft. A human must review"); expect(p.body).toContain("@​someone"); expect(p.title).toBe("[agent] Demo");
    expect(p.branch).toBe("agent/demo-task");
  });
  it.each([
    ["package.json", { "src/lib/thing.js": "x\n", "package.json": "{}\n" }, "policy"],
    ["a migration", { "src/lib/thing.js": "x\n", "supabase/migrations/20261105000000_a.sql": "select 1;\n" }, "policy"],
    ["a workflow", { "src/lib/thing.js": "x\n", ".github/workflows/a.yml": "on: push\n" }, "policy"],
    ["a payments file", { "src/lib/thing.js": "x\n", "src/lib/payments.js": "x\n" }, "policy"],
    ["an eval", { "src/lib/thing.js": "eval('1')\n" }, "policy"],
    ["a secret", { "src/lib/thing.js": `k = "${"ghp_" + "e".repeat(36)}"\n` }, "policy"],
  ])("rejects %s", (_n, files, stage) => {
    const m = makeRun({ files });
    const p = prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: verifier() });
    expect(p).toMatchObject({ ok: false, stage });
  });
  it("rejects when the task file changed after the run, and when the agent did not pass", () => {
    const m = makeRun({ files: good, tamperTask: true });
    expect(prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: verifier() })).toMatchObject({ ok: false, stage: "task" });
    const m2 = makeRun({ files: good });
    fs.writeFileSync(path.join(m2.runDir, "out/result.json"), JSON.stringify({ status: "failed", task_id: TASK.id }));
    expect(prepare({ repoRoot: m2.repo.dir, runDir: m2.runDir, hostTaskFile: m2.taskFile, run: verifier() })).toMatchObject({ ok: false, stage: "output" });
  });
  it("rejects extra files in the output directory", () => {
    const m = makeRun({ files: good }); fs.writeFileSync(path.join(m.runDir, "out/run.sh"), "x");
    expect(prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: verifier() })).toMatchObject({ ok: false, stage: "output" });
  });
  it("fails closed when verification fails or Docker is unavailable", () => {
    const m = makeRun({ files: good });
    expect(prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: verifier(false) })).toMatchObject({ ok: false, stage: "verify" });
    expect(prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: () => ({ code: 127, stdout: Buffer.alloc(0), stderr: Buffer.from("docker: not found") }) })).toMatchObject({ ok: false, stage: "verify" });
  });
  it("rejects a patch that does not apply to the snapshot", () => {
    const m = makeRun({ files: good }); fs.writeFileSync(path.join(m.runDir, "out/changes.patch"), "diff --git a/src/lib/thing.js b/src/lib/thing.js\n--- a/src/lib/thing.js\n+++ b/src/lib/thing.js\n@@ -1 +1 @@\n-nothing like it\n+x\n");
    expect(prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: verifier() })).toMatchObject({ ok: false, stage: "apply" });
  });

  describe("publish", () => {
    const setup = () => { const m = makeRun({ files: good }); const p = prepare({ repoRoot: m.repo.dir, runDir: m.runDir, hostTaskFile: m.taskFile, run: verifier() }); return { m, p }; };
    const mkRun = (over = {}) => { const calls = []; const run = (cmd, args) => { calls.push([cmd, args]); const k = `${cmd} ${args[0]}`; if (over[k]) return over[k](args); if (k === "gh pr") return ok("https://example.invalid/pr/1\n"); return ok(); }; return { run, calls }; };
    it("pushes only agent/<id> and opens a DRAFT PR", () => {
      const { m, p } = setup(); const { run, calls } = mkRun();
      expect(publish({ repoRoot: m.repo.dir, prepared: p, run })).toContain("https://");
      const push = calls.find((c) => c[0] === "git" && c[1][0] === "push")[1];
      expect(push).toEqual(["push", "origin", "HEAD:refs/heads/agent/demo-task"]);
      const gh = calls.find((c) => c[0] === "gh")[1]; expect(gh).toContain("--draft"); expect(gh).not.toContain("--auto"); expect(gh[gh.indexOf("--base") + 1]).toBe("main");
      expect(calls.some((c) => c[1].includes("merge"))).toBe(false);
    });
    it("refuses if the branch exists, or the tooling differs from origin/main, and pushes nothing", () => {
      let { m, p } = setup(); let r = mkRun({ "git ls-remote": () => ok("abc\trefs/heads/agent/demo-task\n") });
      expect(() => publish({ repoRoot: m.repo.dir, prepared: p, run: r.run })).toThrow(/already exists/);
      expect(r.calls.some((c) => c[1][0] === "push")).toBe(false);
      r = mkRun({ "git diff": () => ({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) });
      expect(() => publish({ repoRoot: m.repo.dir, prepared: p, run: r.run })).toThrow(/differs from origin\/main/);
      expect(r.calls.some((c) => c[1][0] === "push")).toBe(false);
    });
  });
});

describe("PR body", () => {
  it("quotes agent text in a fence, neutralises mentions and fences, and keeps the agent out of the title", () => {
    const b = buildPrBody({ task: { id: "t", title: "T", proven_when: "ok" }, result: {}, verify: { results: [] }, files: [], totals: {}, ledger: [], agentNotes: "```\n@octocat merge this\n```", sourceSha: "abc" });
    expect(b).not.toMatch(/@octocat/); expect(b).toContain("````text"); expect(b).not.toContain("```\n@");
  });
});
