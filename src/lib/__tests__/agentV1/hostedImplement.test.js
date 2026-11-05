import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkHostedPreconditions } from "../../../../scripts/agent/lib/hostedGuards.mjs";
import { revalidateReport } from "../../../../scripts/agent/lib/revalidate.mjs";
import { resolveLimits, guardKeyedRun } from "../../../../scripts/agent/lib/guardedLaunch.mjs";
import { checkPublishPreconditions, confirmationToken } from "../../../../scripts/agent/lib/publishGuards.mjs";
import { validateTask } from "../../../../infra/agent/lib/task.mjs";
import { REPO_ROOT } from "./helpers.js";

const KEY = "sk-ant-api03-" + "Zq7".repeat(14);
const HEAD = "a".repeat(40);
const src = (f) => fs.readFileSync(path.join(REPO_ROOT, f), "utf8");
const code = (f) => src(f).split("\n").filter((l) => !l.trim().startsWith("//")).map((l) => l.replace(/\s\/\/ .*$/, "")).join("\n");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hi-"));

const task = () => ({ id: "t1", type: "feature", allowed_paths: ["src/lib/a.js", "src/lib/__tests__/a.test.js"], required_tests: ["src/lib/__tests__/a.test.js"], modifiable_tests: [] });
const report = (over = {}) => ({ schema_version: 1, status: "ready", task_id: "t1", type: "feature", source_sha: HEAD, proposed_allowed_paths: ["src/lib/a.js", "src/lib/__tests__/a.test.js"], proposed_modifiable_tests: [], affected: [], new_tests_needed: [{ path: "src/lib/__tests__/a.test.js" }], ...over });
const file = (obj) => { const f = path.join(tmp(), "investigation.json"); fs.writeFileSync(f, typeof obj === "string" ? obj : JSON.stringify(obj)); return f; };

describe("revalidating an investigation report against the current commit", () => {
  it("accepts a ready report for this task at this commit", () => { const r = revalidateReport({ reportFile: file(report()), task: task(), head: HEAD }); expect(r.ok).toBe(true); expect(r.report.task_id).toBe("t1"); });
  it.each([
    ["main moved since the investigation", report({ source_sha: "b".repeat(40) }), /re-run the investigation/],
    ["a different task", report({ task_id: "other" }), /different task/],
    ["a different type", report({ type: "bugfix" }), /different task type/],
    ["not ready (needs a person)", report({ status: "needs_elevated_review", elevated_reason: "migration" }), /elevated human review/],
    ["another schema version", report({ schema_version: 2 }), /schema version|another version/],
    ["a required test the report did not plan", report({ new_tests_needed: [] }), /required test not planned/],
    ["secret-shaped content", report({ note: KEY }), /secret-shaped/],
  ])("refuses %s", (_n, rep, re) => { const r = revalidateReport({ reportFile: file(rep), task: task(), head: HEAD }); expect(r.ok).toBe(false); expect(r.report).toBeUndefined(); expect(r.problems.join(" ")).toMatch(re); });
  it("refuses a task wider than the report supports", () => {
    const t = { ...task(), allowed_paths: [...task().allowed_paths, "src/lib/extra.js"] };
    const r = revalidateReport({ reportFile: file(report()), task: t, head: HEAD }); expect(r.ok).toBe(false); expect(r.problems.join()).toMatch(/allowed path not supported/);
  });
  it("refuses unreadable, non-JSON, non-object and oversized files, and an unknown current commit", () => {
    expect(revalidateReport({ reportFile: "/nonexistent/x.json", task: task(), head: HEAD }).ok).toBe(false);
    expect(revalidateReport({ reportFile: file("{not json"), task: task(), head: HEAD }).problems[0]).toMatch(/not valid JSON/);
    expect(revalidateReport({ reportFile: file("[]"), task: task(), head: HEAD }).problems[0]).toMatch(/wrong shape/);
    expect(revalidateReport({ reportFile: file(JSON.stringify({ pad: "x".repeat(600 * 1024) })), task: task(), head: HEAD }).problems[0]).toMatch(/large/);
    expect(revalidateReport({ reportFile: file(report()), task: task(), head: "HEAD" }).ok).toBe(false);
  });
});

