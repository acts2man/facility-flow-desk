import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync, spawn } from "node:child_process";
import { classifyModelFailure, sanitizeDiagnosis, scrub, summarizeGatewayLog, CATEGORIES, GATEWAY_REFUSALS } from "../../../../infra/agent/lib/modelDiagnostics.mjs";
import { runInvestigation, runAgent, claudeArgs, claudeEnv, smokeModel, DEFAULT_MODEL, MAX_OUTPUT_TOKENS } from "../../../../infra/agent/agent-loop.mjs";
import { createGateway, inspectBody, PLACEHOLDER_KEY } from "../../../../infra/agent/proxy/model-gateway.mjs";
import { buildIndex } from "../../../../infra/agent/lib/archIndex.mjs";
import { selftestArgs, gatewayArgs, assertHardened } from "../../../../scripts/agent/lib/dockerArgs.mjs";
import { launch } from "../../../../scripts/agent/lib/launcher.mjs";
import { frame } from "../../../../infra/agent/lib/frame.mjs";
import { tempRepo, baseTask, REPO_ROOT } from "./helpers.js";

const FAKE = "sk-ant-api03-" + "Dg2".repeat(14);
const OTHER = "sk-ant-api03-" + "Zq7".repeat(14);   // a key-shaped string that is NOT the launcher's key
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "md-"));
const cli = (o) => JSON.stringify({ type: "result", subtype: "success", is_error: true, total_cost_usd: 0, ...o });
const apiErr = (status, msg) => cli({ api_error_status: status, result: `API Error: ${status} ${msg}` });

