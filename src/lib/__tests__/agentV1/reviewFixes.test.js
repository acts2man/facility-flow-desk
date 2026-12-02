import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { protectedReason, evaluatePatch, unusualPathReason, changeTier } from "../../../../infra/agent/lib/policy.mjs";
import { validateTask } from "../../../../infra/agent/lib/task.mjs";
import { countAssertions, countCases, evaluateTestChanges } from "../../../../infra/agent/lib/testPolicy.mjs";
import { redOk, greenOk } from "../../../../infra/agent/lib/vitestJson.mjs";
import { commandEnv } from "../../../../infra/agent/lib/cmd.mjs";
import { inspectBody, createGateway } from "../../../../infra/agent/proxy/model-gateway.mjs";
import { unexpectedMounts } from "../../../../infra/agent/selftest.mjs";
import { archiveMatchesTree, assertToolingMatchesMain } from "../../../../scripts/agent/lib/publisher.mjs";
import { buildPrBody } from "../../../../scripts/agent/lib/prBody.mjs";
import { assertHardened, verifyArgs, gatewayArgs } from "../../../../scripts/agent/lib/dockerArgs.mjs";
import { tempRepo, G, baseTask } from "./helpers.js";

const f = (filename, over = {}) => ({ filename, status: "modified", mode: "100644", old_mode: "100644", added: 5, deleted: 0, binary: false, ...over });
const good = { id: "demo-task", schema_version: 1, title: "T", goal: "A goal that is long enough.", proven_when: "It works fine.", required_tests: ["src/components/transportation/__tests__/x.test.js"], test_commands: ["npx vitest run"] };

describe("review #1: git attribute files cannot hide files from verification", () => {
  it.each(["src/lib/.gitattributes", "a/b/c/.gitignore", "x/.gitmodules", "src/lib/.npmrc", "src/lib/.gitkeep"])("refuses %s anywhere in the tree", (p) => { expect(protectedReason(p)).not.toBeNull(); });
  it("a task covering a directory still cannot add a nested .gitattributes", () => {
    const task = baseTask({ allowed_paths: ["src/components/residents/**"] });
    const r = evaluatePatch({ files: [f("src/components/residents/.gitattributes", { status: "added" })], task });
    expect(r.violations.map((v) => v.rule)).toContain("hard-deny");
  });
  it("the verification archive must list exactly the tree's files (export-ignore is detected)", () => {
    const { dir, sha } = tempRepo({ "src/a.js": "a\n", "src/b.js": "b\n" });
    const tree = G(dir, "rev-parse", `${sha}^{tree}`).trim();
    const tarOf = (t) => spawnSync("git", ["archive", "--format=tar", t], { cwd: dir, maxBuffer: 1 << 28 }).stdout;
    expect(archiveMatchesTree({ repoRoot: dir, tree, tar: tarOf(tree) })).toBe(true);
    fs.writeFileSync(path.join(dir, "src/.gitattributes"), "* export-ignore\n"); G(dir, "add", "-A"); G(dir, "commit", "-q", "-m", "hide");
    const tree2 = G(dir, "rev-parse", "HEAD^{tree}").trim();
    expect(archiveMatchesTree({ repoRoot: dir, tree: tree2, tar: tarOf(tree2) })).toBe(false);
  });
});

describe("review #2/#3: verification outcome needs the exit code AND the reporter to agree", () => {
  const rep = (failed, passed) => ({ failed, passed, total: failed + passed, failedSuites: failed ? 1 : 0, names: { failed: [], passed: [] } });
  it("a forged RED (stdout claims a failure, process exited 0) is not red; a forged GREEN (claims pass, exited non-zero) is not green", () => {
    expect(redOk({ code: 0, result: rep(1, 0) })).toBe(false); expect(redOk({ code: 1, result: rep(1, 0) })).toBe(true);
    expect(greenOk({ code: 1, result: rep(0, 1) })).toBe(false); expect(greenOk({ code: 0, result: rep(0, 1) })).toBe(true);
    expect(redOk({ code: 1, result: null })).toBe(false);
  });
  it("test commands run with the Node inspector signal disabled", () => { expect(commandEnv().NODE_OPTIONS).toContain("--disable-sigusr1"); expect(process.versions.node.split(".").map(Number)[0]).toBeGreaterThanOrEqual(22); });
});

