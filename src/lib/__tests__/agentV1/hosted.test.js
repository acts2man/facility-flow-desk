import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkHostedPreconditions, childEnv, LIMITS } from "../../../../scripts/agent/lib/hostedGuards.mjs";
import { launch } from "../../../../scripts/agent/lib/launcher.mjs";
import { frame } from "../../../../infra/agent/lib/frame.mjs";
import { validateTask } from "../../../../infra/agent/lib/task.mjs";
import { tempRepo, baseTask } from "./helpers.js";
import os from "node:os";
import { REPO_ROOT } from "./helpers.js";

const KEY = "sk-ant-api03-" + "Hq5".repeat(14);
const good = () => ({ env: { CODESPACES: "true", CODESPACE_NAME: "cs-abc", ANTHROPIC_API_KEY: KEY }, git: { branch: "main", head: "a".repeat(40), originMain: "a".repeat(40), porcelain: "" }, task: { type: "feature", max_budget_usd: 1, timeout_minutes: 20, require_investigation: true }, requests: 120, confirmSha: "a".repeat(12) });
const pre = (mut) => { const f = good(); mut(f); return checkHostedPreconditions(f); };

describe("hosted pilot: the key may only meet merged, reviewed code inside a Codespace", () => {
  it("passes when everything holds", () => { expect(checkHostedPreconditions(good())).toEqual({ ok: true, problems: [] }); });
  it.each([
    ["outside a Codespace (local machine or CI)", (f) => { f.env = { ANTHROPIC_API_KEY: KEY }; }], ["CODESPACES set but no codespace name", (f) => { delete f.env.CODESPACE_NAME; }],
    ["no key", (f) => { delete f.env.ANTHROPIC_API_KEY; }], ["a key that is not Anthropic-shaped", (f) => { f.env.ANTHROPIC_API_KEY = "ghp_" + "a".repeat(36); }],
    ["a PR branch", (f) => { f.git.branch = "feature/evil"; }], ["detached HEAD", (f) => { f.git.branch = "HEAD"; }], ["HEAD behind origin/main", (f) => { f.git.head = "b".repeat(40); }],
    ["local commits not on main", (f) => { f.git.originMain = "c".repeat(40); }], ["a modified file", (f) => { f.git.porcelain = " M scripts/agent/lib/launcher.mjs\n"; }], ["an untracked file", (f) => { f.git.porcelain = "?? scripts/agent/evil.mjs\n"; }],
    ["a task over the budget limit", (f) => { f.task.max_budget_usd = 5; }], ["a task over the time limit", (f) => { f.task.timeout_minutes = 60; }], ["an unreadable task", (f) => { f.task = null; }],
    ["too many requests", (f) => { f.requests = LIMITS.maxRequests + 1; }], ["a non-integer request limit", (f) => { f.requests = 1.5; }], ["a tiny request limit", (f) => { f.requests = 1; }],
  ])("refuses %s", (_n, mut) => { const r = pre(mut); expect(r.ok).toBe(false); expect(r.problems.length).toBeGreaterThan(0); });

  it("paid children get a scrubbed environment: no GitHub / Codespaces / cloud / Supabase variables", () => {
    const env = { PATH: "/bin", HOME: "/home/vscode", DOCKER_HOST: "unix:///x", GITHUB_TOKEN: "t", GH_TOKEN: "t", CODESPACE_NAME: "n", GITHUB_CODESPACE_TOKEN: "t", CLOUDENV_ENVIRONMENT_ID: "x", SUPABASE_SERVICE_ROLE_KEY: "s", AWS_SECRET_ACCESS_KEY: "a", NETLIFY_AUTH_TOKEN: "n", ANTHROPIC_API_KEY: KEY };
    const free = childEnv(env, {}); expect(Object.keys(free).sort()).toEqual(["DOCKER_CONFIG", "DOCKER_HOST", "HOME", "PATH"]); expect(free.DOCKER_CONFIG).not.toBe(env.DOCKER_CONFIG);
    const paid = childEnv(env, { withKey: true, requests: 120, deadlineMin: 25 }); expect(Object.keys(paid).sort()).toEqual(["AGENT_HARD_DEADLINE_MIN", "AGENT_MAX_OUTPUT_TOKENS", "AGENT_MAX_REQUESTS", "AGENT_MAX_TOTAL_MB", "ANTHROPIC_API_KEY", "DOCKER_CONFIG", "DOCKER_HOST", "HOME", "PATH"]);
    expect(JSON.stringify(paid)).not.toMatch(/GITHUB|GH_TOKEN|SUPABASE|AWS|NETLIFY|CODESPACE/);
  });
  it("the credential-free validation step runs with NO key (childEnv without withKey)", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/hosted-run.mjs"), "utf8");
    expect(s).toMatch(/runtime-test\.mjs"\], \{ cwd: repoRoot, env: childEnv\(facts\.env, \{\}\)/); expect(s).toMatch(/investigate\.mjs/); const code = s.split("\n").filter((l) => !l.trim().startsWith("//")).map((l) => l.replace(/\/\/ .*$/, "")).join("\n");
    expect(code).not.toMatch(/run-agent|publish\.mjs|"implement"|mode: "implement"/);
    expect(s.indexOf("runtime-test.mjs")).toBeLessThan(s.indexOf("withKey: true"));
  });
  it("the wrapper refuses a task outside docs/agent/tasks, never prints the key, and cleans up in finally", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/hosted-run.mjs"), "utf8");
    expect(s).toMatch(/docs\\\/agent\\\/tasks/); expect(s).toMatch(/split\(key\)\.join\("\[redacted\]"\)/); expect(s).toMatch(/finally \{\s*const clean = cleanup\(\);/);
    const r = spawnSync("node", [path.join(REPO_ROOT, "scripts/agent/hosted-run.mjs"), "../../etc/passwd"], { encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(r.status).not.toBe(0); expect(r.stderr).toMatch(/REFUSED/);
    const r2 = spawnSync("node", [path.join(REPO_ROOT, "scripts/agent/hosted-run.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: KEY } });
    expect(r2.status).not.toBe(0); expect(r2.stderr).toMatch(/not running inside a GitHub Codespace/); expect(r2.stdout + r2.stderr).not.toContain(KEY);
  });
});

describe("hosted pilot: devcontainer and pilot task", () => {
  const dc = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ".devcontainer/devcontainer.json"), "utf8"));
  it("provides Docker and Node 22, names the secret, and runs NOTHING on creation", () => {
    expect(Object.keys(dc.features).join()).toMatch(/docker-in-docker/); expect(dc.features["ghcr.io/devcontainers/features/node:1"].version).toBe("22");
    expect(Object.keys(dc.secrets)).toEqual(["ANTHROPIC_API_KEY"]);
    for (const k of ["onCreateCommand", "postCreateCommand", "postStartCommand", "postAttachCommand", "updateContentCommand", "initializeCommand", "runArgs", "mounts", "privileged", "capAdd", "forwardPorts", "containerEnv", "remoteEnv"]) expect(dc[k], k).toBeUndefined();
    expect(JSON.stringify(dc)).not.toMatch(/sk-ant|ghp_|docker\.sock/);
  });
  it("the pilot task fits the hosted limits", () => {
    const t = validateTask(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "docs/agent/tasks/transportation-rides-csv-export.task.json"), "utf8"))).task;
    expect(t.max_budget_usd).toBeLessThanOrEqual(LIMITS.maxBudgetUsd); expect(t.timeout_minutes).toBeLessThanOrEqual(LIMITS.maxTaskMinutes);
  });
  it("the hosted doc states the Free-plan limitation and that the key is not an Actions secret", () => {
    const d = fs.readFileSync(path.join(REPO_ROOT, "docs/agent/HOSTED_PILOT.md"), "utf8");
    expect(d).toMatch(/Codespaces user secret|Codespaces \*\*user secret\*\*/); expect(d).toMatch(/Do \*\*not\*\* add it under the repository's Settings > Secrets > Actions/);
  });
});

