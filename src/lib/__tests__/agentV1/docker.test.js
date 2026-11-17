import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { agentArgs, investigateArgs, selftestArgs, verifyArgs, gatewayArgs, assertHardened, PLACEHOLDER_KEY, IMAGE } from "../../../../scripts/agent/lib/dockerArgs.mjs";
import { REPO_ROOT } from "./helpers.js";

const R = "/tmp/care-hub-agent";
const NONCE = "ab".repeat(16);
const p = { name: "agent-demo-1234", network: "agentnet-demo-1234", gateway: "agentgw-demo-1234", taskFile: `${R}/demo/task.json`, planFile: `${R}/demo/plan.md`, sourceSha: "a".repeat(40) };
const ra = { runRoot: R };
const kinds = {
  agent: () => agentArgs(p), investigate: () => investigateArgs(p), selftest: () => selftestArgs(p), "selftest-offline": () => selftestArgs({ ...p, offline: true }),
  verify: () => verifyArgs({ name: "agentverify-12345", taskFile: p.taskFile, nonce: NONCE }), gateway: () => gatewayArgs({ name: p.gateway, network: p.network }),
};

describe("docker argv: builders pass the allowlist parser", () => {
  for (const [k, mk] of Object.entries(kinds)) it(`${k} is accepted`, () => { expect(assertHardened(mk(), { kind: k, ...ra })).toBe(true); });
  it("verify steps red/green/verify are the only verify modes", () => {
    for (const step of ["verify", "verify-required", "verify-red", "verify-green"]) expect(assertHardened(verifyArgs({ name: "agentverify-12345", taskFile: p.taskFile, step, nonce: NONCE }), { kind: "verify", ...ra })).toBe(true);
    expect(() => assertHardened(verifyArgs({ name: "agentverify-12345", taskFile: p.taskFile, step: "agent", nonce: NONCE }), { kind: "verify", ...ra })).toThrow();
  });
});

describe("M3/H9: the real model key never reaches the sandbox", () => {
  it("sandbox containers carry only the placeholder and the gateway URL", () => {
    for (const k of ["agent", "investigate", "selftest"]) {
      const a = kinds[k]().join(" ");
      expect(a).toContain(`ANTHROPIC_API_KEY=${PLACEHOLDER_KEY}`); expect(a).toContain("ANTHROPIC_BASE_URL=http://agentgw-");
      expect(a).not.toMatch(/sk-ant|ANTHROPIC_API_KEY(?!=)/);
    }
  });
  it("only the gateway takes the key, by name (no value in argv)", () => {
    const g = kinds.gateway(); expect(g).toContain("ANTHROPIC_API_KEY"); expect(g.join(" ")).not.toMatch(/ANTHROPIC_API_KEY=/);
  });
  it("verification containers get exactly the publisher nonce, and no network", () => {
    const v = kinds.verify(); expect(v.filter((x) => x === "-e")).toHaveLength(1); expect(v).toContain(`AGENT_NONCE=${NONCE}`); expect(v[v.indexOf("--network") + 1]).toBe("none"); expect(v.join(" ")).not.toMatch(/ANTHROPIC|sk-ant/);
  });
  it.each([
    ["a real-looking key in a sandbox", "agent", (a) => a.splice(a.indexOf(`ANTHROPIC_API_KEY=${PLACEHOLDER_KEY}`), 1, "ANTHROPIC_API_KEY=sk-ant-api03-" + "x".repeat(30))],
    ["key passed by name into the sandbox", "agent", (a) => a.splice(a.indexOf(`ANTHROPIC_API_KEY=${PLACEHOLDER_KEY}`), 1, "ANTHROPIC_API_KEY")],
    ["a GitHub token", "agent", (a) => a.splice(1, 0, "-e", "GITHUB_TOKEN")],
    ["a value-bearing credential", "agent", (a) => a.splice(1, 0, "-e", "SUPABASE_KEY=abc")],
    ["a base url to the internet", "agent", (a) => a.splice(a.findIndex((x) => x.startsWith("ANTHROPIC_BASE_URL")), 1, "ANTHROPIC_BASE_URL=https://evil.example")],
    ["a model key given to verification", "verify", (a) => a.splice(1, 0, "-e", "ANTHROPIC_API_KEY")],
    ["a malformed nonce", "verify", (a) => { a[a.indexOf(`AGENT_NONCE=${NONCE}`)] = "AGENT_NONCE=short"; }], ["a missing nonce", "verify", (a) => a.splice(a.indexOf(`AGENT_NONCE=${NONCE}`) - 1, 2)],
    ["a second variable for verification", "verify", (a) => a.splice(1, 0, "-e", "FOO=bar")], ["any env for the offline self-test", "selftest-offline", (a) => a.splice(1, 0, "-e", `AGENT_NONCE=${NONCE}`)],
    ["a key VALUE in the gateway argv", "gateway", (a) => a.splice(a.indexOf("ANTHROPIC_API_KEY"), 1, "ANTHROPIC_API_KEY=sk-ant-api03-" + "y".repeat(30))],
  ])("refuses %s", (_n, kind, fn) => { const a = kinds[kind](); fn(a); expect(() => assertHardened(a, { kind, ...ra })).toThrow(/refusing/); });
});

