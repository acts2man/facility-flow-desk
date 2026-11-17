import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { launch, makeCleanup, installSignalHandlers } from "../../../../scripts/agent/lib/launcher.mjs";
import { frame } from "../../../../infra/agent/lib/frame.mjs";
import { tempRepo, baseTask } from "./helpers.js";

const ok = (stdout = "") => ({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
const bad = (stderr = "boom", code = 1) => ({ code, stdout: Buffer.alloc(0), stderr: Buffer.from(stderr) });
const KEY = "sk-ant-api03-" + "Kx7".repeat(14);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "launch-"));
const TASK = baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], require_investigation: false });
function writeTask(dir, t = TASK) { const f = path.join(dir, "task.json"); const { max_files, max_added_lines, max_repair_cycles, timeout_minutes, max_budget_usd, forbidden_paths, forbidden_added_patterns, verify_commands, modifiable_tests, ...rest } = t; fs.writeFileSync(f, JSON.stringify(rest)); return f; }

describe("launcher fails closed, and always cleans up (H5)", () => {
  let repo, taskFile, calls, runsDir;
  const env = { ANTHROPIC_API_KEY: KEY, PATH: process.env.PATH, HOME: "/h", GITHUB_TOKEN: "ghp-should-never-be-forwarded" };
  const resultFrame = (extra = {}) => frame({ "result.json": JSON.stringify({ status: "passed", task_id: "demo-task" }), "changes.patch": "diff", ...extra });
  const mkRun = (over = {}) => (cmd, args, o = {}) => {
    calls.push([cmd, args, o]); const key = args.slice(0, 2).join(" ");
    for (const [k, fn] of Object.entries(over)) if (key.startsWith(k) || args.some((a) => String(a) === k)) { const r = fn(args, o); if (r) return r; }
    if (args[0] === "logs") return ok('{"event":"listening","port":3128}');
    if (args[0] === "run" && args.includes("-i") && args.includes("agent")) return ok(resultFrame());
    return ok();
  };
  const go = (over = {}, e = env, extra = {}) => { const r = mkRun(over); return launch({ mode: "implement", repoRoot: repo.dir, taskFile, ref: "HEAD", env: e, run: r, runSync: r, log: () => {}, runsDir, waitMs: 500, signals: false, ...extra }); };
  beforeEach(() => { repo = tempRepo(); taskFile = writeTask(tmp()); calls = []; runsDir = tmp(); });
  const names = (verb) => calls.filter((c) => c[1][0] === "rm" && c[1][1] === "-f").map((c) => c[1][2]);

  it("refuses without a model key and never touches Docker", async () => { await expect(go({}, { PATH: env.PATH })).rejects.toThrow(/ANTHROPIC_API_KEY/); expect(calls).toHaveLength(0); });
  it("refuses when the Docker daemon is unavailable (no fallback)", async () => {
    await expect(go({ version: () => bad("Cannot connect to the Docker daemon") })).rejects.toThrow(/Docker daemon/); expect(calls.every((c) => c[1][0] === "version")).toBe(true);
  });
  it("refuses a missing image, an invalid task, and a snapshot containing a secret", async () => {
    await expect(go({ image: () => bad("no such image") })).rejects.toThrow(/image/);
    fs.writeFileSync(taskFile, JSON.stringify({ schema_version: 1, id: "x" })); await expect(go({})).rejects.toThrow(/invalid task/);
    taskFile = writeTask(tmp()); repo = tempRepo({ "src/a.js": `x = "${"ghp_" + "d".repeat(36)}"\n` });
    await expect(go({})).rejects.toThrow(/secret scan/); expect(calls.some((c) => c[1][0] === "run")).toBe(false);
  });
  it("INVESTIGATION GATE: a task that requires investigation will not start without a ready, matching report", async () => {
    taskFile = writeTask(tmp(), { ...TASK, require_investigation: true });
    await expect(go({})).rejects.toThrow(/investigation gate/); expect(calls.some((c) => c[1][0] === "network")).toBe(false);
    const rep = path.join(tmp(), "inv.json"); fs.writeFileSync(rep, JSON.stringify({ schema_version: 1, status: "needs_elevated_review", elevated_reason: "protected paths: src/lib/payments.js", task_id: "demo-task", type: "feature", source_sha: repo.sha, proposed_allowed_paths: [] }));
    await expect(go({}, env, { investigationFile: rep })).rejects.toThrow(/elevated human review/);
    expect(calls.some((c) => c[1][0] === "network")).toBe(false);
  });
  it("self-test failure: the agent is never started, and gateway, self-test container and network are all removed", async () => {
    await expect(go({ run: (a) => (a.some((x) => String(x).startsWith("agentself-")) ? { code: 3, stdout: Buffer.from("{}"), stderr: Buffer.alloc(0) } : null) })).rejects.toThrow(/self-test FAILED/);
    expect(calls.some((c) => c[1].some((x) => String(x).startsWith("agent-") && !String(x).startsWith("agentself") && !String(x).startsWith("agentgw") && !String(x).startsWith("agentnet")))).toBe(false);
    expect(names().some((n) => n.startsWith("agentgw-"))).toBe(true); expect(names().some((n) => n.startsWith("agentself-"))).toBe(true);
    expect(calls.some((c) => c[1][0] === "network" && c[1][1] === "rm")).toBe(true);
  });
  it("gateway never becomes ready: fail, clean up", async () => {
    await expect(go({ logs: () => ok("") })).rejects.toThrow(/gateway did not start/); expect(names().some((n) => n.startsWith("agentgw-"))).toBe(true);
  });
  it("TIMEOUT: the agent container is killed by name and its output is not trusted as complete", async () => {
    const r = await go({ "run -i": (a) => (a.includes("agent") ? { code: 137, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: true } : null) });
    expect(r.timedOut).toBe(true); expect(r.outputOk).toBe(false);
    expect(names().some((n) => /^agent-demo-task/.test(n))).toBe(true); expect(names().some((n) => n.startsWith("agentgw-"))).toBe(true);
  });
  it("a crash while the agent runs still removes every container and the network, containers first", async () => {
    await expect(go({ "run -i": (a) => { if (a.includes("agent")) throw new Error("docker client died"); } })).rejects.toThrow(/died/);
    const verbs = calls.map((c) => c[1].slice(0, 2).join(" ")); const lastRm = verbs.lastIndexOf("rm -f"); const netRm = verbs.lastIndexOf("network rm");
    expect(lastRm).toBeGreaterThan(-1); expect(netRm).toBeGreaterThan(lastRm);
  });
  it("happy path: internal network, gateway holds the key, hardened sandbox gets a placeholder, host writes the outputs", async () => {
    const r = await go({});
    const create = calls.find((c) => c[1][0] === "network" && c[1][1] === "create"); expect(create[1]).toContain("--internal");
    const gw = calls.find((c) => c[1].includes("-d")); expect(gw[2].env.ANTHROPIC_API_KEY).toBe(KEY); expect(gw[1].join(" ")).not.toContain(KEY);
    for (const c of calls) { expect(JSON.stringify(c[1])).not.toContain(KEY); if (c !== gw) expect(JSON.stringify(c[2]?.env ?? {})).not.toContain(KEY); expect(JSON.stringify(c[2]?.env ?? {})).not.toContain("ghp-should-never"); }
    const agent = calls.find((c) => c[1][0] === "run" && c[1].includes("-i") && c[1].includes("agent")); expect(Buffer.isBuffer(agent[2].input) && agent[2].input.length > 0).toBe(true);
    expect(agent[1].join(" ")).toContain("ANTHROPIC_API_KEY=gateway-placeholder-not-a-real-key");
    expect(r.outputOk).toBe(true); expect(fs.readFileSync(path.join(r.outDir, "result.json"), "utf8")).toContain("passed");
    expect(fs.statSync(path.join(r.outDir, "result.json")).mode & 0o077).toBe(0); expect(fs.statSync(r.runDir).mode & 0o077).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(r.runDir, "meta.json"), "utf8"))).toMatchObject({ source_sha: repo.sha, mode: "implement" });
  });
  it("output frames: unexpected files are dropped and reported; an output containing the model key is refused", async () => {
    let r = await go({ "run -i": (a) => (a.includes("agent") ? ok(resultFrame({ "../evil.sh": "x", "notes.txt": "x" })) : null) });
    expect(r.outputOk).toBe(false); expect(fs.existsSync(path.join(r.outDir, "notes.txt"))).toBe(false); expect(fs.existsSync(path.join(r.runDir, "evil.sh"))).toBe(false);
    r = await go({ "run -i": (a) => (a.includes("agent") ? ok(frame({ "result.json": "{}", "changes.patch": Buffer.from(KEY).toString("base64") })) : null) });
    expect(r.problems.join()).toMatch(/contains the model key/); expect(fs.existsSync(path.join(r.outDir, "changes.patch"))).toBe(false);
  });
  it("INVESTIGATE mode runs the read-only container and the host re-validates the report", async () => {
    const files = { "src/lib/thing.js": "export const t = 1;\n", "src/lib/__tests__/old.test.js": "it('a',()=>{})\n" }; repo = tempRepo(files);
    taskFile = writeTask(tmp(), { ...TASK, id: "demo-task" });
    const raw = { summary: "Change thing safely", understanding: "thing.js exports a constant used by the tab.", affected: [{ path: "src/lib/thing.js", reason: "change" }], related: [], new_tests_needed: [{ path: "src/lib/__tests__/thing.test.js", description: "covers" }], proposed_allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], plan: ["do it"], risks: [] };
    const ret = (rawObj, status = "passed") => ({ "run -i": (a) => (a.includes("investigate") ? ok(frame({ "result.json": JSON.stringify({ status }), "investigation-raw.json": JSON.stringify(rawObj) })) : null) });
    let r = await go(ret(raw), env, { mode: "investigate" });
    expect(r.report.status).toBe("ready"); expect(fs.readFileSync(path.join(r.runDir, "investigation.md"), "utf8")).toContain("Investigation"); expect(r.outputOk).toBe(true);
    const inv = calls.find((c) => c[1].includes("investigate")); expect(inv[1].join(" ")).toMatch(/AGENT_SOURCE_SHA=[0-9a-f]{40}/);
    r = await go(ret({ ...raw, related: [{ path: "src/lib/invented.js", reason: "x" }] }), env, { mode: "investigate" });
    expect(r.outputOk).toBe(false); expect(r.problems.join()).toMatch(/investigation invalid/); expect(r.report).toBeUndefined();
    r = await go(ret({ ...raw, affected: [{ path: "src/lib/thing.js", reason: "c" }, { path: "supabase/migrations/x.sql", reason: "schema" }] }), env, { mode: "investigate" });
    expect(r.report?.status ?? "invalid").not.toBe("ready");
  });
});