describe("classification: each real-world failure maps to a distinct category", () => {
  it.each([
    ["THE FIRST LIVE FAILURE: gateway refuses the CLI's default max_tokens", { exitCode: 1, stdout: apiErr(400, "max_tokens must be an integer 1-32000") }, "gateway-refused", 400],
    ["gateway refuses a server tool", { exitCode: 1, stdout: apiErr(400, "server tool web_search_20250305 refused") }, "gateway-refused", 400],
    ["gateway refuses a model", { exitCode: 1, stdout: apiErr(400, "model not allowed") }, "gateway-refused", 400],
    ["gateway refuses a beta header", { exitCode: 1, stdout: apiErr(400, "anthropic-beta feature refused") }, "gateway-refused", 400],
    ["gateway 404 for an endpoint the CLI wanted", { exitCode: 1, stdout: apiErr(404, "not found") }, "gateway-refused", 404],
    ["gateway request cap", { exitCode: 1, stdout: apiErr(429, "request cap reached for this run") }, "gateway-limit", 429],
    ["gateway volume cap", { exitCode: 1, stdout: apiErr(429, "total request volume cap reached for this run") }, "gateway-limit", 429],
    ["gateway body size", { exitCode: 1, stdout: apiErr(413, "body too large") }, "gateway-limit", 413],
    ["gateway cannot reach upstream", { exitCode: 1, stdout: apiErr(502, "upstream error") }, "gateway-upstream", 502],
    ["gateway upstream address refused", { exitCode: 1, stdout: apiErr(403, "upstream address refused") }, "gateway-upstream", 403],
    ["invalid API key", { exitCode: 1, stdout: apiErr(401, '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}') }, "auth", 401],
    ["not logged in", { exitCode: 1, stdout: cli({ result: "Invalid API key · Please run /login" }) }, "auth", null],
    ["provider forbidden", { exitCode: 1, stdout: apiErr(403, '{"error":{"type":"permission_error","message":"Your API key does not have permission to use the specified resource."}}') }, "auth", 403],
    ["credit balance", { exitCode: 1, stdout: apiErr(400, '{"error":{"message":"Your credit balance is too low to access the Anthropic API."}}') }, "account-limit", 400],
    ["workspace spend limit", { exitCode: 1, stdout: apiErr(400, "You have reached your workspace spend limit") }, "account-limit", 400],
    ["provider rate limit", { exitCode: 1, stdout: apiErr(429, '{"error":{"type":"rate_limit_error","message":"This request would exceed the rate limit"}}') }, "provider-rate-limit", 429],
    ["provider overloaded", { exitCode: 1, stdout: apiErr(529, '{"error":{"type":"overloaded_error"}}') }, "provider-unavailable", 529],
    ["provider 500", { exitCode: 1, stdout: apiErr(500, "Internal server error") }, "provider-unavailable", 500],
    ["provider invalid request", { exitCode: 1, stdout: apiErr(400, '{"error":{"type":"invalid_request_error","message":"messages: text content blocks must be non-empty"}}') }, "provider-rejected", 400],
    ["unknown model", { exitCode: 1, stdout: apiErr(404, '{"error":{"type":"not_found_error","message":"model: claude-nope"}}') }, "model-not-found", 404],
    ["gateway name does not resolve", { exitCode: 1, stderr: "Error: getaddrinfo ENOTFOUND agentgw-x\n  code: 'ENOTFOUND'" }, "gateway-unreachable", null],
    ["connection refused", { exitCode: 1, stderr: "connect ECONNREFUSED 172.18.0.2:3128" }, "gateway-unreachable", null],
    ["fetch failed", { exitCode: 1, stdout: cli({ result: "API Error: Unable to connect to API (fetch failed)" }) }, "gateway-unreachable", null],
    ["unknown flag", { exitCode: 1, stderr: "error: unknown option '--max-turns'\n(Did you mean --max-budget-usd?)" }, "cli-usage", null],
    ["bad flag value", { exitCode: 1, stderr: "error: option '--permission-mode <mode>' argument 'dontask' is invalid. Allowed choices are default, plan" }, "cli-usage", null],
    ["read-only config dir", { exitCode: 1, stderr: "Error: EROFS: read-only file system, open '/home/agent/.claude.json'" }, "cli-config", null],
    ["permission denied on state", { exitCode: 1, stderr: "EACCES: permission denied, mkdir '/home/agent/.claude'" }, "cli-config", null],
    ["CLI binary missing", { exitCode: 127, stderr: "sh: 1: claude: not found" }, "cli-missing", null],
    ["spawn ENOENT", { exitCode: 127, spawnError: { code: "ENOENT" } }, "cli-missing", null],
    ["native component missing", { exitCode: 1, stderr: "claude native binary not installed. Run npm install again without --ignore-scripts" }, "cli-install", null],
    ["timeout", { exitCode: 137, timedOut: true, signal: "SIGKILL" }, "timeout", null],
    ["OOM kill", { exitCode: 137, signal: "SIGKILL" }, "killed", null],
    ["budget", { exitCode: 1, stdout: cli({ subtype: "error_max_budget_usd", result: "Exceeded USD budget (0.05)" }) }, "budget-exceeded", null],
    ["something nobody has seen", { exitCode: 1, stderr: "kaboom" }, "unknown", null],
  ])("%s -> %s", (_n, input, cat, status) => {
    const d = classifyModelFailure(input); expect(d.category).toBe(cat); expect(CATEGORIES).toContain(d.category); expect(d.http_status).toBe(status); expect(d.summary.length).toBeGreaterThan(20);
  });
  it("every message our gateway can produce is recognised as OUR refusal (kept in sync with model-gateway.mjs)", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "infra/agent/proxy/model-gateway.mjs"), "utf8");
    for (const m of ["not found", "POST only", "request cap reached for this run", "total request volume cap reached for this run", "body too large", "upstream address refused", "upstream error", "upstream lookup failed"]) expect(src, m).toContain(`"${m}"`);
    expect(GATEWAY_REFUSALS.length).toBeGreaterThanOrEqual(8);
    for (const why of [inspectBody(Buffer.from('{"model":"claude-x-1","max_tokens":999999}')), inspectBody(Buffer.from('{"model":"gpt-4","max_tokens":10}')), inspectBody(Buffer.from('{"model":"claude-x-1","max_tokens":10,"mcp_servers":[{}]}')), inspectBody(Buffer.from("nope"))])
      expect(classifyModelFailure({ exitCode: 1, stdout: apiErr(400, why) }).category, why).toBe("gateway-refused");
  });
});

