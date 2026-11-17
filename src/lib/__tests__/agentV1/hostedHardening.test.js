import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { runInvestigation, runAgent } from "../../../../infra/agent/agent-loop.mjs";
import { buildIndex } from "../../../../infra/agent/lib/archIndex.mjs";
import { inspectBody, createGateway } from "../../../../infra/agent/proxy/model-gateway.mjs";
import { gatewayArgs, assertHardened } from "../../../../scripts/agent/lib/dockerArgs.mjs";
import { makeCleanup } from "../../../../scripts/agent/lib/launcher.mjs";
import { checkHostedPreconditions, stripTerminal, runDirAllowed, childEnv, LIMITS } from "../../../../scripts/agent/lib/hostedGuards.mjs";
import { safeEnv } from "../../../../infra/agent/lib/safeEnv.mjs";
import { tempRepo, baseTask, REPO_ROOT } from "./helpers.js";

const FAKE = "sk-ant-api03-" + "Fk3".repeat(14);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hh-"));
const sh = (dir, name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/bin/bash\n${body}\n`, { mode: 0o755 }); return f; };

// ---------------------------------------------------------------- M1
describe("M1: spending protection fails closed", () => {
  const stub = (out) => { const d = tmp(); const f = path.join(d, "claude.mjs"); fs.writeFileSync(f, `#!/usr/bin/env node\nconsole.log(${JSON.stringify(out)});\n`, { mode: 0o755 }); fs.writeFileSync(path.join(d, "n"), "0"); return f; };
  const REPORTLESS = "```json\n{}\n```";
  const inv = async (out) => {
    const { dir } = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" }); const o = tmp();
    const task = baseTask({ max_budget_usd: 1, allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"] });
    return { r: await runInvestigation({ task, repoDir: dir, outDir: o, index: buildIndex({ root: dir, domains: [] }), root: dir, sourceSha: "a".repeat(40), claudeBin: stub(out), env: { PATH: process.env.PATH, HOME: o } }), o };
  };
  it.each([["a trailing non-JSON line", "all done"], ["empty output", ""], ["JSON without a usage figure", JSON.stringify({ result: REPORTLESS })], ["a negative usage figure", JSON.stringify({ result: REPORTLESS, total_cost_usd: -1 })], ["a non-numeric usage figure", JSON.stringify({ result: REPORTLESS, total_cost_usd: "free" })]])("investigation: %s -> the whole budget is charged and the run STOPS (no second attempt)", async (_n, out) => {
    const { r, o } = await inv(out);
    expect(r.status).toBe("failed"); expect(r.reason).toMatch(/usage output could not be parsed/); expect(r.attempts).toBe(1); expect(r.cost_usd).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(o, "repair-ledger.json"), "utf8"))[0].stage).toBe("usage-unparsed");
  });
  it("implementation loop: an unparsable usage line also stops it, with the budget fully charged", async () => {
    const { dir } = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" });
    const r = await runAgent({ task: baseTask({ max_budget_usd: 2 }), repoDir: dir, outDir: tmp(), claudeBin: stub("not json"), env: { PATH: process.env.PATH } });
    expect(r.status).toBe("failed"); expect(r.reason).toMatch(/usage output could not be parsed/); expect(r.cost_usd).toBe(2); expect(r.attempts).toBe(1);
  });
});