describe("cleanup helpers and interruption (H5)", () => {
  it("removes containers before networks, newest first, and only once", () => {
    const calls = []; const c = makeCleanup((cmd, args) => { calls.push(args.join(" ")); return args[0] === "inspect" || args[1] === "inspect" ? bad("gone") : ok(); });
    c.register("network", "n1"); c.register("container", "a"); c.register("container", "b");
    c.run(); c.run();
    expect(calls.filter((x) => /rm /.test(x))).toEqual(["rm -f b", "rm -f a", "network rm n1"]);
  });
  it("keeps going when one removal throws", () => {
    const calls = []; const c = makeCleanup((cmd, args) => { calls.push(args.join(" ")); if (args[2] === "b" && args[0] === "rm") throw new Error("gone"); return args[0] === "inspect" || args[1] === "inspect" ? bad("gone") : ok(); });
    c.register("container", "a"); c.register("container", "b"); c.register("network", "n"); c.run();
    expect(calls.filter((x) => /rm /.test(x))).toEqual(["rm -f b", "rm -f a", "network rm n"]);
  });
  it("SIGINT, SIGTERM and SIGHUP run cleanup and exit non-zero", () => {
    for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 143]]) {
      const proc = new EventEmitter(); const exits = []; const calls = []; const c = makeCleanup((cmd, args) => { calls.push(args.join(" ")); return ok(); });
      c.register("container", "agent-x"); installSignalHandlers(c, { exit: (n) => exits.push(n), proc }); proc.emit(sig);
      expect(calls).toContain("rm -f agent-x"); expect(exits).toEqual([code]);
    }
  });
  it("handlers can be uninstalled after a normal finish", () => {
    const proc = new EventEmitter(); const un = installSignalHandlers(makeCleanup(() => ok()), { exit: () => {}, proc }); un(); expect(proc.listenerCount("SIGINT")).toBe(0);
  });
});