describe("review #4: the gateway refuses requests that make Anthropic's servers call out", () => {
  const body = (o) => Buffer.from(JSON.stringify(o));
  it.each([
    ["mcp servers", { model: "claude-x-1", mcp_servers: [{ url: "https://evil.example" }] }], ["web_search tool", { model: "claude-x-1", tools: [{ type: "web_search_20250305", name: "web_search" }] }],
    ["web_fetch tool", { model: "claude-x-1", tools: [{ type: "web_fetch_20250910", name: "x" }] }], ["code execution", { model: "claude-x-1", tools: [{ type: "code_execution_20250522" }] }],
    ["computer use", { model: "claude-x-1", tools: [{ type: "computer_20250124" }] }], ["container", { model: "claude-x-1", container: "c1" }], ["a non-claude model", { model: "gpt-4" }],
  ])("refuses %s", (_n, o) => { expect(inspectBody(body(o))).toBeTruthy(); });
  it("refuses dangerous anthropic-beta values and non-JSON, allows ordinary Claude Code requests", () => {
    expect(inspectBody(body({ model: "claude-x-1" }), { "anthropic-beta": "mcp-client-2025-04-04" })).toBeTruthy();
    expect(inspectBody(body({ model: "claude-x-1" }), { "anthropic-beta": "web-search-2025-03-05" })).toBeTruthy();
    expect(inspectBody(Buffer.from("not json"))).toBeTruthy();
    expect(inspectBody(body({ model: "claude-sonnet-5-5", max_tokens: 4096, tools: [{ name: "Read", input_schema: {} }, { type: "custom", name: "Edit", input_schema: {} }], messages: [] }), { "anthropic-beta": "claude-code-20250219,interleaved-thinking-2025-05-14" })).toBeNull();
  });
  it("end to end: such a request gets a 400 and never reaches upstream", async () => {
    const seen = []; const up = http.createServer((q, r) => { seen.push(q.url); r.end("{}"); }); await new Promise((r) => up.listen(0, "127.0.0.1", r));
    const gw = createGateway({ apiKey: "sk-ant-api03-" + "Q".repeat(30), transport: http, upstreamPort: up.address().port, dialAddress: () => "127.0.0.1", lookup: async () => [{ address: "160.79.104.10", family: 4 }] });
    await new Promise((r) => gw.listen(0, "127.0.0.1", r));
    const res = await new Promise((resolve) => { const q = http.request({ host: "127.0.0.1", port: gw.address().port, method: "POST", path: "/v1/messages" }, (x) => { x.resume(); resolve(x.statusCode); }); q.end(JSON.stringify({ model: "claude-x-1", mcp_servers: [{ url: "https://e" }] })); });
    expect(res).toBe(400); expect(seen).toEqual([]); gw.close(); up.close();
  });
  it("the gateway container has a lifetime limit and a larger request budget", () => { expect(gatewayArgs({ name: "agentgw-x-1234", network: "agentnet-x-1234" }).join(" ")).toContain("GATEWAY_MAX_REQUESTS=2000"); expect(fs.readFileSync(path.resolve(__dirname, "../../../../infra/agent/proxy/model-gateway.mjs"), "utf8")).toMatch(/GATEWAY_LIFETIME_S/); });
});