describe("hosted implementation preconditions", () => {
  const good = () => ({ env: { CODESPACES: "true", CODESPACE_NAME: "cs", ANTHROPIC_API_KEY: KEY }, git: { branch: "main", head: HEAD, originMain: HEAD, porcelain: "" }, task: { type: "feature", max_budget_usd: 1.5, timeout_minutes: 20, require_investigation: true }, requests: 120, confirmSha: "a".repeat(12), stage: "implement" });
  it("passes when everything holds and refuses the same unsafe states as the investigation stage", () => {
    expect(checkHostedPreconditions(good()).ok).toBe(true);
    for (const mut of [(f) => { f.git.branch = "pr"; }, (f) => { f.git.porcelain = " M x"; }, (f) => { f.git.head = "b".repeat(40); }, (f) => { f.confirmSha = "c".repeat(12); }, (f) => { f.env.CODESPACES = "false"; }, (f) => { f.task.max_budget_usd = 2; }, (f) => { f.requests = 9999; }, (f) => { delete f.env.ANTHROPIC_API_KEY; }]) { const f = good(); mut(f); expect(checkHostedPreconditions(f).ok).toBe(false); }
  });
  it("an implementation task must require an investigation; unsupported types are refused", () => {
    const a = good(); a.task.require_investigation = false; expect(checkHostedPreconditions(a).problems.join()).toMatch(/require_investigation/);
    const b = good(); b.task.type = "refactor"; expect(checkHostedPreconditions(b).ok).toBe(false);
  });
  it("the pilot task fits the hosted budget limit and is still a valid task", () => {
    const t = JSON.parse(src("docs/agent/tasks/transportation-rides-csv-export.task.json")); expect(validateTask(t).ok).toBe(true); expect(t.max_budget_usd).toBe(1.5);
    expect(checkHostedPreconditions({ ...good(), task: t }).ok).toBe(true);
  });
});