describe("dangerous mounts and execution overrides are refused (allowlist parser)", () => {
  const cases = [
    ["writable root fs", (a) => a.splice(a.indexOf("--read-only"), 1)], ["root user", (a) => { a[a.indexOf("--user") + 1] = "0:0"; }],
    ["capabilities kept", (a) => { a[a.indexOf("--cap-drop") + 1] = "NET_RAW"; }], ["no-new-privileges missing", (a) => a.splice(a.indexOf("--security-opt"), 2)],
    ["seccomp unconfined", (a) => { a[a.indexOf("--security-opt") + 1] = "seccomp=unconfined"; }], ["a second security-opt", (a) => a.splice(1, 0, "--security-opt", "apparmor=unconfined")],
    ["no pids limit", (a) => a.splice(a.indexOf("--pids-limit"), 2)], ["no memory limit", (a) => a.splice(a.indexOf("--memory"), 2)], ["swap allowed", (a) => { a[a.indexOf("--memory-swap") + 1] = "12g"; }], ["no cpu limit", (a) => a.splice(a.indexOf("--cpus"), 2)],
    ["privileged", (a) => a.splice(1, 0, "--privileged")], ["host network", (a) => { a[a.indexOf("--network") + 1] = "host"; }], ["bridge network", (a) => { a[a.indexOf("--network") + 1] = "bridge"; }],
    ["another container's network", (a) => { a[a.indexOf("--network") + 1] = "container:db"; }], ["a foreign named network", (a) => { a[a.indexOf("--network") + 1] = "supabase_default"; }],
    ["docker socket volume", (a) => a.splice(1, 0, "-v", "/var/run/docker.sock:/var/run/docker.sock")], ["any -v", (a) => a.splice(1, 0, "-v", "/home:/h")], ["--volume", (a) => a.splice(1, 0, "--volume=/:/host")],
    ["socket mount", (a) => a.splice(1, 0, "--mount", "type=bind,src=/var/run/docker.sock,dst=/s")],
    ["root filesystem mounted over a task path", (a) => { a[a.findIndex((x) => x.includes("dst=/task/task.json")) ] = "type=bind,src=/,dst=/task/task.json,readonly"; }],
    ["mount from outside the run directory", (a) => { a[a.findIndex((x) => x.includes("dst=/task/task.json"))] = "type=bind,src=/etc/task.json,dst=/task/task.json,readonly"; }],
    ["path traversal in a mount source", (a) => { a[a.findIndex((x) => x.includes("dst=/task/task.json"))] = `type=bind,src=${R}/../../etc/task.json,dst=/task/task.json,readonly`; }],
    ["writable task mount", (a) => { a[a.findIndex((x) => x.includes("dst=/task/task.json"))] = `type=bind,src=${R}/demo/task.json,dst=/task/task.json`; }],
    ["extra mount options", (a) => { a[a.findIndex((x) => x.includes("dst=/task/task.json"))] += ",bind-propagation=rshared"; }],
    ["an /out bind mount to the host", (a) => a.splice(1, 0, "--mount", `type=bind,src=${R}/demo/out,dst=/out`)], ["a volume mount", (a) => a.splice(1, 0, "--mount", "type=volume,src=v,dst=/data")],
    ["entrypoint override in a sandbox", (a) => a.splice(1, 0, "--entrypoint", "sh")], ["cap-add", (a) => a.splice(1, 0, "--cap-add", "SYS_ADMIN")], ["pid host", (a) => a.splice(1, 0, "--pid", "host")],
    ["device", (a) => a.splice(1, 0, "--device", "/dev/sda")], ["env-file", (a) => a.splice(1, 0, "--env-file", "/x")], ["published port", (a) => a.splice(1, 0, "-p", "80:80")],
    ["sysctl", (a) => a.splice(1, 0, "--sysctl", "net.ipv4.ip_forward=1")], ["cgroup parent", (a) => a.splice(1, 0, "--cgroup-parent", "/")], ["add-host", (a) => a.splice(1, 0, "--add-host", "h:127.0.0.1")],
    ["--flag=value form", (a) => a.splice(1, 0, "--privileged=true")], ["unknown flag", (a) => a.splice(1, 0, "--runtime=runc")], ["user namespace", (a) => a.splice(1, 0, "--userns=host")],
    ["a different image", (a) => { a[a.indexOf(IMAGE)] = "evil:latest"; }], ["a different mode", (a) => { a[a.length - 1] = "sh"; }], ["extra trailing argument", (a) => a.push("-c", "id")],
    ["host-sized tmpfs", (a) => a.splice(a.indexOf("--tmpfs"), 2, "--tmpfs", "/work:rw,exec,suid,size=99g")], ["a tmpfs over /etc", (a) => a.splice(1, 0, "--tmpfs", "/etc:rw,exec,nosuid,nodev,size=1m")],
    ["missing /out tmpfs", (a) => { const i = a.findIndex((x) => x.startsWith("/out:")); a.splice(i - 1, 2); }],
  ];
  it.each(cases)("agent refuses: %s", (_n, fn) => { const a = agentArgs(p); fn(a); expect(() => assertHardened(a, { kind: "agent", ...ra })).toThrow(/refusing/); });
  describe("verification isolation (finding 1): runner root + exactly SETUID/SETGID/KILL, tests as another user", () => {
    const VK = ["verify", "selftest-offline"];
    const mk = (k) => (k === "verify" ? kinds.verify() : kinds["selftest-offline"]());
    it("the verification runner is root with exactly three capabilities, tmpfs owned by the test user, and nothing else extra", () => {
      for (const k of VK) { const a = mk(k); expect(a[a.indexOf("--user") + 1]).toBe("0:0"); expect(a.filter((x, i) => a[i - 1] === "--cap-add")).toEqual(["SETUID", "SETGID", "KILL"]); expect(a.join(" ")).toContain("uid=10002,gid=10002"); expect(a.join(" ")).not.toContain("uid=10001"); }
    });
    it.each([["an extra capability", (a) => a.splice(a.indexOf("--cap-add"), 0, "--cap-add", "SYS_ADMIN")], ["a missing capability", (a) => a.splice(a.indexOf("--cap-add"), 2)],
      ["DAC_OVERRIDE", (a) => a.splice(a.indexOf("--cap-add"), 0, "--cap-add", "DAC_OVERRIDE")], ["SYS_PTRACE", (a) => a.splice(a.indexOf("--cap-add"), 0, "--cap-add", "SYS_PTRACE")],
      ["running the runner as the test user (no separation)", (a) => { a[a.indexOf("--user") + 1] = "10002:10002"; }], ["running the runner as the agent user", (a) => { a[a.indexOf("--user") + 1] = "10001:10001"; }],
      ["tmpfs owned by the agent user", (a) => { for (let i = 0; i < a.length; i++) a[i] = a[i].replace(/uid=10002,gid=10002/, "uid=10001,gid=10001"); }], ["cap-drop missing", (a) => a.splice(a.indexOf("--cap-drop"), 2)],
      ["a network", (a) => { a[a.indexOf("--network") + 1] = "agentnet-x-1234"; }], ["a writable root fs", (a) => a.splice(a.indexOf("--read-only"), 1)], ["the label removed", (a) => a.splice(a.indexOf("--label"), 2)]])("refuses %s", (_n, fn) => {
      for (const k of VK) { const a = mk(k); fn(a); expect(() => assertHardened(a, { kind: k, ...ra }), k).toThrow(/refusing/); }
    });
    it("no sandbox or gateway container may be root or hold added capabilities", () => {
      for (const k of ["agent", "investigate", "selftest", "gateway"]) { const a = kinds[k](); a[a.indexOf("--user") + 1] = "0:0"; expect(() => assertHardened(a, { kind: k, ...ra }), k).toThrow(); const b = kinds[k](); b.splice(1, 0, "--cap-add", "SETUID"); expect(() => assertHardened(b, { kind: k, ...ra }), k).toThrow(); }
    });
  });
  it("selftest/investigate/verify/gateway refuse the same core mutations", () => {
    for (const k of ["investigate", "selftest", "verify", "gateway"]) for (const fn of [(a) => a.splice(1, 0, "--privileged"), (a) => a.splice(1, 0, "-v", "/:/h"), (a) => a.splice(a.indexOf("--user"), 2), (a) => { a[a.indexOf("--cap-drop") + 1] = "NONE"; }]) {
      const a = kinds[k](); fn(a); expect(() => assertHardened(a, { kind: k, ...ra }), k).toThrow(/refusing/);
    }
  });
  it("the gateway runs detached with node as its entrypoint, and nothing else may", () => {
    const g = kinds.gateway(); g[g.indexOf("--entrypoint") + 1] = "sh"; expect(() => assertHardened(g, { kind: "gateway", ...ra })).toThrow();
    const a = agentArgs(p); a.splice(1, 0, "-d"); expect(() => assertHardened(a, { kind: "agent", ...ra })).toThrow();
    const g2 = kinds.gateway(); g2.splice(g2.indexOf("--mount") === -1 ? 1 : 1, 0, "--mount", `type=bind,src=${R}/demo/task.json,dst=/task/task.json,readonly`); expect(() => assertHardened(g2, { kind: "gateway", ...ra })).toThrow();
  });
  it("the agent and investigation use the per-run internal network; verification and offline self-test use none", () => {
    expect(() => assertHardened(verifyArgs({ name: "agentverify-12345", taskFile: p.taskFile }).map((x) => (x === "none" ? "agentnet-x-1234" : x)), { kind: "verify", ...ra })).toThrow();
    const a = agentArgs(p); a[a.indexOf("--network") + 1] = "none"; expect(() => assertHardened(a, { kind: "agent", ...ra })).toThrow();
  });
});

describe("Dockerfile (static)", () => {
  const df = fs.readFileSync(path.join(REPO_ROOT, "infra/agent/Dockerfile"), "utf8");
  it("runs non-root, pins the CLI, installs deps without scripts and bakes in no secrets", () => {
    expect(df).toMatch(/^USER 10001:10001$/m); expect(df).toMatch(/claude-code@2\.1\.318/); expect(df).toMatch(/npm ci --ignore-scripts/);
    expect(df).not.toMatch(/^\s*(ENV|ARG)\s+\S*(KEY|TOKEN|SECRET|PASSWORD)/im); expect(df).not.toMatch(/COPY\s+\.\s/);
    expect(df).not.toMatch(/\.env|docker\.sock|--privileged|sudo|\bgh\b|supabase/i); expect(df).toMatch(/ENTRYPOINT \["node", "\/opt\/agent\/main\.mjs"\]/);
  });
});