describe("M1: the gateway caps output tokens, request volume, request size and lifetime", () => {
  const body = (o) => Buffer.from(JSON.stringify(o));
  it("/v1/messages needs an integer max_tokens within the ceiling; count_tokens is exempt", () => {
    expect(inspectBody(body({ model: "claude-x-1", max_tokens: 4096 }))).toBeNull();
    for (const bad of [undefined, 0, -5, 1.5, "100", 32001, 10 ** 9]) expect(inspectBody(body({ model: "claude-x-1", max_tokens: bad })), String(bad)).toMatch(/max_tokens/);
    expect(inspectBody(body({ model: "claude-x-1", max_tokens: 20000 }), {}, { maxOutputTokens: 16000 })).toMatch(/1-16000/);
    expect(inspectBody(body({ model: "claude-x-1", messages: [] }), {}, { path: "/v1/messages/count_tokens" })).toBeNull();
  });
  const rig = async (opts) => {
    const seen = []; const up = http.createServer((q, r) => { q.resume(); q.on("end", () => { seen.push(q.url); r.end("{}"); }); }); await new Promise((r) => up.listen(0, "127.0.0.1", r));
    const gw = createGateway({ apiKey: FAKE, transport: http, upstreamPort: up.address().port, dialAddress: () => "127.0.0.1", lookup: async () => [{ address: "160.79.104.10", family: 4 }], ...opts });
    await new Promise((r) => gw.listen(0, "127.0.0.1", r));
    const post = (b) => new Promise((res) => { const q = http.request({ host: "127.0.0.1", port: gw.address().port, method: "POST", path: "/v1/messages" }, (x) => { x.resume(); res(x.statusCode); }); q.on("error", () => res(0)); q.end(b); });
    return { post, seen, close: () => { gw.close(); up.close(); } };
  };
  it("end to end: oversized max_tokens is a 400 that never reaches upstream; the total volume cap and request cap end the run with 429", async () => {
    const a = await rig({}); expect(await a.post(JSON.stringify({ model: "claude-x-1", max_tokens: 99999 }))).toBe(400); expect(a.seen).toEqual([]); a.close();
    const ok = JSON.stringify({ model: "claude-x-1", max_tokens: 100, messages: [{ role: "user", content: "x".repeat(400) }] });
    const b = await rig({ maxTotalBytes: ok.length * 2 + 10 }); expect([await b.post(ok), await b.post(ok), await b.post(ok)]).toEqual([200, 200, 429]); b.close();
    const c = await rig({ maxRequests: 2 }); expect([await c.post(ok), await c.post(ok), await c.post(ok)]).toEqual([200, 200, 429]); c.close();
    const d = await rig({ maxBody: 100 }); expect([413, 0]).toContain(await d.post(ok)); d.close();
  });
  it("the gateway container's lifetime is at most 30 minutes, defaults included, and cannot be argv-extended", () => {
    expect(fs.readFileSync(path.join(REPO_ROOT, "infra/agent/proxy/model-gateway.mjs"), "utf8")).toMatch(/Math\.min\(1800, Number\(process\.env\.GATEWAY_LIFETIME_S \?\? 1800\)\)/);
    const R = { runRoot: "/tmp/x" };
    const a = gatewayArgs({ name: "agentgw-x-1234", network: "agentnet-x-1234" }); expect(a).toContain("GATEWAY_LIFETIME_S=1800"); expect(a).toContain("GATEWAY_MAX_OUTPUT_TOKENS=32000"); expect(assertHardened(a, { kind: "gateway", ...R })).toBe(true);
    for (const bad of [{ lifetimeS: 3600 }, { lifetimeS: 4 * 3600 }, { lifetimeS: 5 }, { maxOutputTokens: 70000 }, { maxOutputTokens: 5 }, { maxTotalMb: 500 }, { maxTotalMb: 0 }])
      expect(() => assertHardened(gatewayArgs({ name: "agentgw-x-1234", network: "agentnet-x-1234", ...bad }), { kind: "gateway", ...R }), JSON.stringify(bad)).toThrow(/refusing/);
    expect(assertHardened(gatewayArgs({ name: "agentgw-x-1234", network: "agentnet-x-1234", lifetimeS: 1800, maxRequests: 120, maxOutputTokens: 16000, maxTotalMb: 40 }), { kind: "gateway", ...R })).toBe(true);
  });
  it("the hosted wrapper hands the gateway an output-token ceiling and a volume cap", () => {
    const e = childEnv({ PATH: "/bin", ANTHROPIC_API_KEY: FAKE }, { withKey: true, requests: 120, deadlineMin: 25 }); expect(e.AGENT_MAX_OUTPUT_TOKENS).toBe("32000"); expect(e.AGENT_MAX_TOTAL_MB).toBe("40");
  });
});

