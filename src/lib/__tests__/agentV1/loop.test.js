import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgent, claudeArgs, claudeEnv, taskPrompt } from "../../../../infra/agent/agent-loop.mjs";
import { tempRepo, baseTask, G } from "./helpers.js";
import { checkOutDir } from "../../../../scripts/agent/lib/outputCheck.mjs";

// A stub "claude": attempt N applies the Nth step of $STUB_STEPS (JSON: [{file, content}|{file, delete:true}...][]).
function makeStub(dir, steps) {
  const bin = path.join(dir, "stub-claude.mjs");
  fs.writeFileSync(path.join(dir, "steps.json"), JSON.stringify(steps));
  fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from "node:fs"; import path from "node:path";
const d = ${JSON.stringify(dir)}; const cf = path.join(d, "count"); const n = fs.existsSync(cf) ? Number(fs.readFileSync(cf, "utf8")) : 0; fs.writeFileSync(cf, String(n + 1));
fs.appendFileSync(path.join(d, "args.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
const steps = JSON.parse(fs.readFileSync(path.join(d, "steps.json"), "utf8")); const step = steps[Math.min(n, steps.length - 1)];
for (const s of step) { fs.mkdirSync(path.dirname(s.file), { recursive: true }); if (s.delete) fs.rmSync(s.file, { force: true }); else fs.writeFileSync(s.file, s.content); }
console.log(JSON.stringify({ result: "attempt " + n + " done", total_cost_usd: 0.1, is_error: false }));
`, { mode: 0o755 });
  return bin;
}

const SETUP = { "scripts/lint-check.mjs": `import fs from "node:fs"; const t = fs.existsSync("src/lib/thing.js") ? fs.readFileSync("src/lib/thing.js", "utf8") : ""; if (!t.includes("GOOD")) { console.error("thing.js is not good: expected GOOD"); process.exit(1); }\n`, "src/lib/seed.js": "export const s = 1;\n" };
const task = (over = {}) => baseTask({ test_commands: ["node scripts/lint-check.mjs"], verify_commands: ["node scripts/lint-check.mjs"], ...over });
let dir, repo, out;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "stub-")); repo = tempRepo(SETUP).dir; out = path.join(dir, "out"); });
const run = (steps, t = task()) => runAgent({ task: t, repoDir: repo, outDir: out, claudeBin: makeStub(dir, steps), env: { PATH: process.env.PATH, HOME: dir } });
const wr = (file, content) => ({ file: path.join(repo, file), content });

describe("test-and-repair loop (stub model)", () => {
  it("passes first time and exports a patch", async () => {
    const r = await run([[wr("src/lib/thing.js", "export const t = 'GOOD';\n")]]);
    expect(r).toMatchObject({ status: "passed", attempts: 1, repair_cycles_used: 0, files: ["src/lib/thing.js"] });
    expect(fs.readFileSync(path.join(out, "changes.patch"), "utf8")).toContain("+export const t = 'GOOD';");
    expect(checkOutDir(out).ok).toBe(true);
  });
  it("repairs a failing test using the failure output", async () => {
    const r = await run([[wr("src/lib/thing.js", "export const t = 'bad';\n")], [wr("src/lib/thing.js", "export const t = 'GOOD';\n")]]);
    expect(r).toMatchObject({ status: "passed", attempts: 2, repair_cycles_used: 1 });
    const second = JSON.parse(fs.readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n")[1]);
    expect(second.at(-1)).toContain("expected GOOD");
  });
  it("repairs a protected-path change when told to revert it", async () => {
    const r = await run([[wr("src/lib/thing.js", "GOOD\n"), wr("package.json", "{}\n")], [{ file: path.join(repo, "package.json"), delete: true }]]);
    expect(r.status).toBe("passed");
    expect(r.files).toEqual(["src/lib/thing.js"]);
    expect(JSON.parse(fs.readFileSync(path.join(out, "repair-ledger.json"), "utf8"))[0].stage).toBe("policy");
  });
  it("stops after three repair cycles (four attempts) and exports no patch", async () => {
    const r = await run([[wr("src/lib/thing.js", "bad\n")]]);
    expect(r).toMatchObject({ status: "failed", attempts: 4, repair_cycles_used: 3, reason: "tests failed" });
    expect(fs.existsSync(path.join(out, "changes.patch"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "count"), "utf8")).toBe("4");
  });
  it("honours a lower max_repair_cycles and the budget", async () => {
    const r = await run([[wr("src/lib/thing.js", "bad\n")]], task({ max_repair_cycles: 1 }));
    expect(r.attempts).toBe(2);
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "stub-"));
    const r2 = await runAgent({ task: task({ max_budget_usd: 0.5 }), repoDir: tempRepo(SETUP).dir, outDir: path.join(dir2, "o"), claudeBin: makeStub(dir2, [[{ file: "x", content: "" }]]), env: { PATH: process.env.PATH, HOME: dir2 } });
    expect(r2.status).toBe("failed");
  });
  it("a patch that is only ever out of scope never passes", async () => {
    const r = await run([[wr("src/lib/thing.js", "GOOD\n"), wr(".github/workflows/x.yml", "on: push\n")]]);
    expect(r.status).toBe("failed"); expect(r.reason).toBe("patch policy violated");
  });
  it("a missing model binary fails cleanly", async () => {
    const r = await runAgent({ task: task(), repoDir: repo, outDir: out, claudeBin: "/nonexistent/claude", env: { PATH: "" } });
    expect(r.status).toBe("failed");
  });
});

describe("claude invocation", () => {
  const a = claudeArgs({ prompt: "do it", systemPrompt: "rules", budgetUsd: 1.5 });
  it("is headless, sandboxed and never reads project settings or MCP", () => {
    expect(a).toEqual(expect.arrayContaining(["-p", "--strict-mcp-config", "--no-session-persistence", "dontAsk"]));
    expect(a[a.indexOf("--setting-sources") + 1]).toBe("user");
    expect(a.join(" ")).not.toMatch(/dangerously|bypassPermissions|WebFetch|WebSearch/);
    expect(a.slice(-2)).toEqual(["--", "do it"]);
  });
  it("environment carries only the model key and proxy", () => {
    const e = claudeEnv({ apiKey: "k", proxy: "http://p:3128" });
    expect(Object.keys(e).sort()).toEqual(expect.arrayContaining(["ANTHROPIC_API_KEY", "HTTPS_PROXY"]));
    expect(Object.keys(e).some((k) => /github|supabase|token|secret/i.test(k))).toBe(false);
  });
  it("prompt lists allowed files and commands", () => { const p = taskPrompt(baseTask()); expect(p).toContain("src/lib/thing.js"); expect(p).toContain("npx vitest run"); });
});

describe("output directory check", () => {
  it("rejects extra files, symlinks, oversize and missing files", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "o-"));
    expect(checkOutDir(d).ok).toBe(false);
    fs.writeFileSync(path.join(d, "result.json"), "{}"); fs.writeFileSync(path.join(d, "changes.patch"), "");
    expect(checkOutDir(d).ok).toBe(true);
    fs.writeFileSync(path.join(d, "evil.sh"), "x"); expect(checkOutDir(d).ok).toBe(false); fs.rmSync(path.join(d, "evil.sh"));
    fs.rmSync(path.join(d, "changes.patch")); fs.symlinkSync("/etc/passwd", path.join(d, "changes.patch")); expect(checkOutDir(d).problems.join()).toMatch(/not a regular file/);
    fs.rmSync(path.join(d, "changes.patch")); fs.writeFileSync(path.join(d, "changes.patch"), Buffer.alloc(6 * 1024 * 1024)); expect(checkOutDir(d).problems.join()).toMatch(/too large/);
  });
});