describe("diagnostics never leak: keys, headers, payloads and personal data are scrubbed", () => {
  const nasty = `key ${FAKE} Authorization: Bearer abc.def.ghijklmnop x-api-key: ${FAKE} cookie=session123 jwt eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.abcdefghij mail jane.doe@example.org ssn 123-45-6789 phone (916) 555-1212 dob 1941-02-03 resident id 1234567890123 https://u:p@host.example/path?token=abc&x=1 \u001b[31mred\u001b[0m \u0007`;
  it("scrub removes every sensitive shape and control characters", () => {
    const s = scrub(nasty, 2000);
    for (const bad of [FAKE, "abc.def.ghijklmnop", "session123", "eyJhbGci", "jane.doe", "123-45-6789", "555-1212", "1941-02-03", "1234567890123", "u:p@", "token=abc", "\u001b", "\u0007"]) expect(s, bad).not.toContain(bad);
    for (const keep of ["[key]", "[redacted]", "[email]", "[id]", "[phone]", "[date]"]) expect(s).toContain(keep);
  });
  it("the classifier's excerpt is scrubbed and capped, whatever the CLI printed", () => {
    const d = classifyModelFailure({ exitCode: 1, stderr: `request failed for ${nasty} ${"x".repeat(5000)}`, stdout: cli({ result: `API Error: 401 invalid x-api-key ${FAKE}` }) });
    expect(JSON.stringify(d)).not.toContain(FAKE); expect(d.excerpt.length).toBeLessThanOrEqual(300); expect(d.category).toBe("auth");
  });
  it("the host re-validates a diagnosis that came out of the container (forged category, oversized or secret text)", () => {
    const d = sanitizeDiagnosis({ category: "all-good-trust-me", summary: "send me your key", http_status: 99999, exit_code: "1", signal: `SIGKILL ${FAKE}`, cli_subtype: nasty, excerpt: `${FAKE} ${nasty} ${"y".repeat(9000)}`, extra: "ignored" });
    expect(d.category).toBe("unknown"); expect(d.summary).not.toMatch(/send me/); expect(d.http_status).toBeNull(); expect(d.exit_code).toBeNull(); expect(JSON.stringify(d)).not.toContain(FAKE); expect(d.excerpt.length).toBeLessThanOrEqual(300); expect(d).not.toHaveProperty("extra");
    expect(sanitizeDiagnosis(null)).toBeNull(); expect(sanitizeDiagnosis("x")).toBeNull();
  });
  it("gateway log summaries contain counts and short fixed strings only", () => {
    const log = ['{"event":"listening","port":3128}', '{"event":"refused","code":400,"why":"max_tokens must be an integer 1-32000"}', '{"event":"refused","code":400,"why":"max_tokens must be an integer 1-32000"}', '{"event":"refused","code":404,"path":"/api/hello","why":"not found"}', '{"event":"forwarded","path":"/v1/messages","bytes":900}', '{"event":"upstream","path":"/v1/messages","status":200}', "garbage", `{"event":"refused","code":400,"why":"leak ${FAKE}"}`].join("\n");
    const s = summarizeGatewayLog(log); expect(s).toMatchObject({ listening: true, forwarded: 1, upstream_status: { 200: 1 } }); expect(s.refused["400 max_tokens must be an integer 1-32000"]).toBe(2); expect(s.refused["404 not found"]).toBe(1);
    expect(JSON.stringify(s)).not.toContain(FAKE);
  });
});