// ---------------------------------------------------------------- M2
describe("M2: trusted execution needs the exact main commit AND a human confirmation", () => {
  const base = () => ({ env: { CODESPACES: "true", CODESPACE_NAME: "cs", ANTHROPIC_API_KEY: FAKE }, git: { branch: "main", head: "abcdef0123456789".padEnd(40, "0"), originMain: "abcdef0123456789".padEnd(40, "0"), porcelain: "" }, task: { type: "feature", max_budget_usd: 1, timeout_minutes: 20 }, requests: 120, confirmSha: "abcdef012345" });
  it("accepts the right 12 characters only", () => {
    expect(checkHostedPreconditions(base()).ok).toBe(true);
    for (const c of [undefined, "", "abcdef01234", "abcdef0123456", "ABCDEF012345", "abcdef012346", "000000000000", "abcdef01234g", "main"]) { const f = base(); f.confirmSha = c; const r = checkHostedPreconditions(f); expect(r.ok, String(c)).toBe(false); expect(r.problems.join()).toMatch(/--confirm-sha/); }
  });
  it("a matching confirmation does not rescue a commit that is not origin/main, a branch, or a dirty tree", () => {
    for (const mut of [(f) => { f.git.originMain = "f".repeat(40); }, (f) => { f.git.branch = "feature/x"; }, (f) => { f.git.porcelain = "?? x\n"; }]) { const f = base(); mut(f); expect(checkHostedPreconditions(f).ok).toBe(false); }
  });
  it("DIRECT execution inside a Codespace is guarded too: investigate.mjs refuses without the confirmation, on another ref, and without explicit limits", () => {
    const run = (args, env) => spawnSync("node", [path.join(REPO_ROOT, "scripts/agent/investigate.mjs"), "docs/agent/tasks/transportation-rides-csv-export.task.json", ...args], { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, CODESPACES: "true", CODESPACE_NAME: "cs", ANTHROPIC_API_KEY: FAKE, ...env } });
    for (const [args, env] of [[["--ref", "HEAD"], {}], [["--ref", "origin/main"], {}], [["--ref", "HEAD", "--confirm-sha", "000000000000"], {}], [["--ref", "HEAD", "--confirm-sha", "000000000000"], { AGENT_MAX_REQUESTS: "100", AGENT_HARD_DEADLINE_MIN: "20" }]]) {
      const r = run(args, env); expect(r.status, JSON.stringify(args)).toBe(2); expect(r.stderr).toMatch(/REFUSED: hosted preconditions failed/); expect(r.stdout + r.stderr).not.toContain(FAKE);
    }
  });
  it("direct runs outside a Codespace still get safe default limits (150 requests, 30 minutes) and the key is removed from the process environment", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/investigate.mjs"), "utf8") + fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/lib/guardedLaunch.mjs"), "utf8");
    expect(s).toMatch(/AGENT_MAX_REQUESTS", 5, 2000\) \?\? 150/); expect(s).toMatch(/AGENT_HARD_DEADLINE_MIN", 5, 120\) \?\? 30/); expect(s).toMatch(/delete process\.env\.ANTHROPIC_API_KEY/);
    const w = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/hosted-run.mjs"), "utf8"); expect(w).toMatch(/delete process\.env\.ANTHROPIC_API_KEY/); expect(w).toMatch(/"--confirm-sha", confirmSha/);
  });
  it("the docs state that Codespaces secrets reach EVERY authorised codespace of the repository, including ones created on other branches", () => {
    const d = fs.readFileSync(path.join(REPO_ROOT, "docs/agent/HOSTED_PILOT.md"), "utf8");
    expect(d).toMatch(/every codespace/i); expect(d).toMatch(/other branch/i); expect(d).toMatch(/--confirm-sha/); expect(d).toMatch(/final financial safeguard|final safeguard/i); expect(d).toMatch(/Anthropic workspace/i);
  });
});

