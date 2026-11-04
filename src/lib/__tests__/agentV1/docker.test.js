import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { agentArgs, selftestArgs, verifyArgs, proxyArgs, assertHardened, assertProxyHardened } from "../../../../scripts/agent/lib/dockerArgs.mjs";
import { REPO_ROOT } from "./helpers.js";

const p = { name: "n", image: "img:1", network: "agentnet-1", proxyUrl: "http://px:3128", outDir: "/tmp/o", taskFile: "/tmp/t.json" };
const agent = () => agentArgs(p);

describe("docker argv", () => {
  it("builders produce hardened argv", () => {
    expect(assertHardened(agent(), { kind: "agent" })).toBe(true);
    expect(assertHardened(selftestArgs(p), { kind: "selftest" })).toBe(true);
    expect(assertHardened(verifyArgs(p), { kind: "verify" })).toBe(true);
    expect(assertProxyHardened(proxyArgs(p))).toBe(true);
  });
  it("the model key is passed by name only; its value is never in argv", () => {
    const a = agent(); expect(a).toContain("ANTHROPIC_API_KEY"); expect(a.join(" ")).not.toMatch(/ANTHROPIC_API_KEY=/);
  });
  it("verification has no network and no model key", () => {
    const v = verifyArgs(p); expect(v[v.indexOf("--network") + 1]).toBe("none"); expect(v).not.toContain("ANTHROPIC_API_KEY");
  });
  const mutate = (fn) => { const a = agent(); fn(a); return a; };
  const drop = (flag, n = 2) => (a) => { const i = a.indexOf(flag); a.splice(i, n); };
  it.each([
    ["root user", drop("--user")], ["writable rootfs", drop("--read-only", 1)], ["capabilities kept", drop("--cap-drop")],
    ["no-new-privileges missing", (a) => a.splice(a.indexOf("--security-opt"), 2)], ["no pids limit", drop("--pids-limit")], ["no memory limit", drop("--memory")], ["no cpu limit", drop("--cpus")],
    ["privileged", (a) => a.splice(1, 0, "--privileged")], ["host network", (a) => { a[a.indexOf("--network") + 1] = "host"; }], ["bridge network", (a) => { a[a.indexOf("--network") + 1] = "bridge"; }],
    ["docker socket volume", (a) => a.splice(1, 0, "-v", "/var/run/docker.sock:/var/run/docker.sock")], ["any -v", (a) => a.splice(1, 0, "-v", "/home:/h")],
    ["socket mount", (a) => a.splice(1, 0, "--mount", "type=bind,src=/var/run/docker.sock,dst=/s")], ["host path mount", (a) => a.splice(1, 0, "--mount", "type=bind,src=/,dst=/host")],
    ["writable task mount", (a) => a.splice(1, 0, "--mount", "type=bind,src=/tmp/t,dst=/task/task.json")], ["cap-add", (a) => a.splice(1, 0, "--cap-add", "SYS_ADMIN")],
    ["pid host", (a) => a.splice(1, 0, "--pid", "host")], ["device", (a) => a.splice(1, 0, "--device", "/dev/sda")], ["env-file", (a) => a.splice(1, 0, "--env-file", "/x")],
    ["seccomp unconfined", (a) => a.splice(1, 0, "--security-opt", "seccomp=unconfined")], ["github token env", (a) => a.splice(1, 0, "-e", "GITHUB_TOKEN")],
    ["supabase value env", (a) => a.splice(1, 0, "-e", "SUPABASE_KEY=abc")], ["published port", (a) => a.splice(1, 0, "-p", "80:80")],
  ])("refuses %s", (_n, fn) => { expect(() => assertHardened(mutate(fn), { kind: "agent" })).toThrow(/refusing/); });
  it("refuses a verifier with a network and a proxy with a key or bridge start", () => {
    const v = verifyArgs(p); v[v.indexOf("--network") + 1] = "agentnet-1";
    expect(() => assertHardened(v, { kind: "verify" })).toThrow();
    expect(() => assertProxyHardened([...proxyArgs(p), "-e", "ANTHROPIC_API_KEY"])).toThrow();
    const px = proxyArgs(p); px[px.indexOf("--network") + 1] = "bridge";
    expect(() => assertProxyHardened(px)).toThrow();
  });
});

describe("Dockerfile (static)", () => {
  const df = fs.readFileSync(path.join(REPO_ROOT, "infra/agent/Dockerfile"), "utf8");
  it("runs non-root, pins the CLI, installs deps without scripts and bakes in no secrets", () => {
    expect(df).toMatch(/^USER 10001:10001$/m);
    expect(df).toMatch(/claude-code@2\.1\.318/);
    expect(df).toMatch(/npm ci --ignore-scripts/);
    expect(df).not.toMatch(/^\s*(ENV|ARG)\s+\S*(KEY|TOKEN|SECRET|PASSWORD)/im);
    expect(df).not.toMatch(/COPY\s+\.\s/);
    expect(df).not.toMatch(/\.env|docker\.sock|--privileged|sudo|\bgh\b|supabase/i);
    expect(df).toMatch(/ENTRYPOINT \["node", "\/opt\/agent\/main\.mjs"\]/);
  });
});