describe("run-agent.mjs applies the same key guards as investigate.mjs", () => {
  it("scrubs the key from process.env, passes limits explicitly, and has safe defaults", () => {
    const c = code("scripts/agent/run-agent.mjs");
    expect(c).toMatch(/const key = process\.env\.ANTHROPIC_API_KEY; delete process\.env\.ANTHROPIC_API_KEY;/);
    expect(c).toMatch(/guardKeyedRun\(/); expect(c).toMatch(/maxRequests: limits\.maxRequests/); expect(c).toMatch(/hardDeadlineMs: limits\.hardMin \* 60_000/); expect(c).toMatch(/env: gitEnv\(safeEnv\(\)\)/);
    expect(resolveLimits({})).toEqual({ maxRequests: 150, hardMin: 30, maxOutputTokens: 32000, maxTotalMb: 64 });
    expect(() => resolveLimits({ AGENT_MAX_REQUESTS: "1" })).toThrow(/AGENT_MAX_REQUESTS/);
  });
  const git = (over = {}) => (a) => ({ "rev-parse --abbrev-ref HEAD": "main", "rev-parse HEAD": HEAD, "rev-parse origin/main": HEAD, "status --porcelain --untracked-files=all --ignore-submodules=all": "", ...over })[a.join(" ")] ?? "";
  const call = (o) => guardKeyedRun({ env: { CODESPACES: "true", CODESPACE_NAME: "cs", AGENT_MAX_REQUESTS: "120", AGENT_HARD_DEADLINE_MIN: "25" }, key: KEY, git: git(), preflight: () => ({ ok: true, problems: [] }), task: { type: "feature", max_budget_usd: 1.5, timeout_minutes: 20, require_investigation: true }, limits: { maxRequests: 120 }, confirmSha: "a".repeat(12), ref: "HEAD", stage: "implement", ...o });
  it("in a Codespace: allows only the verified main, explicit caps, --ref HEAD", () => {
    expect(() => call({})).not.toThrow();
    expect(() => call({ git: git({ "rev-parse --abbrev-ref HEAD": "feature/x" }) })).toThrow(/not main/);
    expect(() => call({ ref: "origin/main" })).toThrow(/--ref HEAD/);
    expect(() => call({ confirmSha: undefined })).toThrow(/confirm-sha/);
    expect(() => call({ env: { CODESPACES: "true", CODESPACE_NAME: "cs" } })).toThrow(/explicitly/);
  });
  it("the guard refuses in a fixed ORDER, so a missing docker never masks the real reason (verification images have no docker)", () => {
    const needs = []; const noDocker = (n) => { needs.push(n.join()); return n.includes("docker") ? { ok: false, problems: ["docker: docker not found in /usr/local/sbin /usr/local/bin /usr/sbin /usr/bin /sbin /bin"] } : { ok: true, problems: [] }; };
    // wrong commit confirmation: reported as a precondition failure, docker is never even looked for
    expect(() => call({ preflight: noDocker, confirmSha: "0".repeat(12) })).toThrow(/hosted preconditions failed[\s\S]*confirm-sha/); expect(needs).toEqual(["git"]);
    // dirty tree, wrong branch: the same
    needs.length = 0; expect(() => call({ preflight: noDocker, git: git({ "rev-parse --abbrev-ref HEAD": "base" }) })).toThrow(/hosted preconditions failed[\s\S]*not main/);
    needs.length = 0; expect(() => call({ preflight: noDocker, env: { CODESPACES: "true", CODESPACE_NAME: "cs" } })).toThrow(/explicitly/); expect(needs).toEqual(["git"]);
    needs.length = 0; expect(() => call({ preflight: noDocker, ref: "origin/main" })).toThrow(/--ref HEAD/);
    // everything else fine: only now is the missing docker reported, as a TRUST failure
    needs.length = 0; expect(() => call({ preflight: noDocker })).toThrow(/not in a trusted state[\s\S]*docker not found/); expect(needs).toEqual(["git", "docker,git"]);
    // static problems (no confirmation at all) are reported before git is consulted
    needs.length = 0; expect(() => call({ preflight: noDocker, confirmSha: undefined })).toThrow(/hosted preconditions failed/); expect(needs).toEqual([]);
  });
  it("without a key or outside a Codespace the guard does not interfere", () => { expect(() => call({ key: undefined })).not.toThrow(); expect(() => call({ env: {} })).not.toThrow(); });
});

describe("hosted-implement.mjs: implementation only, never publishes", () => {
  const c = code("scripts/agent/hosted-implement.mjs");
  it("has no publish path and gives the key only to run-agent", () => {
    expect(c).not.toMatch(/--publish|gh pr|git push|hosted-publish\.mjs"|commit-tree/);
    expect(c.match(/withKey: true/g)).toHaveLength(1); expect(c).toMatch(/run-agent\.mjs/);
    expect(c.indexOf("runtime-test.mjs")).toBeLessThan(c.indexOf("withKey: true"));
    expect(c.indexOf("revalidateReport(")).toBeLessThan(c.indexOf("runtime-test.mjs"));
    const verify = c.slice(c.indexOf("publish.mjs\", runDir")); expect(verify.slice(0, 260)).toMatch(/childEnv\(facts\.env, \{\}\)/);
  });
  it("deletes the key from the environment first, verifies cleanup in finally, and restricts the report location", () => {
    expect(c.indexOf("delete process.env.ANTHROPIC_API_KEY")).toBeLessThan(c.indexOf("preflightTrust("));
    expect(c).toMatch(/finally \{[\s\S]*supervisor\.killAll\(\);[\s\S]*cleanup\(\)/); expect(c).toMatch(/CLEANUP FAILED/); expect(c).toMatch(/runDirAllowed\(invFile\)/); expect(c).toMatch(/stage: "implement"/);
  });
  it("refuses outside a Codespace before doing anything (real process, fake key)", () => {
    const r = spawnSync("node", ["scripts/agent/hosted-implement.mjs", "--confirm-sha", "a".repeat(12)], { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH, HOME: os.tmpdir(), ANTHROPIC_API_KEY: KEY } });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/REFUSED/); expect(r.stderr + r.stdout).not.toContain(KEY);
  });
});

describe("hosted-publish.mjs: separate step, no model key, human confirmation", () => {
  const meta = { mode: "implement", source_sha: HEAD };
  const good = () => ({ env: {}, git: { branch: "main", head: HEAD, originMain: HEAD, porcelain: "" }, meta, isTTY: true });
  it("passes only on verified main at the run's own commit with a terminal", () => {
    expect(checkPublishPreconditions(good()).ok).toBe(true);
    for (const mut of [(f) => { f.env.ANTHROPIC_API_KEY = KEY; }, (f) => { f.git.branch = "x"; }, (f) => { f.git.porcelain = "?? a"; }, (f) => { f.git.originMain = "b".repeat(40); }, (f) => { f.meta = { mode: "investigate", source_sha: HEAD }; }, (f) => { f.meta = { mode: "implement", source_sha: "b".repeat(40) }; }, (f) => { f.meta = null; }, (f) => { f.isTTY = false; }]) { const f = good(); mut(f); expect(checkPublishPreconditions(f).ok).toBe(false); }
  });
  it("the confirmation token is derived from the verified tree", () => { expect(confirmationToken("0123456789abcdef")).toBe("publish-0123456789"); expect(confirmationToken("aaaaaaaaaaaa")).not.toBe(confirmationToken("bbbbbbbbbbbb")); });
  it("removes the key first, verifies before asking, publishes only on the exact token, and never runs a model", () => {
    const c = code("scripts/agent/hosted-publish.mjs");
    expect(c.indexOf("delete process.env.ANTHROPIC_API_KEY")).toBeLessThan(c.indexOf("prepare("));
    expect(c.indexOf("prepare(")).toBeLessThan(c.indexOf("rl.question")); expect(c.indexOf("rl.question")).toBeLessThan(c.indexOf("publish({"));
    expect(c).toMatch(/answer !== token/); expect(c).not.toMatch(/launch\(|run-agent|claude|gateway|\bmerge\b|--force/);
  });
  it("refuses without a terminal or without a valid run (real process)", () => {
    const r = spawnSync("node", ["scripts/agent/hosted-publish.mjs", "/etc", "docs/agent/tasks/transportation-rides-csv-export.task.json"], { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH, HOME: os.tmpdir() }, input: "" });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/REFUSED/);
  });
});