// ---------------------------------------------------------------- L1 (empirical, with shims)
describe("L1: the key reaches exactly one process: the `docker run` that starts the gateway", () => {
  it("fake docker + git shims record the environment of every call made by a failing investigation run", () => {
    const d = tmp(); const log = path.join(d, "calls.log"); const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const rec = `printf '%s|key=%s|gh=%s|ghtoken=%s|anth=%s\\n' "$(basename "$0") $1 $2" "\${ANTHROPIC_API_KEY:+1}" "\${GITHUB_TOKEN:+1}" "\${GH_TOKEN:+1}" "\${SUPABASE_KEY:+1}" >> ${log}`;
    sh(d, "docker", `${rec}
case "$1 $2" in
  "version --format") echo 28.0.0 ;; "image inspect") ;; "network create") ;; "network connect") ;; "network rm") ;; "rm -f") ;; "inspect --type") exit 1 ;; "network inspect") exit 1 ;;
  "logs "*) echo '{"event":"listening","port":3128}' ;;
  "run -d") echo cid ;;
  "run --name") echo '{"ok":false,"checks":[]}'; exit 3 ;;
esac
exit 0`);
    sh(d, "git", `${rec}\nexec ${realGit} "$@"`);
    const r = spawnSync("node", [path.join(REPO_ROOT, "scripts/agent/investigate.mjs"), "docs/agent/tasks/transportation-rides-csv-export.task.json", "--ref", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000, env: { PATH: `${d}:${process.env.PATH}`, HOME: process.env.HOME, ANTHROPIC_API_KEY: FAKE, GITHUB_TOKEN: "ghs_fakefakefakefake", GH_TOKEN: "ghs_fake", SUPABASE_KEY: "fake", AGENT_MAX_REQUESTS: "50", AGENT_HARD_DEADLINE_MIN: "5" } });
    const calls = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/self-test FAILED/); expect(r.stdout + r.stderr).not.toContain(FAKE);
    const withKey = calls.filter((c) => /key=1/.test(c)); expect(withKey).toHaveLength(1); expect(withKey[0]).toMatch(/^docker run -d/);
    expect(calls.filter((c) => /gh=1|ghtoken=1|anth=1/.test(c))).toEqual([]);   // no GitHub / Supabase variable reached any git or docker process
    expect(calls.filter((c) => /^git /.test(c)).length).toBeGreaterThan(2);       // git really ran, with the scrubbed environment
    expect(calls.some((c) => /^docker rm -f/.test(c))).toBe(true); expect(calls.some((c) => /^docker network rm/.test(c))).toBe(true);   // the failure path cleaned up
    expect(fs.readFileSync(path.join(REPO_ROOT, "infra/agent/lib/safeEnv.mjs"), "utf8")).not.toMatch(/KEY|TOKEN|SECRET/);
  });
  it("safeEnv is an allowlist: unknown and credential variables are dropped", () => {
    const e = safeEnv({ PATH: "/bin", HOME: "/h", LANG: "C", ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "t", GH_TOKEN: "t", SOME_NEW_SECRET: "s", AWS_SECRET_ACCESS_KEY: "a", DOCKER_HOST: "unix:///d" });
    expect(Object.keys(e).sort()).toEqual(["DOCKER_HOST", "HOME", "LANG", "PATH"]);
  });
});

// ---------------------------------------------------------------- L3
describe("L3: cleanup is verified and failures are reported, never ignored", () => {
  const ok = { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }, no = { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("No such object") };
  it("reports a container or network that is still present after removal", () => {
    const logs = []; const c = makeCleanup((cmd, a) => (a[0] === "rm" ? { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("daemon busy") } : a.includes("agentgw-x") ? ok : no), { log: (m) => logs.push(m) });
    c.register("network", "agentnet-x"); c.register("container", "agentgw-x"); c.register("container", "agentself-x");
    const problems = c.run(); expect(problems).toHaveLength(1); expect(problems[0]).toMatch(/container agentgw-x is STILL PRESENT/); expect(logs.join()).toMatch(/CLEANUP FAILED/);
  });
  it("reports a removal that throws, and passes when everything is gone", () => {
    const c1 = makeCleanup((cmd, a) => { if (a[0] === "rm") throw new Error("boom"); return ok; }); c1.register("container", "a"); expect(c1.run()).toHaveLength(1);
    const c2 = makeCleanup((cmd, a) => (a[0] === "rm" || a[1] === "rm" ? ok : no)); c2.register("container", "a"); c2.register("network", "n"); expect(c2.run()).toEqual([]);
  });
  const cleanupWith = (dockerBody) => { const d = tmp(); sh(d, "docker", dockerBody); return spawnSync("node", [path.join(REPO_ROOT, "scripts/agent/cleanup.mjs"), "--yes"], { encoding: "utf8", env: { PATH: `${d}:${process.env.PATH}`, HOME: process.env.HOME, TMPDIR: tmp() } }); };   // private TMPDIR: cleanup.mjs removes temp dirs and must not touch other tests' (the flake this fixed)
  it("cleanup.mjs exits 5 and says so when something remains, 0 when clean", () => {
    const stuck = cleanupWith(`case "$1 $2" in "ps -aq") echo abc123def456 ;; "inspect -f") date -u +%Y-%m-%dT%H:%M:%SZ ;; "rm -f") exit 1 ;; "network ls") echo agentnet-stuck-1 ;; "network rm") exit 1 ;; esac; exit 0`);
    expect(stuck.status).toBe(5); expect(stuck.stderr).toMatch(/CLEANUP FAILED/);
    expect(cleanupWith("exit 0").status).toBe(0);
  });
  it("the hosted wrapper verifies cleanup itself and shouts if it fails", () => {
    const w = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/hosted-run.mjs"), "utf8") + fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/lib/hostedCleanup.mjs"), "utf8"); expect(w).toMatch(/CLEANUP FAILED/); expect(w).toMatch(/label=care-hub-agent=1/); expect(w).toMatch(/DELETE THIS CODESPACE NOW/);
    const fn = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/lib/hostedCleanup.mjs"), "utf8"); expect(fn).not.toMatch(/stdio: "ignore"/); expect(fn).toMatch(/nets\.status === 0/);
  });
});

