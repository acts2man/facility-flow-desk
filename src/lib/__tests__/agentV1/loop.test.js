import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgent, runInvestigation, claudeArgs, claudeEnv, taskPrompt, reproducePrompt } from "../../../../infra/agent/agent-loop.mjs";
import { buildIndex } from "../../../../infra/agent/lib/archIndex.mjs";
import { parseVitestJson, isRed, isGreen } from "../../../../infra/agent/lib/vitestJson.mjs";
import { tempRepo, baseTask, G } from "./helpers.js";

// A stub "claude": attempt N applies the Nth step of steps.json ({file, content}|{file, delete}|{reply}).
function makeStub(dir, steps) {
  const bin = path.join(dir, "stub-claude.mjs");
  fs.writeFileSync(path.join(dir, "steps.json"), JSON.stringify(steps));
  fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from "node:fs"; import path from "node:path";
const d = ${JSON.stringify(dir)}; const cf = path.join(d, "count"); const n = fs.existsSync(cf) ? Number(fs.readFileSync(cf, "utf8")) : 0; fs.writeFileSync(cf, String(n + 1));
fs.appendFileSync(path.join(d, "args.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
const steps = JSON.parse(fs.readFileSync(path.join(d, "steps.json"), "utf8")); const step = steps[Math.min(n, steps.length - 1)]; let reply = "attempt " + n + " done";
for (const s of step) { if (s.reply) { reply = s.reply; continue; } fs.mkdirSync(path.dirname(s.file), { recursive: true }); if (s.delete) fs.rmSync(s.file, { force: true }); else fs.writeFileSync(s.file, s.content); }
console.log(JSON.stringify({ result: reply, total_cost_usd: 0.1, is_error: false }));
`, { mode: 0o755 });
  return bin;
}

const SETUP = { "scripts/lint-check.mjs": `import fs from "node:fs"; const t = fs.existsSync("src/lib/thing.js") ? fs.readFileSync("src/lib/thing.js", "utf8") : ""; if (!t.includes("GOOD")) { console.error("thing.js is not good: expected GOOD"); process.exit(1); }\n`, "src/lib/seed.js": "export const s = 1;\n", "src/lib/thing.js": "export const t = 'old';\n" };
const task = (over = {}) => baseTask({ test_commands: ["node scripts/lint-check.mjs"], verify_commands: ["node scripts/lint-check.mjs"], ...over });
const NEWTEST = "import { it, expect } from 'vitest';\nit('works', () => { expect(1).toBe(1); });\n";
let dir, repo, out;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "stub-")); repo = tempRepo(SETUP).dir; out = path.join(dir, "out"); });
const wr = (file, content) => ({ file: path.join(repo, file), content });
const GOODSTEP = () => [wr("src/lib/thing.js", "export const t = 'GOOD';\n"), wr("src/lib/__tests__/thing.test.js", NEWTEST)];
const run = (steps, t = task(), extra = {}) => runAgent({ task: t, repoDir: repo, outDir: out, claudeBin: makeStub(dir, steps), env: { PATH: process.env.PATH, HOME: dir }, ...extra });

describe("FEATURE: test-and-repair loop (stub model)", () => {
  it("passes first time and exports a patch", async () => {
    const r = await run([GOODSTEP()]);
    expect(r).toMatchObject({ status: "passed", attempts: 1, repair_cycles_used: 0, type: "feature" });
    expect(r.files.sort()).toEqual(["src/lib/__tests__/thing.test.js", "src/lib/thing.js"]);
    expect(fs.readFileSync(path.join(out, "changes.patch"), "utf8")).toContain("+export const t = 'GOOD';");
  });
  it("repairs a failing test using the failure output", async () => {
    const r = await run([[wr("src/lib/thing.js", "bad\n"), wr("src/lib/__tests__/thing.test.js", NEWTEST)], GOODSTEP()]);
    expect(r).toMatchObject({ status: "passed", attempts: 2, repair_cycles_used: 1 });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n")[1]).at(-1)).toContain("expected GOOD");
  });
  it("a patch with no new test is refused until a test is added", async () => {
    const r = await run([[wr("src/lib/thing.js", "GOOD\n")], GOODSTEP()]);
    expect(r.status).toBe("passed"); expect(r.attempts).toBe(2);
    expect(JSON.parse(fs.readFileSync(path.join(out, "repair-ledger.json"), "utf8"))[0].detail).toContain("no-new-test");
  });
  it("repairs a protected-path change when told to revert it, and a billing-core change", async () => {
    const r = await run([[...GOODSTEP(), wr("package.json", "{}\n"), wr("src/components/billing/InvoiceList.jsx", "x\n")], [{ file: path.join(repo, "package.json"), delete: true }, { file: path.join(repo, "src/components/billing/InvoiceList.jsx"), delete: true }]]);
    expect(r.status).toBe("passed"); expect(r.files).not.toContain("package.json");
    expect(JSON.parse(fs.readFileSync(path.join(out, "repair-ledger.json"), "utf8"))[0].detail).toMatch(/oversight-control|billing-core/);
  });
  it("stops after three repair cycles (four attempts) and exports no patch", async () => {
    const r = await run([[wr("src/lib/thing.js", "bad\n"), wr("src/lib/__tests__/thing.test.js", NEWTEST)]]);
    expect(r).toMatchObject({ status: "failed", attempts: 4, repair_cycles_used: 3, reason: "tests failed" });
    expect(fs.existsSync(path.join(out, "changes.patch"))).toBe(false); expect(fs.readFileSync(path.join(dir, "count"), "utf8")).toBe("4");
  });
  it("honours a lower max_repair_cycles, the budget, and a missing model binary", async () => {
    expect((await run([[wr("src/lib/thing.js", "bad\n")]], task({ max_repair_cycles: 1 }))).attempts).toBe(2);
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "stub-"));
    expect((await runAgent({ task: task({ max_budget_usd: 0.5 }), repoDir: tempRepo(SETUP).dir, outDir: path.join(dir2, "o"), claudeBin: makeStub(dir2, [[{ file: "x", content: "" }]]), env: { PATH: process.env.PATH, HOME: dir2 } })).status).toBe("failed");
    expect((await runAgent({ task: task(), repoDir: repo, outDir: out, claudeBin: "/nonexistent/claude", env: { PATH: "" } })).status).toBe("failed");
  });
  it("an out-of-scope or test-weakening patch never passes", async () => {
    expect((await run([[...GOODSTEP(), wr(".github/workflows/x.yml", "on: push\n")]])).status).toBe("failed");
  });
});

describe("BUGFIX: reproduce (red) then fix (green)", () => {
  const BUG = () => task({ type: "bugfix", id: "demo-bug", regression_test: "src/lib/__tests__/thing.test.js" });
  // fake regression runner: red while thing.js lacks GOOD
  const regress = async ({ cwd }) => {
    const good = fs.readFileSync(path.join(cwd, "src/lib/thing.js"), "utf8").includes("GOOD");
    return { code: good ? 0 : 1, result: good ? { failed: 0, passed: 1, total: 1, failedSuites: 0, names: { failed: [], passed: ["works"] } } : { failed: 1, passed: 0, total: 1, failedSuites: 1, names: { failed: ["works"], passed: [] } } };
  };
  const REPRO = () => [wr("src/lib/__tests__/thing.test.js", NEWTEST)];
  it("phase 1 only adds the test and it must be red; phase 2 fixes it and it turns green", async () => {
    const r = await run([REPRO(), [wr("src/lib/thing.js", "export const t = 'GOOD';\n")]], BUG(), { regress });
    expect(r).toMatchObject({ status: "passed", type: "bugfix", attempts: 2 }); expect(r.red.failed).toBe(1);
    const ledger = JSON.parse(fs.readFileSync(path.join(out, "repair-ledger.json"), "utf8"));
    expect(ledger.map((l) => l.stage)).toEqual(["red-confirmed", "passed"]);
    const prompts = fs.readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l).at(-1));
    expect(prompts[0]).toContain("PHASE 1 OF 2"); expect(prompts[1]).toContain("PHASE 2 OF 2");
  });
  it("a regression test that already passes is NOT a reproduction and is sent back", async () => {
    const alwaysGreen = async () => ({ code: 0, result: { failed: 0, passed: 1, total: 1, failedSuites: 0, names: { failed: [], passed: ["works"] } } });
    const r = await run([REPRO()], BUG(), { regress: alwaysGreen });
    expect(r.status).toBe("failed"); expect(r.reason).toBe("regression test is not red"); expect(r.attempts).toBe(4);
  });
  it("an import or syntax error (suite failed, no assertion failed) is not red", async () => {
    const importError = async () => ({ code: 1, result: { failed: 0, passed: 0, total: 0, failedSuites: 1, names: { failed: [], passed: [] } } });
    expect((await run([REPRO()], BUG(), { regress: importError })).reason).toBe("regression test is not red");
  });
  it("phase 1 may not touch source files", async () => {
    const r = await run([[...REPRO(), wr("src/lib/thing.js", "GOOD\n")], [wr("src/lib/thing.js", "export const t = 'old';\n")], [wr("src/lib/thing.js", "export const t = 'GOOD';\n")]], BUG(), { regress });
    expect(JSON.parse(fs.readFileSync(path.join(out, "repair-ledger.json"), "utf8"))[0].stage).toBe("reproduce"); expect(r.status).toBe("passed");
  });
  it("a fix that leaves the regression test red is repaired, then fails after the cycle limit if it never turns green", async () => {
    const r = await run([REPRO(), [wr("src/lib/thing.js", "bad\n")]], BUG(), { regress });
    expect(r.status).toBe("failed");
  });
  it("the verdict functions", () => {
    expect(isRed({ failed: 1 })).toBe(true); expect(isRed({ failed: 0 })).toBe(false); expect(isRed(null)).toBe(false);
    expect(isGreen({ failed: 0, passed: 1, failedSuites: 0 })).toBe(true); expect(isGreen({ failed: 0, passed: 0, failedSuites: 0 })).toBe(false); expect(isGreen({ failed: 0, passed: 1, failedSuites: 1 })).toBe(false);
    expect(parseVitestJson('noise {"numFailedTests":1,"numPassedTests":2,"numTotalTests":3,"numFailedTestSuites":1,"testResults":[{"assertionResults":[{"status":"failed","fullName":"a"},{"status":"passed","fullName":"b"}]}]} tail')).toMatchObject({ failed: 1, passed: 2, names: { failed: ["a"], passed: ["b"] } });
    expect(parseVitestJson("garbage")).toBeNull();
  });
});

describe("INVESTIGATION stage is read-only", () => {
  const GOODREPORT = { summary: "Fix thing formatting", understanding: "thing.js builds the value returned to the tab.", probable_cause: "thing.js returns the old constant instead of the computed value.", affected: [{ path: "src/lib/thing.js", reason: "bug" }], related: [], existing_tests: [], new_tests_needed: [{ path: "src/lib/__tests__/thing.test.js", description: "reproduces" }], proposed_allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], regression_test: "src/lib/__tests__/thing.test.js", expected_failure: "expected old to be", plan: ["write test", "fix"], risks: [] };
  const inv = (steps, t = task({ type: "bugfix", id: "demo-bug", regression_test: "src/lib/__tests__/thing.test.js", expected_failure: "expected old to be" })) => {
    const index = buildIndex({ root: repo, domains: [] });
    return runInvestigation({ task: t, repoDir: repo, outDir: out, index, root: repo, sourceSha: "a".repeat(40), claudeBin: makeStub(dir, steps), env: { PATH: process.env.PATH, HOME: dir } });
  };
  it("runs with read-only tools (no Edit/Write) and returns the raw report once it validates", async () => {
    const r = await inv([[{ reply: "```json\n" + JSON.stringify(GOODREPORT) + "\n```" }]]);
    expect(r.status).toBe("passed"); expect(JSON.parse(fs.readFileSync(path.join(out, "investigation-raw.json"), "utf8")).summary).toContain("Fix thing");
    const a = JSON.parse(fs.readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n")[0]);
    const tools = a[a.indexOf("--tools") + 1]; expect(tools).toBe("Read,Grep,Glob,Bash"); expect(tools).not.toMatch(/Edit|Write/);
  });
  it("feeds validation errors back and accepts the corrected report", async () => {
    const bad = { ...GOODREPORT, related: [{ path: "src/lib/invented.js", reason: "x" }] };
    const r = await inv([[{ reply: "```json\n" + JSON.stringify(bad) + "\n```" }], [{ reply: "```json\n" + JSON.stringify(GOODREPORT) + "\n```" }]]);
    expect(r.status).toBe("passed"); expect(r.attempts).toBe(2);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n")[1]).at(-1)).toContain("not in the codebase index");
  });
  it("fails if the investigation changed any file", async () => {
    const r = await inv([[{ file: path.join(repo, "src/lib/seed.js"), content: "changed\n" }, { reply: "```json\n" + JSON.stringify(GOODREPORT) + "\n```" }]]);
    expect(r.status).toBe("failed"); expect(r.reason).toMatch(/changed files/);
    expect(fs.existsSync(path.join(out, "investigation-raw.json"))).toBe(false);
  });
  it("gives up cleanly when the model never produces JSON", async () => {
    expect((await inv([[{ reply: "I looked around and it seems fine." }]])).status).toBe("failed");
  });
});

describe("claude invocation", () => {
  it("is headless, sandboxed and never reads project settings or MCP", () => {
    const a = claudeArgs({ prompt: "do it", systemPrompt: "rules", budgetUsd: 1.5 });
    expect(a).toEqual(expect.arrayContaining(["-p", "--strict-mcp-config", "--no-session-persistence", "dontAsk"])); expect(a[a.indexOf("--setting-sources") + 1]).toBe("user");
    expect(a.join(" ")).not.toMatch(/dangerously|bypassPermissions|WebFetch|WebSearch/); expect(a.slice(-2)).toEqual(["--", "do it"]);
  });
  it("the model process gets only the placeholder key and the gateway URL (H9)", () => {
    const e = claudeEnv({ baseUrl: "http://agentgw-x:3128", placeholderKey: "gateway-placeholder-not-a-real-key" });
    expect(e.ANTHROPIC_API_KEY).toBe("gateway-placeholder-not-a-real-key"); expect(e.ANTHROPIC_BASE_URL).toBe("http://agentgw-x:3128");
    expect(Object.keys(e).some((k) => /github|supabase|secret|(^|_)token(_|$)/i.test(k))).toBe(false);
  });
  it("the prompt lists allowed files, commands, editable tests, and carries the investigation as a plan to check", () => {
    const p = taskPrompt(baseTask({ modifiable_tests: ["src/lib/__tests__/old.test.js"] }), "PLAN TEXT");
    expect(p).toContain("src/lib/thing.js"); expect(p).toContain("npx vitest run"); expect(p).toContain("src/lib/__tests__/old.test.js"); expect(p).toContain("PLAN TEXT");
    expect(reproducePrompt({ regression_test: "x.test.js" }, "base")).toContain("PHASE 1 OF 2");
  });
});