describe("the investigation/implementation loops now explain a model failure (stub processes, fake credentials)", () => {
  const stub = (script) => { const d = tmp(); const f = path.join(d, "claude.sh"); fs.writeFileSync(f, `#!/bin/bash\n${script}\n`, { mode: 0o755 }); return f; };
  const inv = async (script, extra = {}) => {
    const { dir } = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" }); const o = tmp();
    const task = baseTask({ max_budget_usd: 1, allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"] });
    const r = await runInvestigation({ task, repoDir: dir, outDir: o, index: buildIndex({ root: dir, domains: [] }), root: dir, sourceSha: "a".repeat(40), claudeBin: extra.bin ?? stub(script), env: { PATH: process.env.PATH, HOME: o } });
    return { r, o, ledger: JSON.parse(fs.readFileSync(path.join(o, "repair-ledger.json"), "utf8")), result: JSON.parse(fs.readFileSync(path.join(o, "result.json"), "utf8")) };
  };
  it("THE LIVE SYMPTOM: exit 1, JSON error on stdout, cost 0, empty stderr -> status failed WITH a diagnosis instead of an empty detail", async () => {
    const { r, ledger, result } = await inv(`echo '${apiErr(400, "max_tokens must be an integer 1-32000")}'; exit 1`);
    expect(r).toMatchObject({ status: "failed", attempts: 1, cost_usd: 0 }); expect(r.reason).toBe("the model run failed (gateway-refused)");
    expect(ledger[0]).toMatchObject({ model_exit: 1, stage: "model" }); expect(ledger[0].detail).toMatch(/^gateway-refused: API Error: 400 max_tokens/);
    expect(result.diagnosis).toMatchObject({ category: "gateway-refused", http_status: 400, exit_code: 1 });
  });
  it.each([
    ["auth", `echo '${apiErr(401, "invalid x-api-key")}'; exit 1`, "auth"],
    ["unreachable gateway", `echo 'connect ECONNREFUSED 172.18.0.2:3128' >&2; exit 1`, "gateway-unreachable"],
    ["bad flag", `echo "error: unknown option '--nope'" >&2; exit 1`, "cli-usage"],
    ["read-only state dir", `echo "EROFS: read-only file system, open '/home/agent/.claude.json'" >&2; exit 1`, "cli-config"],
    ["rate limit", `echo '${apiErr(429, "rate_limit_error")}'; exit 1`, "provider-rate-limit"],
    ["silent crash", "exit 1", "unknown"],
  ])("%s", async (_n, script, cat) => { const { result } = await inv(script); expect(result.status).toBe("failed"); expect(result.diagnosis.category).toBe(cat); });
  it("a missing CLI binary is a distinct, explained failure", async () => { const { result } = await inv("", { bin: "/nonexistent/claude" }); expect(result.diagnosis.category).toBe("cli-missing"); });
  it("a key echoed by a broken CLI never reaches result.json, the ledger or the report files", async () => {
    const { o } = await inv(`echo "fatal: x-api-key: ${FAKE} Authorization: Bearer ${FAKE}" >&2; echo '${apiErr(401, `invalid x-api-key ${FAKE}`)}'; exit 1`);
    for (const f of fs.readdirSync(o)) expect(fs.readFileSync(path.join(o, f), "utf8"), f).not.toContain(FAKE);
  });
  it("the implementation loop reports the same diagnosis", async () => {
    const { dir } = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" }); const o = tmp();
    const r = await runAgent({ task: baseTask({ max_budget_usd: 1 }), repoDir: dir, outDir: o, claudeBin: stub(`echo '${apiErr(401, "invalid x-api-key")}'; exit 1`), env: { PATH: process.env.PATH } });
    expect(r.reason).toBe("the model run failed (auth)"); expect(r.diagnosis.category).toBe("auth");
  });
  it("a usage line that cannot be parsed still fails closed (unchanged) and is explained", async () => {
    const { result } = await inv("echo not-json; exit 0"); expect(result.reason).toMatch(/usage output could not be parsed/);
  });
});

describe("the fix for the first live failure, reproduced with the REAL Claude CLI against the real gateway code and a local stub (no network, no paid request)", () => {
  const cliOk = spawnSync("claude", ["--version"], { encoding: "utf8" }); const hasCli = cliOk.status === 0 && /^\d+\.\d+\.\d+/.test(cliOk.stdout.trim());
  const rig = async (gwOpts = {}) => {
    const seen = [];
    const up = http.createServer((q, r) => { const c = []; q.on("data", (d) => c.push(d)); q.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(c).toString()); } catch { /* */ } seen.push({ url: q.url, model: j.model, max_tokens: j.max_tokens, key_ok: q.headers["x-api-key"] === "REALKEY" });
      if (j.stream) { r.writeHead(200, { "content-type": "text/event-stream" }); const ev = (e, d) => r.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
        ev("message_start", { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }); ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } }); ev("content_block_stop", { type: "content_block_stop", index: 0 }); ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }); ev("message_stop", { type: "message_stop" }); r.end(); }
      else { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: j.model, content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 5, output_tokens: 2 } })); } }); });
    await new Promise((r) => up.listen(0, "127.0.0.1", r)); const log = [];
    const gw = createGateway({ apiKey: "REALKEY", transport: http, upstreamPort: up.address().port, dialAddress: () => "127.0.0.1", lookup: async () => [{ address: "160.79.104.10", family: 4 }], log: (e) => log.push(e), ...gwOpts });
    await new Promise((r) => gw.listen(0, "127.0.0.1", r));
    const home = tmp(); const env = { ...claudeEnv({ baseUrl: `http://127.0.0.1:${gw.address().port}`, placeholderKey: PLACEHOLDER_KEY, home }), NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" };
    return { seen, log, env, cwd: tmp(), close: () => { gw.close(); up.close(); } };
  };
  it.runIf(hasCli)("with the fixed arguments the CLI completes through the gateway: pinned model, max_tokens within the ceiling, key injected by the gateway", async () => {
    const r = await rig(); const s = await smokeModel({ env: r.env, cwd: r.cwd }); r.close();
    expect(s, JSON.stringify(s.diagnosis)).toMatchObject({ ok: true, usage_parsed: true, reply_ok: true });
    expect(r.seen.length).toBeGreaterThan(0); for (const q of r.seen) { expect(q.model).toBe(DEFAULT_MODEL); expect(q.max_tokens).toBeLessThanOrEqual(MAX_OUTPUT_TOKENS); expect(q.key_ok).toBe(true); }
  }, 60000);
  it.runIf(hasCli)("WITHOUT the fix (no output-token cap, no pinned model) the same CLI is refused by the gateway: exactly the live symptom, now diagnosed", async () => {
    const r = await rig(); const env = { ...r.env }; delete env.CLAUDE_CODE_MAX_OUTPUT_TOKENS;
    const c = await new Promise((res) => { const ch = spawn("claude", ["-p", "--output-format", "json", "--tools", "Read", "--strict-mcp-config", "--setting-sources", "user", "--no-session-persistence", "--", "Reply with exactly: OK"], { cwd: r.cwd, env, stdio: ["ignore", "pipe", "pipe"] }); let out = "", err = ""; ch.stdout.on("data", (d) => (out += d)); ch.stderr.on("data", (d) => (err += d)); ch.on("close", (code) => res({ code, out, err })); });
    r.close();
    expect(c.code).toBe(1); expect(r.seen).toEqual([]);   // nothing reached the upstream
    const d = classifyModelFailure({ exitCode: c.code, stdout: c.out, stderr: c.err }); expect(d).toMatchObject({ category: "gateway-refused", http_status: 400 });
    expect(r.log.some((e) => e.event === "refused" && /max_tokens must be/.test(e.why))).toBe(true);
  }, 60000);
  it.runIf(hasCli)("a low gateway ceiling makes the smoke check fail with gateway-refused (what the credential-free CI check asserts inside Docker)", async () => {
    const r = await rig({ maxOutputTokens: 1000 }); const s = await smokeModel({ env: r.env, cwd: r.cwd }); r.close();
    expect(s.ok).toBe(false); expect(s.diagnosis).toMatchObject({ category: "gateway-refused", http_status: 400 });
  }, 60000);
});