describe("review #5: more money / access / shell code is protected", () => {
  // Trimmed for the 2026-12-01 stop line. What stays refused here is code with
  // a real effect - the billing path, the pay portal, SSNs and PIN-locked
  // documents, the approval flow, impersonation, MFA, the app shell and
  // anything served to every browser.
  // Blocked outright: the billing path and the pay portal.
  it.each([
    "src/lib/autoApplyFunds.js", "src/lib/payerCanonical.js", "src/lib/payPortalClient.js",
  ])("refuses %s", (p) => { expect(protectedReason(p), p).not.toBeNull(); });

  // Review tier: the agent implements them, a person merges them. Approvals,
  // PIN-locked documents, SSNs, the app shell, impersonation, MFA and anything
  // served to every browser.
  it.each([
    "src/lib/taskApprovals.js", "src/lib/pinLockedDocsApi.js", "src/lib/ssn.js",
    "src/App.jsx", "src/components/ViewAsPicker.jsx", "src/components/MfaEnrollment.jsx",
    "public/sw.js", "public/anything.js",
  ])("lets the agent implement %s, held for a person", (p) => {
    expect(protectedReason(p), p).toBeNull();
    expect(changeTier(p), p).toBe("review");
  });

  // Refused before only because of a word in the name or folder. No billing
  // effect and no access decision: a price helper, a label, a row, a card, a
  // new folder with no writer in it yet. A NEW billing writer under
  // billing-v2/ would still be caught, by the derivation test in
  // policy.test.js, which fails the build and names the file.
  it.each([
    "src/lib/cashEnvelopePickup.js", "src/lib/pricing.js", "src/lib/rates.js", "src/lib/wage.js",
    "src/lib/salary.js", "src/lib/tax.js", "src/components/Layout.jsx", "src/lib/navConfig.js",
    "src/components/invoice/Row.jsx", "src/components/payer/Pick.jsx",
    "src/components/insurance/Card.jsx", "src/components/billing-v2/Foo.jsx",
    "src/components/adminTools/X.jsx", "src/lib/adminTools.js",
  ])("allows %s", (p) => { expect(protectedReason(p), p).toBeNull(); });
  it("still allows the pilot's files and ordinary names that merely contain letters like 'rate' or 'pay'", () => {
    for (const p of ["src/components/residents/TransportationTab.jsx", "src/lib/transportRidesCsvModel.js", "src/lib/__tests__/transportRidesCsvModel.test.js", "src/lib/generateLabel.js", "src/lib/displayName.js", "src/lib/operateHours.js"]) expect(protectedReason(p), p).toBeNull();
  });
  it.each(["src/lib/a b.js", "src/lib/a⁠b.js", "src/lib/a­b.js", "src/lib/a　b.js"])("refuses look-alike space / invisible characters in %j", (p) => { expect(unusualPathReason(p)).not.toBeNull(); });
  it("a task cannot use a wildcard in a shallow directory (src/lib/*)", () => {
    for (const g of ["src/lib/*", "src/lib/*.js", "src/components/*.jsx"]) expect(validateTask({ ...good, allowed_paths: [g, "src/components/transportation/__tests__/x.test.js"] }).ok, g).toBe(false);
    expect(validateTask({ ...good, allowed_paths: ["src/components/transportation/*.jsx", "src/components/transportation/__tests__/x.test.js"] }).ok).toBe(true);
  });
});

describe("review #6/#7: a 'new test' must be real, and weakening is measured on comment-free matcher counts", () => {
  const T = baseTask({ required_tests: ["src/lib/__tests__/a.test.js"], allowed_paths: ["src/lib/__tests__/a.test.js", "src/lib/__tests__/old.test.js"], modifiable_tests: ["src/lib/__tests__/old.test.js"] });
  const added = f("src/lib/__tests__/a.test.js", { status: "added" });
  const run = (next) => evaluateTestChanges({ files: [added], task: T, contents: { "src/lib/__tests__/a.test.js": { old: "", next } } }).map((x) => x.rule);
  it("an empty, comment-only or assertion-free added test does not satisfy the requirement", () => {
    for (const next of ["", "// it('x', () => { expect(1).toBe(1) })", "it('x', () => {});", "/* expect(1).toBe(1) */ it('x',()=>{})"]) expect(run(next), next).toEqual(expect.arrayContaining(["no-new-test"]));
    expect(run("it('x',()=>{expect(1).toBe(1)});")).toEqual([]);
  });
  it("a helper file under __tests__ does not count as the test", () => {
    const r = evaluateTestChanges({ files: [f("src/lib/__tests__/helper.js", { status: "added" })], task: T, contents: {} }).map((x) => x.rule); expect(r).toContain("no-new-test");
  });
  it("commenting out an assertion, or turning it into a bare expect(), lowers the count", () => {
    expect(countAssertions("expect(a).toBe(1); expect(b).toEqual(2);")).toBe(2); expect(countAssertions("// expect(a).toBe(1)\nexpect(b)")).toBe(0); expect(countAssertions("expect(a)")).toBe(0);
    const OLD = "it('a',()=>{expect(1).toBe(1);expect(2).toBe(2)});\n"; const files = [f("src/lib/__tests__/old.test.js"), added];
    const a = { "src/lib/__tests__/a.test.js": { old: "", next: "it('x',()=>{expect(1).toBe(1)});" } };
    for (const next of ["it('a',()=>{expect(1).toBe(1);expect(2)});\n", "it('a',()=>{expect(1).toBe(1);// expect(2).toBe(2)\n});\n", "it('a',()=>{vi.spyOn(x,'y');expect(1).toBe(1);expect(2).toBe(2)});\n", "it('a',()=>{if (false) {expect(1).toBe(1)};expect(1).toBe(1);expect(2).toBe(2)});\n"]) {
      expect(evaluateTestChanges({ files, task: T, contents: { ...a, "src/lib/__tests__/old.test.js": { old: OLD, next } } }).map((x) => x.rule), next).toContain("test-weakened");
    }
    expect(countCases("it('a',()=>{}); test.each([1])('b',()=>{});")).toBeGreaterThanOrEqual(1);
  });
});