describe("launcher: request cap and hard deadline for the whole run", () => {
  const ok = (stdout = "") => ({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
  const KEYV = "sk-ant-api03-" + "Zk8".repeat(14);
  it("passes the request cap to the gateway container and kills everything at the hard deadline", async () => {
    const repo = tempRepo(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hl-"));
    const { max_files, max_added_lines, max_repair_cycles, timeout_minutes, max_budget_usd, forbidden_paths, forbidden_added_patterns, verify_commands, modifiable_tests, ...rest } = baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], require_investigation: false });
    const taskFile = path.join(dir, "task.json"); fs.writeFileSync(taskFile, JSON.stringify(rest));
    const calls = []; const exits = [];
    const run = async (cmd, args) => { calls.push([cmd, ...args]); if (args[0] === "logs") return ok('{"event":"listening"}'); if (args[0] === "run" && args.includes("agent") === false && args.includes("investigate")) return new Promise(() => {}); return ok(); };
    const p = launch({ mode: "investigate", repoRoot: repo.dir, taskFile, ref: "HEAD", env: { ANTHROPIC_API_KEY: KEYV, PATH: process.env.PATH }, run, runSync: (c, a) => { calls.push([c, ...a]); return ok(); }, log: () => {}, runsDir: fs.mkdtempSync(path.join(os.tmpdir(), "hr-")), waitMs: 500, signals: false, maxRequests: 77, hardDeadlineMs: 400, exit: (n) => exits.push(n) });
    await new Promise((r) => setTimeout(r, 1500));
    expect(calls.find((c) => c.includes("-d")).join(" ")).toContain("GATEWAY_MAX_REQUESTS=77");
    expect(exits).toEqual([124]);
    expect(calls.some((c) => c[1] === "rm" && c[2] === "-f" && /^agentgw-/.test(c[3]))).toBe(true); expect(calls.some((c) => c[1] === "network" && c[2] === "rm")).toBe(true);
    void p;
  });
  it("investigate.mjs validates the hosted limits it reads from the environment", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/investigate.mjs"), "utf8") + fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/lib/guardedLaunch.mjs"), "utf8"); expect(s).toMatch(/AGENT_MAX_REQUESTS/); expect(s).toMatch(/AGENT_HARD_DEADLINE_MIN/);
    const r = spawnSync("node", [path.join(REPO_ROOT, "scripts/agent/investigate.mjs"), "docs/agent/tasks/transportation-rides-csv-export.task.json", "--ref", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH, AGENT_MAX_REQUESTS: "99999" } });
    expect(r.stderr).toMatch(/AGENT_MAX_REQUESTS must be an integer/);
  });
});