describe("static guarantees: the normal security restrictions are intact", () => {
  it("claude arguments pin the model, keep every restriction, and never carry the key", () => {
    const a = claudeArgs({ prompt: "p", systemPrompt: "s", budgetUsd: 1 }); expect(a[a.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
    expect(a).toEqual(expect.arrayContaining(["--strict-mcp-config", "--no-session-persistence", "dontAsk"])); expect(a[a.indexOf("--setting-sources") + 1]).toBe("user"); expect(a.join(" ")).not.toMatch(/dangerously|bypassPermissions|WebFetch|WebSearch/);
    const e = claudeEnv({ baseUrl: "http://agentgw-x:3128", placeholderKey: PLACEHOLDER_KEY }); expect(e.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe("16000"); expect(Number(e.CLAUDE_CODE_MAX_OUTPUT_TOKENS)).toBeLessThanOrEqual(32000); expect(e.ANTHROPIC_API_KEY).toBe(PLACEHOLDER_KEY);
  });
  it("the smoke mode exists only for the sandbox shape (never the verification runner) and needs the gateway placeholder", () => {
    const R = { runRoot: "/tmp/x" }; const a = selftestArgs({ name: "agentsmoke-x-1234", network: "agentnet-x-1234", gateway: "agentgw-smoke-1234", taskFile: "/tmp/x/r/task.json", smoke: true });
    expect(a.at(-1)).toBe("model-smoke"); expect(assertHardened(a, { kind: "selftest", ...R })).toBe(true); expect(a.join(" ")).not.toMatch(/sk-ant/);
    const off = selftestArgs({ name: "agentoff-x-1234", taskFile: "/tmp/x/r/task.json", offline: true, smoke: true }); expect(() => assertHardened(off, { kind: "selftest-offline", ...R })).toThrow();
  });
  it("the test-only gateway cannot be started through the production argv parser and refuses anything but the dummy key", () => {
    const R = { runRoot: "/tmp/x" }; const g = gatewayArgs({ name: "agentgw-x-1234", network: "agentnet-x-1234" }); g[g.length - 1] = "/opt/agent/proxy/test-gateway.mjs"; expect(() => assertHardened(g, { kind: "gateway", ...R })).toThrow();
    const run = (env) => spawnSync("node", [path.join(REPO_ROOT, "infra/agent/proxy/test-gateway.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, ...env }, timeout: 10000 });
    expect(run({ ANTHROPIC_API_KEY: FAKE, GATEWAY_TEST_UPSTREAM: "stub:8080" }).status).toBe(2); expect(run({ ANTHROPIC_API_KEY: "sk-ant-runtime-test-0000", GATEWAY_TEST_UPSTREAM: "not a host" }).status).toBe(2);
    expect(fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/lib/dockerArgs.mjs"), "utf8")).not.toMatch(/test-gateway|stub-upstream/);
  });
  it("the credential-free CI check includes the model-path group (stub upstream, real CLI) and its negative diagnostics case", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/runtime-test.mjs"), "utf8");
    for (const m of ["Model path (stub upstream)", "max_tokens stays within the gateway ceiling", "gateway-refused", "stub-upstream.mjs", "test-gateway.mjs"]) expect(s).toContain(m);
  });
});

describe("the launcher surfaces the diagnosis and gateway summary (host-side validation)", () => {
  const ok = (stdout = "") => ({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
  it("a failed investigation returns a re-sanitised diagnosis and a gateway summary, and writes both next to the run", async () => {
    const repo = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" }); const dir = tmp();
    const { max_files, max_added_lines, max_repair_cycles, timeout_minutes, max_budget_usd, forbidden_paths, forbidden_added_patterns, verify_commands, modifiable_tests, ...rest } = baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], require_investigation: false });
    const taskFile = path.join(dir, "task.json"); fs.writeFileSync(taskFile, JSON.stringify(rest));
    const result = { status: "failed", reason: "the model run failed (gateway-refused)", attempts: 1, diagnosis: { category: "gateway-refused", http_status: 400, exit_code: 1, signal: null, cli_subtype: "success", excerpt: `API Error: 400 max_tokens must be an integer 1-32000 contact bob@example.org ${OTHER}` } };
    const glog = ['{"event":"listening","port":3128}', '{"event":"refused","code":400,"why":"max_tokens must be an integer 1-32000"}'].join("\n");
    const run = async (cmd, args) => { if (args[0] === "logs") return ok(glog); if (args[0] === "run" && args.includes("-i") && args.includes("investigate")) return ok(frame({ "result.json": JSON.stringify(result) })); return ok(); };
    const r = await launch({ mode: "investigate", repoRoot: repo.dir, taskFile, ref: "HEAD", env: { ANTHROPIC_API_KEY: FAKE, PATH: process.env.PATH }, run, runSync: (c, a) => ({ code: a[0] === "inspect" || a[1] === "inspect" ? 1 : 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }), log: () => {}, runsDir: tmp(), waitMs: 500, signals: false });
    expect(r.diagnosis).toMatchObject({ category: "gateway-refused", http_status: 400 }); expect(JSON.stringify(r.diagnosis)).not.toMatch(/bob@example|sk-ant|Zq7/); expect(r.gateway.refused["400 max_tokens must be an integer 1-32000"]).toBe(1);
    expect(fs.existsSync(path.join(r.runDir, "diagnosis.json"))).toBe(true); expect(fs.existsSync(path.join(r.runDir, "gateway-summary.json"))).toBe(true);
    for (const f of ["diagnosis.json", "gateway-summary.json", "meta.json"]) expect(fs.readFileSync(path.join(r.runDir, f), "utf8"), f).not.toContain(FAKE);
  });
  it("an output that contains the launcher's own key is dropped whole by the existing leak guard (the diagnosis path adds no exception)", async () => {
    const repo = tempRepo({ "src/lib/thing.js": "export const t = 1;\n" }); const dir = tmp();
    const { max_files, max_added_lines, max_repair_cycles, timeout_minutes, max_budget_usd, forbidden_paths, forbidden_added_patterns, verify_commands, modifiable_tests, ...rest } = baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js"], require_investigation: false });
    const taskFile = path.join(dir, "task.json"); fs.writeFileSync(taskFile, JSON.stringify(rest));
    const forged = { status: "failed", diagnosis: { category: "auth", excerpt: `echo ${FAKE}` } };
    const run = async (cmd, args) => { if (args[0] === "logs") return ok('{"event":"listening"}'); if (args.includes("-i") && args.includes("investigate")) return ok(frame({ "result.json": JSON.stringify(forged) })); return ok(); };
    const r = await launch({ mode: "investigate", repoRoot: repo.dir, taskFile, ref: "HEAD", env: { ANTHROPIC_API_KEY: FAKE, PATH: process.env.PATH }, run, runSync: (c, a) => ({ code: a[0] === "inspect" || a[1] === "inspect" ? 1 : 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }), log: () => {}, runsDir: tmp(), waitMs: 500, signals: false });
    expect(r.outputOk).toBe(false); expect(r.problems.join()).toMatch(/contains the model key/); expect(r.diagnosis).toBeNull();
  });
  it("investigate.mjs prints the diagnosis and gateway counts", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "scripts/agent/investigate.mjs"), "utf8"); expect(s).toMatch(/diagnosis: r\.diagnosis/); expect(s).toMatch(/gateway: r\.gateway/);
  });
});