describe("review #8-#10: first-run and hygiene fixes", () => {
  it("the init binary mount that older Docker adds is not flagged", () => { expect(unexpectedMounts("1 0 0:1 / / ro - overlay overlay rw\n2 1 8:1 /usr/bin/docker-init /sbin/docker-init ro - ext4 /dev/sda1 rw")).toEqual([]); });
  it("memory and tmpfs sizes are bounded and non-zero", () => {
    const v = verifyArgs({ name: "agentverify-12345", taskFile: "/tmp/care/r/task.json", nonce: "cd".repeat(16) });
    const m = [...v]; m[m.indexOf("--memory") + 1] = "0g"; m[m.indexOf("--memory-swap") + 1] = "0g"; expect(() => assertHardened(m, { kind: "verify", runRoot: "/tmp/care" })).toThrow();
    const t = [...v]; t[t.indexOf("--tmpfs") + 1] = "/work:rw,exec,nosuid,nodev,size=9999g,uid=10001,gid=10001"; expect(() => assertHardened(t, { kind: "verify", runRoot: "/tmp/care" })).toThrow();
  });
  it("issue / PR cross-references in agent text are neutralised", () => {
    const b = buildPrBody({ task: { id: "t", type: "feature", title: "T #12", proven_when: "see #34" }, steps: [], files: [], totals: {}, agent: {}, agentNotes: "fixes #999 and acts2man/x#5", sourceSha: "a" });
    expect(b).not.toMatch(/#(12|34|999)\b/); expect(b).not.toMatch(/x#5/);
  });
  it("the tooling check runs before verification when publishing, and refuses a differing checkout", () => {
    const ok = { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    expect(() => assertToolingMatchesMain({ repoRoot: "/x", run: (c, a) => (a[0] === "diff" ? { ...ok, code: 1 } : ok) })).toThrow(/differs from origin\/main/);
    expect(() => assertToolingMatchesMain({ repoRoot: "/x", run: () => ok })).not.toThrow();
    expect(fs.readFileSync(path.resolve(__dirname, "../../../../scripts/agent/publish.mjs"), "utf8")).toMatch(/if \(doPublish\) assertToolingMatchesMain/);
  });
});

describe("hosted runtime test findings (real Docker 28.0.4 on a GitHub runner)", () => {
  it("Docker 28 mounts its init at /usr/sbin/docker-init: tolerated only when read-only", () => {
    expect(unexpectedMounts("1 0 0:1 / / ro - overlay overlay rw\n2 1 8:1 /usr/bin/docker-init /usr/sbin/docker-init ro,nosuid - ext4 /dev/sda1 rw")).toEqual([]);
    expect(unexpectedMounts("1 0 0:1 / / ro - overlay overlay rw\n2 1 8:1 /x /usr/sbin/docker-init rw - ext4 /dev/sda1 rw").length).toBe(1);
  });
  it("the per-run network is internal AND has no address on the host (host services such as sshd on the bridge IP must not be reachable)", async () => {
    const { internalNetworkArgs } = await import("../../../../scripts/agent/lib/dockerArgs.mjs");
    const a = internalNetworkArgs("agentnet-x-1234"); expect(a).toContain("--internal"); expect(a.join(" ")).toContain("com.docker.network.bridge.inhibit_ipv4=true");
  });
});