// ---------------------------------------------------------------- minor
describe("minor findings", () => {
  it("run-directory validation: only the launcher's own area, with a path separator, no traversal, and independent of TMPDIR", () => {
    expect(runDirAllowed("/tmp/care-hub-agent/transportation-rides-csv-export-ab12cd34")).toBe(true);
    for (const bad of ["/tmp/care-hub-agent-evil/x", "/tmp/care-hub-agent/", "/tmp/care-hub-agent/../etc", "/tmp/other/care-hub-agent/x", "/etc/care-hub-agent/x", "/tmp/care-hub-agent"]) expect(runDirAllowed(bad), bad).toBe(false);
    expect(runDirAllowed("/var/tmp/care-hub-agent/x", "/var/tmp")).toBe(true);
    expect(fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/hosted-run.mjs"), "utf8")).not.toMatch(/process\.env\.TMPDIR/);
  });
  it("runtime-report/ and investigation-report/ are ignored by git", () => {
    for (const p of ["runtime-report/report.md", "investigation-report/investigation.md"]) expect(spawnSync("git", ["check-ignore", "-q", p], { cwd: REPO_ROOT }).status, p).toBe(0);
  });
  it("terminal control sequences from model text are stripped before printing", () => {
    const esc = "\u001b";
    for (const [name, input, want] of [["colours", `${esc}[31mred${esc}[0m`, "red"], ["cursor / erase", `a${esc}[2J${esc}[1;1Hb${esc}[K`, "ab"], ["OSC title (BEL)", `x${esc}]0;pwned\u0007y`, "xy"], ["OSC hyperlink (ST)", `${esc}]8;;http://evil${esc}\\link${esc}]8;;${esc}\\`, "link"], ["DCS string", `a${esc}Pq#0;2;0;0;0${esc}\\b`, "ab"], ["C1 control", "a\u009b31mb", "a31mb"], ["bell, backspace, form feed, DEL", "a\u0007\u0008\u000c\u007fb", "ab"], ["bidi override and line separator", "a‮b c", "abc"], ["keeps newline and tab", "a\n\tb", "a\n\tb"], ["plain text", "Add a CSV export (v2) — ok", "Add a CSV export (v2) — ok"]])
      expect(stripTerminal(input), name).toBe(want);
    expect(stripTerminal(`${esc}[31m${"x".repeat(5)}`)).not.toContain(esc);
  });
  it("model-derived report fields lose C1 controls too", async () => {
    const { validateInvestigation } = await import("../../../../infra/agent/lib/investigation.mjs");
    const { dir, sha } = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" });
    const task = baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"] });
    const raw = { summary: "Change it \u009b31m safely now", understanding: "thing.js exports a constant used elsewhere.", affected: [{ path: "src/lib/thing.js", reason: "x" }], related: [], new_tests_needed: [{ path: "src/lib/__tests__/thing.test.js", description: "covers" }], proposed_allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], plan: ["do it"], risks: [] };
    const v = validateInvestigation({ raw, task, index: buildIndex({ root: dir, domains: [] }), root: dir, sourceSha: sha }); expect(v.report.summary).not.toMatch(/\u009b/);
  });
});
